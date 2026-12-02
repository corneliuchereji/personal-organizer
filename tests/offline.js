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
  await b.close(); process.exit(ctl && lib && icons && canv > 0 && !errs ? 0 : 1);
})();
