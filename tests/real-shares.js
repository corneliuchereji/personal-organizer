// My shares (Dec 2026): real shares bought in Revolut, typed in, tracked only. Prices from Yahoo
// Finance (faked here), € from BNR (faked), alerts on the server cron, push kind "shares".
// Runs its own copy on :8793 with a fake price service and a fake push sender.
//   node tests/real-shares.js
const fs = require('fs'), path = require('path'), { spawn, execFileSync } = require('child_process');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-shares'), PORT = 8793, HOOK = 8893, URL = 'http://localhost:' + PORT + '/';
const OUT = path.join(__dirname, 'shots'), LOG = path.join(RUN, 'pushes.log'), PX = path.join(RUN, 'px.json'), CALLS = path.join(RUN, 'calls.json');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const near = (a, b, e) => a != null && Math.abs(a - b) <= (e || 0.011);

fs.mkdirSync(RUN, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
// The test copy: fake push sender, and two hooks (run the alert check now, forget cached prices).
let src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/webpush\.sendNotification\(/g, '(global.__fakePush||webpush.sendNotification)(');
src = src.replace('let _sharesCron = cron.schedule', 'global.__sh = { check: () => sharesCheck(), clear: () => _shQuotes.clear(), mcp: (n, a) => mcpCall(n, a || {}) };\nlet _sharesCron = cron.schedule');
fs.writeFileSync(path.join(RUN, 'server.js'), src);
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
seed.pushSubs = [{ endpoint: 'https://fake.example/push/1', keys: { p256dh: 'x', auth: 'y' } }];
seed.settings = Object.assign({}, seed.settings, { botKey: 'testbotkey123' });
fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(seed));
fs.writeFileSync(LOG, ''); fs.writeFileSync(CALLS, '{}');
const setPx = o => fs.writeFileSync(PX, JSON.stringify(Object.assign({ price: 110, prev: 100, open: true }, o)));
setPx({});
fs.writeFileSync(path.join(RUN, 'fake.js'), `
const fs=require('fs'), http=require('http'), nf=require('node-fetch');
const json=o=>new nf.Response(JSON.stringify(o),{status:200,headers:{'content-type':'application/json'}});
const count=k=>{ const c=JSON.parse(fs.readFileSync(__dirname+'/calls.json','utf8')); c[k]=(c[k]||0)+1; fs.writeFileSync(__dirname+'/calls.json',JSON.stringify(c)); };
const BNR='<?xml version="1.0"?><DataSet><Body><Cube date="2026-12-18"><Rate currency="EUR">5.0000</Rate><Rate currency="USD">4.6000</Rate><Rate currency="GBP">5.9000</Rate></Cube></Body></DataSet>';
function chart(sym, u){
  const px=JSON.parse(fs.readFileSync(__dirname+'/px.json','utf8')), now=Math.floor(Date.now()/1000);
  const reg=px.open?{start:now-3600,end:now+3600}:{start:now-20*3600,end:now-13*3600};
  const n=u.includes('range=1d')?60:u.includes('range=5d')?70:u.includes('range=1mo')?22:u.includes('range=1y')?250:120;
  const step=u.includes('range=1d')?300:u.includes('range=5d')?1800:86400;
  const ts=[], cl=[]; for(let i=0;i<n;i++){ ts.push(now-(n-1-i)*step); cl.push(+(px.prev*(0.9+0.2*i/(n-1))+Math.sin(i/3)*2).toFixed(2)); }
  cl[n-1]=px.price;
  return { chart:{ result:[{ meta:{ symbol:sym, currency:'USD', fullExchangeName:'NasdaqGS', longName:'Anthropic, PBC', regularMarketPrice:px.price, chartPreviousClose:px.prev,
    regularMarketTime: px.open?now-60:now-13*3600, currentTradingPeriod:{ regular:reg }, exchangeTimezoneName:'America/New_York' }, timestamp:ts, indicators:{ quote:[{ close:cl }] } }], error:null } };
}
const fake=async (u,o)=>{ u=String(u);
  if(u.includes('finance.yahoo.com/v8/finance/chart/')){ count(u.includes('range=1d&interval=5m')?'quote':'history');
    if(fs.existsSync(__dirname+'/down')) throw new Error('connect ETIMEDOUT');
    return json(chart(decodeURIComponent(u.split('/chart/')[1].split('?')[0]), u)); }
  if(u.includes('finance.yahoo.com/v1/finance/search')){ count('search');
    return json({ quotes:[ { symbol:'ANT', shortname:'Anthropic, PBC', longname:'Anthropic, PBC', exchDisp:'NASDAQ', quoteType:'EQUITY' },
      { symbol:'ANTO', shortname:'Direxion Daily Anthropic Bull 2X', longname:'Direxion Daily Anthropic Bull 2X ETF', exchDisp:'NASDAQ', quoteType:'ETF' },
      { symbol:'ANT.OPT', quoteType:'OPTION' } ] }); }
  if(u.includes('bnr.ro')||u.includes('ecb.europa.eu')){ count('fx'); return new nf.Response(BNR,{status:200}); }
  if(u.includes('open-meteo.com')||u.includes('meteoromania.ro')) throw new Error('not in this test');
  return nf(u,o); };
require.cache[require.resolve('node-fetch')].exports=Object.assign(fake, nf);
global.__fakePush=async (sub,payload)=>{ fs.appendFileSync(__dirname+'/pushes.log', payload+'\\n'); return {}; };
require('./server.js');
http.createServer(async (q,r)=>{ try{ const b=await new Promise(ok=>{ let s=''; q.on('data',c=>s+=c); q.on('end',()=>ok(s?JSON.parse(s):{})); });
  const out = q.url==='/check' ? await global.__sh.check() : q.url==='/clear' ? global.__sh.clear() : q.url==='/mcp' ? await global.__sh.mcp(b.name,b.args) : null;
  r.end(JSON.stringify(out||{})); }catch(e){ r.statusCode=500; r.end(JSON.stringify({error:e.message})); } }).listen(${HOOK});
`);

