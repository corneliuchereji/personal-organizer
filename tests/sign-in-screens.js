// Browser check of the sign-in screen: every look on phone and computer, a wrong and a right
// password, the "Use Face ID next time?" offer, Settings → Sign-in & devices, signing out, and
// signing in again with Face ID. Face ID is Chromium's virtual authenticator (a real WebAuthn
// passkey in the browser, verified by the real server code). Screenshots: tests/shots/signin-*.png
// Starts its own test copy (with a password set), so run it on its own:
//   node tests/sign-in-screens.js
const { execSync } = require('child_process'), path = require('path'), fs = require('fs');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/';
const OUT = path.join(__dirname, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const TAB = path.join(__dirname, 'node_modules/@tabler/icons-webfont/dist/');
const PW = 'correct horse';
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };

async function ctx(b, look, opts) {
  const c = await b.newContext({ ...opts, serviceWorkers: 'block', timezoneId: 'Europe/Bucharest' });
  await c.route(/cdn\.jsdelivr\.net\/npm\/@tabler/, r => { const f = TAB + r.request().url().split('/dist/')[1].split('?')[0];
    return fs.existsSync(f) ? r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.css') ? 'text/css' : 'font/woff2', headers: { 'Access-Control-Allow-Origin': '*' } }) : r.abort(); });
  await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  await c.addInitScript(l => { try { if (!localStorage.getItem('org:look')) localStorage.setItem('org:look', l); } catch (e) {} }, look);
  return c;
}

(async () => {
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore' });
  await fetch(URL + 'api/private/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW }) });
  const b = await chromium.launch(); let errors = 0;
  const phone = { ...devices['iPhone 13'], viewport: { width: 375, height: 812 } }, pc = { viewport: { width: 1280, height: 800 } };

  // 1. The screen in every look, phone and computer.
  for (const L of ['a', 'b', 'c', 'd']) for (const [size, opts] of [['phone', phone], ['pc', pc]]) {
    const c = await ctx(b, L, opts), p = await c.newPage();
    p.on('pageerror', e => { errors++; console.log('PAGE ERROR', L, size, e.message.slice(0, 160)); });
    await p.goto(URL); await p.waitForSelector('#loginOv', { timeout: 8000 }).catch(() => {});
    await p.waitForTimeout(600);
    check(await p.isVisible('#loginOv #loginPw'), `look ${L} ${size}: sign-in screen shown`);
    check(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `look ${L} ${size}: fits the screen`);
    await p.screenshot({ path: path.join(OUT, `signin-${L}-${size}.png`) });
    await c.close();
  }

  // 2. Phone: wrong password, right password, Face ID offer (virtual authenticator).
  const c = await ctx(b, 'a', phone), p = await c.newPage();
  p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message.slice(0, 160)); });
  const cdp = await c.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
  await p.goto(URL); await p.waitForSelector('#loginPw');
  check(!(await p.evaluate(() => localStorage.getItem('org:cache'))), 'signed out: no copy of the calendar kept on the device');
  await p.fill('#loginPw', 'wrong one'); await p.click('#loginGo'); await p.waitForTimeout(700);
  const msg = await p.textContent('#loginMsg');
  check(/Wrong password/.test(msg) && /4 tries left/.test(msg), 'wrong password: says so, 4 tries left');
  await p.screenshot({ path: path.join(OUT, 'signin-wrong.png') });
  await p.fill('#loginPw', PW); await p.click('#loginGo');
  await p.waitForSelector('#loginReg', { timeout: 5000 }).catch(() => {});
  check(await p.isVisible('#loginReg'), 'right password: offers Face ID for next time');
  await p.screenshot({ path: path.join(OUT, 'signin-offer.png') });
  await p.click('#loginReg');
  await p.waitForLoadState('load'); await p.waitForTimeout(2500);
  check(!(await p.isVisible('#loginOv')) && await p.evaluate(() => !!localStorage.getItem('org:signinBio')), 'Face ID set up, app open');
  check(await p.evaluate(() => (S.tasks || []).length > 0), 'calendar loaded after signing in');
  await p.screenshot({ path: path.join(OUT, 'signin-after.png') });

  // 3. Settings → Sign-in & devices.
  await p.evaluate(() => openSettingsTopic('Sign-in & devices')); await p.waitForTimeout(1200);
  const box = await p.textContent('#authBox');
  check(/This device/.test(box) && /Signed-in devices/.test(box) && /Sign out/.test(box), 'Settings lists this device');
  await p.screenshot({ path: path.join(OUT, 'signin-settings.png') });

  // 4. Sign out here; sign in again with Face ID.
  p.on('dialog', d => d.accept());
  await p.evaluate(() => authSignOutHere()).catch(() => {});
  await p.waitForSelector('#loginBio', { state: 'visible', timeout: 8000 }).catch(() => {});
  check(await p.isVisible('#loginBio'), 'signed out: Face ID button offered');
  await p.screenshot({ path: path.join(OUT, 'signin-faceid.png') });
  await p.waitForTimeout(500);
  await p.click('#loginBio');
  await p.waitForLoadState('load'); await p.waitForTimeout(2500);
  check(!(await p.isVisible('#loginOv')) && await p.evaluate(() => (S.tasks || []).length > 0), 'signed in with Face ID, calendar open');
  await c.close();

  // 5. Paper and Ink settings page (light, and square black-and-white).
  for (const L of ['b', 'd']) {
    const c2 = await ctx(b, L, phone), p2 = await c2.newPage();
    await p2.goto(URL); await p2.waitForSelector('#loginPw');
    await p2.fill('#loginPw', PW); await p2.click('#loginGo'); await p2.waitForLoadState('load'); await p2.waitForTimeout(2500);
    await p2.evaluate(() => openSettingsTopic('Sign-in & devices')); await p2.waitForTimeout(1200);
    await p2.screenshot({ path: path.join(OUT, `signin-settings-${L}.png`) });
    await c2.close();
  }
  await b.close();
  check(errors === 0, 'no page errors');
  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: sign-in screens');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
