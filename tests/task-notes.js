// Tidy task notes (Dec 2026): on the card a note shows at most 2 lines; a long note gets a
// Details button that opens it grouped by day, time first (the weekly report's note was one
// unreadable block). Needs the test copy running (bash tests/run-local.sh).  node tests/task-notes.js
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const NOTE = 'Luni 07.12 – Plata chirie 1150 lei (06:00) Luni 07.12 – 🛒 Shopping · Dedeman Lugoj · 1 item (18:00) Marți 08.12 – Zeciuala (06:00) Joi 10.12 – Plata factura Digi (07:00) Duminică 13.12 – pune telefonul pe silențios (09:00) SPORT: Luni 07.12 – Serie A (19:30) Luni 07.12 – Primera Division (22:00) Marți 08.12 – Elveția – România (Grupa B) (18:30) Sâmbătă 12.12 – Poli Timișoara vs CSM Slatina (11:00)';

(async () => {
  const b = await chromium.launch(); let errors = 0;
  for (const L of ['a', 'b', 'd']) {
    const c = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 375, height: 812 }, timezoneId: 'Europe/Bucharest' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), L);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    await p.evaluate(n => { S.tasks.push({ id: 'tn1', name: 'Săptămâna aceasta: 6 task-uri', date: TODAY, time: '06:00', group: S.groups[0].id, freq: 'none', priority: 'normal', notes: n, done: false }); renderAll(); }, NOTE);
    await p.waitForTimeout(500);
    const card = p.locator('.ecard[data-ev="tn1"]').first();
    await card.scrollIntoViewIfNeeded(); await card.tap(); await p.waitForTimeout(300);
    const h = await card.locator('.ec-notes').evaluate(e => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight));
    check(h <= 2.2, `look ${L}: card note stays at 2 lines after a tap (${h.toFixed(1)})`);
    await card.screenshot({ path: path.join(OUT, `task-notes-card-${L}.png`) });
    await card.locator('button:has-text("Details")').click(); await p.waitForTimeout(400);
    const v = await p.evaluate(() => ({ days: [...document.querySelectorAll('#modal .nv-dh')].map(e => e.textContent), rows: document.querySelectorAll('#modal .nv-row').length, secs: [...document.querySelectorAll('#modal .nv-sec')].map(e => e.textContent), first: document.querySelector('#modal .nv-row') && document.querySelector('#modal .nv-row').innerText }));
    check(v.rows === 9 && v.secs.join() === 'Sport' && v.days[0] === 'Luni 07.12' && /^06:00\s+Plata chirie 1150 lei$/.test(v.first), `look ${L}: details grouped (${v.rows} items, days ${v.days.join(' | ')}, sections ${v.secs})`);
    check(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `look ${L}: fits the screen`);
    await p.screenshot({ path: path.join(OUT, `task-notes-${L}.png`) });
    await c.close();
  }
  // Plain short notes keep working and get no Details button.
  const c = await b.newContext({ viewport: { width: 375, height: 812 } }); const p = await c.newPage();
  await p.goto(URL); await p.waitForTimeout(2000);
  const plain = await p.evaluate(() => notesViewHtml('Ask about winter tyres\nhttps://example.com'));
  check(/nv-p/.test(plain) && /href="https:\/\/example.com"/.test(plain), 'plain notes stay as text, links still work');
  check(await p.evaluate(() => !document.querySelector('.ecard[data-ev="t2"] button') || !/Details/.test(document.querySelector('.ecard[data-ev="t2"]').innerText)), 'short note: no Details button');
  check(errors === 0, 'no page errors');
  await b.close(); console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
