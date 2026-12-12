// Sideways rows with a mouse (Dec 2026): on a computer the hour-by-hour and 7-day forecast rows
// (and other sideways rows) can be dragged with the mouse and slid with the wheel; a drag doesn't
// count as a click. Needs the test copy running (bash tests/run-local.sh).  node tests/mouse-rows.js
const path = require('path');
const { chromium } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 860 } }); let errors = 0;
  p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(3000);
  // A sideways row like the forecast ones, with items you can click.
  await p.evaluate(() => { const d = document.createElement('div'); d.id = 'hrow'; d.className = 'wx-hours';
    d.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;z-index:99999;background:#222';
    d.innerHTML = Array.from({ length: 30 }, (_, i) => '<button style="flex:none;width:60px;height:60px" onclick="window.__clicked=' + i + '">' + i + '</button>').join('');
    document.body.appendChild(d); window.__clicked = null; });
  await p.mouse.move(250, 50); await p.mouse.down(); await p.mouse.move(150, 52, { steps: 5 }); await p.mouse.move(80, 52, { steps: 5 }); await p.mouse.up();
  const r1 = await p.evaluate(() => ({ left: document.getElementById('hrow').scrollLeft, clicked: window.__clicked }));
  check(r1.left > 150, `dragging with the mouse slides the row (${r1.left}px)`);
  check(r1.clicked === null, 'letting go after a drag does not click the item under the mouse');
  await p.locator('#hrow button', { hasText: /^6$/ }).click(); check(await p.evaluate(() => window.__clicked !== null), 'a plain click still works');
  const before = await p.evaluate(() => document.getElementById('hrow').scrollLeft);
  await p.mouse.move(150, 50); await p.mouse.wheel(0, 300); await p.waitForTimeout(200);
  const after = await p.evaluate(() => document.getElementById('hrow').scrollLeft);
  check(after > before + 100, `the mouse wheel slides the row (${before} → ${after})`);
  await p.evaluate(() => document.getElementById('hrow').remove());
  // The real forecast rows, when the weather has loaded.
  // The test copy can't fetch the weather, so the rows get sample hours and days (like the real ones).
  await p.evaluate(() => { document.getElementById('wxDrop').classList.add('open');
    document.getElementById('wxHours').innerHTML = Array.from({ length: 24 }, (_, i) => '<div class="wx-day" style="width:62px" onclick="window.__hr=' + i + '">' + String(i).padStart(2, '0') + ':00<br>-1°</div>').join('');
    document.getElementById('wxDays').innerHTML = Array.from({ length: 7 }, (_, i) => '<div class="wx-day">Day ' + i + '<br>4°</div>').join(''); window.__hr = null; });
  await p.waitForTimeout(1500);
  const rows = await p.evaluate(() => ['wxHours', 'wxDays'].map(id => { const e = document.getElementById(id); return e && e.offsetParent ? { id, over: e.scrollWidth - e.clientWidth } : { id, over: -1 }; }));
  for (const r of rows) {
    if (r.over <= 0) { console.log('skip ' + r.id + ': not shown or nothing to slide (weather may not load here)'); continue; }
    const bx = await p.locator('#' + r.id).boundingBox();
    await p.mouse.move(bx.x + bx.width - 40, bx.y + bx.height / 2); await p.mouse.down(); await p.mouse.move(bx.x + 40, bx.y + bx.height / 2, { steps: 8 }); await p.mouse.up();
    const l = await p.evaluate(id => document.getElementById(id).scrollLeft, r.id);
    check(l > 50, `${r.id}: drag slides the forecast row (${l}px)`);
    if (r.id === 'wxHours') check(await p.evaluate(() => window.__hr === null), 'wxHours: the drag did not open an hour');
  }
  await p.screenshot({ path: path.join(OUT, 'mouse-rows.png') });
  check(errors === 0, 'no page errors');
  await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
