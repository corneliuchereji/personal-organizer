# Personal Organizer

A personal organizer that installs on the phone as an app (PWA): calendar and tasks, weather,
sport fixtures, many widgets, web-push reminders, a Claude connector (MCP), and the control panel
for the paper-money trading bots.

## Where it runs

- **Host:** Northflank free tier, service `personal-organizer`. Every push to `main` builds the
  `Dockerfile` and deploys it to the live app.
- **Storage:** Upstash Redis free tier (10 GB of traffic a month). Without Upstash the server
  falls back to a `data.json` file in `DATA_DIR`.
- **Cost:** $0 a month. Keep it that way.

Environment variables (set in Northflank, never in the repo):

| Variable | What |
|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash database |
| `APP_URL` | the app's public address (used in notification links) |
| `PRIVATE_PASSWORD_RESET=yes` | only temporarily, to reset a forgotten Private password |

API keys (sport, concerts, smart plugs, bot key…) are not environment variables: they are entered
in the app under Settings → Private and never leave the server.

## Files

| Path | What |
|---|---|
| `server.js` | Express server: every API, scheduled jobs, MCP connector, bot endpoints |
| `public/index.html` | the whole front end in one file |
| `public/sw.js` | service worker: notifications and offline cache |
| `public/vendor/` | TradingView Lightweight Charts (Apache-2.0); Tabler icons, only the ones used (MIT) |
| `tools/` | `icons-subset.py`: remakes the small icon font after adding an icon |
| `data.json` | empty starter data (no secrets) |
| `docs/` | project handoff, review findings, design simulation |
| `tests/` | local test copy with fake data and browser checks |
| `CLAUDE.md` | instructions for Claude Code |

There is no build step: files deploy exactly as committed.

## Running it locally

```bash
npm install
node server.js
```

Open http://localhost:3000. For the test copy with fake data, fake bots and browser checks, see
`tests/README.md`.

## After a deploy

Wait 2–3 minutes, then in the app open Settings → *App version & updates* → **Check for updates &
refresh**. "App build" and "Server build" must show the same new label; if they differ, one file
didn't deploy.
