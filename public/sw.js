// Personal Organizer — service worker.
//
// Deliberately conservative. Its job is to make the app installable and to
// let the shell open when offline. It must NEVER serve cached API data:
// this app already had a hard-to-spot bug where one device showed stale
// data and then saved it back over newer data. A caching service worker
// would reintroduce exactly that, so /api/* always goes to the network.

const CACHE = 'organizer-shell-v23';
const SHELL = [
  '/',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  // The icons (only the ones the app uses), so they show offline too.
  '/vendor/tabler-icons-subset.css',
  '/vendor/tabler-icons-subset.woff2',
  // TradingView Lightweight Charts (Apache-2.0), vendored so the bot charts draw offline.
  '/vendor/lightweight-charts.standalone.production.js'
];

// One by one: a single missing file must not leave the whole shell uncached.
const fillShell = () => caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {}))));

self.addEventListener('install', event => {
  event.waitUntil(fillShell().then(() => self.skipWaiting()));
});

// Shown only when offline AND no copy of the app is kept (e.g. the very first
// visit). Safari's own error page ("Returned response is null") is never shown.
const OFFLINE_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>'
  + '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#111;color:#eee;font:16px/1.5 system-ui,-apple-system,sans-serif;text-align:center;padding:24px}'
  + 'button{margin-top:16px;min-height:44px;padding:0 22px;border-radius:12px;border:0;background:#eee;color:#111;font:inherit}'
  + '@media (prefers-color-scheme:light){body{background:#f6f3ee;color:#222}button{background:#222;color:#fff}}</style></head>'
  + '<body><div><p><strong>You’re offline.</strong></p><p>The organizer will open when you have a connection again.</p>'
  + '<button onclick="location.reload()">Try again</button></div></body></html>';
const offlinePage = () => new Response(OFFLINE_PAGE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ── Web push ──────────────────────────────────────────────
// Shows a notification even when the app is closed. Wrapped defensively:
// a malformed payload must still produce *something*, otherwise the
// browser falls back to a generic "site updated in the background"
// message, which is worse than a plain title.
self.addEventListener('push', event => {
  let title = 'Personal Organizer';
  let body = '';
  let data = {};
  try {
    if (event.data) {
      const p = event.data.json();
      title = p.title || title;
      body = p.body || '';
      data = p.data || {};
    }
  } catch (e) {
    try { body = event.data ? event.data.text() : ''; } catch (e2) {}
  }
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.tag || 'organizer',
      renotify: true,
      data,
      // Buttons on the notification itself (Android, Windows, Mac; iPhone
      // doesn't show them — there, tapping opens the reminder in the app).
      ...(data.alertId ? { actions: [ { action:'snooze', title:'Snooze 10 min' }, { action:'clear', title:'Clear' } ] } : {})
    });
    // An open app updates its bell straight away.
    try { (await clients.matchAll({ type:'window', includeUncontrolled:true })).forEach(c => c.postMessage({ type:'ALERTS_CHANGED' })); } catch (e) {}
    // Reminders carry the server's count of events still waiting, which is
    // what the app-icon badge shows (cleared/snoozed ones don't count).
    if (typeof data.badge === 'number') {
      try {
        if (data.badge > 0 && self.navigator && self.navigator.setAppBadge) await self.navigator.setAppBadge(data.badge);
        else if (self.navigator && self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
      } catch (e) {}
      return;
    }
    // App-icon badge (the dot/number like WhatsApp). Each delivered
    // reminder is remembered as {id,date,tag}; the badge shows how many are
    // still open. A task's entry is removed only when that task is marked
    // Done in the app (index.html → syncAppBadge), not merely by opening it.
    // Not supported everywhere, so failure is ignored rather than breaking
    // the notification itself.
    // Information-only pushes (e.g. a plug schedule ran) don't count.
    if (data.noBadge) return;
    try {
      const cache = await caches.open('organizer-badge');
      const prev = await cache.match('items');
      let items = [];
      try { items = prev ? JSON.parse(await prev.text()) : []; } catch (e) {}
      if (!Array.isArray(items)) items = [];
      const tag = data.tag || 'organizer';
      // The same reminder re-sent (same tag) counts once.
      if (!items.some(x => x.tag === tag)) items.push({ id: data.id || null, date: data.date || null, tag });
      await cache.put('items', new Response(JSON.stringify(items)));
      if (self.navigator && self.navigator.setAppBadge) await self.navigator.setAppBadge(items.length);
    } catch (e) {}
  })());
});

