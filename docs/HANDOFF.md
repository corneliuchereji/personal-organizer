# Personal Organizer — project handoff

Updated 3 Dec 2026 · build **2026-12-03-fewer-copies**

Everything needed to carry on in a fresh chat. To work on the code, attach `server.js`, `index.html`
and `sw.js` with this file, or let Claude clone the public repo (read-only).

---

## 1. What it is

A self-hosted personal organizer PWA for one person (Corneliu, Lugoj, Romania · Europe/Bucharest), with a
sign-in since 2 Dec 2026 (see §4). It started as a calendar, task list and weather app and has grown into a home for daily life plus the
control panel for the Investment Bot project.

**Live:** `https://p01--personal-organizer--4wkbjk52byjk.code.run`

---

## 2. Where it runs

| | |
|---|---|
| Host | Northflank free tier, service `personal-organizer`, project `personalassistant` |
| Repo | GitHub `corneliuchereji/personal-organizer` (public), branch `main`; each commit triggers a build |
| Storage | Upstash Redis free tier (Frankfurt), main key `organizer:data` plus separate bot keys (botx) |
| Runtime | Node 22 Alpine, `TZ=Europe/Bucharest`, port 3000 |
| Cost | $0/month |

**Env vars:** `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `APP_URL`
(+ `PRIVATE_PASSWORD_RESET=yes` only temporarily, to reset a forgotten Private password).
If the Upstash password/token is reset, these env vars must be updated in Northflank, otherwise
the app shows "no healthy upstream" (log: `WRONGPASS`).

**Upstash traffic (important).** Free tier = 10 GB of traffic a month, and Upstash **suspends** the database
when it is used up (happened 15 Nov 2026). The server keeps all data in memory and only *writes* to Upstash,
so traffic = size of the record × number of saves. Rules since build 2026-11-16-save-less:
- Your own edits, new alerts and the emergency stop save within 0.4 s (as before).
- Bot reports without new events are "lazy": kept in memory, saved at most every **15 minutes**
  (`LAZY_SAVE_MS`); the bots' extra data (items, simulations, entries, botx keys) the same, per bot.
- Everything pending is written on shutdown (SIGTERM), so a redeploy loses nothing.
- `/api/version` shows `storageToday` = commands, saves and MB sent to Upstash today. Healthy: well
  under 300 MB a day (10 GB / 31). Before the fix it was roughly 1 GB a day.
- While the database is suspended the running server still works from memory, but nothing is saved,
  and a restart (any deploy) fails to start. Don't deploy until the database is back.

**Repo layout**
```
/server.js                 Express app: all API, cron jobs, MCP connector, bot endpoints
/package.json              express, compression, node-cron, node-fetch@2, web-push, ws
/Dockerfile
/public/index.html         the entire front end (one file: markup, CSS, JS)
/public/sw.js              service worker (push, offline shell cache)
/public/vendor/lightweight-charts.standalone.production.js   TradingView Lightweight Charts 5.0.8
/public/vendor/tabler-icons-subset.css + .woff2            Tabler icons 3.19.0 (MIT), only the ones used (44 KB)
/tools/icons-subset.py                                      remakes them after adding an icon (tests/icons.js checks)
/public/manifest.json, icon-192.png, icon-512.png
/docs/                     this handoff, review findings, design simulation
/tests/                    local test copy, fake bot reports, browser checks (see tests/README.md)
/CLAUDE.md                 instructions for Claude Code
```

---

## 3. Deploying — how Corneliu does it

Since 2 Dec 2026 the project lives in Claude Code, which commits to GitHub itself: all files of a
release in one commit, on a branch first, merged to `main` only when Corneliu says so (see
`CLAUDE.md` → Deploying). The manual way below is the fallback.

1. Claude sends **every changed file in full as `.txt`** (`server.js.txt`, `index.html.txt`, `sw.js.txt`…),
   never one-line edit instructions.
2. Upload them to GitHub **one at a time, about 2 minutes apart** (two commits seconds apart once made
   Northflank skip a build). Order: `server.js` → `index.html` → new files (e.g. vendor) → `sw.js`.
   Always state the order with each delivery.
3. In the app: Settings → **Check for updates & refresh**. Both lines must match:
   ```
   App build:    2026-12-03-fewer-copies (index.html, APP_BUILD)
   Server build: 2026-12-03-fewer-copies (server.js, BUILD_VERSION)
   SW cache:     organizer-shell-v21        (sw.js, CACHE)
   ```
   If they differ, one file didn't deploy (check Northflank builds). This is the first thing to check
   whenever "the fix didn't work".

Rules for every change: bump `APP_BUILD` and `BUILD_VERSION` together (even when only one file changes);
bump the SW `CACHE` whenever `sw.js` changes. Plain, friendly English — Corneliu is not a developer.

---

## 4. Feature map

**Looks and layout (build 2026-12-01-new-look, from the design simulation)**
- Four looks, chosen per device in Settings → Look on this device (localStorage `org:look`): a Night
  (the deep glass, default), b Paper (light), c Lamp (warm dark, amber), d Ink (black and white, square
  corners). A small script in `<head>` sets `data-look` on `<html>` before the page paints and loads only
  that look's Google font. Looks only change CSS variables (`--bg`, `--txt`, `--accent`, `--hi`, `--pop`,
  `--field`, `--solid`, radii, `--font-d`). `--hi` is the colour of the faint overlays (white on dark looks,
  navy on Paper); all `rgba(255,255,255,x)` in the CSS became `rgba(var(--hi),x)`. Paper also has a
  generated block that darkens the light status colours (green/red/amber text made for dark panels).
- Phone: bottom bar Today · Calendar · big + · Widgets · Settings (`#bnav`). Today screen = weather,
  "Next up, in …" card (`#nextUp`), week strip (`#weekStrip`, tap a day, swipe = a week), day list (swipe =
  a day). Calendar screen = month (swipe = a month) + "Coming up" (next 2 weeks, `#calUp`); tapping a day
  or a row opens it on Today. The bell, assistant and filter stay at the top right.
