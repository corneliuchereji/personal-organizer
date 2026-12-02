// Browser check of the test copy: every look × phone (375), small phone (340) and computer (1280).
// Opens Today, Calendar, Widgets, Settings, every built-in widget and the Trading bot tabs,
// and reports page errors and anything wider than the screen. Screenshots go to tests/shots/.
//
//   bash tests/run-local.sh && node tests/fake-bot-reports.js fund && node tests/smoke.js
//   node tests/smoke.js b,d        (only some looks)      PORT=8791 node tests/smoke.js
//
// Needs Playwright with Chromium (pre-installed in Claude Code cloud sessions: require('playwright')).
// Icons come from a CDN the sandbox may block; if @tabler/icons-webfont is installed in tests/
// (npm i --prefix tests @tabler/icons-webfont) they are served locally, otherwise icons are blank.
const path = require('path'), fs = require('fs');
let chromium, devices;
try { ({ chromium, devices } = require('playwright')); } catch (e) { console.error('Playwright not found: npm i -D playwright && npx playwright install chromium'); process.exit(1); }
const PORT = process.env.PORT || 8790, URL = 'http://localhost:' + PORT + '/';
const OUT = path.join(__dirname, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const TAB = path.join(__dirname, 'node_modules/@tabler/icons-webfont/dist/');
const LOOKS = (process.argv[2] || 'a,b,c,d').split(',');
const SIZES = [['phone', { ...devices['iPhone 13'], viewport: { width: 375, height: 812 } }],
               ['small', { viewport: { width: 340, height: 720 }, hasTouch: true, isMobile: true }],
               ['pc',    { viewport: { width: 1280, height: 800 } }]];
const WIDGETS = ['bible','timer','tithe','concerts','clocks','holidays','shopping','fx','worship','plugs','notes','games','dev','remote','bot'];

(async () => {
  const b = await chromium.launch(); let errors = 0, problems = 0;
  for (const L of LOOKS) for (const [size, opts] of SIZES) {
    const c = await b.newContext({ ...opts, serviceWorkers: 'block', timezoneId: 'Europe/Bucharest' });
    await c.route(/cdn\.jsdelivr\.net\/npm\/@tabler/, r => { const f = TAB + r.request().url().split('/dist/')[1].split('?')[0];
      return fs.existsSync(f) ? r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.css') ? 'text/css' : 'font/woff2', headers: { 'Access-Control-Allow-Origin': '*' } }) : r.abort(); });
    await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await c.addInitScript(l => { try { localStorage.setItem('org:look', l); } catch (e) {} }, L);
    const p = await c.newPage();
    p.on('pageerror', e => { errors++; console.log('PAGE ERROR', L, size, e.message.slice(0, 160)); });
    await p.goto(URL); await p.waitForTimeout(2500);
    const shot = n => p.screenshot({ path: path.join(OUT, `${L}-${size}-${n}.png`) });
    const wide = async n => { if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) { problems++; console.log('TOO WIDE', L, size, n); } };
    const close = () => p.evaluate(() => { try { closeModal(); } catch (e) {} try { closeWidgets(); } catch (e) {} document.querySelectorAll('.nt-wrap,.pad-wrap').forEach(e => e.remove()); });
    for (const v of ['today', 'cal', 'wid', 'set']) {
      await p.click(`#bnav [data-v="${v}"]`); await p.waitForTimeout(500); await shot(v); await wide(v);
    }
    await p.click('#bnav [data-v="today"]');
    if (size === 'phone') for (const w of WIDGETS) {
      try { await p.evaluate(id => WIDGET_ACTIONS[id](), w); } catch (e) { console.log('widget did not open', w, e.message.slice(0, 80)); problems++; continue; }
      await p.waitForTimeout(900); await shot('w-' + w); await wide('widget ' + w); await close(); await p.waitForTimeout(200);
    }
    if (size === 'phone') {
      await p.evaluate(() => openBot()); await p.waitForTimeout(1500);
      for (const t of ['Overview', 'Bots', 'Entries', 'Items', 'Simulations']) {
        const btn = p.locator('.btd-nav button:has-text("' + t + '")');
        if (await btn.count()) { await btn.first().click(); await p.waitForTimeout(400); await shot('bot-' + t.toLowerCase()); await wide('bot ' + t); }
      }
      await close();
    }
    await c.close();
  }
  await b.close();
  console.log(`\nDone: ${errors} page errors, ${problems} other problems. Screenshots in tests/shots/`);
  process.exit(errors || problems ? 1 : 0);
})();
