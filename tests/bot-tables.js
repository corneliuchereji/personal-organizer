// Bot widget tables (Dec 2026): Items, one item, Entries and old-style items are tables with a Total
// row, no boxes; they fit a phone without sliding; rows open the item or entry.
// Needs a fresh test copy: bash tests/run-local.sh, then node tests/fake-bot-reports.js fund.
// node tests/bot-tables.js   (adds two entries and an entries report to the test copy)
const path = require('path');
const { chromium, devices } = require('playwright');
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/', OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const now = Date.now(), H = 3600e3, iso = ms => new Date(ms).toISOString();
const j = (u, b, h) => fetch(URL + u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h || {}) }, body: JSON.stringify(b) }).then(async r => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const look = p => p.evaluate(() => ({
  boxes: [...document.querySelectorAll('#btBody .bt-tile, #btBody .bte-card, #btBody .btf-card, #btBody .bt-item')].filter(e => e.offsetParent).length,
  tables: document.querySelectorAll('#btBody .tx').length,
  heads: [...document.querySelectorAll('#btBody .tx')].map(t => [...t.querySelectorAll('th')].map(x => x.innerText).join('|')),
  rows: document.querySelectorAll('#btBody .tx tr.go').length,
  tot: [...document.querySelectorAll('#btBody .tx tr.tot')].map(r => r.innerText.replace(/\s+/g, ' ')),
  fit: [...document.querySelectorAll('#btBody .tx-w')].every(w => w.scrollWidth <= w.clientWidth + 1),
  small: [...document.querySelectorAll('#btBody .tx *')].filter(e => e.children.length === 0 && e.innerText && parseFloat(getComputedStyle(e).fontSize) < 12).length,
}));

(async () => {
  // Two entries: one bought, one waiting.
  const e1 = await j('api/entries', { symbol: 'BTC/EUR', amount: 50, buy: 'now', sell: { targets: ['2x'] } });
  const e2 = await j('api/entries', { symbol: 'AAPL', amount: 30, buy: 'now', sell: { targets: ['2x'] } });
  check(e1.s === 200 && e2.s === 200, 'two entries made (' + e1.s + ', ' + e2.s + (e1.j.error ? ' ' + e1.j.error : '') + ')');
  const rep = await j('api/bot/report', { contract: 2, bot: { id: 'main', name: 'Main', role: 'main', symbol: 'BTC/EUR', timeframe: '1d', market: 'crypto' },
    status: { cash: 89.99, equity: 89.99, budget: 100, mode: 'paper', position: 'cash', runningOn: 'Northflank', dataOrigin: 'live' },
    entries: [{ id: e1.j.id, symbol: 'BTC/EUR', state: 'open', amount: 50, buy: { time: iso(now - 50 * H), price: 64000, qty: 0.00078, cost: 50, fee: 0.1 }, priceNow: 66000, valueNow: 51.48, pnl: 1.38, pnlPct: 0.0276 },
              { id: e2.j.id, symbol: 'AAPL', state: 'waiting', amount: 30, priceNow: 182.4 }] }, { 'X-Bot-Key': 'testbotkey123' });
  check(rep.s === 200, 'entries report accepted');

  const b = await chromium.launch();
  for (const [name, opts, lk] of [['a', devices['iPhone 13'], 'a'], ['b', devices['iPhone 13'], 'b'], ['d-340', { viewport: { width: 340, height: 740 }, isMobile: true, hasTouch: true }, 'd'], ['c-desk', { viewport: { width: 1280, height: 900 } }, 'c']]) {
    const c = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), lk);
    const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(1500);
    await p.evaluate(() => openBot()); await p.waitForTimeout(1500);

    await p.evaluate(() => btMainSet('items')); await p.waitForTimeout(600);
    let L = await look(p);
    check(!L.boxes && L.tables === 2 && L.heads.join(' / ') === 'Items fund|Amount / Item|Cost|Value now|P&L' && L.rows >= 8 && L.fit && !L.small && /Total/.test(L.tot.join()),
      name + ': items as tables, ' + L.rows + ' rows, ' + L.tot.join(' / ') + (L.fit ? '' : ' (too wide)') + (L.boxes ? ' boxes: ' + L.boxes : ''));
    await p.screenshot({ path: path.join(OUT, 'tables-items-' + name + '.png') });
    await p.evaluate(() => { const t = document.querySelectorAll('#btBody .tx')[1]; t.scrollIntoView({ block: 'start' }); }); await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(OUT, 'tables-items2-' + name + '.png') });

    // One item: its buys, cycles and sales.
    await p.evaluate(() => [...document.querySelectorAll('#btBody .tx tr.go')].find(r => /DOGE9/.test(r.innerText)).click()); await p.waitForTimeout(900);
    L = await look(p);
    const ev = await p.evaluate(() => [...document.querySelectorAll('#btBody .tx tbody tr:not(.tot)')].map(r => r.cells[1].innerText.split('\n')[0]));
    check(!L.boxes && L.heads.join() === 'Date|What|Amount|Set aside' && ev.includes('Bought') && ev.filter(x => /cycle/.test(x)).length >= 2 && L.fit && /Result/.test(L.tot.join()),
      name + ': item page table: ' + ev.join(', ') + (L.fit ? '' : ' (too wide)'));
    await p.evaluate(() => document.querySelector('#btBody .tx').scrollIntoView({ block: 'start' })); await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(OUT, 'tables-item-' + name + '.png') });

    await p.evaluate(() => { _btItemPage = null; btMainSet('entries'); }); await p.waitForTimeout(1200);
    L = await look(p);
    check(!L.boxes && L.heads.join() === 'Entry|Amount|Value now|P&L' && L.rows >= 2 && L.fit && /Total/.test(L.tot.join()), name + ': entries table, ' + L.tot.join(' / '));
    await p.screenshot({ path: path.join(OUT, 'tables-entries-' + name + '.png') });
    await p.click('#btBody .tx tr.go'); await p.waitForTimeout(400);
    check(await p.evaluate(() => !!_btEnOpen), name + ': tapping an entry opens it');
    check(errs === 0, name + ': no page errors');
    await c.close();
  }
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
