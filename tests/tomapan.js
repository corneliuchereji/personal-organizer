// Țomapan: the rules on their own, then the game on the screen in several looks and sizes.
// node tests/tomapan.js          (needs the test copy: bash tests/run-local.sh)
// node tests/tomapan.js rules    (only the rules, no server)
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const part = html.slice(html.indexOf('// ════════ ȚOMAPAN'), html.indexOf('// ── end of the rules ──', html.indexOf('// ════════ ȚOMAPAN')));
const T = new Function(part + ';return { TM_WORDS, TM_CATS, TM_LEVELS, tmFold, tmIndex, tmLetters, tmPickLetter, tmCheck, tmPoints, tmComputer, tmHint, tmFirst };')();
let fails = 0; const check = (ok, t) => { console.log((ok ? 'ok   ' : 'FAIL ') + t); if (!ok) fails++; };
const is = (cat, l, w, st, id) => { const r = T.tmCheck(cat, l, w, {}); check(r.st === st && (!id || r.id === id), `${cat} ${l.toUpperCase()}: "${w}" → ${st}${id ? ' ' + id : ''}${r.st !== st || (id && r.id !== id) ? ' (got ' + JSON.stringify(r) + ')' : ''}`); };
const L = T.tmLetters(); check(L.length >= 18, `${L.length} letters have a word in every list: ${L.join(' ').toUpperCase()}`);
const thin = L.filter(l => T.TM_CATS.some(([k]) => !T.tmIndex()[k].by[l].some(x => !x.rare))); console.log('     no common word in some list for: ' + thin.join(' ').toUpperCase());
is('tari', 'r', 'romania', 'ok', 'România'); is('tari', 'r', 'ROMÂNIA ', 'ok', 'România'); is('tari', 's', 'SUA', 'ok', 'Statele Unite'); is('tari', 'a', 'Anglia', 'ok', 'Marea Britanie'); is('tari', 'o', 'Tarile de Jos', 'letter');
is('tari', 'g', 'Romania', 'letter'); is('tari', 'g', '  ', 'empty'); is('tari', 'g', '...', 'empty'); is('tari', 'g', 'Germnaia', 'ok', 'Germania'); is('tari', 'g', 'Gondor', 'ask');
is('orase', 'l', 'lugoj', 'ok', 'Lugoj'); is('orase', 'c', 'Cluj Napoca', 'ok', 'Cluj-Napoca'); is('orase', 'c', 'Cluj', 'ok'); is('orase', 's', 'Slatina', 'ok', 'Slatina'); is('orase', 't', 'Timisoara', 'ok', 'Timișoara'); is('orase', 'i', 'iasi', 'ok', 'Iași');
is('munti', 'f', 'Muntii Fagaras', 'ok', 'Făgăraș'); is('munti', 'm', 'Muntii Fagaras', 'letter'); is('ape', 'o', 'râul Olt', 'ok', 'Olt'); is('ape', 'n', 'Marea Neagra', 'ask'); is('ape', 'm', 'marea neagra', 'ok', 'Marea Neagră'); is('ape', 'd', 'Dunarea', 'ok', 'Dunăre'); is('ape', 'm', 'Mureşul', 'ok', 'Mureș');
is('plante', 'b', 'bradul', 'ok', 'Brad'); is('plante', 'l', 'Laleaua', 'ok', 'Lalea'); is('animale', 'l', 'Lupul', 'ok', 'Lup'); is('animale', 'c', 'cainele', 'ok', 'Câine'); is('nume', 'c', 'Corneliu', 'ok', 'Corneliu'); is('nume', 'd', 'Danila', 'ask');
// Ș, Ț and Î are other letters than S, T and I (his screenshot of 24 Dec: the computer wrote Șieu and Șobolan for S).
for (const [k, l, w] of [['ape', 's', 'Șieu'], ['ape', 's', 'Sieu'], ['ape', 's', 'râul Șieu'], ['animale', 's', 'Șobolan'], ['animale', 's', 'Şobolan'], ['animale', 's', 'S\u0326obolan'], ['animale', 's', 'sobolan'], ['animale', 's', 'Sobolanul'], ['animale', 's', 'sarpele'], ['nume', 's', 'Stefan'], ['animale', 't', 'Tap'], ['tari', 't', 'Țările de Jos'], ['orase', 'i', 'Intorsura Buzaului'], ['munti', 's', 'Muntii Sureanu'], ['animale', 's', 'Șxyzw']]) is(k, l, w, 'letter');
is('ape', 's', 'Somes', 'ok', 'Someș'); is('ape', 's', 'Someșul', 'ok', 'Someș'); is('animale', 's', 'Scorpion', 'ok', 'Scorpion'); is('orase', 'i', 'Iași', 'ok', 'Iași'); is('animale', 't', 'Tigru', 'ok', 'Tigru'); is('nume', 's', 'Sorin', 'ok', 'Sorin');
check(T.tmCheck('animale', 's', 'sobolan', { animale: ['sobolan'] }).st === 'letter', 'also when it was accepted before'); check(T.tmCheck('animale', 's', 'sobolan', {}).meant === 'Șobolan', 'it says which word was meant');
{ let bad = ''; for (const l of 'sti') for (const [k] of T.TM_CATS) { const a = T.tmIndex()[k].by[l]; if (a.some(x => /^[ȘŞȚŢÎ]/i.test(x.w))) bad += k + l + ' '; console.log('     ' + l.toUpperCase() + ' ' + k + ': ' + a.length); for (let i = 0; i < 300; i++) { for (const lv of ['easy', 'hard', 'expert']) for (const x of Object.values(T.tmComputer(lv, l))) if (/^[ȘŞȚŢÎ]/i.test(x.w)) bad += x.w + ' '; if (/^[ȘŞȚŢÎ]/i.test(T.tmHint(k, l, []))) bad += 'hint '; } } check(!bad, 'S, T and I: never a word with Ș, Ț or Î from the computer or as an example ' + bad.slice(0, 80)); }
check(T.tmCheck('nume', 'd', 'Danila', { nume: ['danila'] }).st === 'ok', 'a word the players accepted before counts');
const ok = id => ({ ok: true, id }), no = { ok: false };
check(JSON.stringify([T.tmPoints(ok('a'), no), T.tmPoints(ok('a'), ok('b')), T.tmPoints(ok('a'), ok('a')), T.tmPoints(no, no), T.tmPoints(no, ok('b'))]) === '[[20,0],[10,10],[5,5],[0,0],[0,20]]', 'points: 20 alone, 10 different, 5 the same, 0 for none');
{ const used = []; for (let i = 0; i < 10; i++) used.push(T.tmPickLetter(used)); check(new Set(used).size === 10, 'ten rounds, ten different letters'); }
// Everything in the lists is accepted by the app itself, and nothing is listed twice.
{ let bad = [], dup = []; T.TM_CATS.forEach(([k]) => { const seen = {}; T.TM_WORDS[k].split('|').join(',').split(',').forEach(e => { const f = e.split('='); f.forEach(w => { const st = T.tmCheck(k, T.tmFold(w)[0], w, {}).st; if (!w.trim() || st !== (/^[ȘȚÎ]/.test(w) ? 'letter' : 'ok')) bad.push(k + ':' + w); }); const key = T.tmFold(f[0]); if (seen[key]) dup.push(k + ':' + f[0]); seen[key] = 1; }); }); check(!bad.length && !dup.length, `every listed word counts, none twice ${bad.concat(dup).slice(0, 6)}`); }
{ let bad = '', res = {}; for (const lv of Object.keys(T.TM_LEVELS)) { let n = 0, t = 0, full = 0; for (let i = 0; i < 600; i++) { const l = L[i % L.length], c = T.tmComputer(lv, l), a = Object.entries(c); a.forEach(([k, x]) => { if (T.tmCheck(k, l, x.w, {}).st !== 'ok') bad = lv + ' ' + l + ' ' + x.w; }); n += a.length; if (a.length === 7) { full++; t += Math.max(...a.map(x => x[1].at)); } } res[lv] = { words: +(n / 600).toFixed(1), full: Math.round(full / 6), secs: Math.round(t / (full || 1)) }; }
  check(!bad && res.easy.words < res.medium.words && res.medium.words < res.hard.words && res.expert.full === 100 && res.expert.secs < 55, 'the computer only writes right words; words a round, all seven in % of rounds, after seconds: ' + JSON.stringify(res) + bad); }
{ let n = 0, bad = '', max = 0, min = 99; for (let i = 0; i < 600; i++) { const l = L[i % L.length], c = T.tmComputer('expert', l), t = Math.max(...Object.values(c).map(x => x.at)); max = Math.max(max, t); min = Math.min(min, t); for (const [k, x] of Object.entries(c)) { const e = T.tmIndex()[k].by[l]; if (!e.some(y => y.w === x.w && y.rare) && e.some(y => y.rare && (!y.alias || k === 'munti' || k === 'ape'))) bad = k + ' ' + x.w; else n++; } }
  check(!bad && n === 4200 && max <= 63 && min >= 27, `Expert: always seven, an unusual word whenever there is one, done after ${Math.round(min)} to ${Math.round(max)} s ${bad}`); }
{ let miss = 0; L.forEach(l => T.TM_CATS.forEach(([k]) => { if (!T.tmHint(k, l, [])) miss++; })); check(!miss, 'an example for every letter and list'); }
if (process.argv[2] === 'rules') { console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0); }

