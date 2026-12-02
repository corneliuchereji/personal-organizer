// Notification settings (Dec 2026): kinds turned off aren't sent (still in the bell); in quiet
// hours pushes are held and sent as one round-up when they end; a reminder for something that
// starts during the quiet hours still comes through; the morning summary lists the day.
// Starts its own test copy, so run it on its own:   node tests/notify.js   (about 2 minutes)
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
const RUN = path.join(__dirname, '.run'), PORT = process.env.PORT || 8790, BASE = 'http://localhost:' + PORT;
const LOG = path.join(RUN, 'pushes.log');
const j = (u, o) => fetch(BASE + u, o).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const post = (u, b, h) => j(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(b || {}) });
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = () => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
// Times as the server sees them (Romanian time), whatever this machine's clock zone is.
const hm = d => d.toLocaleTimeString('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' });
const botEvent = (id, title) => post('/api/bot/report', { contract: 2, bot: { id: 'main', name: 'Main', role: 'main', symbol: 'BTC/EUR', market: 'crypto' },
  status: { cash: 100, equity: 100, budget: 100, pnl: 0, mode: 'paper', position: 'cash', dataOrigin: 'live' }, items: [],
  events: [{ id, kind: 'alert', title }] }, { 'X-Bot-Key': 'testbotkey123' });

// 1. The rules themselves, on fixed times (copied out of server.js).
const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const grab = name => { const i = src.indexOf('function ' + name + '('); let d = 0, k = src.indexOf('{', i); for (; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && !--d) break; } return src.slice(i, k + 1); };
const R = new Function(src.match(/const hmToMin = [^\n]+/)[0] + grab('notifyCfg') + grab('pushKind') + grab('inQuiet') + grab('quietEndsMs') + 'return {notifyCfg,pushKind,inQuiet,quietEndsMs};')();
const cfg = R.notifyCfg({ settings: { notify: { quiet: true, quietFrom: '22:00', quietTo: '07:00' } } });
const at = (h, m) => new Date(2026, 11, 3, h, m);
check(R.inQuiet(cfg, at(23, 0)) && R.inQuiet(cfg, at(3, 0)) && !R.inQuiet(cfg, at(7, 0)) && !R.inQuiet(cfg, at(12, 0)) && R.inQuiet(cfg, at(22, 0)), 'quiet 22:00–07:00 across midnight');
check(new Date(R.quietEndsMs(cfg, at(23, 0))).getHours() === 7 && new Date(R.quietEndsMs(cfg, at(23, 0))).getDate() === 4, 'quiet hours that start tonight end tomorrow 07:00');
check(!R.inQuiet(R.notifyCfg({ settings: {} }), at(3, 0)), 'quiet hours are off unless he turns them on');
check(R.pushKind({ date: 'x', alertId: 'a' }) === 'reminder' && R.pushKind({ bot: 1, alertId: 'a' }) === 'bot' && R.pushKind({ bot: 1, noBadge: true }) === 'botinfo'
  && R.pushKind({ concert: 'x' }) === 'concert' && R.pushKind({ tag: 'plug-1' }) === 'plug' && R.pushKind({ dev: 'IB-1' }) === 'dev', 'each push gets the right kind');

(async () => {
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore' });
  const def = (await j('/api/notify')).body;
  check(def && !def.quiet && !def.digest && Object.keys(def.off).length === 0, 'default: everything on, no quiet hours, no morning summary');

  // 2. A kind turned off: not sent, but still in the bell.
  await post('/api/notify', { off: { bot: true } });
  fs.writeFileSync(LOG, '');
  check((await botEvent('ev-off-1', 'Bot alert while off')).status === 200, 'bot report accepted');
  await sleep(800);
  check(!/Bot alert while off/.test(log()), 'bot alerts turned off: no push');
  const bell = (await j('/api/alerts')).body;
  check(JSON.stringify(bell || {}).includes('Bot alert while off'), 'bot alerts turned off: still in the bell');

  // 3. Quiet hours now: held, then one round-up when they end.
  const now = new Date(), from = new Date(now - 3600e3), to = new Date(+now + 3600e3);
  await post('/api/notify', { quiet: true, quietFrom: hm(from), quietTo: hm(to) });
  check((await j('/api/notify')).body.quietNow === true, 'quiet hours: on now');
  await botEvent('ev-q-1', 'Quiet alert one'); await botEvent('ev-q-2', 'Quiet alert two'); await sleep(800);
  check(!/Quiet alert/.test(log()), 'quiet hours: nothing buzzes');
  check((await j('/api/notify')).body.held === 2, 'quiet hours: 2 held');
  const td = (await post('/api/reminders/test-delivery')).body;
  check(td && td.push && td.push.ok, 'quiet hours: a test he taps still comes through');
  await post('/api/notify', { quiet: false });
  let round = false; for (let i = 0; i < 14 && !round; i++) { await sleep(5000); round = /2 notifications while it was quiet/.test(log()); }
  check(round && /Quiet alert two/.test(log()), 'quiet hours over: one round-up push listing them');
  check((await j('/api/notify')).body.held === 0, 'round-up sent: nothing held');

  // 4. Morning summary.
  const dg = (await post('/api/notify/digest-test')).body;
  check(dg && dg.sent === 1 && /^Good morning/.test(dg.title) && dg.body.length > 5, 'morning summary: ' + (dg && dg.title) + ' / ' + (dg && dg.body.replace(/\n/g, ' | ')));
  await post('/api/notify', { digest: true, digestAt: hm(new Date(Date.now() + 60e3)) });
  fs.writeFileSync(LOG, '');
  let got = false; for (let i = 0; i < 26 && !got; i++) { await sleep(5000); got = /Good morning/.test(log()); }
  check(got, 'morning summary sent at the chosen time');
  await sleep(61e3);
  check((log().match(/Good morning/g) || []).length === 1, 'morning summary only once a day');

  // 5. A save from an old page copy doesn't undo these settings; bad values are refused.
  const d0 = (await j('/api/data')).body;
  await post('/api/data', { _rev: d0._rev, tasks: d0.tasks, groups: d0.groups, settings: { wxLocName: 'Lugoj, RO' } });
  check((await j('/api/notify')).body.digest === true, 'a normal app save keeps the notification settings');
  const before = (await j('/api/notify')).body;
  const bad = (await post('/api/notify', { quiet: true, quietFrom: '99:99', quietTo: 'x', off: { nonsense: true, concert: true } })).body;
  check(bad.qFrom === before.qFrom && bad.qTo === before.qTo && bad.off.concert && !bad.off.nonsense, 'bad times and unknown kinds are ignored');

  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: notification settings');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