let srv = null;
async function start(){
  if (srv) { srv.kill(); await wait(400); }
  srv = spawn('node', ['fake.js'], { cwd: RUN, env: { ...process.env, DATA_DIR: RUN, TZ: 'Europe/Bucharest', PORT: String(PORT) }, stdio: ['ignore', fs.openSync(path.join(RUN, 'server.log'), 'a'), 'inherit'] });
  for (let i = 0; i < 60; i++) { try { await fetch(URL + 'api/version'); return; } catch (e) { await wait(250); } }
  throw new Error('test copy did not start');
}
setTimeout(() => { console.log('FAIL took too long'); try { srv.kill(); } catch (e) {} process.exit(1); }, 400000).unref();
const get = async u => (await fetch(URL + u)).json();
const post = async (u, b) => { const r = await fetch(URL + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); const j = await r.json(); j._status = r.status; return j; };
const hook = async (u, b) => (await fetch('http://localhost:' + HOOK + '/' + u, { method: 'POST', body: JSON.stringify(b || {}) })).json();
const pushes = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const calls = () => JSON.parse(fs.readFileSync(CALLS, 'utf8'));
const rev = () => JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'))._rev;
// Run the alert check at a given price: forget cached prices first, empty the push log.
async function at(px){ setPx(px); await hook('clear'); fs.writeFileSync(LOG, ''); const r = await hook('check'); return { fired: r.fired, pushes: pushes() }; }
let HID = null;
const H = v => v.holdings.find(h => h.id === HID);
async function newDay(){   // forget "already alerted today", restart the copy
  execFileSync('node', ['-e', 'const f=process.argv[1],d=JSON.parse(require("fs").readFileSync(f));for(const h of d.shares.holdings)h.lastAlertDay=null;require("fs").writeFileSync(f,JSON.stringify(d))', path.join(RUN, 'data.json')]);
  await start(); HID = (await get('api/shares')).holdings[0].id;
}
async function only(item){   // replace every alert with this one
  const v = await get('api/shares'); for (const a of H(v).alerts) await post('api/shares/delete-alert', { hid: HID, id: a.id });
  return post('api/shares/alert', { hid: HID, item: Object.assign({ mode: 'repeat', margin: 2, oncePerDay: false, marketOnly: true, on: true }, item) });
}

