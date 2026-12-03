# Organizer review — Stage 0 findings (13 Nov 2026, build 2026-11-13-entries-badge)

Measured on a local copy with fake data. Several items are fixed since (see "Status" at the end).

## Numbers
- index.html 748 KB (JS 583 KB, CSS 153 KB); 210 KB gzipped. server.js 375 KB. No compression middleware.
- Icon font from jsdelivr: 238 KB CSS (render-blocking) + 865 KB woff2 for ~191 icons used.
- Local load (4x CPU slowdown): first paint 0.18 s, loaded 0.47 s; 5 requests at start.
- JS by feature: core 208 KB, trading bot 90, notes 45, blocks 24, worship 22, remote 21, hangman 17, plugs 13, sudoku 12, dev 11.
- Style (before the redesign): 178 hex colours, 45 font sizes, 34 radii, 554 inline style attributes.
- Home at 375 px: most tap targets under 44 px; many texts under 12 px.
- Server: 3 every-minute jobs (reminders, plug schedules, bot summary), fixtures every 6 h, concerts 2x/day, snapshot monthly. 126 routes, 25 MCP tools.

## Findings (ranked)
1. Bot reports rewrote the full record to Upstash → bandwidth overrun. FIXED 1 Dec (build 2026-11-16-save-less).
2. No login (FIXED 2 Dec 2026: sign-in with Face ID or password; the debug routes and MCP secret items below were fixed 3 Dec 2026): anyone with the address could read the calendar, giving and bot data, change tasks, pause bots, switch plugs. Keys, home address, notes and restore are protected. 6 debug routes open. MCP secret uses Math.random. FIXED 3 Dec 2026 (build 2026-12-03-tidy-ups): debug routes need sign-in and never show a key; new MCP secrets are 32 hex characters from crypto.randomBytes.
3. Icon font 1.1 MB from a CDN; no compression on the page. PARTLY FIXED 2 Dec 2026: responses are compressed (page 789 → 220 KB, /api/bot 278 → 19 KB); FIXED 2 Dec 2026: the icons are served by the app, only the ~220 used (905 KB → 44 KB).
4. Tap targets and text too small on the phone. PARTLY (new screens use 44 px targets).
5. Two visual languages, 3 dialog patterns, emoji in UI. PARTLY FIXED (looks + one card style, Dec 2026).
6. No bottom navigation on the phone. FIXED (Dec 2026).
7. Push: only 404/410 subscriptions are removed; a 400 is retried forever (likely the open "Push failed: 400"). No categories/quiet hours. 400s FIXED 2 Dec; categories, quiet hours and a morning summary FIXED 3 Dec 2026 (build 2026-12-03-quick-add-quiet-hours).
8. Error states show technical text (Currency shows URLs + ENOTFOUND). FIXED 2 Dec 2026 (build 2026-12-02-friendly-errors): plain words on server and page, no URLs or stacks.
9. Small layout bugs at 375 px: Settings → Bible plan row, journey/assistant placeholders, simulations table. OPEN.
10. Leftovers: Telegram code + /api/chat parser named processTgCommand, Railway comments, README about Telegram/Railway, seed-acm-el route, many deep copies of the data (readData; frequent read-only paths now use peekData, 3 Dec 2026). PARTLY FIXED (Telegram code, Railway notes and README done 2 Dec 2026; readData copies still open; seed-acm-el route and button removed 3 Dec 2026 at his request).
- /api/bot (all items + simulations) is downloaded on every app open and every 5 min for a badge. OPEN.
- MCP gaps: no update/move task, delete/complete by name only, no day summary tool. OPEN.
