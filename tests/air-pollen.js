// Air quality and pollen (Dec 2026): /api/weather carries `air` (Copernicus CAMS through
// Open-Meteo), the forecast shows Air and Pollen tiles, and an 08:00 push (kind "air") comes on
// days with poor air or high pollen. Runs its own copy on :8792 with fake Open-Meteo answers
// and a fake push sender.  node tests/air-pollen.js
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-air'), PORT = 8792, URL = 'http://localhost:' + PORT + '/';
const OUT = path.join(__dirname, 'shots'), LOG = path.join(RUN, 'pushes.log');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

fs.mkdirSync(RUN, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
fs.writeFileSync(path.join(RUN, 'server.js'), fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/webpush\.sendNotification\(/g, '(global.__fakePush||webpush.sendNotification)('));
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
seed.pushSubs = [{ endpoint: 'https://fake.example/push/1', keys: { p256dh: 'x', auth: 'y' } }];
fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(seed));
fs.writeFileSync(LOG, ''); fs.writeFileSync(path.join(RUN, 'mode'), 'winter'); fs.writeFileSync(path.join(RUN, 'air-calls'), '0');
fs.writeFileSync(path.join(RUN, 'fake.js'), `
const fs=require('fs'), nf=require('node-fetch');
const json=o=>new nf.Response(JSON.stringify(o),{status:200,headers:{'content-type':'application/json'}});
const localNow=()=>new Date(new Date().toLocaleString('en-US',{timeZone:'Europe/Bucharest'}));
const p2=n=>String(n).padStart(2,'0');
function days(){ const d=localNow(); return [0,1].map(n=>{const x=new Date(d); x.setDate(d.getDate()+n); return x.getFullYear()+'-'+p2(x.getMonth()+1)+'-'+p2(x.getDate());}); }
function hoursOf(ds){ const h=[]; ds.forEach(t=>{ for(let i=0;i<24;i++) h.push(t+'T'+p2(i)+':00'); }); return h; }
const sky=()=>{ try{ return fs.readFileSync(__dirname+'/sky','utf8').trim().split(',').map(Number); }catch(e){ return [3,1]; } };
function meteo(){ const d=localNow(), ds=[0,1,2,3,4,5,6].map(n=>{const x=new Date(d); x.setDate(d.getDate()+n); return x.getFullYear()+'-'+p2(x.getMonth()+1)+'-'+p2(x.getDate());});
  const hours=hoursOf(ds), n=hours.length, fill=v=>Array(n).fill(v), f7=v=>Array(7).fill(v);
  return { timezone:'Europe/Bucharest', current:{ time:ds[0]+'T'+p2(d.getHours())+':00', temperature_2m:1, apparent_temperature:-2, relative_humidity_2m:90, weather_code:sky()[0], wind_speed_10m:5, wind_gusts_10m:9, is_day:sky()[1], precipitation:0 },
    hourly:{ time:hours, temperature_2m:fill(1), weather_code:fill(3), precipitation_probability:fill(5), precipitation:fill(0), wind_speed_10m:fill(5), uv_index:fill(0) },
    daily:{ time:ds, weather_code:f7(3), temperature_2m_max:f7(4), temperature_2m_min:f7(-2), precipitation_probability_max:f7(10), precipitation_sum:f7(0), sunrise:ds.map(t=>t+'T07:45'), sunset:ds.map(t=>t+'T16:35'), uv_index_max:f7(1), wind_speed_10m_max:f7(10), wind_gusts_10m_max:f7(20) } }; }
function air(mode){ const ds=days(), hours=hoursOf(ds), n=hours.length, d=localNow();
  const day=(v,vDay)=>hours.map(t=>t.slice(0,10)===ds[0] && t.slice(11,13)>='07' && t.slice(11,13)<='21' ? vDay : v);
  const none=Array(n).fill(null), zero=Array(n).fill(0);
  const H={ time:hours, european_aqi:Array(n).fill(18), alder_pollen:none, birch_pollen:none, grass_pollen:none, mugwort_pollen:none, olive_pollen:none, ragweed_pollen:none };
  let cur={ time:ds[0]+'T'+p2(d.getHours())+':00', european_aqi:18, pm2_5:6, pm10:11 };
  if(mode==='bad'){ H.european_aqi=day(50,72); cur={...cur, european_aqi:55, pm2_5:31, pm10:44};
    H.grass_pollen=day(3,120); H.birch_pollen=day(0,60); H.alder_pollen=zero; H.mugwort_pollen=zero; H.olive_pollen=zero; H.ragweed_pollen=zero; }
  if(mode==='pollen'){ H.european_aqi=day(20,25); cur={...cur, european_aqi:25, pm2_5:9};
    H.ragweed_pollen=day(1,25); H.grass_pollen=day(1,8); H.alder_pollen=zero; H.birch_pollen=zero; H.mugwort_pollen=zero; H.olive_pollen=zero; }
  return { current:cur, hourly:H }; }
const fake=async (u,o)=>{ u=String(u);
  if(u.includes('air-quality-api.open-meteo.com')){
    fs.writeFileSync(__dirname+'/air-calls', String(+fs.readFileSync(__dirname+'/air-calls','utf8')+1));
    const mode=fs.readFileSync(__dirname+'/mode','utf8').trim();
    if(mode==='down') throw new Error('connect ETIMEDOUT');
    return json(air(mode)); }
  if(u.includes('api.open-meteo.com')) return json(meteo());
  if(u.includes('meteoromania.ro')) throw new Error('not in this test');
  return nf(u,o); };
require.cache[require.resolve('node-fetch')].exports=Object.assign(fake, nf);
global.__fakePush=async (sub,payload)=>{ fs.appendFileSync(__dirname+'/pushes.log', payload+'\\n'); return {}; };
require('./server.js');`);

