# Michal vs Marek

A small web app for EA NHL versus games and ping-pong matches between Michal and Marek.
Take a photo of the NHL end-of-game stats screen or the ping-pong whiteboard. Gemini reads the numbers into a form, you check them and save.

- Stack: Python (FastAPI), SQLite, one Docker container.
- Data: `data/stats.db` (games, matches and a history of every change) and `data/photos/` (deleted after 90 days).
- Login: Cloudflare Access in front of the app. The app records who added or changed what from the `Cf-Access-Authenticated-User-Email` header.

## Run on the home server (Proxmox)

You need a Debian or Ubuntu LXC container or VM with Docker and the Docker Compose plugin.

1. Get the code:
   ```sh
   git clone https://github.com/<your-account>/<repo>.git michal-marek-stats
   cd michal-marek-stats/app
   ```
2. Create the settings file and add the Gemini key from aistudio.google.com:
   ```sh
   cp .env.example .env
   nano .env
   ```
3. Create the data folder. The container runs as user 1000, so that user needs to own the folder:
   ```sh
   mkdir -p data && sudo chown 1000:1000 data
   ```
4. Build and start:
   ```sh
   docker compose up -d --build
   docker compose logs -f
   ```
   Open `http://<server-ip>:8000` from your home network. The page should load and show "Loading…" followed by empty lists.
5. Import the games recorded so far. This only works while the database is empty:
   ```sh
   docker compose exec stats python -m app.cli import-csv import/matches.csv import/pingpong.csv
   ```

### Update later

```sh
git pull
docker compose up -d --build
```

### Backup

Copy the `data` folder. `stats.db` holds everything except photos.

## Cloudflare Tunnel and Access

1. In the Cloudflare dashboard, go to Zero Trust > Networks > Tunnels and add a public hostname to your existing tunnel, for example `stats.<your-domain>`. Point it to `http://<server-ip>:8000`.
2. Go to Zero Trust > Access > Applications and add a self-hosted application for the same hostname with the path `edit`. Add a policy that allows only the emails of the people who may add results (login with a one-time PIN by email is enough).
3. Open `https://stats.<your-domain>` on your phone, tap the person icon to log in, and add it to the home screen.

Reading (pages, `GET /api/...`, photos) is public. Everything that changes data, reads a photo with Gemini or shows the change history is under `/edit`. The app refuses `/edit` requests without the Cloudflare Access header, but anyone who can reach port 8000 directly can send that header, so keep port 8000 off the internet and protect `/edit` with Access.

## Run on a laptop (for testing)

```sh
cd app
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt pytest   # Windows; use .venv/bin/python on Linux
.venv/Scripts/python -m pytest tests
DEV_USER=michal .venv/Scripts/python -m uvicorn app.main:app --port 8000
```

## Settings (.env)

| Name | Meaning |
|---|---|
| `GEMINI_API_KEY` | Key from aistudio.google.com. Without it, photos are stored but not read. |
| `GEMINI_MODEL` | Models to try in order, separated by commas. The next one is used when one is busy, missing or out of free quota. |
| `PHOTO_RETENTION_DAYS` | How long photos are kept. Default 90. |
| `DEV_USER` | Name stored as "added by" when there is no Cloudflare Access. |
| `PLAYER_EMAILS` | Which player each Cloudflare login email belongs to, e.g. `michal:a@gmail.com,marek:b@gmail.com`. The app then shows "added by Mišo"; an unknown login shows only the part before @. |
