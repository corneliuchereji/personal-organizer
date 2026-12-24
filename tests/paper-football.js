// Paper football (Dec 2026), the version he drew: one line at a time, a bounce on every point that already has a
// line and on the wall, lines may cross but not repeat. Rules, his own two examples, whole games computer against
// computer checked by a second, separate reading of the rules, then the screen.
//   node tests/paper-football.js rules   (no server)     node tests/paper-football.js   (needs run-local.sh)
const fs = require('fs'), path = require('path');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const src = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const F = new Function(src.slice(src.indexOf('// ════════ PAPER FOOTBALL'), src.indexOf('// ── end of the rules')) + ';return {pfAgain,pfNew,pfClone,pfTo,pfStep,pfThink,pfWay,pfN};')();
const P = t => t.trim().split(/\s+/).map(q => q.split(',').map(Number)), can = (s, x, y) => F.pfTo(s).some(q => q[0] === x && q[1] === y);
// Draws old lines on the field, puts the ball somewhere and gives player 0 the turn.
const field = (ball, ...lines) => { const s = F.pfNew(0); for (const l of lines) { s.ball = P(l)[0]; s.v[F.pfN(...s.ball)] = 1; for (const q of P(l).slice(1)) { s.won = null; F.pfStep(s, q); } } s.ball = ball; s.turn = 0; s.won = null; return s; };
const walk = (s, l) => P(l).map(q => { if (!can(s, ...q)) return 'NOT ALLOWED ' + q; const t = s.turn; F.pfStep(s, q); return s.won != null ? s.how + s.won : s.turn === t ? 'again' : 'next'; }).join(' ');
{
  let s = F.pfNew(0); check(F.pfTo(s).length === 8 && walk(s, '7,12') === 'next' && s.turn === 1, 'one line to an empty point, then the other player');
  check(!can(s, 7, 11) && F.pfTo(s).length === 7, 'not back over the same line');
  // The lines in the picture he sent.
  const old = ['7,11 6,12 5,13 4,14 3,13 4,12 4,11 5,12 6,11 7,10 7,9 6,8 5,7 5,8 4,9 4,10 5,11 5,10 5,9 4,8 3,7 2,6 1,5 0,4 1,3'];
  check(walk(field([7, 11], ...old), '7,10 8,11') === 'again next', 'his example on the right: down to a used point, bounce, up to an empty one');
  check(walk(field([6, 14], ...old), '5,13 4,12 5,12 5,11 4,11 5,10 4,10 4,11') === 'again again again again again again again again', 'his example on the left: eight bounces in a row, crossing a red line on the way');
  // His picture of 24 Dec: the two dots with an arrow (7,11 and 8,11) hang on lines from earlier turns.
  for (const open of [true, false]) { s = F.pfNew(0, open); walk(s, '8,10 8,11 9,10'); s.turn = 0; const w = walk(s, '8,10'); check(w === 'again' && can(s, 7, 11) === open && can(s, 8, 11) === open && !can(s, 9, 10), open ? 'his two dots are available; not back over the line of this turn' : 'choice "Closed": no line is ever used again'); }
  // His path in the picture with A, B and C: along the upper dots, crossing a red line, no line used twice.
  s = F.pfNew(0); walk(s, '7,10 8,11 8,10 9,11 9,10 9,9'); check(walk(s, '8,10') === 'again' && !can(s, 8, 11) && !can(s, 9, 11) && can(s, 7, 11) && can(s, 9, 10) && can(s, 7, 10), 'gray dots without a line to the ball are available');
  check(walk(s, '7,11 8,11 9,11') === 'again again again', 'his path A, B, B: three bounces along the upper dots');
  // His two screenshots: he crossed a red line to an empty dot and wanted to go on (yellow: where he was, green: where to).
  for (const cross of [true, false]) {
    const a = F.pfNew(1, false, cross); a.ball = [7, 7]; walk(a, '8,6 8,7 9,6 8,6'); const ra = F.pfAgain(a, [9, 7]), wa = walk(a, '9,7');
    const b = F.pfNew(0, false, cross); b.ball = [0, 15]; walk(b, '1,16 2,15'); b.ball = [1, 15]; b.v[F.pfN(1, 15)] = 1; b.turn = 0; const rb = F.pfAgain(b, [2, 16]), wb = walk(b, '2,16');
    check(ra === cross && rb === cross && wa === (cross ? 'again' : 'next') && wb === wa && (!cross || (a.turn === 0 && can(a, 9, 8) && b.turn === 0 && can(b, 2, 17) && can(b, 3, 16))), cross ? 'his two screenshots: after crossing a line he goes on, up and to the right' : 'choice "No extra line": the empty dot ends the turn');
  }
  s = field([1, 11]); check(walk(s, '0,12') === 'again' && !can(s, 0, 13) && !can(s, 0, 11) && F.pfTo(s).length === 2, 'the wall bounces; no line along it');
  s = field([6, 21]); check(walk(s, '5,22 6,23') === 'again goal0', 'post, then into the goal'); s = field([7, 21]); check(walk(s, '7,22 7,23') .startsWith('next'), 'the open goal line is an ordinary point, not a wall');
  s = field([7, 0]); s.turn = 0; check(walk(s, '7,-1') === 'own1', 'into your own goal counts for the other player');
  s = field([1, 1]); check(walk(s, '0,0') === 'stuck1', 'the corner: no line left, goal for the other player');
}
// The referee: the rules again, from the drawn lines only.
const referee = (segs, pts, a, b, all) => {
  const bad = [], k = [a, b].map(String).sort().join('|'), wall = q => q[0] === 0 || q[0] === 14 || ((q[1] === 0 || q[1] === 22) && (q[0] <= 5 || q[0] >= 9));
  if (Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) !== 1) bad.push('not one square'); if (segs.has(k)) bad.push('line drawn twice');
  const goal = b[1] < 0 || b[1] > 22; if (b[0] < 0 || b[0] > 14) bad.push('outside');
  if (goal && !(Math.min(a[0], b[0]) >= 5 && Math.max(a[0], b[0]) <= 9 && !(a[0] === b[0] && (a[0] === 5 || a[0] === 9)))) bad.push('through the net');
  if (!goal && ((a[0] === b[0] && (a[0] === 0 || a[0] === 14)) || (a[1] === b[1] && (a[1] === 0 || a[1] === 22) && wall(a) && wall(b)))) bad.push('along the wall');
  const cut = all && a[0] !== b[0] && a[1] !== b[1] && all.has([[a[0], b[1]], [b[0], a[1]]].map(String).sort().join('|')); if (all) all.add(k); const again = !goal && !!(pts.has(String(b)) || wall(b) || cut); segs.add(k); pts.add(String(b)); return { bad: bad.join(', '), goal, again };
};
const game = (lv, starter, open, cross) => {
  const s = F.pfNew(starter, open, cross), all = cross ? new Set() : null, segs = new Set(), pts = new Set(['7,11']); let n = 0, slow = 0, wrong = '', longest = 0;
  while (s.won == null && n++ < 500) {
    if (open) segs.clear(); const who = s.turn, t = Date.now(), p = F.pfThink(s, lv[who]); slow = Math.max(slow, Date.now() - t); longest = Math.max(longest, p.length - 1);
    if (String(p[0]) !== String(s.ball)) wrong = 'not from the ball';
    for (let i = 1; i < p.length; i++) { if (s.won != null || s.turn !== who) { wrong = wrong || 'too long'; break; } const r = referee(segs, pts, p[i - 1], p[i], all); wrong = wrong || r.bad; F.pfStep(s, p[i]); if (s.won == null && (s.turn === who) !== r.again) wrong = wrong || 'bounce'; if (r.goal && s.won !== (p[i][1] > 22 ? 0 : 1)) wrong = wrong || 'goal side'; }
    if (s.won == null && s.turn === who) wrong = wrong || 'stopped while bouncing';
  }
  return { s, n, slow, wrong, longest };
};
const series = (a, b, N, open, cross) => { const r = { w: 0, n: 0, slow: 0, bad: '', longest: 0, how: {} }; for (let i = 0; i < N; i++) { const me = i % 2, g = game(me ? [b, a] : [a, b], i >> 1 & 1, open, cross); if (g.s.won === (i >> 1 & 1)) r.first = (r.first || 0) + 1; if (g.s.won === me) r.w++; r.how[g.s.how] = (r.how[g.s.how] || 0) + 1; r.n += g.n / N; r.slow = Math.max(r.slow, g.slow); r.longest = Math.max(r.longest, g.longest); r.bad = r.bad || g.wrong || (g.s.won == null ? 'not finished' : ''); } return r; };
{
  let r = series('medium', 'easy', 20); check(!r.bad && r.w >= 13, `Medium against Easy: won ${r.w} of 20, about ${Math.round(r.n)} turns, longest turn ${r.longest} lines, slowest ${r.slow} ms, ${JSON.stringify(r.how)} ${r.bad}`);
  r = series('medium', 'easy', 20, false, true); check(!r.bad && r.w >= 13, `Crossing goes again, Medium against Easy: won ${r.w} of 20, starter won ${r.first}, about ${Math.round(r.n)} turns, longest turn ${r.longest} lines, slowest ${r.slow} ms, ${JSON.stringify(r.how)} ${r.bad}`);
  r = series('hard', 'medium', 2, false, true); check(!r.bad && r.slow < 1500, `Crossing goes again, Hard against Medium: won ${r.w} of 2, about ${Math.round(r.n)} turns, slowest ${r.slow} ms ${r.bad}`);
  r = series('medium', 'easy', 6, true, true); check(!r.bad, `Both choices on: about ${Math.round(r.n)} turns, slowest ${r.slow} ms ${r.bad}`);
  r = series('medium', 'easy', 20, true); check(!r.bad && r.w >= 11, `Old lines open, Medium against Easy: won ${r.w} of 20, about ${Math.round(r.n)} turns, longest turn ${r.longest} lines, slowest ${r.slow} ms, ${JSON.stringify(r.how)} ${r.bad}`);
  r = series('hard', 'medium', 2, true); check(!r.bad && r.slow < 1500, `Old lines open, Hard against Medium: won ${r.w} of 2, about ${Math.round(r.n)} turns, slowest ${r.slow} ms ${r.bad}`);
  const N = +process.env.HARD || 2; r = series('hard', 'medium', N); check(!r.bad && r.w >= N / 2 && r.slow < 1500, `Hard against Medium: won ${r.w} of ${N}, about ${Math.round(r.n)} turns, slowest ${r.slow} ms, ${JSON.stringify(r.how)} ${r.bad}`);
}
{
  // Crowded fields: lines drawn at random, so turns become long chains of bounces. The computer must always answer.
  let n = 0, slow = 0, long = 0, bad = '';
  for (let g = 0; g < 150 && !bad; g++) { const s = F.pfNew(g % 2, g % 3 > 0, g % 4 > 1); for (let i = 0; i < 40 + g * 3 && s.won == null; i++) { const t = F.pfTo(s).filter(q => q[1] > 3 && q[1] < 19 && q[0] > 2 && q[0] < 12), q = t[Math.floor(Math.random() * t.length)]; if (!q) break; F.pfStep(s, q); }
    if (s.won != null) continue; for (const lv of ['easy', 'medium']) { const t = Date.now(), k = F.pfClone(s); try { const p = F.pfThink(s, lv); for (const q of p.slice(1)) F.pfStep(k, q); if (k.won == null && k.turn === s.turn) bad = 'unfinished turn'; long = Math.max(long, p.length - 1); } catch (e) { bad = e.message; } slow = Math.max(slow, Date.now() - t); n++; } }
  // Every point around the ball bounces: no turn is shorter than 4 (then 5) lines, more than Easy first looks at.
  for (const r of [3, 4]) for (const lv of ['easy', 'medium', 'hard']) { const s = F.pfNew(0); for (let x = 7 - r; x <= 7 + r; x++) for (let y = 11 - r; y <= 11 + r; y++) s.v[F.pfN(x, y)] = 1; const t = Date.now(); try { const p = F.pfThink(s, lv); if (p.length - 1 < r + 1) bad = 'too short'; } catch (e) { bad = lv + ': ' + e.message; } slow = Math.max(slow, Date.now() - t); n++; }
  check(!bad && slow < 2000 && n > 100, `${n} crowded positions: always an answer (longest ${long} lines, slowest ${slow} ms) ${bad}`);
}
{ const { replay } = require('./paper-replay'); let bad = '', turns = 0, caught = 0;
  for (let n = 0; n < 6; n++) { const s = F.pfNew(n % 2, false, n % 3 > 0), rows = []; while (s.won == null) { const w = s.turn, p = F.pfThink(s, 'easy'); p.slice(1).forEach(q => F.pfStep(s, q)); rows.push([w ? 'Computer' : 'You', p]); }
    const text = r => `If a line crosses another line: ${s.cross ? 'go again' : 'no extra line'}\nLines from earlier turns: closed\n` + r.map(([w, p]) => w + ': ' + p.map(q => q.join(',')).join(' > ')).join('\n');
    const R = replay(text(rows)); if (R.bad.length || R.s.won !== s.won) bad = R.bad[0] || 'other winner'; turns += R.turns.length; if (replay(text(rows.filter((_, i) => i !== 3))).bad.length) caught++; }
  check(!bad && caught === 6, `Copy game: ${turns} turns of whole games replayed the same, a missing turn is noticed ${bad}`); }
