// Repeat days and "until" (Dec 2026): a daily task can run only on chosen weekdays and stop on a
// chosen day. Checks the form (all looks, phone width), saving, the card label, and that the
// task shows only on the right days (page and server agree).
// Needs the test copy running (bash tests/run-local.sh).   node tests/repeat-days.js
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };

(async () => {
  const b = await chromium.launch(); let errors = 0;
  for (const L of ['a', 'b', 'c', 'd']) {
    const c = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 375, height: 812 }, timezoneId: 'Europe/Bucharest' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), L);
    const p = await c.newPage(); p.on('pageerror', e => { errors++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    await p.click('#bnav .bn-add'); await p.waitForSelector('#fn'); await p.waitForTimeout(300);
    check(!(await p.isVisible('#frepeat')), `look ${L}: no repeat options while "No repeat"`);
    await p.fill('#fn', 'Gym ' + L); await p.fill('#fd', '2026-12-07');
    await p.selectOption('#fr', 'weekly');
    check(await p.isVisible('#funtil') && !(await p.isVisible('#fdays')), `look ${L}: weekly shows "Until" only`);
    await p.selectOption('#fr', 'daily');
    check(await p.isVisible('#fdays') && (await p.$$('#fdays input:checked')).length === 7, `look ${L}: daily shows all 7 days ticked`);
    await p.click('button:has-text("Weekdays")');
    check((await p.$$eval('#fdays input:checked', a => a.map(i => i.value).join())) === '1,2,3,4,5', `look ${L}: "Weekdays" ticks Mon–Fri`);
    const h = await p.$eval('#fdays .rem-chip span', e => e.getBoundingClientRect().height);
    const row = await p.$$eval('#fdays .rem-chip', a => new Set(a.map(e => Math.round(e.getBoundingClientRect().top))).size); check(row === 1, `look ${L}: all 7 days on one line`);
    check(h >= 44, `look ${L}: day chips are ${Math.round(h)} px tall`);
    await p.fill('#funtil', '2026-12-18');
    check(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `look ${L}: fits the screen`);
    await p.$eval('#fdays', e => e.scrollIntoView({ block: 'center' }));
    await p.screenshot({ path: path.join(OUT, `repeat-days-${L}.png`) });
    if (L === 'a') {
      await p.click('#modal button:has-text("Save")'); await p.waitForTimeout(1500);
      const t = await p.evaluate(() => S.tasks.find(x => x.name === 'Gym a'));
      check(t && t.freq === 'daily' && t.days.join() === '1,2,3,4,5' && t.until === '2026-12-18', 'saved with days and until');
      const on = await p.evaluate(() => ['2026-12-06','2026-12-07','2026-12-12','2026-12-15','2026-12-18','2026-12-21'].map(d => matchesDate(S.tasks.find(x => x.name === 'Gym a'), d)).join());
      check(on === 'false,true,false,true,true,false', 'page shows it Mon–Fri, 7–18 Dec only (' + on + ')');
      check(await p.evaluate(() => repeatLabel(S.tasks.find(x => x.name === 'Gym a'))) === 'weekdays until 18 Dec', 'card label reads "weekdays until 18 Dec"');
      // Edit: form opens with the saved choices; turning repeat off clears them.
      await p.evaluate(() => editTask(S.tasks.find(x => x.name === 'Gym a').id)); await p.waitForTimeout(400);
      check((await p.$$eval('#fdays input:checked', a => a.map(i => i.value).join())) === '1,2,3,4,5' && await p.inputValue('#funtil') === '2026-12-18', 'edit form shows saved days and until');
      await p.fill('#funtil', '2026-12-01'); await p.evaluate(() => { window.__al = ''; window.alert = m => { window.__al = m; }; });
      await p.click('#modal button:has-text("Save")'); await p.waitForTimeout(300);
      check(/before the start/.test(await p.evaluate(() => window.__al)) && await p.evaluate(() => S.tasks.some(x => x.name === "Gym a")), 'until before start is refused, task kept');
      await p.fill('#funtil', '2026-12-18'); await p.click('button:has-text("Every day")');
      await p.click('#modal button:has-text("Save")'); await p.waitForTimeout(1500);
      const t2 = await p.evaluate(() => S.tasks.find(x => x.name === 'Gym a'));
      check(t2 && !t2.days && t2.until === '2026-12-18', 'every day stores no day list');
      await p.evaluate(() => editTask(S.tasks.find(x => x.name === 'Gym a').id)); await p.waitForTimeout(400);
      await p.selectOption('#fr', 'none'); await p.click('#modal button:has-text("Save")'); await p.waitForTimeout(1500);
      const t3 = await p.evaluate(() => S.tasks.find(x => x.name === 'Gym a'));
      check(t3 && t3.freq === 'none' && !t3.until && !t3.days, 'no repeat clears days and until');
    }
    await c.close();
  }
  check(errors === 0, 'no page errors');
  await b.close();
  // Server side (reminders, briefings, connector) uses its own copy of the rule.
  const fs = require('fs'); const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const fn = src.match(/function matchesDate\(ev, ds\) \{[\s\S]*?\n\}/)[0];
  const m = new Function(fn + '; return matchesDate;')();
  const ev = { date: '2026-12-07', freq: 'daily', days: [1, 2, 3, 4, 5], until: '2026-12-18' };
  const got = ['2026-12-06','2026-12-07','2026-12-12','2026-12-15','2026-12-18','2026-12-21'].map(d => m(ev, d)).join();
  check(got === 'false,true,false,true,true,false', 'server agrees (' + got + ')');
  check(m({ date: '2026-12-07', freq: 'daily' }, '2027-05-01') && m({ date: '2026-12-07', freq: 'weekly' }, '2026-12-14'), 'old tasks without days/until repeat as before');
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
