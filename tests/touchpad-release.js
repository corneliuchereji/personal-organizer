// Touchpad lets go (Dec 2026): after he closed the Screen remote touchpad and played Bubbles, his laptop
// got a click. A left button held on the laptop must always be let go: when the phone's connection drops
// (the server sends "u l"), when the touchpad closes, when the app goes to the background, and when
// another full screen (Games) opens. Nothing may reach the laptop once the touchpad is closed.
// Runs its own copy on :8794 with a fake laptop.   node tests/touchpad-release.js
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-pad'), PORT = 8794, URL = 'http://localhost:' + PORT + '/';
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const KEY = 'k'.repeat(40), TOK = crypto.randomBytes(32).toString('hex');

fs.mkdirSync(RUN, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(RUN, 'server.js'));
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
seed.settings = Object.assign({}, seed.settings, { remoteKey: KEY, remotePhones: [{ id: 'p1', hash: crypto.createHash('sha256').update(TOK).digest('hex'), label: 'iPhone', at: new Date().toISOString() }] });
fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(seed));

(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: RUN, env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(RUN, 'data.json'), UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let up = false; for (let i = 0; i < 40 && !up; i++) { await wait(250); up = await fetch(URL + 'api/version').then(r => r.ok).catch(() => false); }
  check(up, 'test copy started');
  // The fake laptop: records everything the server forwards.
  const got = [];
  const lap = new WebSocket('ws://localhost:' + PORT + '/ws/remote/laptop', { headers: { 'x-remote-key': KEY, 'x-remote-host': 'TEST-PC' } });
  lap.on('message', b => got.push(String(b)));
  await new Promise(r => lap.on('open', r));
  const phone = async () => { const w = new WebSocket('ws://localhost:' + PORT + '/ws/remote/phone'); await new Promise(r => w.on('open', r)); w.send('auth ' + TOK); await wait(200); return w; };

  // 1. Server: a phone that holds the button and vanishes → the laptop is told to let go.
  let w = await phone(); w.send('d l'); await wait(150); w.terminate(); await wait(400);
  check(got.join(',') === 'd l,u l', 'phone dropped while holding: laptop gets "u l" (' + got.join(',') + ')');
  got.length = 0; w = await phone(); w.send('c l'); await wait(150); w.close(); await wait(400);
  check(got.join(',') === 'c l', 'phone that only clicked: nothing extra (' + got.join(',') + ')');

  // 2. Page: hold Left, close with X → "u l"; then Games and taps send nothing.
  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['iPhone 13'], timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
  await c.addInitScript(t => localStorage.setItem('org:rmPhoneTok', t), TOK);
  const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(1500);
  const openPad = async () => { await p.evaluate(() => { _rm = { host: 'TEST-PC' }; rmPadOpen(); }); await p.waitForTimeout(800); };
  await openPad();
  check(await p.evaluate(() => /connected/.test(document.getElementById('padSt').innerText)), 'touchpad connects to the fake laptop');
  got.length = 0;
  await p.evaluate(() => { const L = document.getElementById('padL'); L.dispatchEvent(new TouchEvent('touchstart', { cancelable: true, bubbles: true, touches: [], changedTouches: [] })); });
  await p.waitForTimeout(200);
  await p.click('.pad-x'); await p.waitForTimeout(400);
  check(got.join(',') === 'd l,u l', 'Left held, then X: laptop lets go (' + got.join(',') + ')');
  got.length = 0;
  await p.evaluate(() => { rmPadSend('c l'); window.dispatchEvent(new MouseEvent('mouseup')); });
  await p.evaluate(() => openGames && openGames()); await p.waitForTimeout(600);
  await p.mouse.click(180, 400); await p.touchscreen.tap(180, 420); await p.waitForTimeout(400);
  check(!got.length, 'after X, taps and Games send nothing to the laptop (' + got.join(',') + ')');
  await p.evaluate(() => typeof gmClose === 'function' && gmClose());

  // 3. A held iPhone touch cut short (touchcancel) lets go.
  await openPad(); got.length = 0;
  await p.evaluate(() => { const L = document.getElementById('padL'); L.dispatchEvent(new TouchEvent('touchstart', { cancelable: true, bubbles: true })); L.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })); });
  await p.waitForTimeout(300);
  check(got.join(',') === 'd l,u l', 'Left cut short by iPhone: laptop lets go (' + got.join(',') + ')');

  // 4. Opening Games while the touchpad is open closes it, and lets go of a held button.
  got.length = 0;
  await p.evaluate(() => { document.getElementById('padL').dispatchEvent(new TouchEvent('touchstart', { cancelable: true, bubbles: true })); }); await p.waitForTimeout(200);
  await p.evaluate(() => openGames()); await p.waitForTimeout(500);
  const st = await p.evaluate(() => ({ pad: !!document.getElementById('rmPad'), alive: !!_pad, games: !!document.getElementById('gmWrap') }));
  check(!st.pad && !st.alive && st.games && got.join(',') === 'd l,u l', 'Games opened over the touchpad: touchpad closed, button let go (' + got.join(',') + ')');
  check(errs === 0, 'no page errors');
  await b.close(); lap.close(); srv.kill();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
