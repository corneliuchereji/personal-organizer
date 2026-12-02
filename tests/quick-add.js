// Quick add in the + sheet (Dec 2026): typing "dentist Friday 3pm" fills the form (name, date,
// time, group), Save adds the task; offline the words go into Name. Also checks the reader
// behind it (/api/quick-parse, shared with the chat box) on common phrases.
// Needs the test copy running (bash tests/run-local.sh).   node tests/quick-add.js
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const parse = t => fetch(URL + 'api/quick-parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }) }).then(r => r.json());
const bucharest = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' });
const add = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

(async () => {
  const today = bucharest(), tmr = add(today, 1);
  const cases = [
    ['dentist tomorrow 3pm', { name: 'dentist', date: tmr, time: '15:00' }],
    ['call mum tomorrow evening', { name: 'call mum', date: tmr, time: '19:00' }],
    ['gym at 9.30', { name: 'gym', date: today, time: '09:30' }],
    ['Pay electricity bill on 15.12 at 9', { name: 'Pay electricity bill', time: '09:00' }],
    ['add Dentist tomorrow at 15:00', { name: 'Dentist', date: tmr, time: '15:00' }],
    ['buy bread', { name: 'buy bread', date: today }],
  ];
  for (const [t, want] of cases) { const q = await parse(t); check(Object.entries(want).every(([k, v]) => q[k] === v), `reads "${t}" → ${q.name} · ${q.date} · ${q.time}`); }
  const q2 = await parse('car service in 3 days'); check(q2.dateGiven && !q2.timeGiven && q2.group === 'g_car', 'no time given is flagged; car words go to the Car group');

  const b = await chromium.launch(); let errors = 0;
  for (const L of ['a', 'b', 'd']) {
    const c = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 375, height: 812 }, timezoneId: 'Europe/Bucharest' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), L);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    await p.click('#bnav .bn-add'); await p.waitForSelector('#fqa'); await p.waitForTimeout(300);
    check(await p.evaluate(() => document.activeElement && document.activeElement.id === 'fqa'), `look ${L}: + opens with the quick add box ready to type`);
    await p.fill('#fqa', 'Dentist tomorrow 3pm'); await p.press('#fqa', 'Enter'); await p.waitForTimeout(1500);
    const f = await p.evaluate(() => ({ n: fn.value, d: fd.value, t: ft.value, m: fqaMsg.textContent }));
    check(f.n === 'Dentist' && f.d === tmr && f.t === '15:00' && /Check it, then tap Save/.test(f.m), `look ${L}: form filled (${f.n} · ${f.d} · ${f.t})`);
    check(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `look ${L}: fits the screen`);
    await p.screenshot({ path: path.join(OUT, `quick-add-${L}.png`) });
    if (L === 'a') {
      await p.click('.modal .btn.acc:has-text("Save"), button:has-text("Save")'); await p.waitForTimeout(1200);
      check(await p.evaluate(t => S.tasks.some(x => x.name === 'Dentist' && x.date === t && x.time === '15:00'), tmr), 'Save adds the task');
      // Offline: the words go into Name, with a plain message.
      await p.click('#bnav .bn-add'); await p.waitForSelector('#fqa'); await c.setOffline(true);
      await p.fill('#fqa', 'water the plants'); await p.click('.qa-go'); await p.waitForTimeout(700);
      const o = await p.evaluate(() => ({ n: fn.value, m: fqaMsg.textContent }));
      check(o.n === 'water the plants' && /Offline|reach/.test(o.m), 'offline: words go into Name with a plain message');
      await c.setOffline(false);
    }
    await c.close();
  }
  await b.close();
  check(errors === 0, 'no page errors');
  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: quick add');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