- Computer: the bar is a menu on the left; weather + day list in the middle, month on the right.
- Widgets screen (`#wscreen`, Release 2): search (widgets and tasks; a task hit opens its day), four
  previews (widgets with a live `widgetPeek` first, then the next in your order; or the 0–6 cards he chose
  with Edit, `settings.widgetCards` = widget ids, null = automatic, saved only on Done; `wsCards`, `_wsEdit`), all widgets as tiles,
  sort + Manage, Links. The old drop-down launcher (`toggleWidgets`) still exists but the bar no longer uses it.
- Settings screen (`#sscreen`): topics in three groups; each opens the same Settings dialog showing only that
  topic (`openSettingsTopic` hides the other top-level blocks by their `.slabel`). "Everything on one page"
  opens it whole. A new Settings section needs an entry in `SET_TOPICS` with the exact `.slabel` text.
- Task cards: one card style in every look (the cream "paper" cards are retired). `.ecard.task` takes the
  look's colours through `--k-txt`/`--k-border` (resolved on `<html>`); the group colour stays on the spine.
- Screens on the phone are body classes `vw-cal`, `vw-wid`, `vw-set` (none = Today); `bnGo()` switches them.

**Core**
- Calendar (month grid, swipe) + day list; tasks with repeats (per-occurrence `doneDates`), priorities,
  groups, notes, several reminders each; "leave by" travel warnings (OSRM, optional OpenRouteService key).