let srv = null;
async function start(mode){
  fs.writeFileSync(path.join(RUN, 'mode'), mode);
  if (srv) { srv.kill(); await wait(400); }
  srv = spawn('node', ['fake.js'], { cwd: RUN, env: { ...process.env, DATA_DIR: RUN, TZ: 'Europe/Bucharest', PORT: String(PORT) }, stdio: ['ignore', fs.openSync(path.join(RUN, 'server.log'), 'a'), 'inherit'] });
  for (let i = 0; i < 60; i++) { try { await fetch(URL + 'api/version'); return; } catch (e) { await wait(250); } }
  throw new Error('test copy did not start');
}
setTimeout(() => { console.log('FAIL took too long'); try { srv.kill(); } catch (e) {} process.exit(1); }, 300000).unref();
const get = async q => (await fetch(URL + 'api/weather' + (q || '?lat=45.689&lon=21.903'))).json();
const post = async (u, b) => (await fetch(URL + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) })).json();
const pushes = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

async function shots(b, tag, views){
  let errs = 0;
  for (const [name, opts] of views) {
    const c = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    await p.evaluate(() => { const d = document.getElementById('wxDrop'); if (d && !d.classList.contains('open') && getComputedStyle(document.querySelector('.wx-hint') || document.body).display !== 'none') toggleWx(); });
    await p.waitForTimeout(500);
    const t = await p.evaluate(() => [...document.querySelectorAll('#wxStats .wx-stat')].map(s => ({ t: s.innerText.replace(/\s+/g, ' ').trim(), warn: s.classList.contains('warn'), color: getComputedStyle(s.querySelector('b')).color })));
    const fits = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    await p.evaluate(() => { const el = document.querySelector('#wxStats .wx-stat:nth-child(5)') || document.getElementById('wxStats'); el.scrollIntoView({ block: 'center' }); }); await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(OUT, 'air-' + tag + '-' + name + '.png') });
    await c.close();
    t.fits = fits; t.view = name; yield_.push(t);
  }
  return errs;
}
const yield_ = [];

