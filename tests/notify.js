// Notification settings (Dec 2026): kinds turned off aren't sent (still in the bell); in quiet
// hours pushes are held and sent as one round-up when they end; a reminder for something that
// starts during the quiet hours still comes through; the morning summary lists the day.
// Also which kinds and when: hours, weekdays, past midnight, the clock change (first part, no server:
// node tests/notify.js rules). With a server and the settings page: tests/notify-when.js.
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
process.env.TZ = 'Europe/Bucharest';
const constOf = n => src.match(new RegExp('^const ' + n + ' = [^\\n]+', 'm'))[0] + '\n';
const R = new Function(constOf('hmToMin') + constOf('NOTIFY_KINDS') + constOf('OLD_NOTIFY') + constOf('BOT_EVENT_KIND') + ['notifyCfg', 'saveNotifyCfg', 'pushKind', 'inQuiet', 'inKindTime', 'notifyPlan'].map(grab).join('\n') + '\nreturn {notifyCfg,saveNotifyCfg,pushKind,inQuiet,notifyPlan,NOTIFY_KINDS};')();
const withKinds = (kinds, more) => R.notifyCfg({ settings: { notify: { v: 2, kinds, ...more } } });
const at = (h, m, day, mon) => new Date(2026, (mon || 12) - 1, day || 3, h, m);          // 3 Dec 2026 is a Thursday
const plan = (c, k, t, start) => { const p = R.notifyPlan(c, k, +t, start ? +start : 0); return p.act + (p.at ? ' ' + new Date(p.at).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : ''); };
const is = (got, want, what) => check(got === want, what + ' (' + got + ')');
const cfg = R.notifyCfg({ settings: { notify: { quiet: true, quietFrom: '22:00', quietTo: '07:00' } } });
check(R.inQuiet(cfg, at(23, 0)) && R.inQuiet(cfg, at(3, 0)) && !R.inQuiet(cfg, at(7, 0)) && !R.inQuiet(cfg, at(12, 0)) && R.inQuiet(cfg, at(22, 0)), 'quiet 22:00–07:00 across midnight');
is(plan(cfg, 'bwarn', at(23, 0)), 'later Fri 07:00', 'quiet hours that start tonight end tomorrow');
check(!R.inQuiet(R.notifyCfg({ settings: {} }), at(3, 0)), 'quiet hours are off unless he turns them on');
check(R.NOTIFY_KINDS.every(k => plan(R.notifyCfg({}), k, at(3, 0)) === 'now'), 'no settings: every kind comes at any time');
check(R.pushKind({ date: 'x', alertId: 'a' }) === 'task' && R.pushKind({ date: 'x', alertId: 'a', tag: 'rem-1-x-leave' }) === 'leave' && R.pushKind({ bot: 1, alertId: 'a' }) === 'bwarn' && R.pushKind({ bot: 1, noBadge: true }) === 'bsim'
  && R.pushKind({ bot: 1, tag: 'bot-summary' }) === 'bsummary' && R.pushKind({ concert: 'x' }) === 'concert' && R.pushKind({ tag: 'plug-1' }) === 'plug' && R.pushKind({ dev: 'IB-1' }) === 'dev', 'each push gets the right kind');