// The page asks for the badge to be cleared once it's been seen.
self.addEventListener('message', event => {
  // Triggered by the "Check for updates" button. Without this a freshly
  // installed worker stays in "waiting" until every tab is closed, which
  // on a phone can mean days.
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  // "Check for updates" empties the caches; this fills the offline copy again
  // straight away, so the app still opens offline afterwards.
  if (event.data && event.data.type === 'REFILL_SHELL') {
    event.waitUntil(fillShell());
    return;
  }
  if (event.data && event.data.type === 'CLEAR_BADGE') {
    event.waitUntil((async () => {
      try {
        const cache = await caches.open('organizer-badge');
        await cache.put('items', new Response('[]'));
        if (self.navigator && self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
      } catch (e) {}
    })());
  }
});

// Tapping a notification focuses an existing window rather than piling up
// new tabs each time.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const nd = event.notification.data || {};
  // Snooze / Clear buttons: done without opening the app.
  if (nd.alertId && (event.action === 'snooze' || event.action === 'clear')) {
    event.waitUntil((async () => {
      try {
        const r = await fetch(event.action === 'snooze' ? '/api/alerts/snooze' : '/api/alerts/clear', {
          method:'POST', headers:{ 'Content-Type':'application/json' },
          body: JSON.stringify({ evId: nd.id, date: nd.date, mins: 10 })
        });
        const j = await r.json();
        if (self.navigator && self.navigator.setAppBadge) { if (j.count) await self.navigator.setAppBadge(j.count); else await self.navigator.clearAppBadge(); }
        (await clients.matchAll({ type:'window', includeUncontrolled:true })).forEach(c => c.postMessage({ type:'ALERTS_CHANGED' }));
      } catch (e) {}
    })());
    return;
  }
  // Carry the reminder's date and event through, so the app can open on the
  // right day instead of today — a "1 day before" reminder is about
  // tomorrow, and landing on today showed the wrong events entirely.
  const d = (event.notification.data) || {};
  // A new-concert notification opens the Concerts widget instead of a day.
  // The bot's morning summary (no alert behind it) opens the Trading bot widget.
  // A Dev tracker notice (task done / tests failing) opens that task.
  const qs = d.dev ? '?dev=' + encodeURIComponent(d.dev) : d.concert ? '?concerts=1'
    : (d.bot && d.tab) ? '?bot=1&tab=' + encodeURIComponent(d.tab) + (d.item ? '&item=' + encodeURIComponent(d.item) : '')   // entries, or one item's detail     // e.g. an entry bought / sold → the Entries tab
    : (d.bot && !d.alertId) ? '?bot=1'
    : d.date ? ('?d=' + encodeURIComponent(d.date) + (d.id ? '&ev=' + encodeURIComponent(d.id) : '') + (d.alertId ? '&alert=1' : '')) : '';
  const target = new URL('/' + qs, self.location.origin).href;
  event.waitUntil((async () => {
    // Also leave the request where the page can find it later. An app that
    // was in the background since yesterday reloads itself on its first
    // look at the new day, and a reload throws away the message below —
    // the notification then seemed to "disappear". The page picks this up
    // on load / when it comes back (index.html → takeOpenIntent).
    try { const c = await caches.open('organizer-intent'); await c.put('open', new Response(JSON.stringify({ qs, at: Date.now() }))); } catch (e) {}
    const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Prefer an existing window belonging to this app. On iOS the installed
    // PWA often isn't returned as a focusable client, in which case the tap
    // appeared to do nothing — the notification simply vanished. Falling
    // through to openWindow fixes that.
    for (const c of list) {
      if (c.url && c.url.startsWith(self.location.origin)) {
        if ('focus' in c) {
          // An already-open window is told which day to show, rather than
          // being navigated — reloading would lose any unsaved state.
          try {
            c.postMessage(d.dev ? { type:'OPEN_DEV', id: d.dev } : d.concert ? { type:'OPEN_CONCERTS' } : (d.bot && d.tab) ? { type:'OPEN_BOT', tab: d.tab, item: d.item || null } : (d.bot && !d.alertId) ? { type:'OPEN_BOT' } : { type:'OPEN_DATE', date: d.date || null, id: d.id || null, alert: !!d.alertId });
          } catch (e) {}
          return c.focus();
        }
      }
    }
    if (clients.openWindow) return clients.openWindow(target);
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method !== 'GET') return;

  // Libraries loaded from a CDN when needed (map, text reader). Cache them
  // (cache-first, they're versioned and never change) so they work offline.
  // The icons are served by the app itself since Dec 2026 (shell files).
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(
      caches.open(CACHE).then(async c => {
        const hit = await c.match(req);
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()).catch(()=>{});
          return res;
        } catch (e) { return hit || Response.error(); }
      })
    );
    return;
  }

  // Anything else from another origin: straight to network.
  if (url.origin !== self.location.origin) return;

  // API traffic is never cached, never intercepted — freshness matters far
  // more than offline access for tasks, fixtures and settings.
  if (url.pathname.startsWith('/api/')) return;

  // Shell assets: network first (so a deploy is picked up immediately),
  // falling back to cache only when genuinely offline.
  const page = req.mode === 'navigate';
  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          // A page load is also kept as '/', whatever its ?query, so the app
          // opens offline after "Check for updates" (which loads /?v=…).
          const page2 = page && url.pathname === '/' ? res.clone() : null;
          caches.open(CACHE).then(c => { c.put(req, copy); if (page2) c.put('/', page2); }).catch(() => {});
        }
        return res;
      })
      // Offline: the cached copy; only page loads fall back to the app shell
      // (a script must never receive the HTML page instead). Never answer
      // with nothing: Safari then shows "Returned response is null".
      .catch(async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        if (!page) return Response.error();
        return (await caches.match('/')) || (await caches.match(req, { ignoreSearch: true })) || offlinePage();
      })
  );
});