(async () => {
  const b = await chromium.launch(); let errs = 0;
  try {
    // Winter, clean air: an Air tile, no pollen.
    await start('winter');
    let w = await get(), a = w.air || {};
    check(w.tempC === 1 && Array.isArray(w.forecast), 'forecast still comes as before');
    check(a.aqi === 18 && a.band === 'good' && a.pm25 === 6 && a.pollen.length === 0 && a.season === false, 'clean winter day: air good, no pollen');
    await get(); await get('?lat=45.6891&lon=21.9031');
    check(+fs.readFileSync(path.join(RUN, 'air-calls'), 'utf8') === 1, 'air asked once for the same place, then kept in memory');
    // Clear sky: "Sunny" by day, "Clear" at night (it once said Sunny at 10 PM).
    fs.writeFileSync(path.join(RUN, 'sky'), '0,0');
    let nt = await get('?lat=45.71&lon=21.95');
    fs.writeFileSync(path.join(RUN, 'sky'), '0,1');
    let dt = await get('?lat=45.72&lon=21.96');
    fs.writeFileSync(path.join(RUN, 'sky'), '1,0');
    let pn = await get('?lat=45.73&lon=21.97');
    fs.unlinkSync(path.join(RUN, 'sky'));
    check(nt.text === 'Clear' && dt.text === 'Sunny' && pn.text === 'Partly cloudy', 'clear night says "Clear", clear day "Sunny", partly clear night "Partly cloudy" — ' + [nt.text, dt.text, pn.text].join(', '));
    let r = await post('api/notify/air-test');
    check(r.ok && r.bad === false && r.sent === 0 && pushes().length === 0, 'good day: no air push');
    yield_.length = 0;
    errs += await shots(b, 'good', [['a', { ...devices['iPhone 13'] }]]);
    const g = yield_[0];
    check(g.some(s => /^Air Good PM2\.5 6$/.test(s.t)) && !g.some(s => /Pollen/.test(s.t)), 'tiles: "Air · Good · PM2.5 6", no pollen tile — ' + g.map(s => s.t).join(' | '));

    // A bad day: air poor later today, grass very high, birch high.
    await start('bad');
    w = await get(); a = w.air || {};
    check(a.aqi === 55 && a.band === 'moderate' && a.todayMax === 72 && a.todayBand === 'poor', 'bad day: moderate now, poor (72) later today');
    check(a.pollen[0] && a.pollen[0].name === 'Grass' && a.pollen[0].label === 'very high' && a.pollen[1].name === 'Birch' && a.pollen[1].label === 'high' && a.season === true, 'pollen: grass very high, birch high');
    r = await post('api/notify/air-test');
    let ps = pushes(), last = ps[ps.length - 1] || {};
    check(r.sent === 1 && last.title === 'Air quality poor today in Lugoj' && /up to 72/.test(last.body) && /grass very high, birch high/.test(last.body) && last.data && last.data.kind === 'air', 'push: "' + last.title + '" — ' + String(last.body).replace(/\n/g, ' / '));
    // Turned off in Settings → What notifies you: no push.
    await post('api/notify', { off: { air: true } });
    const before = pushes().length; r = await post('api/notify/air-test');
    check(pushes().length === before, 'air notifications turned off: nothing sent');
    await post('api/notify', { off: {} });
    yield_.length = 0;
    errs += await shots(b, 'bad', [['a', { ...devices['iPhone 13'] }], ['b', { ...devices['iPhone 13'] }], ['d', { ...devices['iPhone 13'] }],
      ['a-340', { viewport: { width: 340, height: 720 }, hasTouch: true, isMobile: true }], ['c-desk', { viewport: { width: 1280, height: 800 } }]]);
    for (const t of yield_) {
      const air = t.find(s => /^Air /.test(s.t)), pol = t.find(s => /^Pollen today /.test(s.t));
      check(air && /^Air Moderate Poor later$/.test(air.t) && pol && /^Pollen today Very high Grass$/.test(pol.t) && pol.warn && !air.warn && t.fits,
        t.view + ': ' + (air && air.t) + ' | ' + (pol && pol.t) + (t.fits ? '' : ' (too wide)'));
    }

    // Pollen only: ragweed high, air fine.
    await start('pollen');
    fs.writeFileSync(LOG, '');
    r = await post('api/notify/air-test'); last = pushes()[0] || {};
    check(r.sent === 1 && last.title === 'Ragweed pollen high today in Lugoj' && /hay fever/.test(last.body), 'pollen day: "' + last.title + '"');

    // Air service down: weather fine, no tiles, no push.
    await start('down');
    w = await get();
    check(w.tempC === 1 && w.air === null, 'air service down: forecast still there, no air');
    fs.writeFileSync(LOG, ''); r = await post('api/notify/air-test');
    check(r.sent === 0 && pushes().length === 0, 'air service down: no push');
    // The new kind is listed on the page.
    const c = await b.newContext({ timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' }); const p = await c.newPage();
    await p.goto(URL); await p.waitForTimeout(1500);
    check(await p.evaluate(() => NOTIFY_GROUPS.some(g => g[1].some(k => k[0] === 'air'))), 'Settings lists "Air quality and pollen" to turn off');
    await c.close();
  } catch (e) { check(false, 'error: ' + e.stack); }
  check(errs === 0, 'no page errors');
  await b.close(); try { srv.kill(); } catch (e) {}
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
