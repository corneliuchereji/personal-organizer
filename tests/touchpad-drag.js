// Dragging with the Screen remote touchpad (Dec 2026): hold Left with one finger and move another on the
// touch area = drag (it used to count as a two-finger scroll). Real multi-touch through Chrome's own input.
// Runs its own copy on :8795 with a fake laptop.   node tests/touchpad-drag.js
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-drag'), PORT = 8795, URL = 'http://localhost:' + PORT + '/';
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const KEY = 'k'.repeat(40), TOK = crypto.randomBytes(32).toString('hex');

fs.mkdirSync(RUN, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(RUN, 'server.js'));
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
seed.settings = Object.assign({}, seed.settings, { remoteKey: KEY, remotePhones: [{ id: 'p1', hash: crypto.createHash('sha256').update(TOK).digest('hex'), label: 'iPhone', at: new Date().toISOString() }] });
fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(seed));

let srv;
(async () => {
  srv = spawn(process.execPath, ['server.js'], { cwd: RUN, env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(RUN, 'data.json'), UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '' }, stdio: 'ignore' });
  let up = false; for (let i = 0; i < 40 && !up; i++) { await wait(250); up = await fetch(URL + 'api/version').then(r => r.ok).catch(() => false); }
  check(up, 'test copy started');
  let got = [];
  const lap = new WebSocket('ws://localhost:' + PORT + '/ws/remote/laptop', { headers: { 'x-remote-key': KEY, 'x-remote-host': 'TEST-PC' } });
  lap.on('message', b => got.push(String(b)));
  await new Promise(r => lap.on('open', r));
  // Kinds of message in order, repeats joined: "d l,m,u l". dx = total sideways movement.
  const kinds = () => got.map(m => /^[ms] /.test(m) ? m[0] : m).filter((m, i, a) => m !== a[i - 1]).join(',');
  const dx = () => got.filter(m => m[0] === 'm').reduce((s, m) => s + +m.split(' ')[1], 0);

  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['iPhone 13'], timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
  await c.addInitScript(t => localStorage.setItem('org:rmPhoneTok', t), TOK);
  const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(1500);
  await p.evaluate(() => { _rm = { host: 'TEST-PC' }; rmPadOpen(); }); await p.waitForTimeout(800);
  const cdp = await c.newCDPSession(p);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  // Chrome lifts every finger on touchEnd; to lift one, send a move that lists only the fingers that stay.
  const lift = stay => touch('touchMove', stay);
  const mid = async s => { const r = await p.locator(s).boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  const L = { ...(await mid('#padL')), id: 1 }, A = { ...(await mid('#padArea')), id: 2 }, SC = { ...(await mid('#padScroll')), id: 2 };
  const slide = async (hold, from, sx, sy, n = 10) => { for (let i = 1; i <= n; i++) { await touch('touchMove', [...hold, { ...from, x: from.x + sx * i, y: from.y + sy * i }]); await wait(20); } };
  const done = async () => { await wait(300); };

  got = []; await touch('touchStart', [L]); await wait(100); await touch('touchStart', [L, A]); await slide([L], A, 6, 0);
  await lift([L]); await wait(100);
  check(kinds() === 'd l,m' && dx() > 40, 'hold Left + move another finger: drags, no scroll (' + kinds() + ', ' + dx() + ')');
  await touch('touchStart', [L, A]); await slide([L], A, 6, 0); await lift([L]); await wait(100);
  check(kinds() === 'd l,m', 'lift and reposition the moving finger: still held');
  await touch('touchStart', [L, A]); await wait(60); await lift([L]); await wait(100);
  await touch('touchStart', [L, A]); await wait(650); await lift([L]); await wait(100);
  check(kinds() === 'd l,m', 'a tap or a still finger while Left is held does not drop it (' + kinds() + ')');
  await touch('touchEnd', []); await done();
  check(kinds() === 'd l,m,u l', 'letting go of Left drops it, once (' + kinds() + ')');

  got = []; await touch('touchStart', [L]); await touch('touchStart', [L, A]); await slide([L], A, 6, 0, 4); await lift([A]); await wait(100);
  await touch('touchEnd', []); await done();
  check(/^d l,m,u l$/.test(kinds()), 'Left let go first, then the finger: no extra click (' + kinds() + ')');

  got = []; await touch('touchStart', [L]); await touch('touchStart', [L, SC]); await slide([L], SC, 0, 6); await lift([L]); await touch('touchEnd', []); await done();
  check(kinds() === 'd l,s,u l', 'hold Left + scroll strip: scrolls while holding (' + kinds() + ')');

  // Everything that worked before.
  got = []; await touch('touchStart', [A]); await wait(60); await touch('touchEnd', []); await done();
  check(kinds() === 'c l', 'tap = click (' + kinds() + ')');
  got = []; await touch('touchStart', [A, { ...A, id: 3, x: A.x + 60 }]); await wait(60); await touch('touchEnd', []); await done();
  check(kinds() === 'c r', 'two-finger tap = right-click (' + kinds() + ')');
  got = []; const B = { ...A, id: 3, x: A.x + 60 }; await touch('touchStart', [A, B]);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [{ ...A, y: A.y + 6 * i }, { ...B, y: B.y + 6 * i }]); await wait(20); }
  await touch('touchEnd', []); await done();
  check(kinds() === 's', 'two fingers = scroll (' + kinds() + ')');
  got = []; await touch('touchStart', [A]); await wait(600); await slide([], A, 6, 0); await touch('touchEnd', []); await done();
  check(kinds() === 'd l,m,u l', 'press and hold = drag (' + kinds() + ')');
  got = []; await touch('touchStart', [A]); await slide([], A, 6, 0); await touch('touchEnd', []); await done();
  check(kinds() === 'm', 'one finger = move only (' + kinds() + ')');

  await p.evaluate(() => { document.getElementById('padHint').style.opacity = ''; }); await p.waitForTimeout(400);
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  for (const k of ['b', 'd']) { await p.evaluate(v => document.documentElement.dataset.look = v, k); await p.waitForTimeout(200); await p.screenshot({ path: path.join(__dirname, 'shots', 'touchpad-' + k + '.png') }); }
  check(errs === 0, 'no page errors');
  await b.close(); lap.close(); srv.kill();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); srv && srv.kill(); process.exit(1); });
