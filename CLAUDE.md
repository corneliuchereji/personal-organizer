# Personal Organizer — instructions for Claude Code

A personal organizer PWA for one person: Corneliu, in Lugoj, Romania (Europe/Bucharest). Calendar and
tasks, weather, sport, many widgets, web-push reminders, a Claude connector (MCP), and the control panel
for his paper-money trading bots.

**Read `docs/HANDOFF.md` before your first change.** It has the full feature map, the trading-bot
contract, the bugs that must not come back (§9) and the open items (§10). `docs/STAGE0-findings.md`
is the review of Nov 2026 (status noted per item). `docs/design-simulation.html` is the agreed design.

## Talking to Corneliu
- He is not a developer. Plain, friendly English; short sentences; explain any technical word once.
  He sometimes writes in Romanian: answer in English unless he asks otherwise.
- Before a change that is costly to redo or can go two ways, ask one short question. Small fixes: just do them.
- When you finish: say what changed, how you tested it, what he should try on his phone, and the build
  label to look for. No step-by-step recap of your work.

## Where it runs
- Live: `https://p01--personal-organizer--4wkbjk52byjk.code.run`
- Northflank free tier (service `personal-organizer`): **every push to `main` builds and deploys.**
- Upstash Redis free tier (10 GB traffic a month; it was suspended 15 Nov–1 Dec 2026 for going over).
- Cost must stay **$0**. Warn him before anything that could pass a free-tier limit.

## Files
| File | What |
|---|---|
| `server.js` | Express server: every API, cron jobs, MCP connector, bot endpoints |
| `public/index.html` | the whole front end in one file (markup, CSS, JS) |
| `public/sw.js` | service worker: push, offline shell cache |
| `public/vendor/lightweight-charts.standalone.production.js` | TradingView Lightweight Charts 5.0.8 (Apache-2.0) |
| `public/vendor/tabler-icons-subset.*` | Tabler icons 3.19.0 (MIT), only the ~220 the app uses; made by `tools/icons-subset.py` |
| `data.json` | empty seed data (no secrets) |
| `docs/` | handoff, review findings, design simulation |
| `tests/` | local test copy, fake bot reports, browser checks |

There is **no build step**: files deploy exactly as committed. Keep the single-file front end unless a
split brings a clear, measured win.

## Rules for every change
1. **Build labels:** set `const APP_BUILD='YYYY-MM-DD-short-name'` (index.html) and
   `const BUILD_VERSION = '…'` (server.js) to the same new value in every release, even if only one
   file changed. Settings → App version shows both; a mismatch means a file didn't deploy.
2. If `sw.js` or the list of shell files changes, bump `const CACHE = 'organizer-shell-vNN'`.
   Shell files are cached one by one; the offline fallback serves the page **only for page loads,
   never for a script request**.
3. **Secrets never leave the server.** Keys live in `PRIVATE_SETTING_KEYS` and are stripped from
   `/api/data`, backups, logs and error messages. Never ask him to paste a key in chat: keys go in
   Settings → Private. Never read, print or change Northflank or Upstash environment variables.
4. **Server-owned data** must survive a browser save: `KEEP_SERVER_SIDE` (bot, games, dev, notes,
   alerts…), VAPID keys, push subscriptions, caches; the `_rev` merge. Existing Redis data must load
   without loss; write a migration for any shape change and test it on realistic data.
5. **Upstash traffic:** the server keeps everything in memory and writes the whole record on save.
   Bot reports without new events are saved at most every 15 minutes (`writeData(d,{lazy:true})`,
   `LAZY_SAVE_MS`); your own edits save at once. Don't add frequent full saves. `/api/version` →
   `storageToday` shows today's commands and MB (healthy: well under 300 MB a day).
6. **The bot contract must not change** (`POST /api/bot/report`, `GET /api/bot/control`, the entries
   API). The Investment Bot project ("btc-bot") depends on it. Its changes arrive as meta-prompts that
   he pastes here; implement them, test with `tests/fake-bot-reports.js`, then mark the Dev tracker
   task done with a test note (MCP tool `dev_task_update`, only if he asks or the meta-prompt says so).
7. **Looks:** four looks (`data-look` a Night, b Paper, c Lamp, d Ink) only change CSS variables.
   Use the tokens (`--bg --txt --txt2 --txt3 --accent --accent-ink --border --hi --pop --field --solid
   --r --rl --font-d`), never new hard-coded colours. Overlays are `rgba(var(--hi),x)`. Check new UI in
   Paper (light) and Ink (square, black and white).