- Weather (Open-Meteo) plus the nearest ANM station's hourly reading (`anmNearest`, `station` in `/api/weather`,
  memory only, fetched at most every 20 min, within 25 km and under 3 h old; `wxStationHtml`). Air quality and pollen
  (Copernicus CAMS via Open-Meteo's free air-quality API, `airFor`, `air` in `/api/weather`, memory only, 30 min cache):
  Air and Pollen tiles in the weather panel; push kind `air` at 08:00 only on days with AQI over 60 or high pollen
  (`sendAirAlert`, once a day via `notifyState.airLast`; `tests/air-pollen.js`). Sport follows (Highlightly, football-data.org, TheSportsDB, MotoGP) synced every 6 h.
- Web-push reminders from a server cron every minute; the bell lists alerts (snooze/clear).
- Offline mode with queued edits; revision merge (`_rev`) so offline/multi-device edits are merged, not lost.
- Backups: monthly in-app snapshots (restore/download) + optional PC folder auto-save.
- In-app chat box (`/api/chat`, parser `processChatCommand`) for quick commands.
- Telegram was retired earlier and its code removed on 2 Dec 2026 (build 2026-12-02-telegram-cleanup):
  stored Telegram settings are dropped at startup (`RETIRED_SETTING_KEYS`) and never accepted again.

**Widgets launcher** (built-ins + user links)
Bible reading plan · Life timer · Giving · Concerts (followed artists, Europe, Ticketmaster key) ·
Shopping list · Trading bot · Currency (BNR rates + converter) · Worship schedule (monthly team plan read into
the calendar) · Dev tracker · Games (Blocks, Sudoku, Hangman, Bubbles, Paper football; records saved server-side) · Notes (PIN / Face ID,
images) · Smart plugs (Shelly cloud: switch, timers, schedules) · Screen remote · World clocks ·
Public holidays.

**Private settings** (Settings → Private, password; scrypt hash; 30-min token)
API keys, home address, MCP link, bot key, Shelly key, etc. live in `PRIVATE_SETTING_KEYS` and are
**never** sent in `/api/data`, backups or error messages. Keys are pasted there, never in chat.

**Quick add** (3 Dec 2026): the + sheet opens with a "Quick add" box. "dentist Friday 3pm" goes to
`POST /api/quick-parse` → `parseTaskText()` (the same reader the chat box uses for "add …"; it saves
nothing) and the form below is filled in; he checks it and taps Save. Understands today/tomorrow,
weekdays (English and Romanian), 15.12, 15 December, "in 3 days", 3pm, 15:00, "at 9.30", morning/evening.
Offline the words go into Name. Test: `tests/quick-add.js`.

**What notifies you** (3 Dec 2026, which and when 23 Dec 2026; Settings → What notifies you): `settings.notify` =
`{v:2, kinds:{<kind>:{off, win, from, to, days, after}}, airAt, quiet, quietFrom, quietTo, digest, digestAt}`, saved only
through `POST /api/notify` (not `/api/data`, so an old page copy can't undo it; only the kinds sent are changed, and the
old `off:{reminder,bot,botinfo…}` from a page loaded earlier still works). 13 kinds (`NOTIFY_KINDS`): task, match, leave,
btrade, btarget, bwarn, bsummary, bsim, shares, concert, plug, air, dev. Bot messages are sorted by the report's own event
`kind` (`BOT_EVENT_KIND`; the contract is unchanged). Old settings are rewritten once (`migrateNotify`, `OLD_NOTIFY`).
Every push goes through `sendWebPush` → `notifyPlan`, which answers now / later / bell (only in the app) / off from the
kind's hours and weekdays (hours past midnight belong to the day they started) and the quiet hours on top. "Later" ones
wait in `notifyState.held` (server only; saved lazily with the next save and on shutdown, so a normal restart keeps them;
a hard crash can lose the last 15 minutes) and go out as one round-up; ones cleared or done meanwhile are dropped. A
reminder for something that starts before it could be sent comes at once. The bot summary's switch and time are
`d.bot.summary` (same as in the bot widget); air has `airAt`. Tests he taps and the morning summary pass `{always:true}`.
Only reminders, bot alerts and share alerts are in the bell. New push senders: pass `opts.kind`, add the kind to
`NOTIFY_KINDS`, `NOTIFY_SAMPLES` and the page's `NOTIFY_GROUPS`. Tests: `tests/notify.js`, `tests/notify-when.js`.

**Paper football** (24 Dec 2026): the version he drew himself: one line at a time; landing on a point that already has a line,
or on the wall, bounces (draw again); lines may cross, never run along the wall; no line left = goal for the other player.
No line is ever drawn twice, but every dot may be used again, crossing lines (he confirmed it with a path over used dots).
A line that crosses a drawn line also lets the player go again, even at an empty dot (`s.cross`, `pfCut`, `pfAgain`; from two
screenshots he sent on 24 Dec; start screen "If your line crosses another line: Go again / No extra line", pref `pfCross`, Go again
is normal; about 35 turns a game). `s.d` holds the drawn lines. Ring = go again, full dot = the turn ends there.
The start screen also has "Lines from earlier turns: Closed / Can be used again" (`s.open`, pref `pfOld`, Closed is normal).
Open makes it a race: whoever starts and goes straight wins in 21 turns, nothing can be blocked (measured); Closed is the
tactical game (about 70 turns). (The first build that day used the written rules of ro.wikipedia.org "Fotbal pe hârtie", 3 lines a move; he
didn't want that.) Field 14 × 22, first to 1, 3 or 5 goals, a clean field after each goal, whoever conceded starts.
`pfNew/pfTo/pfStep` (rules) and `pfWay/pfTurns/pfThink` (computer) use no page, up to "end of the rules", so the test runs
them alone. Unfinished game: `org:pfGame` on the device (`v:2`), kept at the start of each turn; results against the
computer: `games.paper.<level>` {won, drawn, played, best}. Test: `tests/paper-football.js`. "Copy game" (`pfText`, `pfCopy`) puts the rules
and all moves of the field on the clipboard; he pastes it here and `node tests/paper-replay.js game.txt` checks every line.

**Țomapan** (24 Dec 2026): Țări, Orașe, Munți, Ape, Plante, Animale, Nume, by https://jocuridincopilarie.ro/tomapan/: stop the
alphabet for a letter, write seven words, first with all seven says Stop; 20 points if only you have a right answer, 10 if
different, 5 if the same. Against the computer (4 levels: `TM_LEVELS` knows/secs; Expert, added the same day, always has all seven in about 45 s and
prefers the rare words; its words appear in real time) or two
players one after the other. `TM_WORDS` in the page (about 2,500 words, 21 letters): "common|rest", "=" joins two ways to say the
same thing. The first letter is exact (`tmFirst`): Ș, Ț and Î are not S, T and I (his correction, 24 Dec), never drawn because no country
starts with them; "Sobolan" is read as Șobolan and refused for S. Only the name gives the letter (`TM_KIND`, `tmBare`; his correction, 24 Dec): Lacul Roșu is R, Fluviul Galben G,
Muntele Roșu R; seas and oceans keep "Marea" / "Oceanul" (`TM_SEA`). After the first letter `tmCheck` ignores diacritics, articles, "Munții/Râul…" and a one-letter slip (not for names); a word it doesn't
know is decided by the players and kept in `gmPrefs().tmOwn` on the device. "That's all I know" lets the computer finish its
sheet, so stopping early can't win. Unfinished game: `org:tmGame`; results: `games.tomapan.<level>` {won, drawn, played, best round}.
Test: `tests/tomapan.js`.

**Plane battle** (25 Dec 2026, build 2026-12-25-plane-battle): "Avioane" by https://ro.wikipedia.org/wiki/Avioane_(joc). 10 × 10
squares (A–J down, 1–10 across), three planes each: head 1, wings 5, body 1, tail 3 (`AV_SHAPE`), any of four directions; they may
touch but not overlap. One shot each in turn: air, hit, or down (only the head). Start screen choice "When a plane is down": show the
whole plane (normal) or only say it (`g.show`). If the starter finds all three and the other has two, the other gets one last shot
(draw possible). Computer (`avThink`): gets only `avKnow` (answers so far), never `g.planes`; hard goes through all 66,816 ways to
place three planes (about 12 shots a game), medium and easy guess from 2 or 1 of them and are careless at times (`AV_SLIP`; about 16
and 22 shots). Two players: hand-over screen, and no planes on screen during the battle. Unfinished game in `org:avGame` on the
device; results in `games.planes` per level (`/api/games/records`, `result` won/drawn/lost, `best` = fewest shots of a win).
Needs the `ti-plane` icon (icon font rebuilt, cache v27). `node tests/planes.js`.

**Typing with Screen remote** (23 Dec 2026): a visible box above the phone's keyboard (`rmKb*`). Live: after every change
the box is compared with what was sent (`_pad.kbSent`) and only the difference goes (Backspaces, then text), so letters,
swipe, suggestions, dictation and paste all work the same way. Whole text: goes on Send, and leaves the box only when the
server answers. Nothing typed is stored or logged. The laptop helper is unchanged. Test: `tests/touchpad-keyboard.js`.
While the touchpad is used, the server must have answered in the last 2 s, or it is asked (`rmWatch`); no answer in 2.5 s =
new connection (`rmDead`). A phone's ping also makes the server ask the laptop (`rmLaptopCheck`, 8 s). `tests/touchpad-frozen.js`.

**Diagnostic pages** (`/api/…debug…`): only for a signed-in device, and every answer goes through
`maskSecrets` (a middleware), which replaces any saved key/secret/password with "…" + its last 4.
TheSportsDB puts its key in the web address, so this matters. Test: `tests/secrets.js`.

**Error messages** (2 Dec 2026): the server's `friendlyError(e)` and the page's `friendlyErr(e)` turn
technical errors (ENOTFOUND, HTTP 500, TypeError, bad JSON) into plain words; the original goes to the
server log as "Error shown as plain text". Web addresses are never shown (they can hold a key). Plain
messages the app writes itself ("Wrong PIN.") pass through. Use them for any new error shown on screen;
never send `e.stack` in a response. A final Express error handler catches anything a route missed.
The bad-JSON body handler stays technical on purpose (bots read it). Test: `tests/friendly-errors.js`.

**Sign-in** (2 Dec 2026, "SIGN-IN" block in server.js; screen at the top of index.html)
- With a Private password set, every `/api/*` call needs a signed-in device; otherwise 401 with header
  `X-Login: 1`, which brings up the sign-in screen (a `fetch` wrapper in the first `<script>`).
- Sign in with Face ID / fingerprint / Windows Hello (passkey; the Notes Face ID works too) or the Private
  password. A year-long HttpOnly cookie `org_sess`; only its SHA-256 hash is stored in `d.auth.sessions`
  (`KEEP_SERVER_SIDE`, never in `/api/data` or backups). Renewed with use, saved at most once a day per
  device (lazy save). 5 wrong passwords → locked 1, 5, 15, 60 min; Face ID still works while locked.
- Open without signing in: page files, `/api/version`, `/api/auth/*`, and keyed callers: bot report,
  `GET /api/bot/control`, `GET /api/bot/entries` (X-Bot-Key), `/api/remote/poll|done` (remote key),
  `/mcp/<secret>`. The bot contract is unchanged.
- Settings → Sign-in & devices: devices list, sign out one / all others, add or remove Face ID.
- No Private password, or `PRIVATE_PASSWORD_RESET=yes`: no sign-in (the app is open, as before).

---

## 5. Trading bot (Investment Bot project)

The bot runs on Northflank (paper money) and reports to the Organizer. Changes to the bot side come as
**meta-prompts** from the separate "btc-bot / Investment Bot" project; all Organizer code changes are
made in this project.

- **Reports:** `POST /api/bot/report` with header `X-Bot-Key` (key in Settings → Private). Contract 2:
  `bot{id,name,role,symbol,timeframe,market}`, `status`, `trades`, `equity`, optional `items`, `itemsFund`,
  `simulations`, `entries` (reports), `events`. Several bots: main + practice bots (crypto, stocks, ETFs).
  Bulky parts (sims, items, entries, itemsFund) are stored per bot in separate Redis keys (botx).
  `d.bot` and `d.games`, `d.dev`, `d.notes`, `d.alerts` are in `KEEP_SERVER_SIDE`: an `/api/data` save can't touch them.
- **Events:** kinds `trade` / `alert` / `target` (push + bell) and `sim` (info push only, no badge, no bell).
  De-duplicated by `id`. An event with `item` opens that item's page; `entry` opens Entries.
- **Widget menu:** Overview · Bots · Entries · Items · Simulations (last tab remembered, `org:btTab`).
  - Overview: main bot hero, "needs attention" buttons, items fund card, fund bar and chart.
  - Bots: Crypto · Stocks · ETFs segmented control, a tab per bot, equity chart (still SVG).
  - Entries: manual trade plans ("buy €100 of BTC now, sell at +10% or −10%"), created in the app or via MCP,
    executed by the bot. The Entries tab shows a **red number only when an entry has an error**
    (running entries show no number — changed 13 Nov at Corneliu's request).
  - Items: items fund (split strategy 5 € + 5 €: part A = 2× ladder with rebuy, part B = sell at ≥ €1),
    filters, full-screen item page with log-scale price chart, markers, cycles, DexScreener link.
  - Simulations: DCA/what-if results.
- **Charts:** TradingView Lightweight Charts™ 5.0.8, vendored offline (Apache-2.0, © TradingView); loaded
  lazily, attribution logo on, licence line in Settings → About; charts removed on close.
- **Emergency stop (IB-29):** card at the top of the widget. `d.bot.control = {pause, sellAll, reason, updatedAt,
  by, since}`; bot reads `GET /api/bot/control`; "Bot confirmed" once a bot reports `status.paused` matching.
  Warns if a bot runs in two places (Northflank and PC). Verified live 11 Nov with all 11 bots.
- **Daily summary** push (`/api/bot/summary`).
- **My shares (Dec 2026):** REAL shares he bought in Revolut, typed in by hand, tracked only (Revolut has no
  API for its stock account; nothing is bought or sold, no bot sees it). Tab "My shares" in this widget + a card
  on Overview; opens even with no bot connected. `d.shares.holdings[{ id, symbol, name, exchange, currency, type,
  lots[], sold[], alerts[], lastAlertDay }]`, in `KEEP_SERVER_SIDE`, not in `/api/data`, included in `/api/backup`.
  Routes `GET /api/shares`, `/api/shares/search`, `/api/shares/chart`, `POST /api/shares/<holding|lot|sell|alert|
  alert-on|delete-…|test>`. Prices: Yahoo Finance chart/search (free, no key), memory only (`_shQuotes`: 5 min while
  open, hourly when closed). € via `bnrRates`. Average price = price paid only; gain/loss after fees.
  Alerts (`sharesCheck`, cron every minute): kinds mine / level / day / start / value, once or every time with a
  re-arm margin, at most one a day per share, only while the market is open; push kind `shares` + bell (type bot,
  tab shares). Saves only on his edits and when an alert fires or re-arms (lazy). Test: `node tests/real-shares.js`.
- **Tables, not boxes (Dec 2026, his choice):** in this widget My shares (list and one share), Items (fund numbers,
  the items list, one item's buys/cycles/sales, older items) and Entries are tables made by `txTbl` (CSS `.tx`), each
  with a Total row; the boxes they replaced are gone. Four columns so they fit a 340 px phone; the extra facts (shares,
  price, date, state) are a small second line. Rows open the share/item/entry. Test: `node tests/bot-tables.js`.

---

## 6. Dev tracker

Widget + server store (`d.dev`) for the Investment Bot plan: phases, tasks (IB-xx) with dependencies,
test status and notes. Rules enforced by the server: a task can't be in progress/done while a dependency
isn't done; done requires `testStatus: passing`. Claude in the Investment Bot project updates it via MCP.

---

## 7. MCP connector

Settings → Private → *Connect to Claude* shows `https://<app>/mcp/<secret>`; the secret in the URL is the
only protection (rotate with "Generate a new address").

Tools: `list_day`, `upcoming`, `add_task`, `complete_task`, `delete_task`, `add_sport_event`,
`delete_sport_event`, `bible_status`, `bible_mark_session`, `concerts_upcoming`, `follow_artist`,
`shopping_list`, `add_to_shopping_list`, `exchange_rate`, `smart_plug`, `entries_list`, `entry_add`,
`entry_cancel`, `bot_status` (includes emergency stop + items fund line), `shares_status` (My shares, read-only), `bot_pause` (only when Corneliu asks),
`dev_roadmap`, `dev_tasks_list`, `dev_task_get`, `dev_task_add`, `dev_task_update`.

---

## 8. Conventions worth keeping

- Single-file front end; styles layered (base → "DEEP GLASS" → per-feature blocks).
- Palette: night navy `#0F1732`, glass surfaces, periwinkle accent `#8CA8FF`, mist text `#E8ECF8`/`#9AA6C8`;
  trading bot accent orange `#F7931A`. Sentence case. Tabler icons (no emoji in UI chrome — they render badly). Only the icons in use are shipped: after adding a new `ti-…` icon run `python3 tools/icons-subset.py` (instructions at its top); `node tests/icons.js` fails until you do.
- Server-owned settings must survive `/api/data` saves (VAPID keys, push subs, caches, private keys).
- Service worker: shell files cached one by one; offline fallback to the app page **only for page loads**
  (never serve HTML to a script request).
- Security: no secrets in `/api/data`, backups or errors; never try to get around antivirus — the
  Screen remote v2 PC helper was blocked by Windows Defender and withdrawn; use signed tools
  (Phone Link, Chrome Remote Desktop) instead.

---

## 9. Bugs fixed — don't reintroduce

| Bug | Cause |
|---|---|
| Push silently stopped | Client save wiped the VAPID keys |
| All reminders at once after sleep | Frozen timers + long push TTL |
| Editing a task wiped completed months | Save rebuilt the task, dropping `doneDates` |
| "No healthy upstream" | Upstash password reset, env vars not updated (`WRONGPASS`) |
| Server build stayed old | Two commits 18 s apart — Northflank skipped one build; upload one file at a time |
| Offline charts broke ("Unexpected token '<'") | SW served index.html for a missing script |
| SW cache empty | `addAll` failed as a whole when one file 404'd |
| "Paused since" showed last change time | Added `control.since` |
| Entries "1" looked like an unread badge | It counted running entries; now only errors, in red |
| Widgets panel off-screen from the bottom bar | The launcher is anchored to the button that opened it; from the bar it sits at the top |
| "Push failed: 400" forever (fixed 2 Dec) | An old iPhone registration made with an earlier VAPID key; Apple answers 400 `VapidPkHashMismatch`. Now removed like 404/410 (`pushSubIsDead`); other 400s are kept and logged with their reason |
| Upstash suspended for 10 GB traffic (15 Nov) | Every bot report (11 bots × every 5 min) re-saved the whole record; now bot saves wait up to 15 min |
| Anyone with the address could read and change everything | No login; sign-in added 2 Dec 2026. New `/api` routes are behind it automatically; anything a bot or script calls without a browser must be added to `AUTH_OPEN` and check its own key |
| A new sign-in could vanish at once | A bot report read the data, waited for Upstash, then saved its older copy over it. `writeData` now always keeps the current `auth`; only sign-in code passes `{auth:true}` |
| Today blank while a followed match was live | The match clock came as a number (67); `escHtml` only took text and crashed the whole Today list. `escHtml` now accepts any value (`tests/live-clock.js`) |
| Airplane mode: Safari "Returned response is null" | "Check for updates" empties every cache and reloads `/?v=…`, so `/` was no longer kept and the service worker answered a page load with nothing. Now every page load is also kept as `/`, the button refills the shell (`REFILL_SHELL`), and with nothing kept a plain "You're offline" page is shown (`tests/offline.js`) |
| Offline: "?" boxes for team logos; the offline pill covered the temperature | Logos come from other sites. A page-wide image `error` listener now hides any picture that can't load (not note pictures); on phones the pill sits just above the bottom bar |

---

## 10. Open items

- Upstash was suspended 15 Nov–1 Dec 2026 (bandwidth); the save-less fix (2026-11-16-save-less) is live since 1 Dec. Check `/api/version` → `storageToday.mb` stays well under 300 a day.
- Redesign done 1 Dec (Release 1: looks, Today/Calendar, bottom bar; Release 2: Widgets screen, Settings list, new cards). Quick add and notification settings were added 3 Dec 2026. (The login was added 2 Dec 2026.)

- **IB-29** (emergency stop): close on **17 Nov 2026** if a week passes without problems.
- Bot equity charts on the Bots tab are still SVG; could move to Lightweight Charts later.
- OpenRouteService key for real walking/cycling routes; cycling stage data has no free source yet.

---

## 11. Working style that worked well

- Test every change in a real browser (Playwright, phone width 375 px, screenshots) with fake bot reports
  before shipping; check for page errors and horizontal overflow.
- Patch scripts: assert each replacement is unique; keep backups of the previous files.
- Deliver `.txt` copies (downloads of `.js` were blocked on the PC), with the upload order.
- After a meta-prompt is implemented: mark the IB task done with a note on how it was tested.

### Weather on event cards (build 2026-12-03-event-weather)
Task and event cards (not match cards, his choice) show the forecast at their start hour (`evWx`/`evWxChip`, from `S.wx.hourly`), with a
rain chance when it is 30 % or more. The chip uses look tokens only (it was dark ink on dark cards after
the redesign). It follows newer forecasts: `loadWeather` runs every 30 min and on return to the app, then
redraws the cards. `loadWeather` now saves the place only when it changed (it used to save every 30 min).
Test: `node tests/event-weather.js`.

### No match scores (build 2026-12-03-weather-tasks-only)
Removed at Corneliu's request: fixtures sync only every 6 hours (`_fixtureSyncCron`), so a stored score was
usually a mid-match snapshot that did not match the real result. Cards, the competition list, the match
details and the briefing messages show no score. The providers' `score` field is still stored (harmless);
don't show it again without a live refresh. Key events (goals, red cards) in the match details stay: they
are fetched fresh when the details open.

### Fewer data copies (build 2026-12-03-fewer-copies)
`readData()` returns a full deep copy (callers change it and pass it to `writeData`). Frequent read-only
paths now use `peekData()`, the live object without a copy: the bot key check, `GET /api/bot/control`
(every bot, every 5 minutes), `/api/bot/control/state`, `/api/data` (`publicView` copies what it
changes), `/api/alerts` and `/api/bot`. `botPublic` builds the bot list once instead of three times.
Rules for `peekData()`: never change what it returns, never pass it to `writeData`, don't hold it across
an `await`. Anything that changes data keeps using `readData()`. Checked: the answers of these endpoints
are byte-for-byte the same as before, and calling them leaves the stored data unchanged.
