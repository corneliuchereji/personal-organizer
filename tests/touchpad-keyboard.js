// Typing with the Screen remote (Dec 2026): a text box above the phone's keyboard, "Live" (each letter
// goes at once) or "Send" (the whole text). A fake laptop does what the real one would with every
// Backspace and letter, so what it ends up with must be exactly what was typed. Letters, suggested words,
// swipe and dictation (a word put in at once, then changed), paste, emoji, Romanian letters, a lost
// connection, laptop offline.   node tests/touchpad-keyboard.js   (own copy on :8796)
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-kb'), PORT = 8796, URL = 'http://localhost:' + PORT + '/';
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
  let lap; const laptop = async () => { lap = new WebSocket('ws://localhost:' + PORT + '/ws/remote/laptop', { headers: { 'x-remote-key': KEY, 'x-remote-host': 'TEST-PC' } });
    lap.on('message', b => got.push(String(b))); await new Promise(r => lap.on('open', r)); };
  await laptop();
  // What the laptop's text would be.
  const screen = () => { let t = []; for (const m of got) { if (m.startsWith('t ')) t.push(...m.slice(2)); else if (m === 'k back') t.pop(); else if (m === 'k enter') t.push('\n'); } return t.join(''); };
  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['iPhone 13'], timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
  await c.addInitScript(t => localStorage.setItem('org:rmPhoneTok', t), TOK);
  const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(1500);
  await p.evaluate(() => { _rm = { host: 'TEST-PC' }; rmPadOpen(); }); await p.waitForTimeout(800);
  const cdp = await c.newCDPSession(p), K = '#padKb', kb = '.pad-ic[aria-label=Keyboard]';
  const val = () => p.$eval(K, e => e.value), say = () => p.$eval('#padSay', e => e.textContent), done = () => p.waitForTimeout(350);
  // The phone's keyboard putting text in the box (swipe, a suggested word, dictation): value changes, then "input".
  const put = (v, type) => p.evaluate(([v, type]) => { const k = document.getElementById('padKb'); k.value = v; k.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type })); }, [v, type]);
  const j = JSON.stringify;

  await p.tap(kb); await done();
  check(await p.evaluate(() => document.activeElement.id === 'padKb' && !document.getElementById('padBar').hidden && getComputedStyle(document.getElementById('padKb')).userSelect === 'text'), 'keyboard button: a visible box, ready to type');

  // Live
  got = []; await p.keyboard.type('Bună ziua, Țară! ăâîșț'); await done();
  check(screen() === 'Bună ziua, Țară! ăâîșț' && await val() === screen(), 'Live: letters and Romanian letters (' + screen() + ')');
  await p.keyboard.press('Backspace'); await p.keyboard.press('Backspace'); await done();
  check(screen() === 'Bună ziua, Țară! ăâî', 'Live: Backspace');
  await p.evaluate(() => rmKey('back')); await done();
  check(screen() === 'Bună ziua, Țară! ăâ' && await val() === screen(), 'Live: the ⌫ key on the touchpad keeps box and laptop the same');
  await p.keyboard.press('Enter'); await done();
  check(screen().endsWith('ăâ\n') && await val() === '', 'Live: Enter, and the box is empty again');
  got = []; await p.keyboard.press('Backspace'); await done();
  check(j(got) === '["k back"]', 'Live: Backspace in an empty box still deletes on the laptop');

  got = []; await put('hello', 'insertText'); await put('hello wrold', 'insertText'); await put('hello world', 'insertReplacementText'); await done();
  check(screen() === 'hello world', 'Live: swiped word, then a suggested correction (' + screen() + ')');
  await put('hello world this is a test', 'insertFromDictation'); await put('Hello world, this is a test.', 'insertDictationResult'); await done();
  check(screen() === 'Hello world, this is a test.', 'Live: dictation that changes its mind (' + screen() + ')');
  await put('Hello big world, this is a test.', 'insertText'); await done();
  check(screen() === 'Hello big world, this is a test.', 'Live: a change in the middle');
  got = []; await p.evaluate(() => rmKey('esc')); await done(); check(await val() === '' && j(got) === '["k esc"]', 'Live: a key that moves on empties the box, nothing is deleted on the laptop');
  got = []; await cdp.send('Input.imeSetComposition', { text: 'sal', selectionStart: 3, selectionEnd: 3 }); await cdp.send('Input.imeSetComposition', { text: 'salut', selectionStart: 5, selectionEnd: 5 }); await cdp.send('Input.insertText', { text: 'salut' }); await done();
  check(screen() === 'salut', 'Live: a word composed by the keyboard arrives once (' + screen() + ')');
  await p.evaluate(() => rmPadSend('c l')); await done(); check(await val() === '', 'Live: a click empties the box');

  const long = ('Text lung cu emoji 👨‍👩‍👧‍👦 și 🇷🇴 și 😀 aici. ').repeat(20);
  got = []; await put(long, 'insertFromPaste'); await done();
  const cut = got.some(m => { const t = m.slice(2); return /[\uD800-\uDBFF]$/.test(t) || /^[\uDC00-\uDFFF\u200D]/.test(t) || /\u200D$/.test(t); });
  check(screen() === long.normalize('NFC') && got.length > 4 && got.every(m => m.length <= 200) && !cut, 'Live: a long paste goes in ' + got.length + ' pieces, no emoji cut');
  await p.evaluate(() => rmKey('enter')); await done();

  // Laptop offline while typing
  got = []; await p.keyboard.type('abc'); await done(); lap.close(); await done(); await p.keyboard.type('def'); await done();
  check(await val() === 'abcdef' && /Not sent/.test(await say()) && screen() === 'abc', 'Live, laptop offline: says "' + await say() + '", text stays');
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true }); await p.screenshot({ path: path.join(__dirname, 'shots', 'keyboard-offline.png') });
  await laptop(); await p.waitForTimeout(500);
  check(screen() === 'abc' && await p.isVisible('#padSend') && await p.isEnabled('#padSend'), 'laptop back: nothing goes by itself, Send is offered');
  await p.tap('#padSend'); await done(); check(screen() === 'abcdef', 'tap Send: only the missing letters go (' + screen() + ')');
  await p.evaluate(() => rmKey('enter')); await done();
  // The phone's own connection drops while typing
  got = []; await p.keyboard.type('unu'); await done(); await p.evaluate(() => _pad.ws.close()); await p.keyboard.type(' doi'); await p.waitForTimeout(100);
  check(await val() === 'unu doi' && screen() === 'unu', 'Live, connection lost: the rest waits in the box');
  await p.waitForTimeout(2000); await p.keyboard.type(' trei'); await done(); check(screen() === 'unu doi trei', 'connected again: goes on without a gap (' + screen() + ')');
  // Connection dead without the phone noticing: no answer from the server
  await p.evaluate(() => { const s = _pad.ws.send.bind(_pad.ws); _pad.ws.send = m => { if (m !== 'ping') s(m); else s('zzz'); }; }); await p.keyboard.type('!'); await p.waitForTimeout(4600);
  check(/may not have arrived/.test(await say()), 'no answer for 4 s: "' + await say() + '"');
  await p.waitForTimeout(1500); await p.evaluate(() => rmKey('enter')); await done();

  // Send mode
  await p.tap('#padWhole'); await done(); got = [];
  check(await p.$eval(K, e => e.getAttribute('autocorrect')) === 'on', 'Send: suggestions and corrections are on');
  await p.keyboard.type('Salut, ce faci? 😀'); await done(); check(got.length === 0, 'Send: nothing goes while writing');
  for (const k of ['b', 'd']) { await p.evaluate(v => document.documentElement.dataset.look = v, k); await p.waitForTimeout(150); await p.screenshot({ path: path.join(__dirname, 'shots', 'keyboard-' + k + '.png') }); }
  await p.tap('#padSend'); await done();
  check(screen() === 'Salut, ce faci? 😀' && await val() === '' && /Sent from the phone/.test(await say()), 'Send: the whole text, box empty, "' + await say() + '"');
  await p.tap('#padEnter'); got = []; await p.keyboard.type('ok'); await p.keyboard.press('Enter'); await done();
  check(j(got) === '["t ok","k enter"]', 'Send with + Enter');
  got = []; await p.keyboard.type('stau'); lap.close(); await done();
  check(await p.isDisabled('#padSend') && /Not sent/.test(await say()) && await val() === 'stau', 'Send, laptop offline: text stays, "' + await say() + '"');
  await p.tap('#padLive'); await done(); check(await p.$eval('#padWhole', e => e.classList.contains('on')), 'text waiting: switching to Live asks to send or delete it first');
  await laptop(); await p.waitForTimeout(400); await p.tap('#padSend'); await done(); check(screen() === 'stau\n', 'laptop back: Send works');
  // Dropped right after Send, before the server confirmed
  got = []; await p.keyboard.type('pierdut'); await p.evaluate(() => { rmKbSend(); _pad.ws.onmessage = () => {}; _pad.ws.close(); }); await p.waitForTimeout(300);
  check(await val() === 'pierdut' && /may not have arrived|Not sent/.test(await say()), 'Send, connection lost before the answer: text stays, "' + await say() + '"');
  await p.waitForTimeout(1500);

  // Remembered; the text itself is not
  const ls = await p.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
  check(/"org:rmKbMode":"send"/.test(ls) && !/pierdut|Salut|unu doi/.test(ls), 'the choice is remembered on this phone, what he typed is not');
  await p.evaluate(() => { document.getElementById('padKb').value = ''; rmPadClose(); rmPadOpen(); }); await p.waitForTimeout(700); await p.tap(kb);
  check(await p.$eval('#padWhole', e => e.classList.contains('on')) && await val() === '', 'opened again: same choice, empty box');

  // Room above an open keyboard (iPhone keyboard is about 335 px; small phone 340 wide)
  for (const [w2, h2] of [[390, 420], [340, 340]]) {
    await p.setViewportSize({ width: w2, height: h2 }); await p.waitForTimeout(300);
    const m = await p.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(), W = r('#rmPad'); return { area: r('#padArea').height, barEnd: r('#padBar').bottom <= innerHeight + 1, wide: document.getElementById('rmPad').scrollWidth <= innerWidth, small: [...document.querySelectorAll('.pad-bar button:not([hidden]),.pad-btns button')].filter(b => b.getBoundingClientRect().height < 44).length }; });
    check(m.area >= 60 && m.barEnd && m.wide && !m.small, w2 + '×' + h2 + ' left above the keyboard: touchpad ' + Math.round(m.area) + ' px, everything fits');
    await p.screenshot({ path: path.join(__dirname, 'shots', 'keyboard-fit-' + w2 + '.png') });
  }
  check(errs === 0, 'no page errors');
  await b.close(); lap.close(); srv.kill();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); srv && srv.kill(); process.exit(1); });