8. Tabler icons (a **new** icon: run `python3 tools/icons-subset.py`; `node tests/icons.js` checks), no emoji in UI chrome, sentence case, tap targets ≥ 44 px, text ≥ 12 px,
   `prefers-reduced-motion` respected, hovers only under `@media (hover:hover) and (pointer:fine)`.
9. Don't remove features. If something should go, propose it and let him decide.

## Testing (before every push)
```bash
bash tests/run-local.sh                 # private test copy on :8790 with fake data and a fake push sender
node tests/fake-bot-reports.js fund     # fake bots, items fund, events
node tests/smoke.js                     # all looks × phone/340/computer, every widget, bot tabs
node tests/offline.js                   # only when sw.js or shell files change
node tests/icons.js                     # every icon used is in the small icon font
node tests/friendly-errors.js           # errors on screen are plain words
node tests/quick-add.js                 # quick add in the + sheet
node tests/notify.js                    # kinds off, quiet hours, morning summary (own copy, ~2 min)
node tests/notify-when.js               # which notifications and when, settings page (own copy, ~1 min)
node tests/touchpad-keyboard.js         # typing with Screen remote (own copy)
node tests/touchpad-frozen.js           # the pointer never stands still while it says "connected" (own copy)
node tests/paper-football.js            # Paper football: rules, whole games, screen (add "rules" for no server)
node tests/tomapan.js                   # Țomapan: words, points, whole games, screen (add "rules" for no server)
node tests/planes.js                    # Plane battle (Avioane): rules, whole games, screen (add "rules" for no server)
node tests/secrets.js                   # debug pages never show a key; strong connector secret
node --check server.js && node --check public/sw.js
```
Also syntax-check the page's scripts (extract the `<script>` blocks of index.html into a .js file and
`node --check` it). Look at the screenshots in `tests/shots/` yourself before saying something looks
right. Say plainly what you could not test (real push on his iPhone, real swipes, live data).

## Deploying
- Work on a branch. When the change is tested, show him what changed (screenshots) and ask before
  merging. **Only push to `main` when he says so** — a push to `main` deploys to his live app.
- Put all files of a release in **one commit** (two commits seconds apart once made Northflank skip
  a build). Commit message: plain English, what changed and why.
- After the push, tell him: wait 2–3 minutes, then Settings → *App version & updates* → **Check for
  updates & refresh**; both build lines must show the new label.
- If the app shows "no healthy upstream": check Northflank builds/logs first (an Upstash password
  change needs the env vars updated in Northflank).

## Other things he uses
- The **Organizer connector** (MCP tools `list_day`, `upcoming`, `add_task`, `bot_status`,
  `dev_task_get/update/add`, …) is available in Claude sessions; use it to check live state read-only.
  Never call `bot_pause` unless he asks.
- Scheduled tasks (weekly and monthly Organizer reports, daily bot check) run from his account and
  use the connector; they don't depend on this repo.
- Antivirus: never try to get around Windows Defender. The PC helper for Screen remote was withdrawn
  for that reason; use signed tools (Phone Link, Chrome Remote Desktop).

## Open items (ask before starting)
- Housekeeping done 2 Dec 2026 (build 2026-12-02-housekeeping): docs and tests in the repo, real
  `.gitignore` and `.dockerignore`, README rewritten for Northflank + Upstash.
- Sign-in added 2 Dec 2026 (build 2026-12-02-sign-in): see HANDOFF §4. Anything a bot or script calls
  without a browser must be in `AUTH_OPEN` and check its own key.
- Icon font made small 2 Dec 2026 (build 2026-12-02-small-icons): 905 KB → 44 KB, served by the app.
- Friendly error messages 2 Dec 2026 (build 2026-12-02-friendly-errors): show errors through
  `friendlyError` (server) / `friendlyErr` (page), see HANDOFF.
- Offline opening fixed 2 Dec 2026 (build 2026-12-02-offline-open): the service worker must never answer
  a page load with nothing (HANDOFF §9).
- Quick add and notification settings 3 Dec 2026 (build 2026-12-03-quick-add-quiet-hours): quick add
  reuses the chat reader (`parseTaskText`); every push goes through `sendWebPush`, which applies
  kinds turned off and quiet hours (HANDOFF). The review's open items are all done.
- Tidy-ups 3 Dec 2026 (build 2026-12-03-tidy-ups): debug answers pass through `maskSecrets`; MCP secret
  from `crypto.randomBytes`. The "Import AC Milan Europa League fixtures" button and its route were
  removed at his request (fixtures already imported stay).
