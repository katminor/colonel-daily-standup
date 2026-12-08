// Thin client for a self-hosted Attendee (https://github.com/attendee-labs/attendee). Docs: docs/openapi.yml in that repo.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_TRIGGERS = [
  'transcript.update',
  'bot.state_change',
  'chat_messages.update',
  'participant_events.join_leave',
  'participant_events.speech_start_stop',
];

export class AttendeeClient {
  constructor({ baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }

  async #call(method, path, body) {
    const res = await this.fetch(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers: { Authorization: `Token ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Attendee ${method} ${path} -> ${res.status}: ${text}`);
    return text ? JSON.parse(text) : {};
  }

  createBot({ meetingUrl, botName, webhookUrl, recordingFormat }) {
    return this.#call('POST', '/bots', {
      meeting_url: meetingUrl,
      bot_name: botName,
      // Screen sharing a web page needs Attendee's 'web' Zoom mode (Zoom runs in a headless browser). It also supports
      // chat, speaking events and Zoom's closed captions.
      zoom_settings: { sdk: 'web' },
      // Reserve a browser for the tracker page now; the share itself starts when someone types `start` (see startShare).
      voice_agent_settings: { reserve_resources: true },
      recording_settings: { format: recordingFormat, record_participant_speech_start_stop_events: true },
      // Zoom's own live captions (free): who spoke and for how long (crosses names off) and the spoken start phrase.
      transcription_settings: { meeting_closed_captions: {} },
      // Leave on its own: shortly after everyone else has gone, and never stay longer than a few hours.
      automatic_leave_settings: { only_participant_in_meeting_timeout_seconds: 120, wait_for_host_to_start_meeting_timeout_seconds: 900, max_uptime_seconds: 3 * 3600 },
      webhooks: [{ url: webhookUrl, triggers: WEBHOOK_TRIGGERS }],
    });
  }

  /**
   * A silent stand-in participant for testing (joins, sits there, nothing else): no screen share, no chat, no
   * captions, no webhooks. It only needs to show up in the participant list under `name`.
   */
  createGuest({ meetingUrl, name }) {
    return this.#call('POST', '/bots', {
      meeting_url: meetingUrl,
      bot_name: name,
      recording_settings: { format: 'none' },
      automatic_leave_settings: { only_participant_in_meeting_timeout_seconds: 60, silence_activate_after_seconds: 7200, max_uptime_seconds: 7200 },
    });
  }

  /** Attendee renders this page and streams it into the meeting as the bot's screen share. */
  startShare(botId, screenshareUrl) {
    return this.#call('PATCH', `/bots/${botId}/voice_agent_settings`, { screenshare_url: screenshareUrl });
  }

  stopShare(botId) {
    return this.#call('PATCH', `/bots/${botId}/voice_agent_settings`, { screenshare_url: '' });
  }

  /** Shows a still image (PNG or JPEG, base64) on the bot's own video tile. */
  outputImage(botId, { type, data }) {
    return this.#call('POST', `/bots/${botId}/output_image`, { type, data });
  }

  /** To everyone, or privately to one participant when `toUserUuid` (the participant uuid from Attendee) is given. */
  sendChat(botId, message, toUserUuid = null) {
    const to = toUserUuid ? { to: 'specific_user', to_user_uuid: toUserUuid } : { to: 'everyone' };
    return this.#call('POST', `/bots/${botId}/send_chat_message`, { ...to, message });
  }

  leave(botId) {
    return this.#call('POST', `/bots/${botId}/leave`);
  }

  participantEvents(botId) {
    return this.#call('GET', `/bots/${botId}/participant_events`);
  }
}

// Attendee signs the canonical (sorted-keys, compact) JSON body with the base64 project secret.
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  }
  return value;
}

export function signPayload(payload, secretB64) {
  return createHmac('sha256', Buffer.from(secretB64, 'base64')).update(JSON.stringify(sortKeys(payload))).digest('base64');
}

export function verifySignature(payload, header, secretB64) {
  if (!secretB64) return false; // fail closed: with no secret configured, no webhook is trusted
  if (!header) return false;
  const a = Buffer.from(signPayload(payload, secretB64));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