const { chromium, devices } = require('playwright');
const URL = 'http://localhost:' + (process.env.PORT || 8790) + '/', OUT = path.join(__dirname, 'shots');
(async () => {
  const b = await chromium.launch(); let errors = 0;
  const views = [['a', devices['iPhone 13']], ['b', devices['iPhone 13']], ['c', devices['iPhone 13']], ['d-340', { viewport: { width: 340, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }], ['b-desk', { viewport: { width: 1280, height: 800 } }]];
  await Promise.all(views.map(async ([name, opts]) => {
    const c = await b.newContext({ ...opts, serviceWorkers: 'block' }); await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', name, e.message); });
    const shot = n => p.screenshot({ path: path.join(OUT, `tomapan-${n}-${name}.png`) });
    const fits = () => p.evaluate(() => { const w = document.getElementById('gmWrap'), v = [...w.querySelectorAll('button,input')].filter(x => x.offsetParent); return { wide: w.scrollWidth <= innerWidth + 1, small: v.filter(x => x.getBoundingClientRect().height < 43.5).map(x => x.textContent || x.id), text: [...w.querySelectorAll('*')].filter(x => x.offsetParent && [...x.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && parseFloat(getComputedStyle(x).fontSize) < 12).length }; });
    const good = async t => { const f = await fits(); check(f.wide && !f.small.length && !f.text, `${name}: ${t} fits, buttons ≥ 44 px, text ≥ 12 px ${f.small} ${f.text || ''}`); };
    const fill = w => p.evaluate(w => Object.entries(w).forEach(([k, v]) => { const e = document.getElementById('tm_' + k); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }), w);
    const letter = async l => { await p.evaluate(l => { window.tmPickLetter = () => l; }, l); await p.click('.tm-mid button:has-text("Stop")'); };
    await p.goto(URL); await p.waitForTimeout(2500); await p.evaluate(() => openGames()); await p.waitForTimeout(400); await p.locator('.gm-tile.tm').scrollIntoViewIfNeeded(); await shot('menu'); await p.click('.gm-tile.tm');
    await p.click('button:has-text("Medium")'); await p.click('.gm-steps button:text-is("3")'); await good('start screen'); await shot('setup'); await p.click('button:has-text("Start")'); await p.waitForTimeout(250); await shot('letter');
    // Round 1, letter C: the computer's sheet is fixed so the points are known.
    await p.evaluate(() => { window.__c = tmComputer; window.tmComputer = () => ({ tari: { w: 'Canada', at: 0 }, orase: { w: 'Craiova', at: 0 }, munti: { w: 'Carpați', at: 0 }, ape: { w: 'Cerna', at: 0 }, plante: { w: 'Crin', at: 0 }, animale: { w: 'Cal', at: 999 } }); });
    await letter('c'); await p.waitForTimeout(200);
    check(await p.evaluate(() => document.activeElement.id === 'tm_tari'), `${name}: writing starts in the first box`);
    await p.keyboard.type('Canada'); await p.keyboard.press('Enter'); await p.keyboard.type('cluj'); check(await p.inputValue('#tm_orase') === 'cluj', `${name}: Enter goes to the next box`);
    await fill({ munti: 'Muntii Ciucas', ape: 'Dunare', plante: 'Cocoloz', animale: 'caine' }); await p.waitForTimeout(350); await good('writing'); await shot('write');
    const seven = await p.evaluate(() => { const r = document.getElementById('tm_nume').getBoundingClientRect(); return r.bottom <= innerHeight; }); check(seven, `${name}: all seven boxes are on the screen`);
    // Closed in the middle: the words and the clock are kept.
    const t0 = await p.evaluate(() => _tm.g.sec); await p.evaluate(() => { gmClose(); openGames(); }); await p.waitForTimeout(1500); await p.click('.gm-tile.tm'); await p.click('button:has-text("Continue")'); await p.waitForTimeout(150);
    const k = await p.evaluate(() => ({ v: document.getElementById('tm_animale').value, s: _tm.g.sec })); check(k.v === 'caine' && k.s - t0 < 1, `${name}: closed and continued, the clock waited`);
    check((await p.textContent('#tmDone')) === 'That’s all I know', `${name}: Stop only with all seven words`); await fill({ nume: 'Cristina' }); check(/Stop/.test(await p.textContent('#tmDone')), `${name}: all seven written: Stop`);
    await p.click('#tmDone'); await p.waitForTimeout(150); let r = await p.evaluate(() => tmJudge().map(x => x.pts.join('-') + (x.a[0].st === 'ask' ? '?' : '')).join(' '));
    check(r === '5-5 10-10 10-10 0-20 0-20? 20-0 20-0', `${name}: points of the round ${r}`); check(await p.isDisabled('#tmNext'), `${name}: first decide about the word the app doesn't know`); await good('check'); await shot('check');
    await p.click('.tm-yn button:has-text("Right")'); check(await p.evaluate(() => tmJudge()[4].pts.join('-')) === '10-10' && !(await p.isDisabled('#tmNext')), `${name}: "Right" gives the points`);
    await p.click('.tm-yn button:has-text("Wrong")'); check(await p.evaluate(() => tmJudge()[4].pts.join('-') + (tmOwn().plante || [])) === '0-20', `${name}: "Wrong" takes them back`);
    await p.click('.tm-yn button:has-text("Right")'); await p.click('#tmNext'); check(await p.evaluate(() => _tm.g.total.join('-') + _tm.g.phase) === '75-55spin', `${name}: total after the round`);
    // Round 2: the computer is first. Round 3: giving up lets the computer finish.
    await p.evaluate(() => { window.tmComputer = () => Object.fromEntries(TM_CATS.map(([k]) => [k, { w: tmHint(k, 'm', []), at: .6 }])); }); await letter('m'); await fill({ tari: 'Malta' }); await p.waitForSelector('#tmNext', { timeout: 5000 });
    check(/computer has all seven/.test(await p.textContent('.tm-sum')), `${name}: the computer says Stop first`); await p.click('#tmNext');
    await p.evaluate(() => { window.tmComputer = () => ({ tari: { w: 'Panama', at: 50 }, nume: { w: 'Paul', at: 90 } }); }); await letter('p'); await fill({ tari: 'peru', plante: 'cocoloz' }); await p.click('#tmDone'); await p.waitForTimeout(100);
    r = await p.evaluate(() => tmJudge().map(x => x.pts.join('-')).join(' ')); check(r === '10-10 0-0 0-0 0-0 0-0 0-0 0-20', `${name}: giving up early lets the computer finish (${r})`);
    const rec = () => fetch(URL + 'api/games/records').then(r => r.json()).then(g => (g.tomapan || {}).medium || { won: 0, played: 0 }), r0 = await rec(); await p.click('#tmNext'); await p.waitForTimeout(300); await shot('end'); await good('end');
    check(/wins?/.test(await p.textContent('.tm-win')) && !(await p.evaluate(() => tmSaved())), `${name}: after three rounds: ${(await p.textContent('.tm-win'))}`); const r1 = await rec(); check(r1.played > r0.played, `${name}: the result is saved`);
    // Expert: from the start screen to a saved result.
    const ex = () => fetch(URL + 'api/games/records').then(r => r.json()).then(g => ((g.tomapan || {}).expert || {}).played || 0), e0 = await ex();
    await p.evaluate(() => { window.tmComputer = __c; }); await p.click('button:has-text("Back")'); await p.click('button:has-text("Expert")'); await good('four levels'); await shot('expert'); await p.click('button:has-text("Start")');
    for (let i = 0; i < 3; i++) { await letter('stp'[i]); if (i === 0) await fill({ ape: 'Somes', animale: 'Sobolan' }); await p.evaluate(() => { _tm.g.sec = 65; }); await p.waitForSelector('#tmNext', { timeout: 5000 }); if (i === 0) { check(await p.evaluate(() => tmJudge().every(r => r.a[1].ok)), `${name}: Expert has seven right words`); check(await p.evaluate(() => { const j = tmJudge(); return j[3].a[0].ok && !j[5].a[0].ok && j[5].pts[0] === 0 && j.every(r => !/^[ȘȚÎ]/.test(r.a[1].w)); }) && /Șobolan starts with Ș, not S/.test(await p.textContent('.tm-check')), `${name}: Somes counts, Sobolan doesn't, and it says why`); await p.evaluate(() => { document.querySelector('.tm-check').scrollTop = 9999; }); await good('the reason'); await shot('expert-round'); } await p.click('#tmNext'); }
    await p.waitForTimeout(400); check(await ex() > e0, `${name}: an Expert game is saved`);
    // Two players.
    await p.click('button:has-text("Back")'); await p.click('button:has-text("Two players")'); await p.click('button:has-text("Start")'); await letter('a'); await good('handing over'); await shot('hand'); await p.click('button:has-text("I’m Player 1")');
    await fill({ tari: 'Austria', nume: 'Ana' }); await p.click('#tmDone'); check(!(await p.textContent('#gmWrap')).includes('Austria') && await p.isVisible('button:has-text("I’m Player 2")'), `${name}: player 2's turn, the first answers are hidden`);
    await p.click('button:has-text("I’m Player 2")'); check(await p.inputValue('#tm_tari') === '', `${name}: an empty sheet for player 2`); await p.evaluate(() => { _tm.g.sec = _tm.g.time - .3; }); await fill({ tari: 'austria', nume: 'Alin' }); await p.waitForSelector('#tmNext', { timeout: 5000 });
    r = await p.evaluate(() => tmJudge().map(x => x.pts.join('-')).join(' ')); check(r === '5-5 0-0 0-0 0-0 0-0 0-0 10-10' && /Time is up/.test(await p.textContent('.tm-sum')), `${name}: time is up, both sheets compared`);
    await p.click('#tmNext'); await letter('b'); check(await p.isVisible('button:has-text("I’m Player 2")'), `${name}: the other one starts the next round`);
    if (name !== 'a') return;
    // The phone's keyboard: the boxes stay above it.
    await p.click('.tm-mid .gm-go'); await p.evaluate(() => { Object.defineProperty(visualViewport, 'height', { value: 360, configurable: true }); tmFit(); document.getElementById('tm_nume').focus(); document.getElementById('tm_nume').scrollIntoView({ block: 'nearest' }); });
    const kb = await p.evaluate(() => ({ n: document.getElementById('tm_nume').getBoundingClientRect().bottom, d: document.getElementById('tmDone').getBoundingClientRect().top })); check(kb.n <= 361 && kb.d >= 0, `with the keyboard open the last box ends at ${Math.round(kb.n)} of 360 px`); await p.screenshot({ path: path.join(OUT, 'tomapan-keyboard-a.png'), clip: { x: 0, y: 0, width: 390, height: 360 } });
    await p.evaluate(() => { gmClose(); openGames(); }); check(!(await p.evaluate(() => document.getElementById('gmWrap').style.height)), 'the screen gets its full height back');
  }));
  check(!errors, 'no page errors'); await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
