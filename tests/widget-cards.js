// Widget cards (Dec 2026): the big cards on the Widgets screen can be chosen. Edit → remove,
// move, add, Done; Reset to automatic; the choice is saved on the server, so it survives a
// reload and shows on a second browser; a widget deleted in Manage drops out; 0 cards leaves
// only Edit. Needs a fresh test copy (bash tests/run-local.sh).  node tests/widget-cards.js
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const cards = p => p.evaluate(() => [...document.querySelectorAll('#wsPeeks .ws-peek[data-id]')].map(n => n.dataset.id));
const saved = p => p.evaluate(() => fetch('/api/data').then(r => r.json()).then(d => (d.settings || {}).widgetCards));

async function open(b, opts, look) {
  const c = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest' });
  await c.addInitScript(l => localStorage.setItem('org:look', l), look);
  const p = await c.newPage(); p.errors = 0; p.on('pageerror', e => { p.errors++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(2500);
  await p.click('#bnav [data-v="wid"]'); await p.waitForTimeout(500);
  return p;
}

(async () => {
  const b = await chromium.launch();
  const phone = await open(b, { ...devices['iPhone 13'] }, 'a');
  const p = phone;

  // Automatic, as before: no widgetCards saved = the first four live widgets.
  check((await saved(p)) == null, 'existing data has no card list (automatic)');
  const auto = await p.evaluate(() => wsAutoCards(getWidgets()).map(x => x.w.id));
  check(JSON.stringify(await cards(p)) === JSON.stringify(auto) && auto.length === 4, 'automatic cards unchanged: ' + auto.join(', '));
  check(await p.isVisible('#wsEditBtn'), 'Edit button shown');
  check(!(await p.evaluate(() => document.getElementById('wscreen').innerHTML.includes('\u{1F512}'))), 'no padlock emoji on the screen');
  await p.screenshot({ path: path.join(OUT, 'wcards-auto-a.png') });

  // Edit: remove the first, move the new first one later, add Games.
  await p.click('#wsEditBtn'); await p.waitForTimeout(200);
  check(await p.isVisible('#wsPeeks.editing'), 'edit mode on');
  check(await p.evaluate(() => getComputedStyle(document.querySelector('#wsPeeks.editing .ws-peek')).webkitUserSelect === 'none'), 'long press does not select text');
  const box = await p.locator('.ws-px').first().boundingBox();
  check(box.width >= 44 && box.height >= 44, 'remove button is a 44 px target');
  await p.locator('.ws-px').first().click(); await p.waitForTimeout(100);
  let now = await cards(p);
  check(JSON.stringify(now) === JSON.stringify(auto.slice(1)), 'remove takes the card out');
  await p.locator('.ws-pmove button[aria-label="Move later"]').first().click(); await p.waitForTimeout(100);
  const want = [auto[2], auto[1], auto[3]];
  check(JSON.stringify(await cards(p)) === JSON.stringify(want), 'move later swaps two cards');
  check((await saved(p)) == null, 'nothing saved while editing');
  await p.click('.ws-padd'); await p.waitForTimeout(300);
  const games = await p.evaluate(() => getWidgets().find(w => w.action === 'games').id);
  await p.screenshot({ path: path.join(OUT, 'wcards-pick-a.png') });
  await p.click('#modal .ws-found:has-text("Games")'); await p.waitForTimeout(300);
  want.push(games);
  check(JSON.stringify(await cards(p)) === JSON.stringify(want), 'Add a card adds Games at the end');
  await p.screenshot({ path: path.join(OUT, 'wcards-edit-a.png') });
  await p.click('#wsDone'); await p.waitForTimeout(1500);
  check(JSON.stringify(await saved(p)) === JSON.stringify(want), 'Done saves the list on the server');
  check(JSON.stringify(await cards(p)) === JSON.stringify(want) && !(await p.isVisible('#wsPeeks.editing')), 'Done shows the chosen cards');
  await p.screenshot({ path: path.join(OUT, 'wcards-chosen-a.png') });
  await p.click('#wsPeeks .ws-peek'); await p.waitForTimeout(500);
  check(await p.evaluate(() => document.getElementById('modal').classList.contains('open') || !!document.querySelector('.nt-wrap,.pad-wrap,.gm-wrap')), 'tapping a card opens the widget');
  await p.evaluate(() => { try { closeModal(); } catch (e) {} try { gmClose(); } catch (e) {} document.querySelectorAll('.nt-wrap,.pad-wrap').forEach(e => e.remove()); });

  // Survives a reload.
  await p.reload(); await p.waitForTimeout(2500); await p.click('#bnav [data-v="wid"]'); await p.waitForTimeout(400);
  check(JSON.stringify(await cards(p)) === JSON.stringify(want), 'same cards after a reload');

  // A second browser (computer, Paper look) sees the same; drag with the mouse.
  const pc = await open(b, { viewport: { width: 1280, height: 800 } }, 'b');
  check(JSON.stringify(await cards(pc)) === JSON.stringify(want), 'same cards on a second browser');
  await pc.screenshot({ path: path.join(OUT, 'wcards-chosen-b-desk.png') });
  await pc.click('#wsEditBtn'); await pc.waitForTimeout(200);
  const c0 = await pc.locator('#wsPeeks .ws-peek[data-id]').nth(0).boundingBox(), c2 = await pc.locator('#wsPeeks .ws-peek[data-id]').nth(2).boundingBox();
  await pc.mouse.move(c0.x + c0.width / 2, c0.y + 30); await pc.mouse.down();
  await pc.mouse.move(c2.x + c2.width / 2, c2.y + 30, { steps: 8 });
  await pc.screenshot({ path: path.join(OUT, 'wcards-drag-b-desk.png') });
  await pc.mouse.up(); await pc.waitForTimeout(150);
  const dragged = [want[1], want[2], want[0], want[3]];
  check(JSON.stringify(await cards(pc)) === JSON.stringify(dragged), 'mouse drag moves a card');
  await pc.click('#wsDone'); await pc.waitForTimeout(1500);
  check(JSON.stringify(await saved(pc)) === JSON.stringify(dragged), 'drag order saved');

  // A widget deleted in Manage drops out.
  await pc.evaluate(() => { saveWidgets([...getWidgets(), { id: 'w_test_site', name: 'Test site', url: 'https://example.com', icon: 'ti-external-link' }]); });
  await pc.waitForTimeout(900);
  await pc.click('#wsEditBtn'); await pc.click('.ws-padd'); await pc.waitForTimeout(300);
  await pc.click('#modal .ws-found:has-text("Test site")'); await pc.waitForTimeout(200);
  await pc.click('#wsDone'); await pc.waitForTimeout(1500);
  check((await cards(pc)).includes('w_test_site'), 'a website link can be a card');
  await pc.evaluate(() => { const i = getWidgets().findIndex(w => w.id === 'w_test_site'); delWidget(i); closeModal(); renderWScreen(); });
  await pc.waitForTimeout(1200);
  check(!(await cards(pc)).includes('w_test_site') && (await cards(pc)).length === 4, 'a deleted widget drops out of the cards');

  // Ink look, phone: edit mode screenshot; then remove every card.
  const ink = await open(b, { ...devices['iPhone 13'] }, 'd');
  await ink.click('#wsEditBtn'); await ink.waitForTimeout(200);
  await ink.screenshot({ path: path.join(OUT, 'wcards-edit-d.png') });
  while (await ink.locator('.ws-px').count()) { await ink.locator('.ws-px').first().click(); await ink.waitForTimeout(60); }
  check(await ink.isVisible('.ws-padd'), 'with 0 cards, Add a card is still there while editing');
  await ink.click('#wsDone'); await ink.waitForTimeout(1500);
  check(!(await ink.isVisible('#wsPeeks')) && await ink.isVisible('#wsEditBtn'), '0 cards: the area goes, Edit stays');
  check(JSON.stringify(await saved(ink)) === '[]', '0 cards saved as an empty list');
  await ink.screenshot({ path: path.join(OUT, 'wcards-none-d.png') });

  // 340 px: fits.
  const small = await open(b, { viewport: { width: 340, height: 720 }, hasTouch: true, isMobile: true }, 'a');
  await small.click('#wsEditBtn'); await small.click('.ws-padd'); await small.click('#modal .ws-found >> nth=0'); await small.click('.ws-padd'); await small.click('#modal .ws-found >> nth=0');
  check(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '340 px: nothing wider than the screen while editing');
  await small.screenshot({ path: path.join(OUT, 'wcards-edit-a-340.png') });

  // Reset to automatic.
  await small.click('button:has-text("Reset to automatic")'); await small.waitForTimeout(1500);
  check((await saved(small)) == null, 'Reset saves "automatic"');
  check(JSON.stringify(await cards(small)) === JSON.stringify(auto), 'Reset brings back the automatic cards');

  const errs = [phone, pc, ink, small].reduce((a, x) => a + x.errors, 0);
  check(errs === 0, 'no page errors');
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
