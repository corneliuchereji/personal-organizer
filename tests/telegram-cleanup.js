// Telegram clean-up (Dec 2026): old Telegram settings are removed from stored data and can't
// come back; the Telegram routes are gone; the chat box and real reminders still work.
// Starts its own test copy with old-style data (Telegram settings, a fake bot key, a reminder
// due now), so run it on its own:   node tests/telegram-cleanup.js
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
const RUN = path.join(__dirname, '.run'), PORT = process.env.PORT || 8790, BASE = 'http://localhost:' + PORT;
const j = (u, o) => fetch(BASE + u, o).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const post = (u, b) => j(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
const TG = ['tgToken', 'tgChatId', 'tgMorningHour', 'tgMorningMin', 'tgWeeklyDay'];
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 1. Old-style data: Telegram settings as they were stored before the clean-up.
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore' });
  const d = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'));
  Object.assign(d.settings, { tgToken: '123456:FAKE-TEST-TOKEN', tgChatId: '987654', tgMorningHour: '07', tgMorningMin: '30', tgWeeklyDay: '1' });
  const now = new Date(Date.now() + 12 * 60000);          // starts in 12 min; reminder 15 min before = due 3 min ago
  const ds = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' }), tm = now.toLocaleTimeString('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' });
  d.tasks.push({ id: 'tgrem', name: 'Reminder check', date: ds, time: tm, group: d.groups[0].id, reminders: [15] });
  fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(d));
  fs.writeFileSync(path.join(RUN, 'pushes.log'), '');
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore', env: { ...process.env, KEEP: '1' } });

  // 2. Removed at startup, from memory and from the saved file.
  const pub = (await j('/api/data')).body;
  check(TG.every(k => !(k in pub.settings)), 'no Telegram settings in /api/data');
  await sleep(1500);
  const disk = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'));
  check(TG.every(k => !(k in disk.settings)), 'Telegram settings removed from the saved data (the fake bot key too)');
  check(disk.settings.wxLocName === 'Lugoj, RO' && disk.tasks.length === d.tasks.length, 'other settings and tasks untouched');

  // 3. An old cached page or a backup can't bring them back.
  await post('/api/data', { _rev: pub._rev, tasks: pub.tasks, groups: pub.groups, settings: { tgMorningHour: '08', tgToken: 'x', wxLocName: 'Lugoj, RO' } });
  await post('/api/settings', { tgChatId: '1', tgWeeklyDay: '2' });
  const after = (await j('/api/data')).body.settings;
  check(TG.every(k => !(k in after)), 'a save with Telegram settings does not store them');

  // 4. Telegram routes are gone; the status page no longer mentions it.
  check((await post('/api/telegram/send', { token: 'x', chatId: '1', text: 'hi' })).status === 404, '/api/telegram/send is gone');
  check((await post('/api/telegram/register-webhook', { token: 'x' })).status === 404, '/api/telegram/register-webhook is gone');
  const st = (await j('/api/status')).body;
  check(st && st.ok && !('hasTgToken' in st) && !('webhookInfo' in st), '/api/status works without Telegram fields');
  const td = (await post('/api/reminders/test-delivery')).body;
  check(td && td.push && td.push.ok && !('telegram' in td), 'test reminder: push only, delivered');

  // 5. The chat box still works (it used the Telegram command reader).
  const help = (await post('/api/chat', { text: 'help' })).body;
  check(help && typeof help.reply === 'string' && help.reply.length > 20, 'chat box answers "help"');
  const add = (await post('/api/chat', { text: 'add Dentist tomorrow at 15:00' })).body;
  check(add && /Task added/.test(add.reply), 'chat box adds a task');
  const wk = (await post('/api/chat', { text: 'week' })).body;
  check(wk && /Weekly summary/.test(wk.reply), 'chat box "week" summary');

  // 6. A real reminder goes out from the every-minute job.
  let sent = false;
  for (let i = 0; i < 16 && !sent; i++) { await sleep(5000); sent = /Reminder check/.test(fs.readFileSync(path.join(RUN, 'pushes.log'), 'utf8')); }
  check(sent, 'reminder job sent the due reminder by push');
  const log = fs.readFileSync(path.join(RUN, 'server.log'), 'utf8');
  check(/Removed retired Telegram settings/.test(log) && !/telegram:/i.test(log.split('Removed retired')[1] || ''), 'server log: clean-up ran, no Telegram in reminder lines');

  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: Telegram removed, everything else works');
  process.exit(fails ? 1 : 0);
})();
