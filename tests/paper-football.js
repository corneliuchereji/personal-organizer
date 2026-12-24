// Paper football (Dec 2026): the written rules of ro.wikipedia.org "Fotbal pe hârtie", whole games computer
// against computer checked line by line by a second, separate reading of the rules, then the screen.
//   node tests/paper-football.js rules   (no server)     node tests/paper-football.js   (needs run-local.sh)
const fs = require('fs'), path = require('path');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const src = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const F = new Function(src.slice(src.indexOf('// ════════ PAPER FOOTBALL'), src.indexOf('// ── end of the rules')) + ';return {pfNew,pfClone,pfMoves,pfPens,pfPlay,pfThink,pfN,pfRestarts};')();

// A position by hand: ball, and points that already have lines.
const pos = (ball, taken = [], turn = 0) => { const s = F.pfNew(turn); s.v.fill(0); s.ball = ball; for (const [x, y] of [ball, ...taken]) s.v[F.pfN(x, y)] = 1; return s; };
const ends = l => l.map(m => m.p[m.p.length - 1].join()), has = (l, x, y) => ends(l).includes(x + ',' + y);
{
  const s = F.pfNew(0); check(s.ball.join() === '7,11' && s.opts.length > 100 && s.opts.every(m => m.p.length === 4 && m.p[3].join() !== '7,11'), 'start in the middle; every move is 3 lines and ends elsewhere (' + s.opts.length + ' moves)');
  let l = F.pfMoves(pos([7, 20]), 0); check(l.some(m => m.goal === 0) && l.filter(m => m.goal != null).every(m => { const a = m.p[m.p.length - 2]; return a[1] === 22 && a[0] > 5 && a[0] < 9; }), 'a goal crosses the goal line between the posts');
  check(l.some(m => m.p[3][1] === 22 && m.goal == null), 'reaching the goal line without crossing it is not a goal');
  check(!F.pfMoves(pos([7, 2]), 0).some(m => m.own), 'no own goal while there is another move');
  l = F.pfMoves(pos([1, 11]), 0); check(l.every(m => m.p.every(q => q[0] > 0)), 'keeps off the side line while there is another move');
  // Around (1,11) only the side line is open: touching it is allowed, ending on it or going along it is not.
  l = F.pfMoves(pos([1, 11], [[1, 12], [2, 12], [2, 11], [2, 10], [1, 10], [1, 13], [1, 9]]), 0); check(l.length === 0, 'closed when the only way is along the side line');
  l = F.pfMoves(pos([1, 11], [[1, 12], [2, 12], [2, 11], [2, 10], [1, 10]]), 0); check(l.length > 0 && l.every(m => m.p[1][0] === 0 && m.p[2][0] === 1 && m.p[3][0] > 0), 'no other way: may touch the side line and come back');
  const x = pos([5, 5]); x.d[(5 + 1) * 15 + 5] = 2; check(!F.pfMoves(x, 0).some(m => m.p[1].join() === '6,6'), 'a diagonal may not cross an old diagonal');
  // Penalties
  let q = F.pfPens(pos([7, 11]), 0); check(q.length === 8 && q.every(m => m.p.length === 7), 'penalty in the open: 8 directions, 6 squares');
  q = F.pfPens(pos([4, 11]), 0); const up = q.find(m => m.side === 0 && m.p[1][1] === 12); check(up && up.p.length === 6 && up.p[4].join() === '0,15' && up.p[5].join() === '1,16', 'bounce off the side after 4 squares, then one more');
  check(!F.pfPens(pos([2, 11]), 0).some(m => m.side === 0) && !F.pfPens(pos([4, 11]), 0).some(m => m.p[1].join() === '3,11'), 'no bounce after 2 squares, none straight into the side line');
  const s2 = pos([4, 11]); s2.red = [1, 0]; check(!F.pfPens(s2, 0).some(m => m.side === 0), 'one bounce per side line in a series');
  check(F.pfPens(pos([7, 18]), 0).some(m => m.goal === 0) && !F.pfPens(pos([5, 18]), 0).some(m => m.goal != null && m.p[1][0] === 5) && !F.pfPens(pos([7, 4]), 0).some(m => m.goal != null), 'penalty goals: between the posts only, never your own goal');
}
// The referee: the rules again, from the drawn lines only.
const referee = (lines, m, ball, scoreEnd) => {
  if (m.p[0].join() !== ball.join()) return 'does not start at the ball';
  const pts = new Set(lines.flatMap(l => l.flat ? l.map(String) : [])), seg = []; lines.forEach(l => { for (let i = 1; i < l.length; i++) seg.push([l[i - 1], l[i]]); });
  const bad = []; for (let i = 1; i < m.p.length; i++) {
    const [a, b] = [m.p[i - 1], m.p[i]]; if (Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) !== 1) bad.push('not one square');
    const out = b[1] < 0 || b[1] > 22; if (out && !(a[0] > 5 && a[0] < 9)) bad.push('left the field'); if (b[0] < 0 || b[0] > 14) bad.push('left the field');
    if (!m.pen) { if (pts.has(String(b))) bad.push('touches a line'); if (seg.some(([c, d]) => a[0] + b[0] === c[0] + d[0] && a[1] + b[1] === c[1] + d[1])) bad.push('crosses a line'); }
    if (out && i !== m.p.length - 1) bad.push('went on after a goal');
  }
  const e = m.p[m.p.length - 1], n = m.p.length - 1, goal = e[1] < 0 || e[1] > 22;
  if (!goal && (e[0] === 0 || e[0] === 14 || ((e[1] === 0 || e[1] === 22) && (e[0] < 6 || e[0] > 8)))) bad.push('ends on an outer line');
  if (!goal && (m.pen ? !(n === 6 || (m.side != null && n >= 4)) : n !== 3)) bad.push('wrong length ' + n);
  if (goal !== (m.goal != null)) bad.push('goal not counted'); if (goal && m.goal !== (e[1] > 22 ? 0 : 1)) bad.push('goal for the wrong side');
  return bad.join(', ');
};
const game = (lv, starter) => {
  const s = F.pfNew(starter); let lines = [[[7, 11]]], n = 0, pens = 0, slow = 0, wrong = '', goals = 0;
  while (s.phase !== 'over' && n++ < 2000) {
    const t = Date.now(), m = F.pfThink(s, lv[s.turn]); slow = Math.max(slow, Date.now() - t);
    if (!m) { wrong = 'no move'; break; }
    if (m.restart) { const x = String(m.p[0]); if (m.p[0][1] !== 11 || lines.some(l => l.some(q => String(q) === x))) wrong = 'restart on a used point'; }
    else { wrong = wrong || referee(lines, m, s.ball); if (m.goal != null) goals++; if (m.pen) pens++; }
    lines.push(m.p); F.pfPlay(s, m);
  }
  return { s, n, pens, slow, wrong, goals };
};
{
  let bad = '', w = 0, d = 0, n = 0, pens = 0, goals = 0, max = 0, unf = 0; const N = 24;
  for (let i = 0; i < N; i++) { const me = i % 2, lv = me ? ['easy', 'medium'] : ['medium', 'easy'], g = game(lv, i >> 1 & 1); bad = bad || g.wrong; const df = (g.s.score[me] - g.s.score[1 - me]); if (df > 0) w++; else if (!df) d++; n += g.n; pens += g.pens; goals += g.goals; max = Math.max(max, g.n); if (g.s.phase !== 'over') unf++; }
  check(!bad && !unf, N + ' whole games, every line checked, all finish ' + bad + ' (about ' + Math.round(n / N) + ' moves, longest ' + max + ', ' + (goals / N).toFixed(1) + ' goals, ' + (pens / N).toFixed(1) + ' penalties a game)');
  check(w >= N * .65, 'Medium beats Easy: ' + w + ' won, ' + d + ' drawn of ' + N);
  let hw = 0, hd = 0, slow = 0; const H = +process.env.HARD || 2; bad = '';
  for (let i = 0; i < H; i++) { const me = i % 2, g = game(me ? ['medium', 'hard'] : ['hard', 'medium'], i >> 1 & 1); const df = g.s.score[me] - g.s.score[1 - me]; if (df > 0) hw++; else if (!df) hd++; slow = Math.max(slow, g.slow); bad = bad || g.wrong; }
  check(!bad && slow < 1500, 'Hard against Medium: ' + hw + ' won, ' + hd + ' drawn of ' + H + '; slowest move ' + slow + ' ms ' + bad);
}
if (process.argv[2] === 'rules') { console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0); }

