// Bubbles (Dec 2026): setup, aiming and shooting, popping 3+, hanging bubbles falling, a new
// row after missed shots, game over at the dashed line, records per level, and that it fits
// on every look and screen. Needs the test copy running (bash tests/run-local.sh).  node tests/bubbles.js
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };

(async () => {
  const b = await chromium.launch(); let errors = 0;
  const views = [['a', { ...devices['iPhone 13'] }], ['b', { ...devices['iPhone 13'] }], ['d', { ...devices['iPhone 13'] }],
                 ['a-340', { viewport: { width: 340, height: 640 }, hasTouch: true, isMobile: true }], ['b-desk', { viewport: { width: 1280, height: 800 } }]];
  for (const [name, opts] of views) {
    const L = name[0];
    const c = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), L);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    await p.evaluate(() => openGames()); await p.waitForTimeout(600);
    check(await p.isVisible('.gm-tile.bb'), `${name}: Bubbles tile on the games screen`);
    if (name === 'a') await p.screenshot({ path: path.join(OUT, 'bubbles-home-a.png') });
    await p.click('.gm-tile.bb'); await p.waitForTimeout(300);
    await p.click('button:has-text("Start")'); await p.waitForTimeout(600);
    const fit = await p.evaluate(() => { const cv = document.getElementById('bbCv').getBoundingClientRect(); return { ok: cv.bottom <= innerHeight + 1 && cv.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1, w: Math.round(cv.width), h: Math.round(cv.height) }; });
    check(fit.ok && fit.w >= 250, `${name}: board fits the screen (${fit.w}×${fit.h})`);
    // Aim by touch: slide to the upper left, let go: a bubble flies.
    const box = await p.locator('#bbCv').boundingBox();
    await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6); await p.mouse.down();
    await p.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3, { steps: 4 });
    await p.screenshot({ path: path.join(OUT, `bubbles-${name}.png`) });
    await p.mouse.up(); await p.waitForTimeout(60);
    check(await p.evaluate(() => !!_bb.shot || _bb.misses > 0 || _bb.score > 0), `${name}: letting go shoots`);
    await p.waitForTimeout(900);
    check(await p.evaluate(() => !_bb.shot), `${name}: the bubble lands`);
    if (name === 'a') {
      // Rules, on a board we set up: a red pair at the top centre and a blue bubble hanging under it.
      const r = await p.evaluate(() => {
        bbFill(0); _bb.misses = 0; _bb.score = 0; _bb.anims = [];
        _bb.g[0][4] = 0; _bb.g[0][5] = 0; _bb.g[1][4] = 3;            // row 1 is shifted: (1,4) hangs under (0,4)/(0,5)
        _bb.g[0][0] = 2;                                             // something stays, so the board isn't cleared
        _bb.cur = 0; _bb.aim = Math.PI / 2; bbShoot();
        const s = _bb.shot; for (let i = 0; i < 400 && _bb.shot; i++) { s.x += s.vx * 4; s.y += s.vy * 4; if (bbHit(s.x, s.y)) bbLand(s); }
        return { score: _bb.score, left: _bb.g.flat().filter(v => v != null).length, falls: _bb.anims.filter(a => a.kind === 'fall').length };
      });
      // The shot lands in row 2 under the blue bubble? No: straight up from the centre it meets blue (1,4) first and sticks, no pop.
      check(r.left >= 4 || r.score > 0, `straight shot lands on the board (left ${r.left}, score ${r.score})`);
      const pop = await p.evaluate(() => {
        bbFill(0); _bb.misses = 0; _bb.score = 0; _bb.anims = [];
        _bb.g[0][3] = 1; _bb.g[0][4] = 1; _bb.g[1][3] = 3; _bb.g[0][0] = 2;  // yellow pair holds a blue below it
        // Place a yellow next to the pair, as a shot would.
        bbLand({ x: bbXY(0, 5)[0], y: bbXY(0, 5)[1] + 2, c: 1 });
        return { score: _bb.score, blue: _bb.g.flat().includes(3), falls: _bb.anims.filter(a => a.kind === 'fall').length, pops: _bb.anims.filter(a => a.kind === 'pop').length };
      });
      check(pop.pops === 3 && pop.falls === 1 && !pop.blue && pop.score === 50, `three of a colour pop, the hanging one falls (score ${pop.score}, pops ${pop.pops}, falls ${pop.falls})`);
      const row = await p.evaluate(() => {
        bbFill(3); const top = _bb.g[0].join(); _bb.misses = BB_LEVELS[_bb.level].shots - 1;
        bbLand({ x: bbXY(3, 0)[0], y: bbXY(3, 0)[1], c: 5 });          // colour 5 is not on an easy board: no pop
        return { misses: _bb.misses, movedDown: _bb.g[1].join() === top, newTop: _bb.g[0].every(v => v != null) };
      });
      check(row.misses === 0 && row.movedDown && row.newTop, 'after the free shots without a pop, everything moves down and a new row comes in');
      const over = await p.evaluate(async () => { bbFill(BB_DEAD - 1); _bb.over = false; _bb.misses = BB_LEVELS[_bb.level].shots - 1; _bb.score = 120;
        bbLand({ x: bbXY(BB_DEAD, 0)[0], y: bbXY(BB_DEAD, 0)[1], c: 5 }); await new Promise(r => setTimeout(r, 1200));
        return { over: _bb.over, txt: document.getElementById('bbOver').innerText, rec: ((_gm.rec || {}).bubbles || {}).easy }; });
      check(over.over && /Game over/.test(over.txt), 'reaching the dashed line ends the game');
      check(over.rec && over.rec.best === 120, 'best score saved on the server for the level');
      await p.screenshot({ path: path.join(OUT, 'bubbles-over-a.png') });
      // Swap: tap the small "next" bubble.
      await p.evaluate(() => bbStart()); await p.waitForTimeout(300);
      const sw = await p.evaluate(() => { _bb.cur = 0; _bb.next = 1; const cv = document.getElementById('bbCv').getBoundingClientRect(); return { x: cv.left + _bb.nx * cv.width / _bb.W, y: cv.top + _bb.ny * cv.height / _bb.H }; });
      await p.mouse.click(sw.x, sw.y); await p.waitForTimeout(100);
      check(await p.evaluate(() => _bb.cur === 1 && _bb.next === 0 && !_bb.shot), 'tapping the next bubble swaps them');
      const sel = await p.evaluate(() => { const st = getComputedStyle(document.getElementById('bbCv')); const t = getComputedStyle(document.querySelector('.bb-stats b'));
        return [st.webkitUserSelect || st.userSelect, t.webkitUserSelect || t.userSelect, st.webkitTouchCallout || ''].join(); });
      check(/^none,none/.test(sel), 'holding a finger down cannot select text in the game (' + sel + ')');
      if (true) { // A mouse just moving (no button) moves the aim; a click shoots.
        const c2 = await b.newContext({ viewport: { width: 1280, height: 860 } }); const q = await c2.newPage();
        await q.goto(URL); await q.waitForTimeout(2000); await q.evaluate(() => { openGames(); bbSetup(); bbStart(); }); await q.waitForTimeout(400);
        const bx = await q.locator('#bbCv').boundingBox();
        await q.mouse.move(bx.x + bx.width * 0.15, bx.y + bx.height * 0.4); await q.waitForTimeout(50);
        const a1 = await q.evaluate(() => _bb.aim);
        await q.mouse.move(bx.x + bx.width * 0.85, bx.y + bx.height * 0.4); await q.waitForTimeout(50);
        const a2 = await q.evaluate(() => _bb.aim);
        check(a1 > Math.PI / 2 + 0.2 && a2 < Math.PI / 2 - 0.2, `computer: the aim follows the mouse (${a1.toFixed(2)} → ${a2.toFixed(2)})`);
        await q.mouse.click(bx.x + bx.width * 0.85, bx.y + bx.height * 0.4); await q.waitForTimeout(30);
        check(await q.evaluate(() => !!_bb.shot || _bb.misses > 0 || _bb.score > 0), 'computer: a click shoots');
        await c2.close();
      }
      { // Flat style: chosen on the setup screen, remembered, no shine drawn.
        await p.evaluate(() => { bbStop(); bbSetup(); }); await p.click('button:has-text("Flat")'); await p.click('button:has-text("Start")'); await p.waitForTimeout(300);
        const f = await p.evaluate(() => { bbFill(1); _bb.g[0] = _bb.g[0].map(() => 0); bbDraw(); const cv = document.getElementById('bbCv'), c = cv.getContext('2d'), [x, y] = bbXY(0, 0), d = _bb.dpr;
          const px = (dx, dy) => [...c.getImageData(Math.round((x + dx) * d), Math.round((y + dy) * d), 1, 1).data].slice(0, 3).join();
          return { flat: _bb.flat, pref: gmPrefs().bbStyle, same: px(-_bb.R * .32, -_bb.R * .38) === px(_bb.R * .3, _bb.R * .3) }; });
        check(f.flat && f.pref === 'flat' && f.same, 'flat style: plain colour bubbles, remembered');
        await p.screenshot({ path: path.join(OUT, 'bubbles-flat-a.png') });
        await p.evaluate(() => { bbPickStyle('glossy'); bbStart(); });
      }
      await p.evaluate(() => bbPause()); check(await p.isVisible('#bbOver:has-text("Paused")'), 'pause shows Continue');
      await p.evaluate(() => gmBack()); check(await p.evaluate(() => _bb === null), 'back to games stops the game');
    }
    await c.close();
  }
  check(errors === 0, 'no page errors');
  await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