if (process.argv[2] === 'rules') { console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0); }

const { chromium, devices } = require('playwright');
const URL = 'http://localhost:' + (process.env.PORT || 8790) + '/', OUT = path.join(__dirname, 'shots');
(async () => {
  const b = await chromium.launch(); let errors = 0;
  const views = [['a', devices['iPhone 13']], ['b', devices['iPhone 13']], ['c', devices['iPhone 13']], ['d-340', { viewport: { width: 340, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }], ['b-desk', { viewport: { width: 1280, height: 800 } }]];
  await Promise.all(views.map(async ([name, opts]) => {
    const c = await b.newContext({ ...opts, serviceWorkers: 'block', reducedMotion: 'reduce' }); await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', name, e.message); });
    const shot = n => p.screenshot({ path: path.join(OUT, `paper-${n}-${name}.png`) });
    await p.goto(URL); await p.waitForTimeout(2500);
    // A game kept from the older rules (three lines) must not break anything.
    await p.evaluate(() => localStorage.setItem('org:pfGame', JSON.stringify({ s: { opts: [], v: [], score: [0, 0], phase: 'move' }, log: [], mode: 'easy' })));
    await p.evaluate(() => openGames()); await p.waitForTimeout(500); await p.click('.gm-tile.pf'); check(!(await p.isVisible('button:has-text("Continue")')), `${name}: a game kept from the old rules is left out`);
    await p.click('button:has-text("Two players")'); await p.click('.gm-steps button:text-is("3")'); await p.waitForTimeout(150); await shot('setup');
    const small = await p.evaluate(() => [...document.querySelectorAll('.gm-setup button')].filter(x => x.getBoundingClientRect().height < 44).length);
    await p.click('button:has-text("Start")'); await p.waitForTimeout(300);
    const fit = await p.evaluate(() => { const r = document.getElementById('pfSvg').getBoundingClientRect(); return { ok: r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1 && r.left >= 0 && document.documentElement.scrollWidth <= innerWidth + 1, cell: Math.round(r.width / 15) }; });
    check(fit.ok && !small, `${name}: field fits, ${fit.cell} px a square, buttons ≥ 44 px`);
    const at = (x, y) => p.evaluate(([x, y]) => { const r = document.getElementById('pfSvg').getBoundingClientRect(); return [r.left + (x + .5) * r.width / 15, r.top + (22 - y + 1.4) * r.height / 24.8]; }, [x, y]);
    const press = async (x, y) => { const [a, d] = await at(x, y); await p.mouse.move(a, d); await p.mouse.down(); await p.mouse.up(); };
    const st = () => p.evaluate(() => ({ ball: _pf.s.ball.join(), turn: _pf.s.turn, lines: _pf.path.length - 1, turns: _pf.log.length, score: _pf.score.join('-'), say: document.getElementById('pfSay').textContent }));
    const t0 = (await st()).turn;
    const [ax, ay] = await at(10, 14), [cx, cy] = await at(7, 11); await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(ax, ay, { steps: 4 }); await p.mouse.move(cx, cy, { steps: 2 }); await p.mouse.up();
    check((await st()).ball === '7,11', `${name}: sliding back onto the ball cancels`);
    await press(7, 16); let s = await st(); check(s.ball === '7,12' && s.turn === 1 - t0, `${name}: a tap far away draws one line, then ${s.say}`);
    await press(8, 11); await press(4, 11); s = await st(); check(s.ball === '7,11' && s.turn === t0 && s.lines === 1 && /go again/.test(s.say), `${name}: onto a used point: "${s.say}"`);
    { await p.evaluate(() => { window.__cp = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__cp = t; } } }); }); await p.click('.pf-copy'); await p.waitForTimeout(700); const t = await p.evaluate(() => window.__cp), R = require('./paper-replay').replay(t), ball = (await st()).ball;
      const seen = await p.evaluate(() => { const e = [...document.querySelectorAll('body *')].filter(x => !/^(script|style|template)$/i.test(x.tagName) && !x.closest('#gmWrap') && /Game copied/.test(x.innerText || '')).pop(); if (!e) return false; const r = e.getBoundingClientRect(); let o = 1, z = 0; for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x); o *= +c.opacity; z = Math.max(z, +c.zIndex || 0); } let g = 0; for (let x = document.getElementById('gmWrap'); x; x = x.parentElement) g = Math.max(g, +getComputedStyle(x).zIndex || 0); return r.top >= 0 && r.bottom <= innerHeight && r.width > 0 && o > .9 && z > g; });
      check(!R.bad.length && R.s && String(R.s.ball) === ball && /crosses another line: go again/.test(t), `${name}: Copy game gives the moves and rules ${R.bad}`); check(seen, `${name}: a message on top says it is copied`); if (name === 'a') console.log(t); await shot('copy');
      await p.evaluate(() => { window.__d = document.execCommand; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); document.execCommand = c => { window.__cp = c + document.activeElement.value.length; return true; }; }); await p.click('.pf-copy'); check(/^copy\d{3}/.test(await p.evaluate(() => { document.execCommand = window.__d; return window.__cp; })), `${name}: copying also works without the clipboard permission`); }
    await p.click('#pfUndo'); s = await st(); check(s.ball === '8,11' && s.lines === 0 && s.turn === t0, `${name}: a bounce can be taken back`);
    await press(7, 11); await press(7, 8); s = await st(); check(s.ball === '7,10' && s.turn === 1 - t0, `${name}: bounce, then an empty point: the other player`);
    if (name === 'a') { check(await p.evaluate(() => _pf.s.open === false), 'closed lines are the normal choice'); await p.evaluate(() => { _pf.s = pfNew(0, false); _pf.log = []; pfTurn(); [[7, 10], [8, 11], [8, 10], [9, 11], [9, 10], [9, 9], [8, 10]].forEach(q => pfLine(q)); }); await press(7, 11); await press(8, 11); await press(9, 11); check((await st()).ball === '9,11' && (await st()).lines === 4, 'his path A, B, B with taps'); await shot('abb'); }
    if (name === 'b') { await p.evaluate(() => { _pf.s = pfNew(0, false, true); _pf.s.ball = [0, 15]; _pf.log = []; pfTurn(); [[1, 16], [2, 15], [1, 15]].forEach(q => pfLine(q)); pfDraw(); }); await shot('cross-before'); check(await p.evaluate(() => { const s = _pf.s; s.turn === 0 || (s.turn = 0); return pfAgain(s, [2, 16]); }), 'the empty dot behind the red line has a ring'); await press(2, 16); check((await st()).ball === '2,16' && /go again/.test((await st()).say), 'crossing with a tap: "' + (await st()).say + '"'); await shot('cross'); await p.evaluate(() => { _pf.s = pfNew(0, false, true); _pf.log = []; pfTurn(); }); }
    if (name === 'c') { await p.evaluate(() => { _pf.s = pfNew(1, true); _pf.log = []; pfTurn(); [[8, 10], [8, 11], [9, 10], [8, 10]].forEach(q => pfLine(q)); }); await shot('old-lines'); await press(7, 11); check((await st()).ball === '7,11', `${name}: his dot can be tapped, over the old line`); }
    await p.evaluate(() => { _pf.auto = true; for (let i = 0; i < 8 && _pf.s.won == null; i++) { const k = pfThink(_pf.s, 'easy'); k.slice(1).forEach(q => pfLine(q)); } });
    // Stop in the middle of a bounce, so the picture shows it.
    await p.evaluate(() => { for (let i = 0; i < 6 && _pf.s.won == null; i++) { const q = pfTo(_pf.s).find(t => _pf.s.v[pfN(...t)] && t[1] > 0 && t[1] < 22 && pfTo(_pf.s).length > 3); if (q) { pfLine(q); if (_pf.s.won == null) break; } else pfThink(_pf.s, 'easy').slice(1).forEach(q => pfLine(q)); } }); await p.waitForTimeout(150); await shot('play');
    check(await p.evaluate(() => _pf.s.won == null), `${name}: still in play`);
    s = await p.evaluate(() => { _pf.path.length > 1 && pfUndo(); return _pf.path.length; }); while (s > 1) s = await p.evaluate(() => { pfUndo(); return _pf.path.length; });
    s = await st(); await p.evaluate(() => { gmClose(); openGames(); }); await p.waitForTimeout(300); await p.click('.gm-tile.pf'); await p.click('button:has-text("Continue")'); await p.waitForTimeout(200); let t = await st();
    check(t.ball === s.ball && t.turn === s.turn && t.turns === s.turns, `${name}: closed and continued`);
    const play = () => p.evaluate(() => { _pf.auto = true; let i = 0; while (_pf.s.won == null && i++ < 600) pfThink(_pf.s, 'easy').slice(1).forEach(q => pfLine(q)); });
    await play(); await p.waitForTimeout(150); await shot('goal'); check(await p.isVisible('button:has-text("Next kick-off")'), `${name}: a goal, then the next kick-off`);
    const lost = await p.evaluate(() => 1 - _pf.s.won); await p.click('button:has-text("Next kick-off")'); s = await st(); check(s.ball === '7,11' && s.turn === lost && s.turns === 0 && !(await p.isVisible('#pfOver')), `${name}: clean field, the one who conceded starts`);
    for (let i = 0; i < 6 && !(await p.evaluate(() => _pf.over)); i++) { await play(); if (!(await p.evaluate(() => _pf.over))) await p.click('button:has-text("Next kick-off")'); }
    await p.waitForTimeout(150); await shot('over'); s = await st(); check(/3/.test(s.score) && /wins/.test(await p.textContent('#pfOver')) && !(await p.evaluate(() => pfSaved())), `${name}: first to 3 ends it (${s.score})`);
    if (name !== 'a') return;
    await p.click('#pfOver button:has-text("Back")'); await p.click('button:has-text("Medium")'); await p.click('.gm-steps button:text-is("1")'); await p.click('button:has-text("Start")');
    await p.waitForFunction(() => pfMine(), null, { timeout: 8000 }); const n0 = (await st()).turns; await p.evaluate(() => pfLine(pfTo(_pf.s).find(q => !_pf.s.v[pfN(...q)]))); await p.waitForFunction(n => _pf.log.length >= n + 2 && pfMine(), n0, { timeout: 9000 }); check(true, 'the computer answers by itself');
    check(await p.evaluate(() => { const x = gmPrefs().pfNext; pfStart(); return gmPrefs().pfNext !== x; }), 'the first move changes sides every game');
    const rec = () => fetch(URL + 'api/games/records').then(r => r.json()).then(g => (g.paper || {}).medium || { won: 0, played: 0 }), r0 = await rec();
    await p.evaluate(() => { clearTimeout(_pf.timer); _pf.s = pfNew(0); _pf.s.ball = [7, 22]; pfTurn(); pfLine([7, 23]); }); await p.waitForTimeout(400); const r1 = await rec();
    check(r1.played === r0.played + 1 && r1.won === r0.won + 1 && (await p.textContent('#pfOver')).includes('You win'), 'a goal wins, and the result is saved');
  }));
  check(!errors, 'no page errors'); await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
