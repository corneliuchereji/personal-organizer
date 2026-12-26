// Plane battle (Avioane): the rules on their own, then the game on the screen in several looks and sizes.
// node tests/planes.js        (needs the test copy on :8790)      node tests/planes.js rules   (no server)
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), a0 = html.indexOf('// ════════ PLANE BATTLE');
const part = html.slice(a0, html.indexOf('// ── end of the rules', a0));
const T = new Function(part + ';return {AV_N,avCells,avIn,avC,avName,avClash,avFit,avTurnPlane,avAll,avRandom,avNew,avAsk,avDowns,avKnow,avShoot,avThink};')();
let fails = 0; const check = (ok, t) => { console.log((ok ? 'ok   ' : 'FAIL ') + t); if (!ok) fails++; };

// The plane as drawn on paper: head, five for the wings, one for the body, three for the tail.
const pic = p => { const m = Array.from({ length: 10 }, () => Array(10).fill('.')); T.avCells(p).forEach(([x, y], i) => { m[y][x] = i ? 'x' : 'H'; }); return m.map(r => r.join('')); };
check(pic({ x: 2, y: 0, d: 0 }).slice(0, 4).map(r => r.slice(0, 5)).join('/') === '..H../xxxxx/..x../.xxx.', 'plane pointing up');
check(pic({ x: 3, y: 2, d: 1 }).slice(0, 5).map(r => r.slice(0, 4)).join('/') === '..x./x.x./xxxH/x.x./..x.', 'plane pointing right');
check(pic({ x: 2, y: 3, d: 2 }).slice(0, 4).map(r => r.slice(0, 5)).join('/') === '.xxx./..x../xxxxx/..H..', 'plane pointing down');
const A = T.avAll(); check(A.pl.length === 168 && A.t.length / 3 === 66816, `168 ways for one plane, ${A.t.length / 3} for three`);
{ let bad = 0; const heads = new Set(); for (let i = 0; i < 3000; i++) { const p = T.avRandom(); if (p.length !== 3 || !p.every(T.avIn) || T.avClash(p).length) bad++; p.forEach(q => heads.add(q.x + ',' + q.y + ',' + q.d)); } check(!bad && heads.size === 168, 'shuffle: always inside, never over each other, every place comes up'); }
{ let bad = 0; for (const p of A.pl) { let q = p; for (let i = 0; i < 4; i++) { q = T.avTurnPlane(q); if (!T.avIn(q) || q.d !== (p.d + i + 1) % 4) bad++; } } check(!bad, 'turning keeps a plane inside the field'); const f = T.avFit({ x: -4, y: 30, d: 1 }); check(T.avIn(f), 'dragged outside: pushed back inside'); }
const up = (x, y) => ({ x, y, d: 0 }), P = [up(2, 0), up(7, 0), up(2, 5)], shots = (g, l) => l.map(c => (T.avShoot(g, c) || { a: null }).a);
{ const g = T.avNew(0, [P, P], true); const r = T.avShoot(g, T.avC(0, 9)); check(r.a === 0 && g.turn === 1, 'air: the other player shoots');
  T.avShoot(g, 99); check(T.avShoot(g, T.avC(2, 1)).a === 1 && g.turn === 1, 'a hit: also the other player'); T.avShoot(g, 98); check(T.avShoot(g, T.avC(2, 0)).a === 2 && T.avDowns(g, 0) === 1, 'the head: the plane is down');
  T.avShoot(g, 97); check(T.avShoot(g, T.avC(2, 2)) === null && T.avShoot(g, T.avC(0, 9)) === null && g.turn === 0, 'shown plane and old squares can not be shot again, the turn stays'); check(T.avKnow(g, 0).seen.size === 11, 'the whole plane is known');
  const s = T.avNew(0, [P, P], false); T.avShoot(s, 2); T.avShoot(s, 99); check(T.avKnow(s, 0).seen.size === 1 && !T.avKnow(s, 0).open.length && T.avShoot(s, 12).a === 1, '"Only say it": the other squares stay unknown and answer hit'); }
const H = [2, 7, 52];   // the three heads of P
{ let g = T.avNew(0, [P, P], true); shots(g, [2, 99, 7, 98, 52]); check(g.won === 0, 'the starter finds three, the other has none: won at once');
  g = T.avNew(0, [P, P], true); shots(g, [2, 2, 7, 7, 52]); check(g.won === null && g.turn === 1, 'the other already has two: one last shot'); const d = T.avNew(0, [P, P], true); shots(d, [2, 2, 7, 7, 52, 52]); check(d.won === 2, 'last shot finds the third: a draw'); T.avShoot(g, 99); check(g.won === 0, 'last shot misses: the starter wins');
  g = T.avNew(1, [P, P], true); shots(g, [99, 2, 98, 7, 97, 52]); check(g.won === 0, 'the second player finds three first: won at once'); check(T.avShoot(g, 50) === null, 'no shots after the end'); }
