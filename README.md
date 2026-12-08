# Colonel Daily

A Zoom bot that joins the team's daily standup, shows who has gone on a shared screen, and is run entirely from the
meeting chat (or by voice). It runs on your own machine and costs nothing.

```
Zoom meeting  <-->  Attendee (self-hosted bot, in Docker)  <-->  this app (tracker rules + the screen page)
```

- **Attendee** (open source, free to self-host) is the part that joins Zoom. It reports who is in the meeting, chat
  messages and Zoom's live captions, and it can post chat, show a picture on the bot's video tile and share a web page.
- **This app** decides who has gone, serves the page Attendee shares, and answers the chat commands.

## How a daily works

1. The bot joins, posts two chat messages (a greeting, then the commands) and puts a Kernel of Hope picture on its video tile.
2. Someone types `Start` or says "Colonel Daily, start the daily". The bot says it is starting, shares the tracker, and its tile becomes the bunny.
3. **The crown is a baton.** Whoever talks for about 2 seconds gets the crown (blue box, blue name). They keep it while they
   talk. When someone else takes the crown, or they have been quiet for 5 seconds, they are crossed off.
4. When everyone on a team has gone, that team's scroll slides up. Teams with nobody on the call stay rolled up.
5. When the last person has gone the bot says so. It leaves by itself once the meeting ends.

Who is talking, and for how long, comes from **Zoom's live captions** (free), not from Zoom's "active speaker" signal,
which only says who became the active speaker and never when they stop.

## Chat commands

| Type | What happens |
| --- | --- |
| `Start` | Begins the daily and starts the screen share. Or say "Colonel Daily, start the daily" |
| `<Zoom name> - office` | Whoever is sharing the daily from the office counts as one person on the team "The Office". `Office - <Zoom name>` also works |
| `<Name> - gone` | Crosses someone off (also `already gone`, `went`) |
| `<Name> - not gone` | Un-crosses them (also `not yet`, `undo`) |
| `<Name> - speaking` | Hands the crown to that person by hand (also `up`, `up next`) |
| `pause` / `resume` | Stops and restarts counting |
| `yes` | Confirms a change of office, right after the bot asks |

Anyone can type these. A first name shared by two people on the roster (Nate M, Nate R) asks for the full name.
Changing the office when there already is one asks first. The bot's chat messages are plain text (Zoom bots can't send emojis or images).

## Unknown people

When someone joins under a Zoom name the roster doesn't recognize (not a note taker), the bot sends them a **private**
message asking for their first and last name.

- A first name is enough when it can only be one person ("Hazel").
- A name that fits several people (Sid / Sidney, Kat / Kathy, Jenn / Jenny, Nate) gets "Did you mean X or Y?".
- Anything else, or "the office", gets the "I don't recognize that name" message and they can retype it.
- Zoom's web mode (which the bot needs for screen sharing and captions) does not tell Attendee who a message was sent to, so a
  private answer looks like public chat. The bot therefore listens to **anything someone it asked sends**: a recognized name
  completes it, ordinary chat from them is ignored, and something that looks like a name but isn't gets one gentle retry
  per minute. For the same reason, a command sent privately is treated like a public command and answered in the public chat.
  Nobody is asked twice in a meeting, and the questions themselves are private.
- Names are **not remembered** between meetings, so a shared laptop is asked again each time. To make a name stick,
  add it as a `zoomNames` entry in `data/roster.json`.
- `data/previous-names.json` lists every Zoom name the bot has taken to be someone, and who (with the date and a count),
  so you can see what to add. The bot never reads it back. Turn the whole feature off with `ASK_UNKNOWN=0` in `.env`.

## Starting by voice

Any of these works (captions are forgiving about how "Colonel Daily" is spelled, and a pause between two caption lines is OK):
"Colonel Daily, start the daily", "Colonel, start", "Colonel start the daily", "Start the daily, Colonel", "Daily start".
"Start the daily" on its own does not, so ordinary talk before the daily can't start it.

## Files you edit

