// Which notifications and when (Dec 2026), with a real server copy and the settings page: his old choices
// carry over, each kind is recognised by who sends it, waiting ones survive a restart and go out as one
// round-up, the bot summary's time is the same in both places, an old page can't undo new choices.
// The rules on fixed dates are in tests/notify.js.   node tests/notify-when.js   (own copy on :8797, ~1 minute)
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-nw'), PORT = 8797, URL = 'http://localhost:' + PORT, LOG = path.join(RUN, 'pushes.log');
let fails = 0, srv; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const j = (u, o) => fetch(URL + u, o).then(r => r.json()), post = (u, b, h) => j(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b || {}) });
const pushes = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const hm = d => d.toLocaleTimeString('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' });
const kindOff = c => Object.keys(c.kinds).filter(k => c.kinds[k].off).join();

fs.mkdirSync(RUN, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
fs.writeFileSync(path.join(RUN, 'server.js'), fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/webpush\.sendNotification\(/g, '(global.__fakePush||webpush.sendNotification)('));
fs.writeFileSync(path.join(RUN, 'fake.js'), "global.__fakePush=async(s,p)=>{require('fs').appendFileSync(__dirname+'/pushes.log',p+'\\n');return {};};require('./server.js');");
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8')), g = ((seed.groups || [])[0] || {}).id || 'g1';
seed.pushSubs = [{ endpoint: 'https://fake.example/push/1', keys: { p256dh: 'x', auth: 'y' } }];
// As his data looks today: the old shape.
seed.settings = { ...seed.settings, botKey: 'testbotkey123', leaveBy: false, notify: { off: { botinfo: true, concert: true }, quiet: false, quietFrom: '22:30', quietTo: '06:45', digest: false, digestAt: '07:30' } };
seed.bot = { summary: { on: true, time: '09:15' } };
const soon = new Date(Date.now() + 10 * 60e3), day = d => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' });
seed.tasks = []; seed.sportEvents = [];
fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(seed)); fs.writeFileSync(LOG, '');

const start = async () => {
  srv = spawn(process.execPath, ['fake.js'], { cwd: RUN, env: { ...process.env, TZ: 'Europe/Bucharest', PORT: String(PORT), DATA_DIR: RUN, DATA_FILE: path.join(RUN, 'data.json'), UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '' }, stdio: 'ignore' });
  let up = false; for (let i = 0; i < 40 && !up; i++) { await wait(250); up = await fetch(URL + '/api/version').then(r => r.ok).catch(() => false); } return up;
};
const bot = events => post('/api/bot/report', { contract: 2, bot: { id: 'main', name: 'Main', role: 'main', symbol: 'BTC/EUR', market: 'crypto' }, status: { cash: 100, equity: 100, budget: 100, pnl: 0, mode: 'paper', position: 'cash', dataOrigin: 'live' }, items: [], events }, { 'X-Bot-Key': 'testbotkey123' });