// The computer: only what it knows, never twice the same square; the levels differ.
{ const res = {}; let bad = ''; for (const show of [true, false]) for (const lv of ['easy', 'medium', 'hard']) { const N = lv === 'hard' ? 40 : 150; let sum = 0, slow = 0; for (let i = 0; i < N; i++) { const g = T.avNew(0, [T.avRandom(), T.avRandom()], show); let n = 0; while (T.avDowns(g, 0) < 3 && n < 101) { const k = T.avKnow(g, 0), t = Date.now(), c = T.avThink(k, lv); slow = Math.max(slow, Date.now() - t); if (k.seen.has(c)) bad = lv + ' shot twice'; g.turn = 0; g.won = null; T.avShoot(g, c); n++; } sum += n; } res[(show ? '' : 'say ') + lv] = +(sum / N).toFixed(1); if (slow > 900) bad = lv + ' slow ' + slow; }
  check(!bad && res.easy > res.medium + 3 && res.medium > res.hard + 2 && res['say easy'] > res['say medium'] + 3 && res['say medium'] > res['say hard'] + 2, 'shots to find three planes: ' + JSON.stringify(res) + bad);
  check(!/planes|localStorage|_av\b/.test(part.slice(part.indexOf('function avThink'), part.length).replace(/\/\/.*/g, '')), 'the computer\'s thinking never looks at your planes'); }
// Does it peek? (He asked on 26 Dec 2026.) In the middle of a game your planes are secretly put somewhere else that fits the
// same answers. With the same dice the computer must shoot at the same square, or it knows more than it was told.
{ const dice = n => () => (n = (n * 16807) % 2147483647) / 2147483647; let same = 0, diff = 0, swaps = 0;
  for (const show of [true, false]) for (const lv of ['easy', 'medium', 'hard']) for (let i = 0; i < 12; i++) { const g = T.avNew(1, [T.avRandom(), T.avRandom()], show);
    for (let n = 0; n < 30 && T.avDowns(g, 1) < 3; n++) { const k = T.avKnow(g, 1), seed = 1 + Math.floor(Math.random() * 1e9), c = T.avThink(k, lv, dice(seed));
      const fits = []; for (let t = 0; t < A.t.length; t += 3) { const m = [0, 1, 2].map(j => A.map[A.t[t + j]]); if (k.shots.every(s => m[0][s.c] + m[1][s.c] + m[2][s.c] === s.a) && k.open.every(o => [0, 1, 2].some(j => { const q = A.pl[A.t[t + j]]; return q.x === o.x && q.y === o.y && q.d === o.d; }))) fits.push(t); }
      const t = fits[Math.floor(Math.random() * fits.length)], h = T.avNew(1, [[0, 1, 2].map(j => A.pl[A.t[t + j]]), g.planes[1]], show); h.shots = g.shots; if (fits.length > 1) swaps++;
      if (T.avThink(T.avKnow(h, 1), lv, dice(seed)) === c) same++; else diff++;
      g.turn = 1; g.won = null; T.avShoot(g, c); } }
  check(!diff && swaps > 500, `the computer does not peek: planes moved ${swaps} times, same shot ${same}, other shot ${diff}`); }
{ let w = [0, 0, 0], first = 0, n = 200; for (let i = 0; i < n; i++) { const f = i % 2, g = T.avNew(f, [T.avRandom(), T.avRandom()], true); while (g.won == null) T.avShoot(g, T.avThink(T.avKnow(g, g.turn), 'medium')); w[g.won]++; if (g.won === f) first++; } check(first > n * .33 && first < n * .62, `medium against medium: ${w[0]}–${w[1]}, ${w[2]} draws; the starter won ${first} of ${n}`); }
if (process.argv[2] === 'rules') { console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0); }

