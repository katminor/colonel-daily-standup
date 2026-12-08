#!/bin/bash
# Starts everything for the standup bot on this Mac: Attendee (in Docker), a temporary public tunnel, and the bot's server.
#   ./scripts/start.sh
# It does NOT send the bot anywhere. Join a meeting with:  npm run join -- "<zoom link>"
# To let it join on the schedule by itself, set AUTO_JOIN=1 in .env first.
set -e
cd "$(dirname "$0")/.."
LOGS="$HOME/.standup-bot-logs"; mkdir -p "$LOGS"
ATTENDEE="$(cd .. && pwd)/attendee"
COMPOSE=(docker compose -f "$ATTENDEE/dev.docker-compose.yaml" -f "$ATTENDEE/local-override.yaml" --profile webpage-streamer)  # quoted so folder names with spaces work

echo "1/3 Attendee (needs Docker Desktop to be running)..."
docker info >/dev/null 2>&1 || { echo "Docker isn't running. Open Docker Desktop, wait for it to finish starting, and try again."; exit 1; }
(cd "$ATTENDEE" && "${COMPOSE[@]}" up -d >/dev/null 2>&1)
for i in $(seq 1 30); do curl -s -o /dev/null localhost:8000 && break; sleep 2; done

echo "2/3 Public tunnel..."
pkill -f "cloudflared tunnel" 2>/dev/null || true
nohup cloudflared tunnel --no-autoupdate --url http://localhost:3000 > "$LOGS/tunnel.log" 2>&1 &
URL=""
for i in $(seq 1 30); do URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1); [ -n "$URL" ] && break; sleep 1; done
[ -n "$URL" ] || { echo "The tunnel didn't start. Look at $LOGS/tunnel.log"; exit 1; }
sed -i '' "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=$URL#" .env

echo "3/3 The bot's server..."
pkill -f "node src/server.js" 2>/dev/null || true
nohup node src/server.js > "$LOGS/bot.log" 2>&1 &
sleep 2
for i in $(seq 1 10); do curl -s -o /dev/null -m 5 "$URL/state" && break; sleep 2; done

KEY=$(grep '^ATTENDEE_API_KEY=' .env | cut -d= -f2-)
printf "\nAttendee ............ %s\n" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Token $KEY" localhost:8000/api/v1/bots)"
printf "Bot server .......... %s\n" "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/state)"
printf "Through the tunnel .. %s\n" "$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$URL/state")"
echo "Tunnel address: $URL"
echo "Auto-join: $(grep '^AUTO_JOIN=' .env | cut -d= -f2) (1 = on, 0 = off)"
echo "Logs: $LOGS"
caffeinate -dimsu -t 21600 >/dev/null 2>&1 &
echo "Mac kept awake for 6 hours. Keep it plugged in with the lid open."