(async () => {
  check(await start(), 'test copy started with old settings');
  let c = await j('/api/notify');
  check(kindOff(c) === 'bsummary,bsim,concert' && c.qFrom === '22:30' && c.qTo === '06:45' && c.botAt === '09:15', 'old choices carried over: ' + kindOff(c));

  // Each bot message is sorted by the report's own "kind".
  await post('/api/notify', { kinds: { btrade: { off: true } } });
  await bot([{ id: 'a1', kind: 'trade', title: 'Bought one' }, { id: 'a2', kind: 'target', title: 'Target one' }, { id: 'a3', kind: 'alert', title: 'Warning one' }, { id: 'a4', kind: 'sim', title: 'Sim one' }]); await wait(300);
  let t = pushes().map(p => p.title).join();
  check(t === 'Target one,Warning one', 'buys off, targets and warnings on, test trades still off: ' + t);
  check(JSON.stringify(await j('/api/alerts')).includes('Bought one'), 'the buy is still in the bell');
  c = await j('/api/notify'); check(kindOff(c) === 'btrade,bsummary,bsim,concert', 'changing one kind leaves the others alone');

  // A page loaded before the update sends the old names.
  await post('/api/notify', { off: { ...c.off, plug: true }, quiet: false, quietFrom: '22:30', quietTo: '06:45' });
  c = await j('/api/notify'); check(kindOff(c) === 'btrade,bsummary,bsim,concert,plug', 'a save from an old page changes only what he changed there: ' + kindOff(c));

  // Hours that begin in one or two minutes: held, survive a restart, then one round-up.
  const from = new Date(Date.now() + 61e3), win = { win: true, from: hm(from), to: hm(new Date(+from + 3600e3)), after: 'later' };
  await post('/api/notify', { kinds: { btarget: win, bwarn: { ...win, after: 'later' }, shares: { win: true, from: win.from, to: win.to, after: 'bell' } } });
  c = await j('/api/notify'); check(c.plan.btarget.act === 'later' && /at \d\d:\d\d$/.test(c.plan.btarget.when) && c.plan.shares.act === 'bell' && c.plan.btrade.act === 'off' && c.plan.dev.act === 'now', 'what would happen now: target ' + c.plan.btarget.act + ' ' + c.plan.btarget.when + ', shares only in the app, buys off, dev now');
  fs.writeFileSync(LOG, '');
  await bot([{ id: 'b1', kind: 'target', title: 'Target two' }, { id: 'b2', kind: 'alert', title: 'Warning two' }, { id: 'b3', kind: 'alert', title: 'Warning three' }]); await wait(300);
  c = await j('/api/notify'); check(!pushes().length && c.held === 3, 'outside their hours: nothing buzzes, ' + c.held + ' wait');
  // He clears one in the bell: it must not come later.
  const al = await j('/api/alerts'), w3 = al.active.find(a => a.title === 'Warning three'); await post('/api/alerts/clear', { ids: [w3 && w3.id] });
  srv.kill(); await wait(500); check(await start(), 'restarted'); c = await j('/api/notify'); check(c.held === 3, 'after a restart ' + c.held + ' still wait');
  const view = JSON.stringify(await j('/api/data')); check(!view.includes('Warning two'), 'the waiting list is not sent to the page');

  // The settings page (while the round-up is on its way).
  const b = await chromium.launch(); let errs = 0;
  const open = async (look, o) => { const x = await b.newContext({ ...o, timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' }); const p = await x.newPage(); p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL + '/'); await p.waitForTimeout(1200); await p.evaluate(l => { document.documentElement.dataset.look = l; [...document.querySelectorAll('#bnav [data-v]')].find(e => e.dataset.v === 'set') ? 0 : 0; openSettings(); }, look); await p.waitForSelector('#nfr_task'); return p; };
  const phone = devices['iPhone 13'];
  let p = await open('b', phone); const says = k => p.$eval('#nfs_' + k, e => e.textContent);
  check(await p.$$eval('.nf-row', r => r.length) === 13 && await says('btrade') === 'Off' && await says('task') === 'Any time', '13 kinds, "Off" and "Any time" in plain words');
  await p.click('#nfr_plug .nf-ck'); await p.click('#nfr_plug .nf-name'); await p.click('#nfr_plug .nf-seg button:has-text("Only between")');
  await p.click('#nfr_plug .nf-days button:has-text("Sat")'); await p.click('#nfr_plug .nf-days button:has-text("Sun")'); await p.fill('#nf_plug_to', '21:00'); await p.waitForTimeout(900);
  c = await j('/api/notify'); check(await says('plug') === 'Mon–Fri, 08:00–21:00' && !c.kinds.plug.off && c.kinds.plug.days.join() === '1,2,3,4,5' && c.kinds.plug.to === '21:00', 'chosen on the page and saved: ' + await says('plug'));
  const shot = async n => { await p.evaluate(() => document.getElementById('nfr_plug').scrollIntoView({ block: 'center' })); await p.waitForTimeout(250); await p.screenshot({ path: path.join(__dirname, 'shots', 'notify-' + n + '.png') }); };
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  await p.evaluate(() => document.getElementById('nfr_task').scrollIntoView()); await p.waitForTimeout(200); await p.screenshot({ path: path.join(__dirname, 'shots', 'notify-list.png') }); await shot('b');
  await p.click('#nfr_leave .nf-name'); check(/switched off in Travel/.test(await p.$eval('#nfd_leave', e => e.textContent)), '"Leave now" says when leave-by reminders are off elsewhere');
  await p.click('#nfr_air .nf-name'); await p.fill('#nf_air_airAt', '06:50'); await p.waitForTimeout(900); check((await j('/api/notify')).airAt === '06:50' && await says('air') === 'On bad days, at 06:50', 'air and pollen at his time: ' + await says('air'));
  await p.click('#nfr_bsummary .nf-ck'); await p.click('#nfr_bsummary .nf-name'); await p.fill('#nf_bsummary_botAt', '10:20'); await p.waitForTimeout(900);
  let sum = (await j('/api/bot')).summary; check(sum && sum.on && sum.time === '10:20', 'bot summary: same switch and time in the Trading bot widget'); await post('/api/bot/summary', { on: false }); c = await j('/api/notify'); check(c.kinds.bsummary.off && c.botAt === '10:20', '…and the other way round');
  const n0 = pushes().length; await p.click('#nfr_bsummary .btn:has-text("Send a test")'); await p.waitForTimeout(400); check(pushes().length === n0 + 1 && /^Test · /.test(pushes().pop().title), 'Send a test comes at once, also when the kind is off');
  for (const [n, look, o] of [['d-340', 'd', { viewport: { width: 340, height: 720 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }], ['a', 'a', phone], ['c-desk', 'c', { viewport: { width: 1280, height: 800 } }]]) {
    p = await open(look, o); await p.click('#nfr_plug .nf-name'); await p.waitForTimeout(200);
    const m = await p.evaluate(() => { const L = document.querySelector('#nfr_plug'), box = document.getElementById('notifyBox'); return { wide: box.scrollWidth <= box.clientWidth + 1 && [...L.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth + 1), low: [...L.querySelectorAll('button,.nf-ck')].filter(b => b.getBoundingClientRect().height < 44).length, tiny: [...L.querySelectorAll('*')].filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 12).length }; });
    check(m.wide && !m.low && !m.tiny, n + ': fits, buttons ≥ 44 px, text ≥ 12 px'); await shot(n);
  }
  check(!errs, 'no page errors'); await b.close();

  let r; for (let i = 0; i < 80 && !r; i++) { r = pushes().find(x => /waited for you/.test(x.title)); if (!r) await wait(1500); }
  check(r && /^2 notifications/.test(r.title) && /Target two/.test(r.body) && /Warning two/.test(r.body) && !/Warning three/.test(r.body), 'their hours began: one round-up, without the one he cleared — ' + (r && r.title + ': ' + r.body.replace(/\n/g, ' ')));
  check((await j('/api/notify')).held === 0 && !JSON.stringify(JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8')).notifyState || {}).includes('Warning two'), 'nothing waits any more, also in the saved data');
  srv.kill(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); srv && srv.kill(); process.exit(1); });
