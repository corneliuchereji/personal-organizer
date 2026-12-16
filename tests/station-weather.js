// Lugoj station (Dec 2026): the weather answer carries what the nearest ANM station measured,
// and the weather panel shows it above the tiles. Runs its own copy on :8791 with fake
// Open-Meteo and ANM answers (tests/fixtures/anm-stations.json is a real ANM reply from
// 16 Dec 2026; its times are moved to "this hour").  node tests/station-weather.js
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), RUN = path.join(__dirname, '.run-wx'), PORT = 8791, URL = 'http://localhost:' + PORT + '/';
const OUT = path.join(__dirname, 'shots');
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };

// Test copy: the real server, with fetch answering for Open-Meteo and ANM.
fs.mkdirSync(RUN, { recursive: true });
for (const l of ['node_modules', 'public']) { try { fs.unlinkSync(path.join(RUN, l)); } catch (e) {} fs.symlinkSync(path.join(ROOT, l), path.join(RUN, l)); }
fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(RUN, 'server.js'));
fs.writeFileSync(path.join(RUN, 'data.json'), fs.readFileSync(path.join(ROOT, 'data.json')));
fs.writeFileSync(path.join(RUN, 'mode'), 'ok');
fs.writeFileSync(path.join(RUN, 'anm-calls'), '0');
fs.writeFileSync(path.join(RUN, 'fake.js'), `
const fs=require('fs'), FIX=${JSON.stringify(path.join(__dirname, 'fixtures', 'anm-stations.json'))};
const nf=require('node-fetch'), realFetch=nf, json=o=>new nf.Response(JSON.stringify(o),{status:200,headers:{'content-type':'application/json'}});
const localNow=()=>new Date(new Date().toLocaleString('en-US',{timeZone:'Europe/Bucharest'}));
const p2=n=>String(n).padStart(2,'0');
function meteo(){ const d=localNow(), day=n=>{const x=new Date(d); x.setDate(d.getDate()+n); return x.getFullYear()+'-'+p2(x.getMonth()+1)+'-'+p2(x.getDate());};
  const days=[0,1,2,3,4,5,6].map(day), hours=[]; days.forEach(t=>{ for(let h=0;h<24;h++) hours.push(t+'T'+p2(h)+':00'); });
  const n=hours.length, fill=v=>Array(n).fill(v), f7=v=>Array(7).fill(v);
  return { timezone:'Europe/Bucharest', current:{ time:days[0]+'T'+p2(d.getHours())+':00', temperature_2m:1, apparent_temperature:-2, relative_humidity_2m:90, weather_code:45, wind_speed_10m:5, wind_gusts_10m:9, is_day:0, precipitation:0 },
    hourly:{ time:hours, temperature_2m:fill(1), weather_code:fill(3), precipitation_probability:fill(5), precipitation:fill(0), wind_speed_10m:fill(5), uv_index:fill(0) },
    daily:{ time:days, weather_code:f7(3), temperature_2m_max:f7(4), temperature_2m_min:f7(-2), precipitation_probability_max:f7(10), precipitation_sum:f7(0), sunrise:days.map(t=>t+'T07:45'), sunset:days.map(t=>t+'T16:35'), uv_index_max:f7(1), wind_speed_10m_max:f7(10), wind_gusts_10m_max:f7(20) } }; }
const fake=async (u,o)=>{ u=String(u);
  if(u.includes('api.open-meteo.com')) return json(meteo());
  if(u.includes('meteoromania.ro')){
    fs.writeFileSync(__dirname+'/anm-calls', String(+fs.readFileSync(__dirname+'/anm-calls','utf8')+1));
    const mode=fs.readFileSync(__dirname+'/mode','utf8').trim();
    if(mode==='down') throw new Error('connect ETIMEDOUT');
    const j=JSON.parse(fs.readFileSync(FIX,'utf8')), d=localNow(); if(mode==='old') d.setHours(d.getHours()-5);
    const stamp=p2(d.getDate())+'-'+p2(d.getMonth()+1)+'-'+d.getFullYear()+' ora '+p2(d.getHours())+':00';
    j.features.forEach(f=>{ f.properties.actualizat=stamp; });
    // A few made-up readings to check the wording.
    const set=(name,k,v)=>{ const f=j.features.find(x=>x.properties.nume===name); if(f) f.properties[k]=v; };
    set('TIMISOARA','fenomen_e','burnita cu depunere de polei'); set('TIMISOARA','zapada','9 cm la ora 20'); set('TIMISOARA','vant','3.0 m/s, directia : NV');
    return json(j); }
  return realFetch(u,o); };
// The server uses node-fetch: hand it the fake instead.
require.cache[require.resolve('node-fetch')].exports=Object.assign(fake, nf);
require('./server.js');`);
let srv = null;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function start(){
  if (srv) { srv.kill(); await wait(400); }
  srv = spawn('node', ['fake.js'], { cwd: RUN, env: { ...process.env, DATA_DIR: RUN, TZ: 'Europe/Bucharest', PORT: String(PORT) }, stdio: ['ignore', fs.openSync(path.join(RUN, 'server.log'), 'a'), 'inherit'] });
  for (let i = 0; i < 60; i++) { try { await fetch(URL + 'api/version'); return; } catch (e) { await wait(250); } }
  throw new Error('test copy did not start');
}
setTimeout(() => { console.log('FAIL took too long'); try { srv.kill(); } catch (e) {} process.exit(1); }, 240000).unref();
const get = async q => (await fetch(URL + 'api/weather' + q)).json();
const mode = m => { fs.writeFileSync(path.join(RUN, 'mode'), m); };