| File | What |
| --- | --- |
| `data/roster.json` | (not committed; copy `data/roster.example.json`) Teams and people. A Zoom name that doesn't start with someone's first name goes in their `zoomNames` list |
| `data/phrases.json` | The greeting, group names and statements, plus the "daily started" and "everyone has gone" lines. Rules are at the top of the file |
| `.env` | Settings and secrets (copy `.env.example`). Never share it |
| `assets/kernels-source/` | The Kernel of Hope originals. Run `scripts/prepare-kernels.py` after adding some |
| `assets/source/` | The artwork originals. Run `scripts/prepare-assets.py` after changing one |
| `public/overlay.html` | The shared screen: layout and sizes (`DEFAULTS` near the top), which column and colour each team gets (`TEAMS`) |

Everything in `assets/graphics/`, `assets/kernels/` and `assets/avatar.jpg` is generated from the originals by the scripts above.

## Running it (on this Mac)

```bash
./scripts/start.sh      # Attendee (Docker), a temporary public tunnel, and the bot's server. Needs Docker Desktop open
npm run join -- "<zoom link>"   # send the bot into a meeting by hand
./scripts/stop.sh       # turn everything off
npm test                # the automated checks
npm run guests -- "<zoom link>" Arlo Wes   # silent stand-in participants for testing (--leave sends them out)
```

Set `AUTO_JOIN=1` in `.env` and the bot joins `MEETING_URL` by itself `JOIN_LEAD_MINUTES` before `DAILY_TIME` on
`DAILY_DAYS` (`TIMEZONE`). It only works while the server is running.

**Pause switch** (no restart, no editing `.env`; the server must be running):

```bash
npm run pause            # stop joining by itself until you resume
npm run resume           # start again
npm run skip-today       # skip just today (e.g. the Zoom link is dead); the next meeting day runs as normal
npm run unskip           # undo skip-today
npm run schedule-status  # what is it going to do, and when
```

The switch is remembered in `data/state.json`, so it survives a restart. `npm run join "<link>"` still works while paused.

## What it needs (set up once)

1. **Attendee** in Docker: the `attendee/` folder, with `local-override.yaml` (see "Notes on Attendee" below) and
   `ENABLE_VOICE_AGENTS=true` in its `.env`. Start its `webpage-streamer` service too: it renders the shared screen.
2. **A Zoom app** (Zoom Marketplace, General app, Meeting SDK turned on). Put its Client ID and Secret into Attendee's
   **Settings → Credentials → Zoom OAuth App**.
3. **An Attendee API key** and **webhook secret** (Settings → API Keys / Webhooks), put into `.env`.
4. **A public https address** for this app. Attendee loads the shared screen from it and sends events to it. On the Mac
   that is a free Cloudflare quick tunnel, which gets a new address every time it starts (`start.sh` handles it).
5. **The meeting must be on the same Zoom account that owns the Zoom app.** Use the full invite link, with `?pwd=`.
   A waiting room or "only authenticated users" blocks the bot.

## Notes on Attendee

- **Zoom's "web" mode is required** (`zoom_settings.sdk = web`): it is the only mode that can share a web page and read captions.
- **`deploy/attendee-captions.patch`** is a small change to Attendee: it resends a caption line about once a second while
  it grows, instead of only when Zoom marks it final. Without it the crown arrives late on long sentences. Re-apply it
  when you update or move Attendee.
- **`attendee/local-override.yaml`** (Mac only): runs the streamer with Docker's default sandbox, because Attendee's own
  seccomp profile stops containers starting under the current Docker, and makes the streamer restart itself (it exits after each bot).
- On an Apple Silicon Mac, Attendee runs as an x86 image under emulation and gets slow with many bots. A native x86
  Linux machine does not have this problem.
- Attendee's chat is text only and does not support emojis.

## Layout

```
src/engine.js       the rules: who has the crown, who has gone, the commands (pure logic, tested)
src/roster.js       Zoom name -> person matching
src/commands.js     chat command parsing, the spoken start phrase
src/session.js      joins Attendee's events to the rules, sends chat, picks the pictures and phrases
src/attendee.js     Attendee API client and webhook signature check
src/scheduler.js    the Tue/Wed/Thu join window
src/rotation.js     shuffle bag: every phrase or picture is used before any repeats
src/server.js       http server: the screen page, its data, webhooks, admin routes
public/overlay.html the page the bot shares (drawn on a 1920x1080 stage)
scripts/            start.sh, stop.sh, join.js, guests.js, prepare-assets.py, prepare-kernels.py, prepare-avatar.py
deploy/             the Attendee patch
test/               automated checks
```