const { chromium, devices } = require('playwright');
const URL = 'http://localhost:' + (process.env.PORT || 8790) + '/', OUT = path.join(__dirname, 'shots');
(async () => {
  const b = await chromium.launch(); let errors = 0;
  const views = [['a', devices['iPhone 13']], ['b', devices['iPhone 13']], ['c', devices['iPhone 13']], ['d-340', { viewport: { width: 340, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }], ['b-desk', { viewport: { width: 1280, height: 800 } }]];
  await Promise.all(views.map(async ([name, opts]) => {
    const c = await b.newContext({ ...opts, serviceWorkers: 'block' }); await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', name, e.message); });
    const shot = n => p.screenshot({ path: path.join(OUT, `paper-${n}-${name}.png`) });
    await p.goto(URL); await p.waitForTimeout(2500); await p.evaluate(() => openGames()); await p.waitForTimeout(500);
    await p.locator('.gm-tile.pf').scrollIntoViewIfNeeded(); await shot('home'); await p.click('.gm-tile.pf'); await p.click('button:has-text("Two players")'); await p.waitForTimeout(150); await shot('setup');
    const small = await p.evaluate(() => [...document.querySelectorAll('.gm-setup button')].filter(x => x.getBoundingClientRect().height < 44).length);
    await p.click('button:has-text("Start")'); await p.waitForTimeout(300);
    const fit = await p.evaluate(() => { const r = document.getElementById('pfSvg').getBoundingClientRect(); return { ok: r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1 && r.left >= 0 && document.documentElement.scrollWidth <= innerWidth + 1, cell: Math.round(r.width / 15) }; });
    check(fit.ok && !small, `${name}: field fits, ${fit.cell} px a square, buttons ≥ 44 px`);
    // A press well away from the ball counts by its direction. Point (x,y) of the field on the screen:
    const at = (x, y) => p.evaluate(([x, y]) => { const r = document.getElementById('pfSvg').getBoundingClientRect(); return [r.left + (x + .5) * r.width / 15, r.top + (22 - y + 1.4) * r.height / 24.8]; }, [x, y]);
    const press = async (x, y) => { const [a, d] = await at(x, y); await p.mouse.move(a, d); await p.mouse.down(); await p.mouse.up(); };
    const st = () => p.evaluate(() => ({ path: _pf.path.map(String).join(' '), ball: _pf.s.ball.join(), n: _pf.s.n, turn: _pf.s.turn, phase: _pf.s.phase, score: _pf.s.score.join('-'), say: document.getElementById('pfSay').textContent }));
    const first = (await st()).turn, dy = first ? -1 : 1;
    await press(7, 11 + dy * 4); check((await st()).path === `7,11 7,${11 + dy}`, `${name}: a tap far away draws one line in that direction`);
    await p.click('#pfUndo'); check((await st()).path === '7,11', `${name}: a line can be taken back`);
    const [ax, ay] = await at(10, 14), [cx, cy] = await at(7, 11); await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(ax, ay, { steps: 4 }); await p.mouse.move(cx, cy, { steps: 2 }); await p.mouse.up();
    check((await st()).path === '7,11', `${name}: sliding back onto the ball cancels`);
    await press(10, 14); await press(8, 16); await press(14, 13); await p.waitForTimeout(700); let s = await st();
    check(s.n === 1 && s.turn === 1 - first && s.ball === '9,13', `${name}: three lines, then the other player (${s.say})`);
    // Many more moves, chosen at random but played through the screen's own code.
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.evaluate(() => { for (let i = 0; i < 26 && _pf.s.phase !== 'over'; i++) pfFinish(pfThink(_pf.s, 'easy')); }); await p.waitForTimeout(200); await shot('play');
    // Closed: a penalty to choose.
    await p.evaluate(() => { let i = 0; while (_pf.s.phase !== 'pen' && _pf.s.phase !== 'over' && i++ < 300) pfFinish(pfThink(_pf.s, 'easy')); }); s = await st();
    if (s.phase === 'pen') { await shot('penalty'); check(/closed.*penalty/i.test(s.say), `${name}: "${s.say}"`); const q = await p.evaluate(() => _pf.s.opts[0].p[1]); await press(...q); await p.waitForTimeout(200); check((await st()).n === s.n + 1, `${name}: one tap plays the penalty`); }
    // Close and come back: the game is still there.
    s = await st(); await p.evaluate(() => { gmClose(); openGames(); }); await p.waitForTimeout(300); await p.click('.gm-tile.pf'); await p.click('button:has-text("Continue")'); await p.waitForTimeout(200); let t = await st();
    check(t.n === s.n && t.ball === s.ball && t.score === s.score, `${name}: closed and continued`);
    await p.evaluate(() => { let i = 0; while (_pf.s.phase !== 'over' && i++ < 900) pfFinish(pfThink(_pf.s, 'easy')); }); await p.waitForTimeout(200); await shot('over');
    check(await p.isVisible('#pfOver') && !(await p.evaluate(() => pfSaved())), `${name}: the game ends, nothing left to continue`);
    if (name !== 'a') return;
    // Against the computer: it answers by itself, and a finished game is counted once.
    await p.click('#pfOver button:has-text("Back")'); await p.click('button:has-text("Medium")'); await p.click('button:has-text("Start")');
    await p.waitForFunction(() => pfMine(), null, { timeout: 8000 }); const n0 = (await st()).n; await p.evaluate(() => pfDo(_pf.s.opts[0])); await p.waitForFunction(n => _pf.s.n > n + 1 && pfMine(), n0, { timeout: 9000 }); check(true, 'the computer answers by itself');
    const next = await p.evaluate(() => { const a = _pf.s.n < 1, x = gmPrefs().pfNext; pfStart(); return gmPrefs().pfNext !== x; }); check(next, 'the first move changes sides every game');
    const rec = () => fetch(URL + 'api/games/records').then(r => r.json()).then(g => (g.paper || {}).medium || { won: 0, played: 0 }), r0 = await rec();
    await p.evaluate(() => { clearTimeout(_pf.timer); _pf.busy = false; _pf.s.score = [3, 1]; _pf.s.phase = 'over'; return pfOver(); }); await p.waitForTimeout(400); const r1 = await rec();
    check(r1.played === r0.played + 1 && r1.won === r0.won + 1 && r1.best >= 2, 'result saved with the other games\' records'); check((await p.textContent('#pfOver')).includes('You win'), '"You win"');
  }));
  check(!errors, 'no page errors'); await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