- Weather on cards and no match scores 3 Dec 2026 (build 2026-12-03-weather-tasks-only): forecast temperature back on task and event
  cards (not match cards), readable in every look, follows newer forecasts (`tests/event-weather.js`).
  Scores removed from match cards, lists, details and briefings at his request (HANDOFF).
- Fewer data copies 3 Dec 2026 (build 2026-12-03-fewer-copies): frequent read-only paths use `peekData()`
  (no copy; never change it or save it). Everything that changes data keeps `readData()` (HANDOFF).
- Repeat days 3 Dec 2026 (build 2026-12-03-repeat-days): a daily task can run only on chosen weekdays
  (`task.days`, getDay numbers, 0 = Sunday; missing = every day) and any repeat can stop on a day
  (`task.until`). `matchesDate` in page and server must agree (`tests/repeat-days.js`).
- Tidy task notes 7 Dec 2026 (build 2026-12-07-tidy-notes): on cards a note stays at 2 lines (unclamps on
  hover only with a mouse); a long note gets a Details button (`showTaskNotes`, `notesViewHtml`) that groups
  "Day dd.mm – item (hh:mm)" lines by day, time first (`tests/task-notes.js`).
- Bubbles and centred icons 12 Dec 2026 (build 2026-12-12-bubbles): a bubble shooter in Games (`bb*`
  functions; records per level in `games.bubbles` via `/api/games/records`; `tests/bubbles.js`). The
  icon font's left bearings are now set from each glyph (`tools/icons-subset.py`): every icon had been
  drawn left of centre (`tests/icon-centre.js`). The games list scrolls on short screens.
- Mouse rows 13 Dec 2026 (build 2026-12-13-mouse-rows): on a computer every sideways row (forecast hours
  and days, tabs, chips…) can be dragged with the mouse and slid with the wheel (`hScrollerOf`, mouse
  pointers only; the click ending a drag is ignored). Touch is unchanged (`tests/mouse-rows.js`).
- Flat bubbles 14 Dec 2026 (build 2026-12-14-flat-bubbles): Bubbles start screen has "Bubble style: Glossy /
  Flat" (`bbPickStyle`, remembered per device in `gmPrefs().bbStyle`); flat draws plain colour circles.
- Editable widget cards 15 Dec 2026 (build 2026-12-15-edit-widget-cards): Edit on the Widgets screen chooses
  0–6 big cards (remove, move, add, mouse drag; `wsCards`, `_wsEdit`), saved on Done in
  `settings.widgetCards` (null = automatic, as before); Reset to automatic. Notes card: lock icon, not emoji
  (`tests/widget-cards.js`).
- Lugoj station 16 Dec 2026 (build 2026-12-16-lugoj-station): the weather panel (Today) shows what the nearest
  ANM station measured last hour (`anmNearest` in server.js, open data, credit "ANM"; kept in memory only, never
  in Upstash; at most one download per 20 min; none if over 25 km or 3 h old). Test with fake ANM and
  Open-Meteo answers: `node tests/station-weather.js` (own copy on :8791, fixture `tests/fixtures/anm-stations.json`).