(async () => {
  await start();
  try {
    // Lugoj (the default place).
    let w = await get('?lat=45.689&lon=21.903'); const s = w.station || {};
    check(w.tempC === 1 && Array.isArray(w.forecast), 'forecast still comes as before');
    check(s.name === 'Lugoj' && s.temp === -0.3, 'Lugoj station found: ' + s.name + ' ' + s.temp + '°');
    check(s.humidity === 96 && s.phen === 'misty' && s.wind === 6 && s.windDir === 'SSE', 'humidity, "aer cetos" = misty, 1.7 m/s = 6 km/h SSE');
    check(s.pressure === 1014 && s.trend === 'falling' && s.km <= 3 && s.source === 'ANM', 'pressure 1014 mb, falling; ' + s.km + ' km away; source ANM');
    check(!('lat' in s) && !('lon' in s), 'no station coordinates sent to the page');
    // Timisoara: the made-up readings.
    w = await get('?lat=45.7489&lon=21.2087'); const t = w.station || {};
    check(t.name === 'Timisoara' && t.phen === 'freezing drizzle' && t.snow === 9 && t.windDir === 'NW', 'Timisoara: freezing drizzle, snow 9 cm, NV = NW');
    // Far from any station (Paris): no station line.
    w = await get('?lat=48.85&lon=2.35'); check(w.station === null && w.tempC === 1, 'no station within 25 km: nothing shown, forecast fine');
    // One ANM download for all of the above.
    check(+fs.readFileSync(path.join(RUN, 'anm-calls'), 'utf8') === 1, 'ANM asked once, then kept in memory');
  } catch (e) { check(false, 'server checks: ' + e.message); }

  // The weather panel.
  const b = await chromium.launch(); let errs = 0;
  const views = [['a', { ...devices['iPhone 13'] }], ['b', { ...devices['iPhone 13'] }], ['d', { ...devices['iPhone 13'] }],
                 ['a-340', { viewport: { width: 340, height: 720 }, hasTouch: true, isMobile: true }], ['c-desk', { viewport: { width: 1280, height: 800 } }]];
  for (const [name, opts] of views) {
    const c = await b.newContext({ ...opts, timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
    await c.addInitScript(l => localStorage.setItem('org:look', l), name[0]);
    const p = await c.newPage(); p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
    await p.goto(URL); await p.waitForTimeout(2500);
    const row = await p.evaluate(() => { const m = document.querySelector('#wxStats .wx-meas'); if (!m) return null;
      const r = m.getBoundingClientRect(); return { text: m.innerText.replace(/\s+/g, ' '), w: r.width, fits: document.documentElement.scrollWidth <= innerWidth + 1,
        small: [...m.querySelectorAll('*')].filter(e => e.children.length === 0 && e.innerText.trim()).map(e => parseFloat(getComputedStyle(e).fontSize)).filter(f => f < 12) }; });
    check(!!row && /Measured in Lugoj at \d\d:00/.test(row.text) && row.text.includes('\u22120.3°') && row.text.includes('Misty · 96% humidity · 6 km/h SSE · 1014 mb, falling') && row.text.includes('Source: ANM'),
      name + ': station row shown' + (row ? ' — ' + row.text : ''));
    check(row && row.fits && row.small.length === 0, name + ': fits the screen, text at least 12 px');
    await p.evaluate(() => { const d = document.getElementById('wxDrop'); if (d && !d.classList.contains('open') && getComputedStyle(document.querySelector('.wx-hint')||document.body).display !== 'none') toggleWx(); });
    await p.waitForTimeout(500);
    await p.evaluate(() => { const el = document.getElementById('wxStats'); if (el) el.scrollIntoView({ block: 'center' }); }); await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(OUT, 'station-' + name + '.png') });
    if (name === 'a') {
      await p.evaluate(() => wxPickDay(2)); await p.waitForTimeout(150);
      check(!(await p.$('#wxStats .wx-meas')), 'another day: no station row (it is about now)');
    }
    await c.close();
  }

  // ANM down, or only an old reading: the panel shows the forecast without the row.
  const c = await b.newContext({ ...devices['iPhone 13'], timezoneId: 'Europe/Bucharest', serviceWorkers: 'block' });
  const p = await c.newPage(); p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  mode('down'); await start();
  let w = await get('?lat=45.689&lon=21.903');
  check(w.station === null && w.tempC === 1, 'ANM unreachable: forecast still there, no station');
  await p.goto(URL); await p.waitForTimeout(2500);
  check(!(await p.$('#wxStats .wx-meas')) && (await p.$$('#wxStats .wx-stat')).length >= 3, 'ANM unreachable: panel shows the usual tiles only');
  mode('old'); await start();
  w = await get('?lat=45.689&lon=21.903');
  check(w.station === null, 'a reading 5 hours old is not shown');
  check(errs === 0, 'no page errors');
  await b.close(); srv.kill();
  console.log(fails ? fails + ' FAILED' : 'all ok'); process.exit(fails ? 1 : 0);
})();
