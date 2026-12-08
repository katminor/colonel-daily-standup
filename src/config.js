import { existsSync } from 'node:fs';

if (existsSync(new URL('../.env', import.meta.url))) process.loadEnvFile(new URL('../.env', import.meta.url));

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/$/, ''),
  adminToken: env.ADMIN_TOKEN ?? '',

  attendeeBaseUrl: (env.ATTENDEE_BASE_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
  attendeeApiKey: env.ATTENDEE_API_KEY ?? '',
  attendeeWebhookSecret: env.ATTENDEE_WEBHOOK_SECRET ?? '',
  botName: env.BOT_NAME ?? 'Standup Bot',
  recordingFormat: env.RECORDING_FORMAT ?? 'none',

  autoJoin: (env.AUTO_JOIN ?? '1') !== '0', // 0 = never join on the schedule (you can still send it by hand)
  meetingUrl: env.MEETING_URL ?? '',
  dailyDays: (env.DAILY_DAYS ?? 'Tue,Wed,Thu').split(',').map((d) => d.trim().slice(0, 3).toLowerCase()),
  dailyTime: env.DAILY_TIME ?? '09:30',
  timezone: env.TIMEZONE ?? 'America/New_York',
  joinLeadMinutes: Number(env.JOIN_LEAD_MINUTES ?? 5),

  voiceStart: (env.VOICE_START ?? '1') !== '0',
  askUnknown: (env.ASK_UNKNOWN ?? '1') !== '0', // direct-message people the roster does not recognize and ask who they are
  thresholdMs: Number(env.SPEAK_THRESHOLD_SECONDS ?? 2) * 1000,
};