- Air and pollen 16 Dec 2026 (build 2026-12-16-air-pollen-night): Air and Pollen tiles in the weather panel (Copernicus CAMS
  through Open-Meteo's air-quality API, free, no key, memory only, 30 min cache; `airFor`). Push kind `air` at 08:00
  only on bad days (AQI over 60 or pollen high), can be turned off in Settings (`sendAirAlert`). Test with fake answers:
  `node tests/air-pollen.js` (own copy on :8792). At night the weather words say "Clear" / "Partly cloudy", never
  "Sunny" (`wmoLabel` with `is_day`).
- My shares 20 Dec 2026 (build 2026-12-20-my-shares): real shares bought in Revolut, typed in, tracked only, in the
  bot widget (tab "My shares" + Overview card). Yahoo Finance prices in memory only, `d.shares` server-owned, alerts he
  sets (5 kinds) on the server cron, push kind `shares`; MCP `shares_status` read-only (HANDOFF §5,
  `node tests/real-shares.js`, own copy on :8793).
- Search box and share total 20 Dec 2026 (build 2026-12-20-search-and-total): the Widgets search box keeps only what he
  types (`_wsQ`); a browser's autofill (it put the saved sign-in name "organizer" there on Windows) is undone
  (`tests/widget-search.js`). The My shares purchase/sale form has "Total you paid" beside "Price per share":
  either one works out the other (`msLink`); the server still stores the price per share.
- Tables in the bot widget 21 Dec 2026 (build 2026-12-21-bot-tables): My shares, Items and Entries show tables with a
  Total row instead of boxes and cards, at his request (`txTbl`, HANDOFF §5; `tests/bot-tables.js`, `tests/real-shares.js`).
- Touchpad lets go 21 Dec 2026 (build 2026-12-21-touchpad-release): after closing the Screen remote touchpad his laptop
  got a click. A held left button is now always let go: the server sends "u l" when a phone that held it disconnects;
  the page sends it on close, on iPhone touchcancel, when the app goes to the background, and when Games/Notes/other
  full screens open (they close the touchpad first). Nothing is sent unless the touchpad is on screen
  (`tests/touchpad-release.js`, own copy on :8794 with a fake laptop).
- Touchpad drag 22 Dec 2026 (build 2026-12-22-touchpad-drag): holding Left with one finger and moving another on the
  touch area drags (it scrolled before: the area counted every finger on the screen; use `targetTouches`). Taps while
  Left is held don't drop it; pending movement is sent before a button changes (`tests/touchpad-drag.js`, own copy on :8795).
- Notifications: which and when, and typing with Screen remote 23 Dec 2026 (build 2026-12-23-notify-when-keyboard): 13 kinds,
  each with its own hours, weekdays and "later together / only in the app" (`notifyPlan`, HANDOFF). Screen remote has a visible
  text box, Live or Whole text (`rmKb*`, HANDOFF). He confirmed on 24 Dec that typing now works on his iPhone; the earlier cause was not confirmed
  (could not be reproduced in Chrome; suspects: the hidden box sat in a part that can't be selected, dictation was dropped).
- Paper football 24 Dec 2026 (build 2026-12-24-paper-bounce): "Fotbal pe hârtie" in Games (`pf*`, HANDOFF §4), one line at a
  time with bounces, as he drew it (not the 3-line rules of the Wikipedia text). Computer (3 levels) or two players.
- Țomapan 24 Dec 2026 (build 2026-12-24-tomapan): the word game from jocuridincopilarie.ro in Games (`tm*`, HANDOFF §4).
  Word lists are in the page (`TM_WORDS`); an unknown word is decided by the players and remembered on the device.
- Paper football dots 24 Dec 2026 (build 2026-12-24-paper-dots): no line twice, but every used dot is available, also across
  lines (his rule, the normal choice); "Can be used again" for old lines stays as a choice on the start screen (HANDOFF §4).
- Țomapan Expert 24 Dec 2026 (build 2026-12-24-tomapan-expert): fourth level, all seven words in about 45 s, unusual words first.
- Paper football crossing 24 Dec 2026 (build 2026-12-24-paper-crossing): a line that crosses another line lets you go again, even
  at an empty dot (his two screenshots); can be turned off on the start screen (HANDOFF §4).
- Țomapan letters 24 Dec 2026 (build 2026-12-24-tomapan-letters): Ș, Ț and Î are not S, T and I, for him and the computer (his
  correction); marks inside a word stay optional (`tmFirst`, HANDOFF §4).
- Țomapan names 24 Dec 2026 (build 2026-12-24-tomapan-names): "Lacul", "Fluviul", "Râul", "Muntele"… don't give the letter, the name
  does (his correction); Marea and Oceanul still do (`tmBare`, HANDOFF §4).
- Paper football Copy game 24 Dec 2026 (build 2026-12-24-paper-copy): a button copies the moves and rules as text; when he pastes one,
  save it to a file and run `node tests/paper-replay.js game.txt`. On 24 Dec he found the computer's chains over crossed lines to
  empty dots wrong on the iPhone (all 68 lines followed the crossing rule); asked again on 25 Dec, he said
  "how it is working now is perfect": keep the crossing rule and the computer's play as they are.
- Plane battle 25 Dec 2026 (build 2026-12-25-plane-battle): the school game "Avioane" in Games (`av*`, HANDOFF §4): three planes each
  on 10 × 10 squares, only the head brings one down. Computer (3 levels; it never sees his planes) or two players on one device.
- Touchpad frozen 26 Dec 2026 (build 2026-12-26-touchpad-frozen): he reported a frozen cursor when typing with Screen remote on the
  iPhone 16. Found and fixed: a phone link that died silently still said "connected" and nothing moved (`rmWatch`, `rmDead`); a lost
  screen frame or a bad number stopped the pointer; a dead laptop link is noticed in 8 s (`rmLaptopCheck`). Whether that was his
  case is not confirmed. If it still freezes while it says "connected", look at Windows (a program run as administrator is in front).
