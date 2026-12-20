// Widget search (Dec 2026): on a computer the browser's password manager put the saved sign-in
// name ("organizer") into the Widgets search box. The box must keep only what he typed.
// Needs a test copy (bash tests/run-local.sh).  node tests/widget-search.js
const path = require('path');
const { chromium } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const hasTasks = p => p.evaluate(() => /Tasks/.test(document.getElementById('wscreen').innerText) && !!document.getElementById('wsQ').value);

(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Europe/Bucharest' });
  const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(2500);
  await p.click('#bnav [data-v="wid"]'); await p.waitForTimeout(500);
  const val = () => p.$eval('#wsQ', i => i.value);

  const attrs = await p.$eval('#wsQ', i => [i.type, i.name, i.autocomplete].join(','));
  check(attrs === 'search,widget-search,off', 'search box is a plain search field: ' + attrs);

  // Autofill with an event (Chrome / Edge): not an InputEvent.
  await p.$eval('#wsQ', i => { i.value = 'organizer'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await p.waitForTimeout(100);
  check((await val()) === '', 'autofill "organizer" is taken out at once');
  check(!(await hasTasks(p)), 'widgets list shown, not tasks');

  // Silent fill (no event), box not focused.
  await p.$eval('#wsQ', i => { i.blur(); i.value = 'organizer'; });
  await p.evaluate(() => renderWScreen()); await p.$eval('#wsQ', i => { i.value = 'organizer'; });
  await p.waitForTimeout(800);
  check((await val()) === '', 'silent fill is put back to empty');

  // Real typing works and survives a redraw.
  await p.click('#wsQ'); await p.keyboard.type('backup'); await p.waitForTimeout(200);
  check((await val()) === 'backup', 'typing works');
  await p.evaluate(() => renderWScreen()); await p.waitForTimeout(800);
  check((await val()) === 'backup', 'typed text kept after a redraw');
  await p.screenshot({ path: path.join(OUT, 'wsearch-typed.png') });

  // Clearing works.
  await p.click('#wsQ'); await p.keyboard.press('Control+A'); await p.keyboard.press('Backspace'); await p.waitForTimeout(200);
  check((await val()) === '', 'clearing works');
  await p.evaluate(() => renderWScreen()); await p.waitForTimeout(800);
  check((await val()) === '', 'still empty after a redraw');
  await p.screenshot({ path: path.join(OUT, 'wsearch-empty.png') });

  check(errs === 0, 'no page errors');
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
