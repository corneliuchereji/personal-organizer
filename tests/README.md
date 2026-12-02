# Tests (local test copy only)

Nothing here touches the live app, Upstash or real keys.

```bash
bash tests/run-local.sh                    # start a test copy on http://localhost:8790 (fresh fake data)
node tests/fake-bot-reports.js fund        # 11 fake bots, items fund, events, a simulation
node tests/smoke.js                        # every look × phone/340/computer, every widget, bot tabs
node tests/offline.js                      # service worker + offline chart
node tests/fake-bot-reports.js repeat      # same event id again: tests/.run/pushes.log must not grow
node tests/fake-bot-reports.js legacy      # old-style report still renders
node tests/push-cleanup.js                 # dead push registrations removed, others kept
node tests/telegram-cleanup.js             # own test copy: old Telegram settings removed, chat + reminders work
```

- `KEEP=1 bash tests/run-local.sh` restarts the server but keeps the test data.
- Test keys: bot key `testbotkey123` (header `X-Bot-Key`), MCP address `/mcp/mcptest`.
- Notifications are written to `tests/.run/pushes.log` instead of being sent.
- Screenshots: `tests/shots/`. Look at them before saying something looks right.
- Icons load from a CDN the sandbox may block. For real icons in screenshots:
  `npm i --prefix tests @tabler/icons-webfont`.
- `tests/.run/`, `tests/shots/` and `tests/node_modules/` are ignored by git.
