#!/bin/bash
# Stops everything start.sh started, and lets the Mac sleep again. Nothing is deleted (your Attendee account, keys and settings stay).
cd "$(dirname "$0")/.."
ATTENDEE="$(cd .. && pwd)/attendee"
COMPOSE=(docker compose -f "$ATTENDEE/dev.docker-compose.yaml" -f "$ATTENDEE/local-override.yaml" --profile webpage-streamer)  # quoted so folder names with spaces work
TOKEN=$(grep '^ADMIN_TOKEN=' .env | cut -d= -f2-)
curl -s -o /dev/null -m 5 -XPOST -H "Authorization: Bearer $TOKEN" localhost:3000/admin/leave 2>/dev/null   # ask a bot that is in a meeting to leave
pkill -f "node src/server.js" 2>/dev/null
pkill -f "cloudflared tunnel" 2>/dev/null
pkill -f caffeinate 2>/dev/null
(cd "$ATTENDEE" && "${COMPOSE[@]}" stop >/dev/null 2>&1)
echo "Stopped: bot server, tunnel, Attendee, and the keep-awake. Auto-join is off whenever the server is off."
