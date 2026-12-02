// Offline check: the service worker caches the app shell (including the chart library),
// the icons, and the Trading bot item chart still opens with the network off.
// Run after: bash tests/run-local.sh && node tests/fake-bot-reports.js fund
const { chromium, devices } = require('playwright');
const URL = 'http://localhost:' + (process.env.PORT || 8790) + '/';
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 375, height: 812 } });
  const p = await c.newPage(); let errs = 0; p.on('pageerror', e => { errs++; console.log('PAGE ERROR', e.message); });
  await p.goto(URL); await p.waitForTimeout(3000);
  await p.evaluate(() => navigator.serviceWorker.ready); await p.reload(); await p.waitForTimeout(2500);
  const ctl = await p.evaluate(() => !!navigator.serviceWorker.controller);
  const lib = await p.evaluate(async () => !!(await caches.match('/vendor/lightweight-charts.standalone.production.js')));
  const icons = await p.evaluate(async () => !!(await caches.match('/vendor/tabler-icons-subset.css')) && !!(await caches.match('/vendor/tabler-icons-subset.woff2')));
  await p.evaluate(() => loadBot()); await p.waitForTimeout(800);
  await c.setOffline(true);
  await p.evaluate(() => openBot('items', 'doge9')); await p.waitForTimeout(2500);
  const canv = await p.locator('#btItemChart canvas').count();
  console.log('service worker in control:', ctl, '| chart library cached:', lib, '| icons cached:', icons, '| offline item chart drawn:', canv > 0, '| page errors:', errs);

  // 2. The Dec 2026 bug: "Check for updates & refresh" emptied the caches and reloaded /?v=…,
  //    so in airplane mode Safari said "Returned response is null". Same steps here.
  await c.setOffline(false);
  await p.evaluate(async () => { const k = await caches.keys(); await Promise.all(k.map(x => caches.delete(x))); });
  await p.goto(URL + '?v=' + Date.now()); await p.waitForTimeout(2500);
  await c.setOffline(true);
  const r1 = await p.goto(URL).catch(e => null); await p.waitForTimeout(1500);
  const appOpen = !!r1 && await p.evaluate(() => typeof S === 'object' && !!document.getElementById('versionInfo') || !!document.querySelector('nav, .tabbar, #app'));
  console.log('offline after "Check for updates": app opens:', appOpen);

  // 3. Forced refresh with the network on: the button's own steps refill the offline copy.
  await c.setOffline(false); await p.goto(URL); await p.waitForTimeout(2000);
  await p.evaluate(() => forceUpdate()); await p.waitForTimeout(3500);
  const refilled = await p.evaluate(async () => !!(await caches.match('/')) && !!(await caches.match('/vendor/tabler-icons-subset.woff2')));
  console.log('after "Check for updates": offline copy refilled:', refilled);

  // 4. Nothing kept at all: a plain "You're offline" page, never Safari's error.
  await p.evaluate(async () => { const k = await caches.keys(); await Promise.all(k.map(x => caches.delete(x))); });
  await c.setOffline(true);
  const r2 = await p.goto(URL + 'somewhere').catch(e => null); await p.waitForTimeout(800);
  const plain = !!r2 && /You’re offline/.test(await p.textContent('body'));
  await p.screenshot({ path: require('path').join(__dirname, 'shots', 'offline-page.png') });
  console.log('nothing cached: plain offline page:', plain);

  await b.close(); process.exit(ctl && lib && icons && canv > 0 && !errs && appOpen && refilled && plain ? 0 : 1);
})();
