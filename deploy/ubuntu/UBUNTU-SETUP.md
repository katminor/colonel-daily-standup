# Colonel Daily on the Ubuntu server

Goal: nobody has to start anything. The server boots, Docker brings Attendee up, systemd brings the bot up, a permanent
https address points at it, and on daily days the bot joins `MEETING_URL` by itself.

Machine: AMD FX-6300 (x86-64, so Attendee's images run natively, no emulation like on the Mac). Check `free -h`:
you want 8 GB of RAM or more, and it will be slow-ish on that old CPU, so test one bot before relying on it.

## 0. What you need before starting
- Ubuntu 22.04 or 24.04, a user with sudo, internet.
- A free **Tailscale** account (gives a permanent public https address without owning a domain).
- The Zoom app's Client ID and Secret (Zoom Marketplace, the same app as on the Mac).
- The folder `Colonel Daily` copied to the server (`rsync` or a zip). Do NOT copy `.env`, `data/state.json`, or `~/.standup-bot-logs`.

## 1. Docker (the official one, so `docker compose` is new enough)
    sudo apt update && sudo apt install -y ca-certificates curl git
    curl -fsSL https://get.docker.com | sudo sh
    sudo usermod -aG docker $USER      # log out and back in afterwards
    sudo systemctl enable docker       # start at boot
    docker compose version             # needs v2.24 or newer (the override file uses !reset / !override)

## 2. Node (the bot needs 20 or newer)
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt install -y nodejs
    node -v

## 3. Attendee, at the same version we tested
    cd ~/colonel-daily
    git clone https://github.com/attendee-labs/attendee attendee
    cd attendee && git checkout 6e8ad6fed79879a990ec1a1e2c7a724ab1bd5505
    git apply ../standup-bot/deploy/attendee-captions.patch    # one file: bots/bot_controller/closed_caption_manager.py
    cp ../standup-bot/deploy/ubuntu/attendee-server-override.yaml ./server-override.yaml
    python3 ../standup-bot/deploy/ubuntu/fix-seccomp.py    # adds the few system calls newer Docker needs; the sandbox stays on
    # fresh secrets for this server (init_env.py needs Python packages the server doesn't have; this does the same job)
    {
      echo "CREDENTIALS_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr '+/' '-_')"
      echo "DJANGO_SECRET_KEY=$(openssl rand -hex 32)"
      echo "AWS_RECORDING_STORAGE_BUCKET_NAME="
      echo "AWS_ACCESS_KEY_ID="
      echo "AWS_SECRET_ACCESS_KEY="
      echo "AWS_DEFAULT_REGION=us-east-1"
      echo "ENABLE_VOICE_AGENTS=true"
    } > .env
    chmod 600 .env
    docker compose -f dev.docker-compose.yaml -f server-override.yaml --profile webpage-streamer up -d --build
    docker ps                        # postgres, redis, app, worker, scheduler, streamer all "Up"
If a container will not start with a `statx ... function not implemented` error, you skipped the fix-seccomp.py line above.
If `docker` says "permission denied ... docker.sock": `sudo usermod -aG docker $USER`, then log out and back in.
Do not turn the sandbox off without asking.

## 4. Set up Attendee (once)
Attendee's page is only on the server (127.0.0.1:8000). From your laptop:

    ssh -L 8000:localhost:8000 USER@SERVER

then open http://localhost:8000 on the laptop. Sign up, then:
1. Settings -> Credentials -> **Zoom OAuth App**: paste the Zoom Client ID and Secret.
2. Settings -> API Keys: create a key (copy it, it is shown once).
3. Settings -> Webhooks: leave the project-level one empty (the bot sets its own per bot). Find the **webhook secret**
   under Settings -> Webhooks and copy it.

## 5. The permanent public address (Tailscale Funnel)
    curl -fsSL https://tailscale.com/install.sh | sh
    sudo tailscale up                       # opens a login link; sign in with your Tailscale account
    sudo tailscale funnel --bg 3000         # follow its link once to allow Funnel for this machine
    tailscale funnel status                 # shows https://<machine>.<tailnet>.ts.net
That address is permanent. Put it in `.env` as `PUBLIC_BASE_URL`. Anyone can open the pages on it (see SECURITY-NOTES).
Funnel keeps running after reboots (`--bg`). Alternative if you prefer: an ngrok free static domain.

### 5b. Or: a Cloudflare named tunnel (if you have a domain on Cloudflare)
Use this instead of Tailscale when the domain's DNS is on Cloudflare. In the Cloudflare dashboard:
Zero Trust -> Networks -> Tunnels -> Create a tunnel (Cloudflared). Name it `colonel-daily`, choose Debian/Ubuntu, and run the
install command it shows (it installs `cloudflared` and runs it as a service that starts at boot, using a token).
Then add a **Public hostname**, for example `daily.yourdomain.com`, service type HTTP, URL `localhost:3000`.
`PUBLIC_BASE_URL` is then `https://daily.yourdomain.com`. Only port 3000 is exposed; Attendee (8000) stays private.
Check: `systemctl status cloudflared` and `curl -s https://daily.yourdomain.com/state`.

## 6. The bot
    cd ~/colonel-daily/standup-bot
    cp .env.example .env && chmod 600 .env
Edit `.env`:
- `PUBLIC_BASE_URL` = the Funnel address from step 5
- `ADMIN_TOKEN` = output of `openssl rand -hex 24`
- `ATTENDEE_API_KEY` and `ATTENDEE_WEBHOOK_SECRET` from step 4
- `MEETING_URL` = the recurring daily link (full link with ?pwd=)
- `DAILY_DAYS`, `DAILY_TIME`, `TIMEZONE`, `JOIN_LEAD_MINUTES`
- keep `AUTO_JOIN=0` until step 8
Then:
    npm test                                              # 61 pass
    sudo cp deploy/ubuntu/colonel-daily.service /etc/systemd/system/    # edit USER and the folder in it first
    sudo systemctl daemon-reload && sudo systemctl enable --now colonel-daily
    curl -s localhost:3000/state                          # {"view":{"phase":"idle",...
    curl -s "$(grep ^PUBLIC_BASE_URL .env | cut -d= -f2)/state"   # same, through the public address

## 7. Test with a real meeting
    cd ~/colonel-daily/standup-bot && npm run join -- "<zoom link>"
The bot should post its greeting within a minute. Type `Start`. Then `./scripts/stop.sh` is NOT used on the server; the
bot leaves by itself when the meeting ends. Check the log with `journalctl -u colonel-daily -f`.

## 8. Turn on the schedule
Set `AUTO_JOIN=1` in `.env`, then `sudo systemctl restart colonel-daily`. The bot joins `JOIN_LEAD_MINUTES` before
`DAILY_TIME` on `DAILY_DAYS`, once per day. Reboot the server once and check everything came back by itself:
    docker ps ; systemctl status colonel-daily ; tailscale funnel status

## Security basics for the server
- `sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw enable` (nothing else needs to be open: Funnel is outbound).
- Keep both `.env` files at mode 600 and out of backups you share.
- Attendee keeps chat and captions forever: consider deleting old meetings every few weeks (ask me for a cleanup script).
- Updating: `git pull` the bot, `sudo systemctl restart colonel-daily`. For Attendee, re-apply the captions patch after any update.

## Troubleshooting seen on the first deployment
- Bot joins Zoom but says nothing; Attendee's webhook deliveries fail with "Connection refused": containers on the same server
  resolve the Funnel name to the server's own Tailscale IP. The `dns:` lines in the override fix it. Check:
  `docker exec attendee-attendee-worker-local-1 python -c "import urllib.request as u; print(u.urlopen('https://YOUR-ADDRESS/state', timeout=10).read()[:60])"`
- Containers crash with "Permission denied: /attendee/.env": the container runs as uid 1000. `sudo chown 1000:YOURGID .env && sudo chmod 640 .env`.
- `docker compose up` says ".env permission denied": your login needs read access too (the 640 above, with your group).
- Login page shows `relation "django_site" does not exist`: run `docker compose ... run --rm attendee-app-local python manage.py migrate`.
- Sign-up emails are not sent (console backend): the confirmation link is in `docker logs attendee-attendee-app-local-1`.
- Service log says `process.loadEnvFile is not a function`: the service is running Node older than 20; set ExecStart to a Node 20+ path.