// His choices from before 23 Dec 2026 carry over.
const old = { settings: { notify: { off: { bot: true, botinfo: true, plug: true }, quiet: true, quietFrom: '23:00', quietTo: '06:30', digest: true, digestAt: '07:10' } }, bot: { summary: { on: true, time: '09:15' } } };
const c1 = R.notifyCfg(old), offs = c => R.NOTIFY_KINDS.filter(k => c.kinds[k].off).join();
is(offs(c1), 'btrade,btarget,bwarn,bsummary,bsim,plug', 'old settings: a kind that was off is off in all its parts');
old.bot.summary.on = false; R.saveNotifyCfg(old, c1); const c2 = R.notifyCfg(old);
check(old.settings.notify.v === 2 && JSON.stringify(c2) === JSON.stringify(c1) && c2.qFrom === '23:00' && c2.qTo === '06:30' && c2.digest && c2.digestAt === '07:10' && c2.botAt === '09:15', 'old settings rewritten in the new shape: nothing changes');
// Hours and weekdays. Thu 3 Dec 2026.
const wk = withKinds({ plug: { win: true, from: '08:00', to: '20:00', days: [1, 2, 3, 4, 5] } });
is(plan(wk, 'plug', at(8, 0)), 'now', 'Mon–Fri 08–20, Thursday 08:00'); is(plan(wk, 'plug', at(20, 0)), 'later Fri 08:00', 'Thursday 20:00'); is(plan(wk, 'plug', at(21, 0, 4)), 'later Mon 08:00', 'Friday evening waits over the weekend'); is(plan(wk, 'dev', at(21, 0, 4)), 'now', 'another kind is not affected');
is(plan(withKinds({ plug: { win: true, from: '08:00', to: '20:00', after: 'bell' } }), 'plug', at(21, 0)), 'bell', '"Only keep it in the app"');
is(plan(withKinds({ plug: { off: true, win: true, from: '08:00', to: '20:00' } }), 'plug', at(9, 0)), 'off', 'off wins');
const night = withKinds({ shares: { win: true, from: '20:00', to: '02:00', days: [5] } });
is(plan(night, 'shares', at(1, 0, 5)), 'now', 'Friday 20–02: Saturday 01:00 still counts as Friday'); is(plan(night, 'shares', at(1, 0, 4)), 'later Fri 20:00', 'Friday 01:00 does not');
is(plan(withKinds({ plug: { win: true, from: '09:00', to: '09:00', days: [6] } }), 'plug', at(3, 0, 5)), 'now', 'same start and end = the whole day');
// Quiet hours on top.
const both = withKinds({ plug: { win: true, from: '06:00', to: '23:00' } }, { quiet: true, quietFrom: '22:00', quietTo: '07:00' });
is(plan(both, 'plug', at(22, 30)), 'later Fri 07:00', 'quiet hours apply on top of the kind’s hours'); is(plan(both, 'plug', at(6, 30)), 'later Thu 07:00', 'inside its hours but still quiet');
is(plan(withKinds({ plug: { win: true, from: '23:00', to: '05:00' } }, { quiet: true, quietFrom: '22:00', quietTo: '07:00' }), 'plug', at(12, 0)), 'bell', 'hours wholly inside the quiet hours: only in the app');
// Reminders that would be useless later.
const rem = withKinds({ task: { win: true, from: '09:00', to: '18:00' }, leave: { off: true } }, { quiet: true, quietFrom: '22:00', quietTo: '07:00' });
is(plan(rem, 'task', at(8, 0), at(8, 30)), 'now', 'reminder for something before the hours begin comes at once'); is(plan(rem, 'task', at(8, 0), at(12, 0)), 'later Thu 09:00', 'reminder for something later waits'); is(plan(rem, 'leave', at(8, 0), at(8, 30)), 'off', 'unless that kind is off'); is(plan(rem, 'match', at(23, 0), at(23, 30)), 'now', 'quiet hours: a match that starts soon still comes');
// The clock change: 29 March 2026 (03:00 becomes 04:00), 25 October 2026 (04:00 becomes 03:00).
const dst = withKinds({ plug: { win: true, from: '08:00', to: '20:00' } });
for (const [d, m, hrs] of [[28, 3, 11], [24, 10, 13]]) { const t = at(20, 0, d, m), p = R.notifyPlan(dst, 'plug', +t); check(new Date(p.at).getHours() === 8 && (p.at - t) / 3600e3 === hrs, 'clock change in ' + (m === 3 ? 'March' : 'October') + ': still 08:00 (' + hrs + ' h later)'); }
if (process.argv[2] === 'rules') { console.log(fails ? fails + ' FAILED' : 'PASS: rules'); process.exit(fails ? 1 : 0); }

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
  await post('/api/notify', { off: {}, quiet: true, quietFrom: hm(from), quietTo: hm(to) });
  check((await j('/api/notify')).body.quietNow === true, 'quiet hours: on now');
  await botEvent('ev-q-1', 'Quiet alert one'); await botEvent('ev-q-2', 'Quiet alert two'); await sleep(800);
  check(!/Quiet alert/.test(log()), 'quiet hours: nothing buzzes');
  check((await j('/api/notify')).body.held === 2, 'quiet hours: 2 held');
  const td = (await post('/api/reminders/test-delivery')).body;
  check(td && td.push && td.push.ok, 'quiet hours: a test he taps still comes through');
  await post('/api/notify', { quiet: false });
  let round = false; for (let i = 0; i < 14 && !round; i++) { await sleep(5000); round = /2 notifications that waited for you/.test(log()); }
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
