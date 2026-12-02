// No match scores on cards. Forecast temperature on task cards only (not on match cards): shown in Night, Paper and Ink,
// readable (text colour from the look), and updated when a newer forecast arrives.
// Needs the test copy running: bash tests/run-local.sh
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8790';
let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
(async () => { const b = await chromium.launch();
  for (const look of ['a', 'b', 'd']) {
    const c = await b.newContext({ ...devices['iPhone 13'], timezoneId: 'Europe/Bucharest' });
    const p = await c.newPage(); await p.goto(BASE + '/'); await p.waitForTimeout(2500);
    const r = await p.evaluate((look) => {
      document.documentElement.dataset.look = look;
      const hourly = []; const d0 = new Date();
      for (let i = 0; i < 72; i++) { const d = new Date(d0); d.setHours(d0.getHours() + i, 0, 0, 0);
        hourly.push({ t: d.toLocaleDateString('sv-SE') + 'T' + String(d.getHours()).padStart(2, '0') + ':00', temp: 0, cond: 'sunny', rain: 40 }); }
      S.wx = { hourly, forecast: [...new Set(hourly.map(h => h.t.slice(0, 10)))].map(date => ({ date, sunrise: '07:40', sunset: '16:30' })), temp: 0, cond: 'sunny' };
      const fri = new Date(); fri.setDate(fri.getDate() + 1); const fds = fri.toLocaleDateString('sv-SE');
      S.sportEvents = [{ id: 'sx', name: 'AC Milan vs Sunderland', date: fds, time: '20:00', sport: 'football', competitionName: 'Serie A', home: { name: 'AC Milan' }, away: { name: 'Sunderland' }, score: { home: 3, away: 1 }, status: 'Finished', source: 'auto', followType: 'team' }];
      S.tasks = [{ id: 'tx', name: 'Walk the dog', date: fds, time: '15:00', group: S.groups[0].id }];
      S.dayOffset = 1; renderAll();
      const before = [...document.querySelectorAll('.ev-wx')].map(e => e.textContent);
      S.wx.hourly.forEach(h => h.temp = 7); renderLP();
      const after = [...document.querySelectorAll('.ev-wx')].map(e => e.textContent);
      const el = document.querySelector('.ev-wx'), card = el && el.closest('[class]').parentElement;
      return { before, after, color: el && getComputedStyle(el).color, bg: getComputedStyle(document.body).backgroundColor,
        scoreShown: /3\s*-\s*1/.test(document.getElementById('lpBody').textContent),
        sport: !!document.querySelector('.ev-wx .ti-moon, .ev-wx .ti-moon-stars, .ev-wx i'), emoji: /\p{Extended_Pictographic}/u.test(after.join('')) };
    }, look);
    ok(r.before.length === 1 && r.before[0].startsWith('0°'), look + ': chip on the task card only, none on the match card ' + JSON.stringify(r.before));
    ok(r.after.every(t => t.startsWith('7°')), look + ': chips follow the newer forecast');
    ok(r.color !== 'rgb(58, 53, 66)', look + ': chip text uses the look colour (' + r.color + ')');
    ok(!r.scoreShown, look + ': match card shows no score (removed at his request)');
    ok(!r.emoji, look + ': no emoji in the chip');
    await p.screenshot({ path: __dirname + '/shots/event-weather-' + look + '.png' }); await c.close();
  }
  await b.close(); console.log(fail ? fail + ' failed' : 'all passed'); process.exit(fail ? 1 : 0); })();