const { chromium, devices } = require('playwright');
const URL = 'http://localhost:' + (process.env.PORT || 8790) + '/', OUT = path.join(__dirname, 'shots');
(async () => {
  const b = await chromium.launch(); let errors = 0;
  const views = [['a', devices['iPhone 13']], ['b', devices['iPhone 13']], ['c', devices['iPhone 13']], ['d-340', { viewport: { width: 340, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }], ['b-desk', { viewport: { width: 1280, height: 800 } }]];
  await Promise.all(views.map(async ([name, opts]) => {
    const c = await b.newContext({ ...opts, serviceWorkers: 'block' }); await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', name, e.message); });
    const shot = n => p.screenshot({ path: path.join(OUT, `planes-${n}-${name}.png`) });
    const good = async t => { const f = await p.evaluate(() => { const w = document.getElementById('gmWrap'), v = [...w.querySelectorAll('button')].filter(x => x.offsetParent); return { wide: w.scrollWidth <= innerWidth + 1, low: [...w.querySelectorAll('svg,.av-btns button')].every(x => !x.getBoundingClientRect().height || x.getBoundingClientRect().bottom <= innerHeight + 1), small: v.filter(x => x.getBoundingClientRect().height < 41.5).map(x => x.textContent), text: [...w.querySelectorAll('*')].filter(x => [...x.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && (x.ownerSVGElement ? parseFloat(getComputedStyle(x).fontSize) * x.ownerSVGElement.getBoundingClientRect().width / 11 : x.offsetParent ? parseFloat(getComputedStyle(x).fontSize) : 99) < 12).map(x => x.textContent.slice(0, 20)) }; }); check(f.wide && (f.low || t === 'start screen') && !f.small.length && !f.text.length, `${name}: ${t} fits, text ≥ 12 px ${JSON.stringify(f)}`); };
    const at = c => p.evaluate(c => { const r = document.getElementById('avMain').getBoundingClientRect(), k = r.width / 11; return [r.left + (c % 10 + 1.5) * k, r.top + (Math.floor(c / 10) + 1.5) * k]; }, c);
    const press = async c => { const [x, y] = await at(c); await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.up(); };
    const drag = async (c, d) => { const q = await at(c), r = await at(d); await p.mouse.move(...q); await p.mouse.down(); await p.mouse.move((q[0] + r[0]) / 2, (q[1] + r[1]) / 2); await p.mouse.move(...r); await p.mouse.up(); };
    const say = () => p.textContent('#avSay');
    await p.goto(URL); await p.waitForTimeout(2500); await p.evaluate(() => openGames()); await p.waitForTimeout(400); await p.locator('.gm-tile.av').scrollIntoViewIfNeeded(); await shot('menu'); await p.click('.gm-tile.av');
    await p.click('button:has-text("Medium")'); await good('start screen'); await shot('setup');
    // Hiding the planes: drag, tap to turn, over each other, shuffle.
    await p.evaluate(() => { const q = gmPrefs(); q.avNext = false; gmSavePrefs(q); }); await p.click('button:has-text("Start")'); await good('hiding the planes');
    await p.evaluate(() => { _av.g.planes[0] = [{ x: 2, y: 0, d: 0 }, { x: 7, y: 0, d: 0 }, { x: 2, y: 5, d: 0 }]; avPlaceDraw(); });
    await drag(52, 56); check(await p.evaluate(() => JSON.stringify(_av.g.planes[0][2])) === '{"x":6,"y":5,"d":0}', `${name}: a plane is dragged`);
    { const v = () => p.evaluate(() => JSON.stringify(_av.g.planes[0])), v0 = await v(); await press(90); check(await v() === v0, `${name}: a tap on an empty square changes nothing`); } await press(66); check(await p.evaluate(() => _av.g.planes[0][2].d) === 1, `${name}: a tap turns it`);
    await p.evaluate(() => { _av.g.planes[0][2] = { x: 6, y: 5, d: 0 }; _av.sel = 2; avPlaceDraw(); }); await drag(56, 26); check(await p.isDisabled('#avReady') && /over each other/.test(await say()), `${name}: planes over each other can't be used`); await shot('clash');
    await p.click('button:has-text("Shuffle")'); check(!(await p.isDisabled('#avReady')), `${name}: shuffle puts them right`); await p.evaluate(() => { _av.g.planes = [[{ x: 2, y: 0, d: 0 }, { x: 7, y: 0, d: 0 }, { x: 2, y: 5, d: 0 }], [{ x: 2, y: 0, d: 0 }, { x: 7, y: 0, d: 0 }, { x: 2, y: 5, d: 0 }]]; avPlaceDraw(); }); await shot('hide'); await p.click('#avReady');
    // The battle: you shoot, the computer answers with its own shot.
    await good('the battle'); check(!(await p.innerHTML('#avMain')).includes('av-pl') && (await p.innerHTML('#avSide')).split('av-pl').length === 4, `${name}: the computer's planes are hidden, yours are shown`);
    const n = () => p.evaluate(() => _av.g.shots.map(s => s.length).join('-')), mine = () => p.waitForFunction(() => avMine(), null, { timeout: 6000 });
    { const [x, y] = await at(12); await p.mouse.move(x, y); await p.mouse.down(); check(/Shoot at B3/.test(await say()), `${name}: "${await say()}" before letting go`); await shot('aim'); await p.mouse.move(2, 2); await p.mouse.up(); check(await n() === '0-0', `${name}: sliding off the field: no shot`); }
    await press(12); check(/You: B3 hit/.test(await say()), `${name}: "${await say()}"`); await press(13); check((await n()).startsWith('1-'), `${name}: no second shot while the computer thinks`); await mine(); check(await n() === '1-1' && /You: B3 hit · Computer: [A-J]\d+ (air|hit|down)/.test(await say()), `${name}: "${await say()}"`);
    await press(12); check(await n() === '1-1' && /already known/.test(await say()), `${name}: a known square costs nothing`);
    await press(2); check(await p.textContent('#avDn0') === '1 of 3', `${name}: the head brings it down`); await mine(); check((await p.innerHTML('#avMain')).split('av-pl gone').length === 2, `${name}: the whole plane is shown`); await press(90); await mine(); await shot('battle'); await good('after some shots');
    // Closed and continued.
    const s0 = await p.evaluate(() => JSON.stringify(_av.g)); await p.evaluate(() => { gmClose(); openGames(); }); await p.waitForTimeout(300); await p.click('.gm-tile.av'); await p.click('button:has-text("Continue")'); check(await p.evaluate(() => JSON.stringify(_av.g)) === s0, `${name}: closed and continued`);
    const rec = () => fetch(URL + 'api/games/records').then(r => r.json()).then(g => (g.planes || {}).medium || { won: 0, played: 0 }), r0 = await rec();
    await p.evaluate(() => { _av.g.shots[1] = [99]; }); await press(7); await mine(); if (await p.evaluate(() => avDowns(_av.g, 1)) > 1) await p.evaluate(() => { _av.g.shots[1] = [99]; }); await press(52); await p.waitForTimeout(500);
    check(/You win with \d+ shots/.test(await say()) && !(await p.evaluate(() => avSaved())), `${name}: "${await say()}"`); await good('the end'); await shot('end'); const r1 = await rec(); check(r1.won > r0.won && r1.best >= 3, `${name}: the result is saved`);
    await p.click('button:has-text("Play again")'); check(await p.evaluate(() => _av.g.first) === 1, `${name}: next game the computer starts`); await p.click('#avReady'); await mine(); check(await n() === '0-1', `${name}: the computer shot first`);
    // Two players: the planes are never on the screen during the battle.
    await p.evaluate(() => { const q = gmPrefs(); q.avNext = false; gmSavePrefs(q); avSetup(); }); await p.click('button:has-text("Two players")'); await p.click('button:text-is("Only say it")'); await p.click('button:has-text("New game")'); check(/Player 1/.test(await say()), `${name}: player 1 hides`); await p.click('#avReady'); check(!(await p.innerHTML('#gmWrap')).includes('av-pl'), `${name}: nothing to see while the device changes hands`); await shot('hand'); await p.click('button:has-text("I’m Player 2")'); check(/Player 2/.test(await say()), `${name}: player 2 hides`); await p.click('#avReady');
    check(!(await p.innerHTML('#avBoards')).includes('av-pl'), `${name}: two players: no planes on the screen`); const hd = await p.evaluate(() => _av.g.planes[1].map(q => q.y * 10 + q.x)); await press(hd[0]); check(/Player 1: [A-J]\d+ down!/.test(await say()) && !(await p.innerHTML('#avBoards')).includes('av-pl'), `${name}: "${await say()}", but not where the plane lies`); await mine(); check(/Player 2: your shot/.test(await say()) && /Player 2/.test(await p.textContent('#avCapM')), `${name}: then player 2 shoots`); await shot('two');
    const h2 = await p.evaluate(() => _av.g.planes[0].map(q => q.y * 10 + q.x)); await press(h2[0]); await mine(); await press(hd[1]); await mine(); await press(h2[1]); await mine(); await press(hd[2]); await mine(); check(/one last shot/.test(await say()), `${name}: "${await say()}"`); await press(h2[2]); await p.waitForTimeout(100); check(/A draw/.test(await say()), `${name}: "${await say()}"`);
    if (name === 'b-desk') { await p.evaluate(() => { const q = gmPrefs(); q.avNext = false; q.avMode = 'easy'; gmSavePrefs(q); avStart(); }); const a = await p.evaluate(() => JSON.stringify(_av.g.planes[0])); await p.evaluate(() => { _av.g.planes[0] = [{ x: 2, y: 0, d: 0 }, { x: 7, y: 0, d: 0 }, { x: 2, y: 5, d: 0 }]; document.activeElement.blur(); }); await p.keyboard.press('3'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowRight'); check(await p.evaluate(() => _av.g.planes[0][2].x + ',' + _av.g.planes[0][2].y) === '3,6', 'keyboard: a plane moves'); await p.click('#avReady'); await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('Enter'); check(await p.evaluate(() => _av.g.shots[0][0]) === 43, 'keyboard: arrows and Enter shoot'); }
  }));
  check(!errors, 'no page errors'); await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