(async () => {
  const b = await chromium.launch(); let errs = 0;
  try {
    await start();
    // Search: shares and funds, nothing else; the 2X fund is marked as a fund.
    let s = await get('api/shares/search?q=anthropic');
    check(s.results.length === 2 && s.results[0].symbol === 'ANT' && s.results[0].type === 'share' && s.results[1].type === 'fund', 'search finds ANT (share) and the 2X fund (fund), no options');
    let r = await post('api/shares/holding', s.results[0]); HID = r.hid;
    check(r.ok && H(r).currency === 'USD' && H(r).name === 'Anthropic, PBC' && H(r).exchange === 'NASDAQ', 'share added: Anthropic, PBC · NASDAQ · USD');
    r = await post('api/shares/holding', s.results[0]);
    check(r.hid === HID && r.holdings.length === 1, 'adding the same share again keeps one');
    // Bad input, plain words.
    r = await post('api/shares/lot', { hid: HID, item: { shares: 'abc', price: 100, date: '2026-12-01' } });
    check(r._status === 400 && /How many shares/.test(r.error), 'bad number of shares: "' + r.error + '"');
    r = await post('api/shares/lot', { hid: HID, item: { shares: 1, price: 100, date: '2099-01-01' } });
    check(r._status === 400 && /not in the future/.test(r.error), 'date in the future refused');
    // Two purchases, part shares, fees in € and $.
    await post('api/shares/lot', { hid: HID, item: { shares: 2, price: 100, date: '2026-11-20', fees: 1, feesCur: 'EUR' } });
    r = await post('api/shares/lot', { hid: HID, item: { shares: '0,5', price: '120', date: '2026-12-01', fees: 0.5, feesCur: 'USD', note: 'dip' } });
    let c = H(r).calc;
    // avg (200+60)/2.5 = 104; fees 1/0.92 + 0.5 = 1.587 $; value 2.5×110 = 275; gain 275 − 260 − 1.587 = 13.41
    check(c.held === 2.5 && c.avg === 104 && c.value === 275 && near(c.gain, 13.41) && near(c.valueEur, 253) && near(c.gainEur, 12.34) && c.dayPct === 10 && near(c.fees, 1.59),
      'maths: 2.5 shares, average $104, value $275 (€253), gain $' + c.gain + ' (€' + c.gainEur + ') after fees, today +10%');
    r = await post('api/shares/sell', { hid: HID, item: { shares: 5, price: 130, date: '2026-12-15' } });
    check(r._status === 400 && /hold 2.5/.test(r.error), 'selling more than held refused: "' + r.error + '"');
    r = await post('api/shares/sell', { hid: HID, item: { shares: 0.5, price: 130, date: '2026-12-15' } });
    c = H(r).calc;
    // realised 0.5×(130−104) − 1.587×0.5/2.5 = 12.68
    check(c.held === 2 && near(c.realised, 12.68) && near(r.totals.realisedEur, 11.67) && near(r.totals.valueEur, 202.4), 'sold 0.5: 2 left, realised $' + c.realised + ' (€' + r.totals.realisedEur + ')');
    r = await post('api/shares/delete-lot', { hid: HID, id: H(r).lots[1].id });
    check(r._status === 200 && H(r).lots.length === 1, 'deleting a purchase that still leaves enough shares works');
    await post('api/shares/lot', { hid: HID, item: { shares: 0.5, price: 120, date: '2026-12-01', fees: 0.5, feesCur: 'USD' } });

    // Prices are kept in memory: three page loads, one price download.
    await hook('clear'); const q0 = calls().quote || 0;
    await get('api/shares'); await get('api/shares'); await get('api/shares');
    check((calls().quote || 0) - q0 === 1, 'three loads, one price download (memory cache)');
    // Server-owned: not in /api/data, survives a browser save, in the backup.
    const pub = await get('api/data');
    check(!('shares' in pub), '/api/data does not carry the shares');
    await post('api/data', { ...pub, shares: { holdings: [] } });
    check((await get('api/shares')).holdings.length === 1, 'a browser save cannot wipe My shares');
    const bk = await get('api/backup');
    check(bk.shares && bk.shares.holdings[0].symbol === 'ANT', 'the backup includes My shares');

    // ALERTS
    // 1. From my price, up 10%, every time with a 2-point margin (avg 104 → fires at 114.40).
    r = await only({ kind: 'mine', dir: 'up', value: 10 });
    check(r.ok, 'alert saved: up 10% from my price');
    let a = await at({ price: 110 }); check(a.fired === 0 && !a.pushes.length, '110: nothing');
    const rv = rev(); a = await at({ price: 111 }); await get('api/shares');
    check(rev() === rv, 'price checks and page loads save nothing');
    a = await at({ price: 115 });
    const p1 = a.pushes[0] || {};
    check(a.fired === 1 && p1.title === 'Anthropic, PBC is up 11% from your price ($104.00 → $115.00)' && p1.body === 'Your 2 shares: €211.60.' && p1.data.kind === 'shares' && p1.data.tab === 'shares' && p1.data.item === HID,
      '115: "' + p1.title + '" / "' + p1.body + '"');
    a = await at({ price: 116 }); check(a.fired === 0, 'still above: not again');
    a = await at({ price: 113 }); check(a.fired === 0, '113 (8.7%): still within the margin, not re-armed');
    a = await at({ price: 112 }); check(a.fired === 0 && H(await get('api/shares')).alerts[0].armed === true, '112 (7.7%): re-armed, no push');
    a = await at({ price: 115 }); check(a.fired === 1, 'up again: second push');
    const al = await get('api/alerts');
    check(al.active.some(x => x.kind === 'shares' && x.tab === 'shares' && /up 11%/.test(x.title)), 'the alert is in the bell');
    // 2. Price below $100, once: fires and switches itself off.
    await only({ kind: 'level', dir: 'down', value: 100, mode: 'once' });
    a = await at({ price: 99, prev: 101 });
    let al1 = H(await get('api/shares')).alerts[0];
    check(a.fired === 1 && a.pushes[0].title === 'Anthropic, PBC went below $100.00 (now $99.00)' && al1.on === false && al1.lastFiredAt, 'below $100 once: "' + (a.pushes[0] || {}).title + '", then off');
    a = await at({ price: 95, prev: 101 }); check(a.fired === 0, 'once means once');
    // 3. In one day, either way, 5%.
    await only({ kind: 'day', dir: 'either', value: 5 });
    a = await at({ price: 94, prev: 100 });
    check(a.fired === 1 && a.pushes[0].title === 'Anthropic, PBC fell 6% today ($100.00 → $94.00)', 'day move: "' + (a.pushes[0] || {}).title + '"');
    await only({ kind: 'day', dir: 'up', value: 5 });
    a = await at({ price: 94, prev: 100 }); check(a.fired === 0, 'day move up only: a fall does not count');
    // 4. From a starting point: start price is the price when it was set.
    setPx({ price: 100, prev: 100 }); await hook('clear');
    r = await only({ kind: 'start', dir: 'either', value: 5 });
    check(H(r).alerts[0].startPrice === 100, 'starting point remembered: $100');
    a = await at({ price: 106, prev: 100 });
    check(a.fired === 1 && a.pushes[0].title === 'Anthropic, PBC is up 6% since you set this alert ($100.00 → $106.00)', 'from start: "' + (a.pushes[0] || {}).title + '"');
    // 5. My value in €.
    await only({ kind: 'value', dir: 'up', value: 200, name: 'Big enough' });
    a = await at({ price: 110, prev: 100 });   // 2 × 110 × 0.92 = €202.40
    check(a.fired === 1 && a.pushes[0].title === 'Your Anthropic, PBC shares are worth €202.40 (more than €200.00)' && /Big enough/.test(a.pushes[0].body), 'value: "' + (a.pushes[0] || {}).title + '"');
    await only({ kind: 'value', dir: 'down', value: 150 });
    a = await at({ price: 110 }); check(a.fired === 0, 'value below €150: not yet');
    // Market closed: waits (by default); "any time" fires.
    await only({ kind: 'level', dir: 'up', value: 105 });
    a = await at({ price: 110, open: false }); check(a.fired === 0, 'market closed: waits');
    await only({ kind: 'level', dir: 'up', value: 105, marketOnly: false });
    a = await at({ price: 110, open: false }); check(a.fired === 1, 'market closed, "only while open" off: fires');
    // At most one a day for the company.
    await newDay();
    let v = await get('api/shares'); for (const x of H(v).alerts) await post('api/shares/delete-alert', { hid: HID, id: x.id });
    await post('api/shares/alert', { hid: HID, item: { kind: 'level', dir: 'up', value: 105 } });
    await post('api/shares/alert', { hid: HID, item: { kind: 'day', dir: 'up', value: 5 } });
    a = await at({ price: 110, prev: 100 }); check(a.fired === 1, 'two alerts hit, once a day: one push');
    await post('api/shares/alert-on', { hid: HID, id: H(await get('api/shares')).alerts[0].id, on: false });
    await post('api/shares/alert-on', { hid: HID, id: H(await get('api/shares')).alerts[0].id, on: true });
    a = await at({ price: 110, prev: 100 }); check(a.fired === 0, 'later the same day: none');
    // Kind turned off / quiet hours: in the bell, no push.
    await only({ kind: 'level', dir: 'up', value: 105 });
    // a new day for the once-a-day rule
    await newDay();
    await post('api/notify', { off: { shares: true } });
    a = await at({ price: 110 });
    check(a.fired === 1 && a.pushes.length === 0, 'kind "My shares price alerts" off: no push (still in the bell)');
    await post('api/notify', { off: {} });
    const nowH = new Date().toLocaleTimeString('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', hour12: false }) | 0;
    const hh = n => String((n + 24) % 24).padStart(2, '0') + ':00';
    await post('api/notify', { quiet: true, quietFrom: hh(nowH - 1), quietTo: hh(nowH + 2) });
    await newDay();
    await only({ kind: 'level', dir: 'up', value: 105 });
    a = await at({ price: 110 });
    check(a.fired === 1 && a.pushes.length === 0, 'quiet hours: held, not sent now');
    await post('api/notify', { quiet: false, off: {} });
    // Price service down: no alert on an old price, plain message on the page.
    fs.writeFileSync(path.join(RUN, 'down'), '1'); await hook('clear');
    v = await get('api/shares');
    check(H(v).error && !/ETIMEDOUT|node-fetch|request to/i.test(H(v).error) && H(v).calc.price == null, 'price service down: plain message "' + H(v).error + '"');
    fs.unlinkSync(path.join(RUN, 'down'));
    // Test button and the connector.
    fs.writeFileSync(LOG, ''); r = await post('api/shares/test', { hid: HID });
    check(r.sent === 1 && /^Test: Anthropic, PBC/.test(pushes()[0].title), 'test alert: "' + (pushes()[0] || {}).title + '"');
    const m = await hook('mcp', { name: 'shares_status' });
    const mt = JSON.parse(m.content[0].text);
    check(mt.shares[0].symbol === 'ANT' && mt.shares[0].held === 2 && /tracked only/.test(mt.note), 'connector: shares_status reads the shares');

    // THE PAGE: bots connected, look a/b/d, phone, 340 px, computer.
    execFileSync('node', [path.join(__dirname, 'fake-bot-reports.js'), 'fund', String(PORT)], { stdio: 'ignore' });
    await only({ kind: 'mine', dir: 'up', value: 10, name: 'Take profit' });
    await post('api/shares/alert', { hid: HID, item: { kind: 'day', dir: 'either', value: 5, mode: 'once' } });
    setPx({ price: 110, prev: 100, open: true }); await hook('clear');
    const views = [['a', { ...devices['iPhone 13'] }], ['b', { ...devices['iPhone 13'] }], ['d', { ...devices['iPhone 13'] }],
      ['a-340', { viewport: { width: 340, height: 740 }, hasTouch: true, isMobile: true }], ['c-desk', { viewport: { width: 1280, height: 860 } }]];
    for (const [name, opts] of views) {
      const ctx = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
      await ctx.addInitScript(l => { localStorage.setItem('org:look', l); localStorage.setItem('org:btTab', 'overview'); }, name[0]);
      const p = await ctx.newPage(); p.on('pageerror', e => { errs++; console.log('PAGE ERROR', name, e.message); });
      await p.goto(URL); await p.waitForTimeout(1500);
      await p.evaluate(() => openBot()); await p.waitForTimeout(1800);
      const sum = await p.evaluate(() => { const s = document.querySelector('.ms-sum'); return s && s.innerText.replace(/\s+/g, ' '); });
      check(sum && /My shares/.test(sum) && /€202\.40/.test(sum), name + ': overview card "' + sum + '"');
      if (name === 'a') { await p.evaluate(() => document.querySelector('.ms-sum').scrollIntoView({ block: 'center' })); await p.waitForTimeout(200); await p.screenshot({ path: path.join(OUT, 'shares-overview-a.png') }); }
      await p.evaluate(() => btMainSet('shares')); await p.waitForTimeout(800);
      const list = await p.evaluate(() => ({ real: !!document.querySelector('.ms-real'), fit: [...document.querySelectorAll('.tx-w')].every(w => w.scrollWidth <= w.clientWidth + 1), rows: document.querySelectorAll('.tx tr.go').length, tot: document.querySelector('.tx tr.tot').innerText.replace(/\s+/g, ' '), fits: document.documentElement.scrollWidth <= innerWidth + 1 }));
      check(list.real && list.fit && list.rows === 1 && /€202\.40/.test(list.tot) && list.fits, name + ': list "' + list.tot + '"' + (list.fits ? '' : ' (too wide)'));
      await p.screenshot({ path: path.join(OUT, 'shares-list-' + name + '.png') });
      await p.click('.tx tr.go'); await p.waitForTimeout(1800);
      const pg = await p.evaluate(() => ({ chart: !!document.querySelector('#msChart canvas'), als: document.querySelectorAll('.ms-al').length, mkt: document.querySelector('.ms-mkt').innerText,
        fits: document.documentElement.scrollWidth <= innerWidth + 1, small: [...document.querySelectorAll('#btBody *')].filter(e => !e.closest('.btd-nav,#msChart,.bt-honest') && e.children.length === 0 && e.innerText && e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 12).map(e => e.className + ':' + e.innerText.slice(0, 12)).slice(0, 4),
        taps: [...document.querySelectorAll('#btBody .ms-ib,#btBody .ms-sw,#btBody .ms-rng button')].filter(e => e.getBoundingClientRect().height < 36).length }));
      // The share page is a table of purchases and sales with a Total row (no boxes).
      const tb = await p.evaluate(() => ({ boxes: document.querySelectorAll('.ms-nums').length, rows: document.querySelectorAll('.tx tr.go').length, tot: (document.querySelector('.tx tr.tot') || {}).innerText || '', heads: [...document.querySelectorAll('.tx th')].map(t => t.innerText).join('|'),
        fit: [...document.querySelectorAll('.tx-w')].every(w => w.scrollWidth <= w.clientWidth + 1), tall: [...document.querySelectorAll('.tx tr.go')].every(r => r.getBoundingClientRect().height >= 44) }));
      check(!tb.boxes && tb.rows >= 2 && /Total/.test(tb.tot) && tb.heads === 'Date|Amount|Value now|Gain/loss' && tb.fit && tb.tall, name + ': transactions table, ' + tb.rows + ' rows, total "' + tb.tot.replace(/\s+/g, ' ') + '"');
      check(pg.chart && pg.als === 2 && /Market open/.test(pg.mkt) && pg.fits && !pg.small.length && pg.taps === 0, name + ': share page with chart, 2 alerts, "' + pg.mkt + '"' + (pg.small.length ? ' small text: ' + pg.small.join(', ') : '') + (pg.fits ? '' : ' (too wide)'));
      await p.screenshot({ path: path.join(OUT, 'shares-page-' + name + '.png') });
      if (name === 'a' || name === 'b' || name === 'c-desk') {
        await p.evaluate(() => document.querySelector('.ms-als').scrollIntoView({ block: 'start' })); await p.waitForTimeout(200);
        await p.screenshot({ path: path.join(OUT, 'shares-alerts-' + name + '.png') });
        await p.evaluate(() => msEdit('alert')); await p.waitForTimeout(300);
        await p.fill('.bte-form input[aria-label="Amount"]', '12'); await p.waitForTimeout(150);
        const prev = await p.evaluate(() => document.getElementById('msPrev').innerText);
        check(/Up 12% or more from my price \(\$116\.48\)/.test(prev), name + ': alert form preview "' + prev + '"');
        await p.screenshot({ path: path.join(OUT, 'shares-form-' + name + '.png') });
        await p.evaluate(() => msEdit('lot')); await p.waitForTimeout(300);
        // He may know only what he paid in total: the price per share is worked out, and back.
        await p.fill('#msSharesIn', '4'); await p.fill('#msTotalIn', '500'); await p.waitForTimeout(100);
        const lk1 = await p.evaluate(() => [document.getElementById('msPriceIn').value, _msForm.price]);
        await p.fill('#msPriceIn', '110'); await p.waitForTimeout(100);
        const lk2 = await p.evaluate(() => document.getElementById('msTotalIn').value);
        await p.fill('#msSharesIn', '2'); await p.waitForTimeout(100);
        const lk3 = await p.evaluate(() => document.getElementById('msTotalIn').value);
        check(lk1[0] === '125' && lk1[1] === '125' && lk2 === '440' && lk3 === '220', name + ': total ↔ price per share: ' + lk1[0] + ', ' + lk2 + ', ' + lk3);
        await p.fill('#msPriceIn', ''); await p.fill('#msSharesIn', '4'); await p.fill('#msTotalIn', '500'); await p.waitForTimeout(100);
        await p.screenshot({ path: path.join(OUT, 'shares-lot-' + name + '.png') });
      }
      if (name === 'a') {
        // Add a share from the page: search → choose → purchase form.
        await p.evaluate(() => { _msOpen = null; msNew(); }); await p.waitForTimeout(200);
        await p.fill('#msQ', 'anthropic'); await p.waitForTimeout(1200);
        const rs = await p.evaluate(() => [...document.querySelectorAll('.ms-row')].map(e => e.innerText.replace(/\s+/g, ' ')));
        check(rs.length === 2 && /Share$/.test(rs[0]) && /Fund$/.test(rs[1]), 'page search: ' + rs.join(' | '));
        await p.screenshot({ path: path.join(OUT, 'shares-search-a.png') });
      }
      await ctx.close();
    }
    // Not connected: My shares still opens.
    const ctx = await b.newContext({ timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' }); const p = await ctx.newPage();
    await p.goto(URL); await p.waitForTimeout(1200);
    check(await p.evaluate(() => NOTIFY_GROUPS.some(g => g[1].some(k => k[0] === 'shares'))), 'Settings lists "My shares price alerts" to turn off');
    await p.evaluate(async () => { _bt = { connected: false }; _btMain = 'shares'; showModal('Trading bot', '<div id="btBody"></div>', ''); await msLoad(); btRender(); });
    check(await p.evaluate(() => !!document.querySelector('.ms-real') && document.querySelectorAll('.tx tr.go').length === 1), 'no bot connected: My shares still opens');
    await ctx.close();
  } catch (e) { check(false, 'error: ' + e.stack); }
  check(errs === 0, 'no page errors');
  await b.close(); try { srv.kill(); } catch (e) {}
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
