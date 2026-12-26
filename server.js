const express = require('express');
const compression = require('compression');
const fs      = require('fs');
const path    = require('path');
const cron    = require('node-cron');
const webpush = require('web-push');
const fetch   = require('node-fetch');

const app       = express();
// Compress every response the browser can unpack (page, scripts, JSON): the
// page is ~790 KB as text but ~210 KB compressed. Must come first so it
// wraps everything below. The Screen remote's live link (WebSocket) isn't
// an ordinary response, so it is unaffected.
app.use(compression());
const PORT      = process.env.PORT || 3000;
// DATA_DIR is where data.json lives when Upstash isn't configured (local
// copies and tests). The live app on Northflank keeps its data in Upstash.
// Falls back to the app folder, which resets on every deploy.
const DATA_DIR  = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const SEED_FILE = path.join(__dirname, 'data.json'); // template shipped with the repo
const APP_URL   = process.env.APP_URL || ''; // the app's public address, used in notification links

// Note pictures arrive as JSON (base64), so allow bigger bodies than the 100 kB default.
// Bot reports: at most ~1 MB (checked before reading the body, with a clear answer).
const BOT_REPORT_MAX = 1024*1024;
app.use('/api/bot/report', (req, res, next) => {
  const n = parseInt(req.get('content-length')||'0');
  if(n > BOT_REPORT_MAX) return res.status(413).json({ error:'Report too large ('+Math.round(n/1024)+' KB). The limit is 1 MB — send fewer points in the series.' });
  next();
});
// Sign-in check for /api (see SIGN-IN below). Before body parsing, so a
// signed-out caller's upload isn't even read.
app.use((req, res, next) => authGate(req, res, next));
app.use(express.json({ limit:'12mb' }));
// Diagnostic pages (…/debug…) show raw answers from outside services, and some of those
// addresses contain a key. Every saved key is blanked out of their answers (Dec 2026).
app.use('/api', (req, res, next) => {
  if (/debug/i.test(req.path)) { const send = res.json.bind(res); res.json = o => send(maskSecrets(o)); }
  next();
});
// A body that isn't valid JSON gets a clear JSON answer (instead of an HTML error page).
app.use((err, req, res, next) => {
  if(err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ error:'The request body is not valid JSON: '+String(err.message).slice(0,120) });
  if(err && err.type === 'entity.too.large') return res.status(413).json({ error:'Request too large.' });
  next(err);
});
app.use(express.static(path.join(__dirname, 'public')));

// ═══════════════════════════════════════════════════
// FRIENDLY ERRORS (Dec 2026)
// What reaches the screen is plain English. Messages the app writes itself
// ("Wrong PIN.", "Set up the laptop first.") pass through unchanged;
// technical ones (database, network codes, programming errors, a service's
// raw answer) are put into words, and the original goes to the server log.
// Web addresses are never shown: they can carry a key.
// ═══════════════════════════════════════════════════
function friendlyError(e){
  const m = String((e && e.message) || e || '');
  let out = null;
  if(/upstash|redis/i.test(m)) out = 'Couldn’t reach the database just now. Your data is safe; try again in a minute.';
  else if(/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|EPROTO|socket hang up|network timeout|fetch failed|request to \S+ failed|certificate|aborted/i.test(m)) out = 'An outside service didn’t answer. It may be busy or down; try again in a few minutes.';
  else if(/\b429\b|Too Many Requests|rate.?limit/i.test(m)) out = 'An outside service says we asked too often. Try again later.';
  else if(/\bHTTP (401|403)\b|status(?: code)? (401|403)\b|\bUnauthorized\b|\bForbidden\b/i.test(m)) out = 'An outside service refused the key. Check it in Settings → Private.';
  else if(/\bHTTP 5\d\d\b|status(?: code)? 5\d\d\b/i.test(m)) out = 'An outside service had a problem. Try again in a few minutes.';
  else if(/Unexpected token|Unexpected end of JSON|in JSON at position|invalid json|is not valid JSON/i.test(m)) out = 'An outside service sent an answer we couldn’t read. Try again later.';
  else if(/is not a function|Cannot read prop|Cannot set prop|is not defined|of undefined|of null|TypeError|ReferenceError|RangeError|Maximum call stack|ENOENT|EACCES|ENOSPC/i.test(m)) out = 'Something went wrong on the server. Try again; if it keeps happening, tell Claude what you tapped.';
  if(out){ console.log('Error shown as plain text:', m.slice(0, 300)); return out; }
  return m.replace(/https?:\/\/[^\s)\]'"]+/g, 'the service').slice(0, 300) || 'Something went wrong. Try again.';
}

// ═══════════════════════════════════════════════════
// PRIVATE SETTINGS (password-protected)
// API keys, the home address, the Claude connector link and restore
// actions sit behind a password. The password is stored only as a scrypt
// hash. Unlocking gives the browser a short-lived token; secrets are never
// included in /api/data, so a visitor with the app's address alone can't
// read them. Forgot the password? Set PRIVATE_PASSWORD_RESET=yes in the
// host's environment, redeploy, set a new one, then remove the variable.
// ═══════════════════════════════════════════════════
const crypto = require('crypto');
const PRIVATE_SETTING_KEYS = ['footballDataKey','highlightlyKey','apiFootballKey','tsdbKey','orsKey',
  'mcpSecret','homeAddress','homeLat','homeLon','homeName','vapidPrivateKey','privatePass','cartoKey','ticketmasterKey','remoteKey','remotePhones','shellyKey','shellyServer','botKey'];
// Replaces every saved key / secret / password found anywhere in a value with "…" + its last 4.
function maskSecrets(o){
  try {
    const st = (_cache && _cache.settings) || {};
    const vals = PRIVATE_SETTING_KEYS.filter(k => /key|secret|pass|server/i.test(k))
      .map(k => st[k]).filter(v => typeof v === 'string' && v.length >= 6).sort((a, b) => b.length - a.length);
    if (!vals.length) return o;
    let t = JSON.stringify(o);
    for (const v of vals) { const enc = JSON.stringify(v).slice(1, -1); t = t.split(enc).join('…' + v.slice(-4)); }
    return JSON.parse(t);
  } catch (e) { return { error: 'Couldn’t show this safely.' }; }
}
// Telegram settings, retired with Telegram (Dec 2026). Removed from stored
// data at startup and never accepted from a browser, a backup or a snapshot.
const RETIRED_SETTING_KEYS = ['tgToken','tgChatId','tgMorningHour','tgMorningMin','tgWeeklyDay'];
function dropRetiredSettings(d){
  if(!d || !d.settings) return false;
  let changed = false;
  for(const k of RETIRED_SETTING_KEYS) if(k in d.settings){ delete d.settings[k]; changed = true; }
  return changed;
}
const PRIV_EDITABLE = ['footballDataKey','highlightlyKey','orsKey','cartoKey','ticketmasterKey','shellyKey','shellyServer'];
const PRIV_TTL_MS = 30*60*1000;              // 30 min, renewed while in use
const _privSessions = new Map();             // token -> expiry
let _privFails = 0, _privLockUntil = 0;

function privResetMode(){ return process.env.PRIVATE_PASSWORD_RESET === 'yes'; }
function privHasPassword(d){ return !privResetMode() && !!(d.settings && d.settings.privatePass && d.settings.privatePass.hash); }
function privHash(pw, salt){ return crypto.scryptSync(String(pw), salt, 64).toString('hex'); }
function privNewSession(){ const t = crypto.randomBytes(24).toString('hex'); _privSessions.set(t, Date.now()+PRIV_TTL_MS); return t; }
function privTokenOf(req){ return req.get('X-Private-Token') || ''; }
function privValid(tok){
  if(!tok) return false;
  const exp = _privSessions.get(tok);
  if(!exp) return false;
  if(exp < Date.now()){ _privSessions.delete(tok); return false; }
  _privSessions.set(tok, Date.now()+PRIV_TTL_MS);
  return true;
}
function requirePrivate(req, res, next){
  if(privValid(privTokenOf(req))) return next();
  res.status(401).json({ error:'Private settings are locked — unlock them in Settings first.', locked:true });
}
// What any visitor gets: everything the calendar needs, minus secrets.
// Kept only on the server and never replaced by a browser save, a backup
// restore or a snapshot roll-back: notes (and their PIN/passkeys/pictures)
// and the list of notifications still waiting to be cleared.
const KEEP_SERVER_SIDE = ['notes','notesAuth','notesImgs','alerts','games','dev','bot','auth','notifyState','shares'];
function publicView(d){
  const out = { ...d };
  const st = { ...(d.settings||{}) };
  st.hasHome = !!(st.homeLat && st.homeLon);
  st.privateSet = privHasPassword(d);
  for(const k of PRIVATE_SETTING_KEYS) delete st[k];
  for(const k of RETIRED_SETTING_KEYS) delete st[k];
  out.settings = st;
  delete out.pushSubs;
  delete out.notes; delete out.notesAuth; delete out.notesImgs;   // only via /api/notes, behind the PIN
  delete out.alerts;                                // served by /api/alerts
  delete out.games;                                 // served by /api/games/records
  delete out.dev;                                   // served by /api/dev
  delete out.bot;                                   // served by /api/bot
  delete out.shares;                                // served by /api/shares (real shares, tracked only)
  delete out.notifyState;                           // the server's own notes: last sent, what is waiting
  delete out.auth;                                  // signed-in devices: /api/auth/devices
  if(d.travelCache){
    out.travelCache = {};
    for(const [k,v] of Object.entries(d.travelCache)){
      if(!v) continue;
      const c = { ...v }; delete c.line; delete c.fromLat; delete c.fromLon;
      if(!c.fromPlace) delete c.fromName;           // the home label is your street
      out.travelCache[k] = c;
    }
  }
  return out;
}
// A browser save can never set or clear a secret; those go through
// /api/private only.
function stripPrivateIncoming(settings){
  if(!settings || typeof settings !== 'object') return settings;
  const o = { ...settings };
  for(const k of PRIVATE_SETTING_KEYS) delete o[k];
  for(const k of RETIRED_SETTING_KEYS) delete o[k];
  delete o.hasHome; delete o.privateSet;
  return o;
}
function privPasswordOk(pw){ return typeof pw === 'string' && pw.length >= 6 && pw.length <= 200; }

app.get('/api/private/status', (req, res) => {
  const d = readData();
  res.json({ hasPassword: privHasPassword(d), unlocked: privValid(privTokenOf(req)) });
});
app.post('/api/private/setup', (req, res) => {
  const d = readData();
  if(privHasPassword(d)) return res.status(409).json({ error:'A password is already set.' });
  const pw = req.body && req.body.password;
  if(!privPasswordOk(pw)) return res.status(400).json({ error:'Use at least 6 characters.' });
  const salt = crypto.randomBytes(16).toString('hex');
  d.settings = d.settings || {};
  d.settings.privatePass = { salt, hash: privHash(pw, salt), at: new Date().toISOString() };
  writeData(d);
  _privSessions.clear();
  authStart(req, res, 'password');      // sign-in starts now: this device stays signed in
  res.json({ ok:true, token: privNewSession() });
});
app.post('/api/private/unlock', (req, res) => {
  const now = Date.now();
  if(now < _privLockUntil) return res.status(429).json({ error:'Too many wrong attempts — try again in a few minutes.' });
  const d = readData();
  if(!privHasPassword(d)) return res.status(400).json({ error:'No password set yet.', needsSetup:true });
  const pp = d.settings.privatePass;
  const pw = String((req.body && req.body.password) || '');
  const got = Buffer.from(privHash(pw, pp.salt), 'hex'), want = Buffer.from(pp.hash, 'hex');
  if(got.length === want.length && crypto.timingSafeEqual(got, want)){
    _privFails = 0;
    return res.json({ ok:true, token: privNewSession() });
  }
  _privFails++;
  if(_privFails >= 5){ _privFails = 0; _privLockUntil = now + 5*60*1000; }
  res.status(401).json({ error:'Wrong password.' });
});
app.post('/api/private/lock', (req, res) => {
  _privSessions.delete(privTokenOf(req));
  res.json({ ok:true });
});
app.post('/api/private/password', requirePrivate, (req, res) => {
  const d = readData();
  const { current, password } = req.body || {};
  const pp = d.settings && d.settings.privatePass;
  if(pp && privHash(String(current||''), pp.salt) !== pp.hash) return res.status(401).json({ error:'Current password is wrong.' });
  if(!privPasswordOk(password)) return res.status(400).json({ error:'Use at least 6 characters.' });
  const salt = crypto.randomBytes(16).toString('hex');
  d.settings.privatePass = { salt, hash: privHash(password, salt), at: new Date().toISOString() };
  writeData(d);
  _privSessions.clear();
  res.json({ ok:true, token: privNewSession() });
});
app.get('/api/private', requirePrivate, (req, res) => {
  const st = readData().settings || {};
  res.json({ footballDataKey: st.footballDataKey||'', highlightlyKey: st.highlightlyKey||'', orsKey: st.orsKey||'', cartoKey: st.cartoKey||'', ticketmasterKey: st.ticketmasterKey||'',
             shellyKey: st.shellyKey||'', shellyServer: st.shellyServer||'',
             homeAddress: st.homeAddress||'', homeName: st.homeName||'' });
});
app.post('/api/private', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  let routing = false;
  for(const k of PRIV_EDITABLE){
    if(req.body && typeof req.body[k] === 'string'){
      if(k === 'orsKey' && d.settings.orsKey !== req.body[k].trim()) routing = true;
      d.settings[k] = req.body[k].trim();
    }
  }
  if(routing) d.travelCache = {};               // routes depend on the key
  writeData(d);
  res.json({ ok:true });
});
// Everything below these prefixes needs the private unlock.
['/api/restore','/api/mcp','/api/home'].forEach(pfx => app.use(pfx, requirePrivate));
app.use('/api/snapshots/:id/restore', requirePrivate);

// ═══════════════════════════════════════════════════
// SIGN-IN (Dec 2026)
// The app's address alone no longer opens your data. Each device signs in
// once, with Face ID / fingerprint / Windows Hello (a passkey) or the
// Private settings password, then stays signed in for a year, renewed
// whenever it's used. The browser keeps a random sign-in code in a cookie
// that page scripts can't read; the server stores only its hash (d.auth,
// server-side only, never in /api/data or backups).
// Still open without signing in: the page files (they hold no data),
// /api/version, and callers that bring their own key: the bots (X-Bot-Key),
// the laptop helper (remote key) and the Claude connector (/mcp/<secret>).
// No Private password set, or PRIVATE_PASSWORD_RESET=yes: no sign-in, as before.
// ═══════════════════════════════════════════════════
const AUTH_COOKIE = 'org_sess';
const AUTH_TTL_MS = 365*24*3600*1000;            // a year, renewed with use
const AUTH_SEEN_SAVE_MS = 24*3600*1000;          // "last used" is saved at most once a day per device
const AUTH_MAX_SESSIONS = 20;
// [method, path]: a path ending in / covers everything under it; otherwise exact.
const AUTH_OPEN = [['*','/api/auth/'], ['*','/api/version'],
  ['POST','/api/bot/report'], ['GET','/api/bot/control'], ['GET','/api/bot/entries'],   // bot key
  ['GET','/api/remote/poll'], ['POST','/api/remote/done']];                            // remote key
let _loginFails = 0, _loginLockUntil = 0;
const authSha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function authOn(){ return !!_cache && privHasPassword(_cache); }
function authOf(d){ if(!d.auth) d.auth = {}; d.auth.sessions = d.auth.sessions || []; d.auth.creds = d.auth.creds || []; return d.auth; }
function authCookieOf(req){
  const m = String(req.headers.cookie||'').match(/(?:^|;\s*)org_sess=([0-9a-f]{64})(?:;|$)/);
  return m ? m[1] : '';
}
function authSetCookie(req, res, tok, maxAgeS){
  const https = req.secure || /https/i.test(String(req.get('X-Forwarded-Proto')||''));
  res.append('Set-Cookie', AUTH_COOKIE+'='+tok+'; Path=/; Max-Age='+maxAgeS+'; HttpOnly; SameSite=Lax'+(https?'; Secure':''));
}
// The signed-in session of this request, read straight from memory (no copy).
function authSessionOf(req){
  const tok = authCookieOf(req); if(!tok) return null;
  const h = authSha(tok);
  const s = ((_cache && _cache.auth && _cache.auth.sessions) || []).find(x => x.hash === h);
  return s && s.exp > Date.now() ? s : null;
}
// Renew a year from now, saved lazily and at most once a day (Upstash traffic).
function authTouch(req, res, s){
  const now = Date.now();
  if(now - Date.parse(s.seen||0) < AUTH_SEEN_SAVE_MS) return;
  const d = readData(); const x = authOf(d).sessions.find(y => y.id === s.id); if(!x) return;
  x.seen = new Date(now).toISOString(); x.exp = now + AUTH_TTL_MS;
  writeData(d, { lazy:true, auth:true });
  authSetCookie(req, res, authCookieOf(req), AUTH_TTL_MS/1000);
}
function authGate(req, res, next){
  let p = req.path; try{ p = decodeURIComponent(p); }catch(e){}
  p = p.toLowerCase().replace(/\/{2,}/g, '/');
  if(!(p === '/api' || p.startsWith('/api/'))) return next();
  if(!authOn()) return next();
  if(AUTH_OPEN.some(([m, q]) => (m === '*' || m === req.method) && (q.endsWith('/') ? p.startsWith(q) : (p === q || p === q+'/')))) return next();
  const s = authSessionOf(req);
  if(s){ req.authSession = s; authTouch(req, res, s); return next(); }
  res.set('X-Login', '1').status(401).json({ error:'Please sign in.', login:true });
}
function requireSignedIn(req, res, next){
  if(!authOn() || authSessionOf(req)) return next();
  res.set('X-Login', '1').status(401).json({ error:'Please sign in.', login:true });
}
// "iPhone · Safari", "Windows PC · Chrome"…: just so you can tell devices apart.
function authDeviceLabel(req){
  const ua = String(req.get('User-Agent')||'');
  const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows PC' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return br ? dev+' · '+br : dev;
}
function authStart(req, res, how){
  const d = readData(); const a = authOf(d);
  const tok = crypto.randomBytes(32).toString('hex'), now = new Date();
  a.sessions = a.sessions.filter(s => s.exp > Date.now())
    .sort((x, y) => Date.parse(y.seen) - Date.parse(x.seen)).slice(0, AUTH_MAX_SESSIONS-1);
  a.sessions.push({ id: crypto.randomBytes(6).toString('hex'), hash: authSha(tok), label: authDeviceLabel(req), how,
    at: now.toISOString(), seen: now.toISOString(), exp: now.getTime() + AUTH_TTL_MS });
  writeData(d, { auth:true });
  authSetCookie(req, res, tok, AUTH_TTL_MS/1000);
}
// Passkeys that can sign in: the sign-in ones, and Face ID already set up for Notes.
function authPasskeys(d){
  return [...((d.auth && d.auth.creds) || []).map(c => ({ c, list:'auth' })),
          ...((d.notesAuth && d.notesAuth.creds) || []).map(c => ({ c, list:'notes' }))];
}

app.get('/api/auth/status', (req, res) => {
  const d = _cache || {};
  res.json({ on: authOn(), signedIn: !!authSessionOf(req), passkeys: authOn() ? authPasskeys(d).length : 0,
    lockedFor: _loginLockUntil > Date.now() ? Math.ceil((_loginLockUntil - Date.now())/1000) : 0 });
});
app.post('/api/auth/login', (req, res) => {
  if(!authOn()) return res.json({ ok:true });
  const now = Date.now();
  if(now < _loginLockUntil) return res.status(429).json({ error:'Too many wrong tries. Try again in '+Math.ceil((_loginLockUntil-now)/60000)+' min, or use Face ID.', lockedFor: Math.ceil((_loginLockUntil-now)/1000) });
  const pp = _cache.settings.privatePass;
  const got = Buffer.from(privHash(String((req.body && req.body.password) || ''), pp.salt), 'hex'), want = Buffer.from(pp.hash, 'hex');
  if(got.length === want.length && crypto.timingSafeEqual(got, want)){
    _loginFails = 0; _loginLockUntil = 0;
    authStart(req, res, 'password');
    return res.json({ ok:true });
  }
  _loginFails++;
  // 5 tries, then 1 min, 5 min, 15 min, 1 h…
  if(_loginFails >= 5){ const steps = [60,300,900,3600]; _loginLockUntil = now + 1000*steps[Math.min(steps.length-1, _loginFails-5)]; }
  res.status(401).json({ error: _loginFails >= 5 ? 'Wrong password. Locked for a while.' : 'Wrong password.', triesLeft: Math.max(0, 5-_loginFails) });
});
app.post('/api/auth/passkey/begin', (req, res) => {
  const list = authOn() ? authPasskeys(readData()) : [];
  if(!list.length) return res.status(400).json({ error:'Face ID isn’t set up yet. Sign in with the password.' });
  res.json({ challenge: notesChallenge('login-get'), allow: list.map(x => x.c.id) });
});
app.post('/api/auth/passkey/finish', (req, res) => {
  try{
    if(!authOn()) return res.json({ ok:true });
    const b = req.body || {};
    const d = readData();
    const hit = authPasskeys(d).find(x => x.c.id === String(b.id||''));
    if(!hit) throw new Error('This device’s Face ID isn’t registered any more. Sign in with the password.');
    passkeyVerify(hit.c, b, 'login-get');
    writeData(d, { lazy:true, auth:true });           // the new counter; nothing else changed
    authStart(req, res, 'passkey');
    res.json({ ok:true });
  }catch(e){ res.status(401).json({ error: friendlyError(e) }); }
});
app.post('/api/auth/passkey/register-begin', requireSignedIn, (req, res) => {
  const d = readData(); const a = authOf(d);
  if(!a.userId){ a.userId = b64u(crypto.randomBytes(16)); writeData(d, { auth:true }); }
  res.json({ challenge: notesChallenge('login-create'), userId: a.userId, exclude: authPasskeys(d).map(x => x.c.id) });
});
app.post('/api/auth/passkey/register-finish', requireSignedIn, (req, res) => {
  try{
    const cred = passkeyCreate(req.body || {}, 'login-create');
    const d = readData(); const a = authOf(d);
    a.creds = a.creds.filter(c => c.id !== cred.id).slice(-9);
    cred.label = authDeviceLabel(req);
    a.creds.push(cred);
    writeData(d, { auth:true });
    res.json({ ok:true, id: cred.id });
  }catch(e){ res.status(400).json({ error:'Couldn’t set up Face ID / fingerprint: '+e.message }); }
});
function authDevicesView(req, d){
  const cur = authSessionOf(req);
  return {
    on: authOn(),
    sessions: ((d.auth && d.auth.sessions) || []).filter(s => s.exp > Date.now())
      .sort((x, y) => Date.parse(y.seen) - Date.parse(x.seen))
      .map(s => ({ id:s.id, label:s.label, how:s.how, at:s.at, seen:s.seen, current: !!cur && cur.id === s.id })),
    passkeys: authPasskeys(d).map(({ c, list }) => ({ id:c.id, label:c.label, at:c.at, last:c.last||null, notes: list === 'notes' }))
  };
}
app.get('/api/auth/devices', requireSignedIn, (req, res) => res.json(authDevicesView(req, readData())));
app.post('/api/auth/logout', (req, res) => {
  const s = authSessionOf(req);
  if(s){ const d = readData(); const a = authOf(d); a.sessions = a.sessions.filter(x => x.id !== s.id); writeData(d, { auth:true }); }
  authSetCookie(req, res, '', 0);
  res.json({ ok:true });
});
// Sign out one device, or every other device ({ others:true }).
app.post('/api/auth/devices/remove', requireSignedIn, (req, res) => {
  const b = req.body || {}, cur = authSessionOf(req);
  const d = readData(); const a = authOf(d);
  a.sessions = b.others ? a.sessions.filter(x => cur && x.id === cur.id) : a.sessions.filter(x => x.id !== String(b.id||''));
  writeData(d, { auth:true });
  res.json(authDevicesView(req, d));
});
// Remove a Face ID / fingerprint (a sign-in one, or a Notes one).
app.post('/api/auth/passkey/remove', requireSignedIn, (req, res) => {
  const id = String((req.body||{}).id||'');
  const d = readData(); const a = authOf(d);
  a.creds = a.creds.filter(c => c.id !== id);
  if(d.notesAuth && d.notesAuth.creds) d.notesAuth.creds = d.notesAuth.creds.filter(c => c.id !== id);
  writeData(d, { auth:true });
  res.json(authDevicesView(req, d));
});

// ═══════════════════════════════════════════════════
// DATA
// ═══════════════════════════════════════════════════
const DEFAULT_DATA = {
  tasks: [], sportEvents: [],
  groups: [
    {id:'g_pers',name:'Personal',color:'#a78bfa'},
    {id:'g_home',name:'Home',color:'#4f8ef7'},
    {id:'g_car',name:'Car',color:'#94a3b8'},
    {id:'g_work',name:'Work',color:'#34d399'},
    {id:'g_sport',name:'Sport',color:'#f97316'}
  ],
  settings: {
    wxLat: 45.689, wxLon: 21.903, wxLocName: 'Lugoj, RO',
    apiFootballKey: '', footballDataKey: '', highlightlyKey: '', tsdbKey: '123'
  },
  follows: { teams: [], competitions: [] }
};

// ═══════════════════════════════════════════════════
// STORAGE
// Two interchangeable backends, chosen automatically:
//
//   1. Upstash Redis (when UPSTASH_REDIS_REST_URL + _TOKEN are set) — lets
//      the app run on hosts with no persistent disk, which is what makes a
//      genuinely free deployment possible.
//   2. Local file (fallback) — used for local development, or any host
//      where a real volume is mounted at DATA_DIR.
//
// readData()/writeData() stay SYNCHRONOUS in both cases so the rest of the
// app is untouched. That works because the whole dataset is small and is
// held in memory: reads are served from the cache, and writes update the
// cache immediately then persist in the background. It also keeps Redis
// command usage tiny (writes only), comfortably inside the free tier.
// ═══════════════════════════════════════════════════
const _startedAt  = new Date().toISOString();
const REDIS_URL   = process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const USE_REDIS   = !!(REDIS_URL && REDIS_TOKEN);
const REDIS_KEY   = 'organizer:data';

let _cache = null;        // authoritative in-memory copy
let _writeTimer = null;   // debounce so bursts of saves cost one command
let _writePending = false;

// Upstash free tier: 10 GB of traffic a month. Count what this server sends
// and receives per day so it can be checked in /api/version.
const _redisUse = { day:'', commands:0, bytes:0, sets:0 };
function redisCount(n){
  const day = new Date().toISOString().slice(0,10);
  if(_redisUse.day !== day){ _redisUse.day = day; _redisUse.commands = 0; _redisUse.bytes = 0; _redisUse.sets = 0; }
  _redisUse.bytes += n;
}
async function redisCmd(command) {
  const body = JSON.stringify(command);
  redisCount(body.length); _redisUse.commands++; if(command[0] === 'SET') _redisUse.sets++;
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body
  });
  if (!r.ok) throw new Error(`Upstash HTTP ${r.status}: ${(await r.text()).slice(0,200)}`);
  const txt = await r.text(); redisCount(txt.length);
  const d = JSON.parse(txt);
  if (d.error) throw new Error('Upstash error: ' + d.error);
  return d.result;
}

// Called once at startup, before the server accepts traffic.
async function initStorage() {
  if (USE_REDIS) {
    try {
      const raw = await redisCmd(['GET', REDIS_KEY]);
      if (raw) {
        _cache = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (_cache._rev === undefined) _cache._rev = Date.now();
        console.log('   Storage: Upstash Redis (loaded existing data)');
      } else {
        _cache = JSON.parse(JSON.stringify(DEFAULT_DATA));
        await redisCmd(['SET', REDIS_KEY, JSON.stringify(_cache)]);
        console.log('   Storage: Upstash Redis (initialised empty dataset)');
      }
      return;
    } catch (e) {
      // Fail loudly rather than silently falling back and appearing to lose
      // everything — a bad token should be obvious, not mysterious.
      console.error('   ✗ Upstash Redis unreachable:', e.message);
      console.error('     Check UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN.');
      throw e;
    }
  }
  // File backend
  ensureDataFile();
  try { _cache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch (e) { _cache = JSON.parse(JSON.stringify(DEFAULT_DATA)); }
  if (_cache && _cache._rev === undefined) _cache._rev = Date.now();
  console.log(`   Storage: file at ${DATA_FILE}${DATA_DIR===__dirname ? ' ⚠️  NOT on a persistent volume — will reset on every deploy!' : ' (persistent volume)'}`);
}

function ensureDataFile() {
  if (fs.existsSync(DATA_FILE)) return;
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch(e) {}
  let seed = DEFAULT_DATA;
  if (DATA_FILE !== SEED_FILE && fs.existsSync(SEED_FILE)) {
    try { seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); } catch(e) {}
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2));
  console.log(`Seeded new data file at ${DATA_FILE}`);
}

function readData() {
  if (!_cache) return JSON.parse(JSON.stringify(DEFAULT_DATA));
  // Hand back a copy: callers routinely mutate what they get and then pass
  // it to writeData, and sharing the live object would let a half-finished
  // mutation leak into unrelated reads.
  return JSON.parse(JSON.stringify(_cache));
}
// The live data itself, without a copy: for frequent READ-ONLY paths only (bot check-ins every
// 5 minutes per bot, page loads). Never change what it returns, never pass it to writeData, and
// don't keep it across an await (a save can replace it). Anything that changes data uses readData.
function peekData() {
  return _cache || readData();
}

// Bot reports arrive every 5 minutes from 11 bots. Saving the whole record
// to Upstash after each one used 10 GB in two weeks (Nov 2026), so their
// saves are "lazy": kept in memory and written at most every 15 minutes.
// Your own edits, alerts and the emergency stop still save at once.
const LAZY_SAVE_MS = +process.env.LAZY_SAVE_MS || 15 * 60000;   // env only for tests
let _writeDue = 0;
// Notifications waiting for their time (quiet hours, or a kind's own hours). The list in memory is
// the true one; every save carries it along (notifyState.held), so a restart doesn't lose them.
let _heldPush = null;
function heldPushes(){ if (!_heldPush) { const h = (peekData().notifyState||{}).held; _heldPush = Array.isArray(h) ? h : []; } return _heldPush; }
function setHeldPushes(list){ _heldPush = list; writeData(readData(), { lazy:true }); }
function writeData(data, opts) {
  if (_heldPush) { const ns = { ...(data.notifyState||{}) }; if (_heldPush.length) ns.held = _heldPush; else delete ns.held;
    if (data.notifyState || _heldPush.length) data.notifyState = ns; }
  // Every write gets a revision stamp. Clients send back the revision they
  // loaded, which lets the server spot a stale payload and merge instead of
  // blindly overwriting (see /api/data below).
  data._rev = Date.now();
  // Signed-in devices belong to the sign-in code alone. Other handlers read
  // the data, wait (Upstash, a bot's extra data…), then save their copy; that
  // copy must not undo a sign-in made meanwhile.
  if (!(opts && opts.auth) && _cache) { if (_cache.auth) data.auth = _cache.auth; else delete data.auth; }
  _cache = data;
  if (!USE_REDIS) {
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }
    catch(e) { console.log('File write error:', e.message); }
    return;
  }
  // Debounce: several writeData calls in quick succession (common during a
  // sync) collapse into a single Redis command.
  _writePending = true;
  const due = Date.now() + (opts && opts.lazy ? LAZY_SAVE_MS : 400);
  if (_writeTimer && _writeDue <= due) return;      // a save is already coming sooner
  if (_writeTimer) clearTimeout(_writeTimer);
  _writeDue = due;
  _writeTimer = setTimeout(() => { _writeTimer = null; _writeDue = 0; flushToRedis(); }, due - Date.now());
}

async function flushToRedis() {
  if (!USE_REDIS || !_writePending) return;
  _writePending = false;
  try {
    await redisCmd(['SET', REDIS_KEY, JSON.stringify(_cache)]);
  } catch (e) {
    console.log('Redis write failed, will retry on next write:', e.message);
    _writePending = true; // don't lose the pending state
    // Try again in 15 minutes even if nothing else changes (not sooner, so a
    // suspended database isn't hammered).
    if (!_writeTimer){ _writeDue = Date.now() + LAZY_SAVE_MS; _writeTimer = setTimeout(() => { _writeTimer = null; _writeDue = 0; flushToRedis(); }, LAZY_SAVE_MS); }
  }
}

// ═══════════════════════════════════════════════════
// SNAPSHOTS — point-in-time copies kept separately from the live dataset,
// so a bad edit or a failed restore can always be rolled back. Stored under
// their own keys (never nested inside the main record, which would make it
// grow on every backup).
// ═══════════════════════════════════════════════════
const SNAP_PREFIX = 'organizer:snapshot:';
const SNAP_KEEP   = 6;   // keep roughly six months of monthly snapshots
const SNAP_DIR    = path.join(DATA_DIR, 'snapshots');

async function saveSnapshot(label) {
  const id = new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
  const payload = JSON.stringify({ id, label: label||'manual', createdAt: new Date().toISOString(), data: _cache });
  if (USE_REDIS) {
    await redisCmd(['SET', SNAP_PREFIX + id, payload]);
  } else {
    try { fs.mkdirSync(SNAP_DIR, { recursive: true }); } catch(e) {}
    fs.writeFileSync(path.join(SNAP_DIR, id + '.json'), payload);
  }
  await pruneSnapshots();
  return id;
}

async function listSnapshots() {
  let ids = [];
  if (USE_REDIS) {
    const keys = await redisCmd(['KEYS', SNAP_PREFIX + '*']) || [];
    ids = keys.map(k => k.replace(SNAP_PREFIX, ''));
  } else {
    try { ids = fs.readdirSync(SNAP_DIR).filter(f=>f.endsWith('.json')).map(f=>f.replace('.json','')); }
    catch(e) { ids = []; }
  }
  return ids.sort().reverse(); // newest first
}

async function getSnapshot(id) {
  if (!/^[\w\-]+$/.test(String(id))) return null; // guard against key/path injection
  if (USE_REDIS) {
    const raw = await redisCmd(['GET', SNAP_PREFIX + id]);
    return raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
  }
  try { return JSON.parse(fs.readFileSync(path.join(SNAP_DIR, id + '.json'), 'utf8')); }
  catch(e) { return null; }
}

async function pruneSnapshots() {
  const ids = await listSnapshots();
  const stale = ids.slice(SNAP_KEEP);
  for (const id of stale) {
    try {
      if (USE_REDIS) await redisCmd(['DEL', SNAP_PREFIX + id]);
      else fs.unlinkSync(path.join(SNAP_DIR, id + '.json'));
    } catch(e) {}
  }
  return stale.length;
}

// Make sure a pending write isn't lost if the container is stopped.
async function flushAndExit(signal) {
  console.log(`Received ${signal} — flushing pending data…`);
  if (_writeTimer) clearTimeout(_writeTimer);
  try { await flushToRedis(); } catch(e) {}
  try { await botxFlushAll(); } catch(e) {}
  process.exit(0);
}
process.on('SIGTERM', () => flushAndExit('SIGTERM'));
process.on('SIGINT',  () => flushAndExit('SIGINT'));

// ═══════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════
function getToday() {
  const n=new Date();
  return n.getFullYear()+'-'+String(n.getMonth()+1).padStart(2,'0')+'-'+String(n.getDate()).padStart(2,'0');
}
function fmtTime(t) {
  if(!t)return'00:00';
  const p=String(t);
  return p.includes(':')?p:p.padStart(2,'0')+':00';
}
// Converts "HH:MM" (or "H") to minutes-since-midnight for correct chronological sorting.
function timeToMinutes(t) {
  const s = fmtTime(t);
  const [h,m] = s.split(':').map(Number);
  return (h||0)*60+(m||0);
}
function addDays(dateStr,n) {
  const d=new Date(dateStr+'T00:00:00');
  d.setDate(d.getDate()+n);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function uid() { return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,5); }

function matchesDate(ev, ds) {
  if(!ev.date) return false;
  const freq = ev.freq||'none';
  if(freq==='none') return ev.date===ds;
  const base=new Date(ev.date+'T00:00:00');
  const tgt =new Date(ds+'T00:00:00');
  if(tgt<base) return false;
  if(ev.until && ds>ev.until) return false;   // repeat period ends (Dec 2026)
  if(freq==='daily')   return !Array.isArray(ev.days) || !ev.days.length || ev.days.includes(tgt.getDay());
  if(freq==='weekly')  return base.getDay()===tgt.getDay();
  if(freq==='monthly') return base.getDate()===tgt.getDate();
  if(freq==='yearly')  return base.getMonth()===tgt.getMonth()&&base.getDate()===tgt.getDate();
  return false;
}

// Repeating tasks track completion per occurrence (doneDates), so ticking
// off one month doesn't mark every month done. Non-repeating tasks keep a
// simple boolean.
function isDoneOn(task, ds){
  if(!task) return false;
  if(!task.freq || task.freq==='none') return !!task.done;
  return Array.isArray(task.doneDates) && task.doneDates.includes(ds);
}

function eventsOnDay(data, ds) {
  return [
    ...data.tasks.map(t=>({...t,_type:'task',_occDate:ds,done:isDoneOn(t,ds)})),
    ...(data.sportEvents||[]).map(e=>({...e,_type:'sport'}))
  ].filter(ev=>matchesDate(ev,ds))
   .sort((a,b)=>{
     const dt=timeToMinutes(a.time)-timeToMinutes(b.time);
     if(dt!==0) return dt;
     // Same time: tasks (personal items) come before sport fixtures.
     if(a._type!==b._type) return a._type==='task'?-1:1;
     return 0;
   });
}

// Same grouping rule as the app: a match involving a followed TEAM always
// shows on its own with real team names. Everything else that only belongs
// to a followed COMPETITION shows generically as the competition — even a
// single fixture — collapsing multiple same-competition matches into one
// expandable entry.
function collapseSportEventsSrv(data, sportEvs){
  const followedTeamIds = new Set(((data.follows&&data.follows.teams)||[]).map(t=>String(t.providerId)));
  const isTeamMatch = e => e.followType==='team' || (e.home && e.away && (followedTeamIds.has(String(e.home.id)) || followedTeamIds.has(String(e.away.id))));
  const teamSlots = sportEvs.filter(isTeamMatch).map(e=>({...e,_display:'single'}));
  const rest = sportEvs.filter(e=>!isTeamMatch(e));
  const manual = rest.filter(e=>e.source!=='auto').map(e=>({...e,_display:'single'}));
  const autoRest = rest.filter(e=>e.source==='auto');
  // Group by competition AND kick-off time, matching the app exactly: the
  // day view shows a fresh "Serie A" header for each distinct time slot
  // rather than one bucket for the whole day. The briefing previously used
  // day-level grouping, so it didn't mirror what you see on screen.
  const groups = {};
  autoRest.forEach(e=>{
    const key = (e.competitionId || ('single_'+e.id)) + '|' + fmtTime(e.time);
    (groups[key] = groups[key]||[]).push(e);
  });
  const restSlots = Object.values(groups).map(g=>{
    const sorted=[...g].sort((a,b)=>(a.name||'').localeCompare(b.name||''));
    return {
      _type:'sport', _display:'collapsed',
      id:'collapsed_'+(sorted[0].competitionId||sorted[0].id)+'_'+sorted[0].date+'_'+fmtTime(sorted[0].time),
      time: sorted[0].time, name: sorted[0].competitionName || 'Competition',
      competitionId: sorted[0].competitionId, date: sorted[0].date,
      count: sorted.length, fixtures: sorted
    };
  });
  return [...teamSlots, ...manual, ...restSlots];
}

// Same eventsOnDay filtering, but with sport fixtures pre-grouped per the
// rule above, re-sorted with tasks. Used by the chat box and the Claude
// connector for "what's happening on day X".
function groupedEventsOnDay(data, ds){
  const tasks = data.tasks.map(t=>({...t,_type:'task',_occDate:ds,done:isDoneOn(t,ds)})).filter(ev=>matchesDate(ev,ds));
  const sportsRaw = (data.sportEvents||[]).map(e=>({...e,_type:'sport'})).filter(ev=>matchesDate(ev,ds));
  const sports = collapseSportEventsSrv(data, sportsRaw);
  return [...tasks, ...sports].sort((a,b)=>{
    const dt=timeToMinutes(a.time)-timeToMinutes(b.time);
    if(dt!==0) return dt;
    if(a._type!==b._type) return a._type==='task'?-1:1;
    return 0;
  });
}

// Maps a group's hex color to the closest circle emoji, for text replies
// (chat box) where real colours can't be shown.
const CIRCLE_EMOJI = [
  { hex:'#ef4444', e:'🔴' }, { hex:'#f97316', e:'🟠' }, { hex:'#eab308', e:'🟡' },
  { hex:'#22c55e', e:'🟢' }, { hex:'#3b82f6', e:'🔵' }, { hex:'#a855f7', e:'🟣' },
  { hex:'#92400e', e:'🟤' }, { hex:'#111827', e:'⚫' }, { hex:'#e2e8f0', e:'⚪' }
];
function hexToRgb(hex){
  const h = hex.replace('#','');
  return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16)];
}
function colorEmoji(hex){
  if(!hex) return '⚪';
  try{
    const [r,g,b] = hexToRgb(hex);
    // Low-saturation (grayish) colors should map to white/black, not
    // whichever hue happens to be numerically closest in raw RGB space.
    const maxc = Math.max(r,g,b), minc = Math.min(r,g,b);
    if (maxc - minc < 40) {
      const brightness = (r+g+b)/3;
      return brightness > 128 ? '⚪' : '⚫';
    }
    let best=CIRCLE_EMOJI[0], bestD=Infinity;
    for(const c of CIRCLE_EMOJI){
      const [cr,cg,cb] = hexToRgb(c.hex);
      const d = (r-cr)**2 + (g-cg)**2 + (b-cb)**2;
      if(d<bestD){ bestD=d; best=c; }
    }
    return best.e;
  }catch(e){ return '⚪'; }
}
function groupColor(data, groupId){
  const g = (data.groups||[]).find(x=>x.id===groupId);
  return g ? g.color : null;
}

// Formats one agenda line for a task or sport slot, plus an optional inline
// keyboard button for collapsed competition slots (tap to expand).
function formatEventLine(data, ev){
  if(ev._type==='task'){
    const emoji = colorEmoji(groupColor(data, ev.group));
    const g = (data.groups||[]).find(x=>x.id===ev.group);
    let line = emoji+' <b>'+ev.name+'</b> — '+fmtTime(ev.time);
    // Second line mirrors the sub-label under a task card in the app:
    // group, repeat and reminder badges.
    const bits = [];
    if (g) bits.push(g.name);
    if (ev.freq && ev.freq !== 'none') bits.push('🔁 '+ev.freq+(ev.freq==='daily'&&Array.isArray(ev.days)&&ev.days.length&&ev.days.length<7?' ('+ev.days.map(n=>['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][n]).join(' ')+')':'')+(ev.until?' until '+ev.until:''));
    if (ev.priority && ev.priority !== 'normal') bits.push('⚠️ '+ev.priority);
    const rl = remindersOf(ev);
    if (rl.length) bits.push('🔔 '+rl.sort((a,b)=>b-a).map(reminderLabel).join(', ')+' before');
    if (bits.length) line += '\n   <i>'+bits.join(' · ')+'</i>';
    if (ev.notes) line += '\n   📝 '+ev.notes;
    return { line, button:null };
  }
  // Competition slot — list its fixtures inline, indented, exactly as the
  // app shows them beneath the competition header.
  if(ev._display==='collapsed'){
    let line = '🏆 <b>'+ev.name+'</b> — '+fmtTime(ev.time);
    ev.fixtures.forEach(f=>{
      const nm = (f.home && f.away) ? (f.home.name+' vs '+f.away.name) : f.name;
      line += '\n   • '+nm;   // no scores: see renderSportCard in index.html
    });
    const button = ev.count>1
      ? { text:'📋 '+ev.name+' — '+ev.count+' fixtures', callback_data:'fx|'+ev.date+'|'+ev.competitionId }
      : null;
    return { line, button };
  }
  // A followed team's own match — shown on its own, like the highlighted
  // card in the app.
  let line = '⭐ <b>'+ev.name+'</b> — '+fmtTime(ev.time);
  if(ev.competitionName) line += '\n   <i>'+ev.competitionName+'</i>';
  return { line, button:null };
}

// The message sent when someone taps "View fixtures" on a collapsed
// competition slot in a briefing.
function formatFixtureListMsg(slot){
  const d = new Date(slot.date+'T00:00:00');
  const dateLabel = d.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'});
  let msg = '🏆 <b>'+slot.name+'</b>\n'+dateLabel+'\n\n';
  slot.fixtures.forEach(f=>{
    msg += '⏱ '+fmtTime(f.time)+' — <b>'+f.name+'</b>';
    msg += '\n';
  });
  return msg;
}

// ═══════════════════════════════════════════════════
// WEEKLY SUMMARY (the chat box's "week" command)
// ═══════════════════════════════════════════════════
function buildWeeklyMsg(data) {
  const today  = getToday();
  const dt     = new Date().toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'});
  const active = data.tasks.filter(t=>!t.done);
  const sports = data.sportEvents||[];

  let msg = '📆 <b>Weekly summary — '+dt+'</b>\n\n';
  msg += '📋 <b>'+active.length+'</b> active tasks · 🏆 <b>'+sports.length+'</b> sport events\n\n';
  const buttons = [];

  const urgent = active.filter(t=>t.priority==='very');
  const high   = active.filter(t=>t.priority==='high');
  if(urgent.length){ msg+='🚨 <b>URGENT:</b>\n'; urgent.forEach(t=>msg+='• '+t.name+' ('+t.date+')\n'); msg+='\n'; }
  if(high.length)  { msg+='⚠️ <b>High priority:</b>\n'; high.forEach(t=>msg+='• '+t.name+' ('+t.date+')\n'); msg+='\n'; }

  msg += '<b>This week\'s schedule:</b>\n';
  for(let i=0;i<7;i++){
    const ds = addDays(today,i);
    const dayEvs = groupedEventsOnDay(data,ds);
    if(dayEvs.length){
      const dObj = new Date(ds+'T00:00:00');
      msg += '\n<b>'+dObj.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'})+'</b>\n';
      dayEvs.forEach(ev=>{
        const { line, button } = formatEventLine(data, ev);
        msg += line+'\n';
        if(button) buttons.push([{ ...button, text: button.text+' ('+new Date(ds+'T00:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short'})+')' }]);
      });
    }
  }
  msg += '\n—\n🗂 Personal Organizer';
  return { msg, buttons };
}

// ═══════════════════════════════════════════════════
// CHAT BOX — COMMAND PARSER (also understands Romanian)
// ═══════════════════════════════════════════════════
function parseDate(str, today) {
  if(!str) return null;
  const s = str.toLowerCase().trim();
  const yr = new Date().getFullYear();

  if(s==='today'||s==='azi')   return today;
  if(s==='tomorrow'||s==='maine') return addDays(today,1);

  // Next weekday
  const DAYS={sunday:0,monday:1,tuesday:2,wednesday:3,thursday:4,friday:5,saturday:6,
              duminica:0,luni:1,marti:2,miercuri:3,joi:4,vineri:5,sambata:6};
  const dm = s.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|luni|marti|miercuri|joi|vineri|sambata|duminica)\b/);
  if(dm){ const di=DAYS[dm[1]]; const base=new Date(today+'T00:00:00'); let diff=di-base.getDay(); if(diff<=0)diff+=7; return addDays(today,diff); }

  // DD.MM.YYYY or DD/MM/YYYY
  const dmy = s.match(/(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})/);
  if(dmy) return dmy[3]+'-'+dmy[2].padStart(2,'0')+'-'+dmy[1].padStart(2,'0');

  // DD.MM
  const dm2 = s.match(/(\d{1,2})[.\/-](\d{1,2})/);
  if(dm2) return yr+'-'+dm2[2].padStart(2,'0')+'-'+dm2[1].padStart(2,'0');

  // ISO
  const iso = s.match(/(\d{4}-\d{2}-\d{2})/);
  if(iso) return iso[1];

  // Month name
  const MONTHS={january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,
                september:9,october:10,november:11,december:12,
                ianuarie:1,februarie:2,martie:3,aprilie:4,mai:5,iunie:6,
                iulie:7,august:8,septembrie:9,octombrie:10,noiembrie:11,decembrie:12};
  for(const[mn,mi] of Object.entries(MONTHS)){
    const m=s.match(new RegExp('(\\d{1,2})\\s+'+mn+'|'+mn+'\\s+(\\d{1,2})'));
    if(m){ const day=parseInt(m[1]||m[2]); return yr+'-'+String(mi).padStart(2,'0')+'-'+String(day).padStart(2,'0'); }
  }

  // in N days
  const inn=s.match(/in\s+(\d+)\s+days?/);
  if(inn) return addDays(today,parseInt(inn[1]));

  return null;
}

function parseTime(str) {
  if(!str) return '09:00';
  const s=(str||'').toLowerCase().trim();
  // Named times
  if(/\bmorning\b/.test(s))   return '06:00';
  if(/\bnoon\b/.test(s))      return '12:00';
  if(/\bafternoon\b/.test(s)) return '15:00';
  if(/\bevening\b/.test(s))   return '19:00';
  if(/\bnight\b/.test(s))     return '21:00';
  if(/\bmidnight\b/.test(s))  return '00:00';
  // Numeric: 6AM, 6am, 6:30AM, 6:30 am, 18:00, 6
  const m=str.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if(!m) return '09:00';
  let h=parseInt(m[1]);
  const mm=m[2]||'00';
  const ap=(m[3]||'').toLowerCase();
  if(ap==='pm' && h<12) h+=12;
  if(ap==='am' && h===12) h=0;
  return String(h).padStart(2,'0')+':'+mm.padStart(2,'0');
}

function guessGroup(text) {
  const s=text.toLowerCase();
  if(/car|vehicle|tire|insurance|fuel/.test(s))  return 'g_car';
  if(/work|meeting|deadline|office|project/.test(s)) return 'g_work';
  if(/bill|invoice|electric|water|internet|rent/.test(s)) return 'g_home';
  if(/gym|run|sport|race|match|training/.test(s)) return 'g_sport';
  return 'g_pers';
}

function guessPriority(text) {
  const s=text.toLowerCase();
  if(/urgent|asap|critical/.test(s)) return 'very';
  if(/important|high/.test(s)) return 'high';
  if(/low|minor/.test(s)) return 'low';
  return 'normal';
}

// Reads a task typed in plain words ("dentist Friday 3pm", "add pay bill on 15.08 at 9").
// Used by the chat box and by quick add in the + sheet (which only fills the form).
function parseTaskText(clean, raw, data){
  const today = getToday();
  const MONTH_NO={january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12,
    ianuarie:1,februarie:2,martie:3,aprilie:4,mai:5,iunie:6,iulie:7,septembrie:9,octombrie:10,noiembrie:11,decembrie:12};
  const futureDate=(mo,d)=>{ if(!(mo>=1&&mo<=12&&d>=1&&d<=31)) return today; let y=+today.slice(0,4);
    const ds=()=>y+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0'); if(ds()<today) y++; return ds(); };
  // Strip trigger words. Done as a repeated loop rather than one fixed
  // pattern because real phrasing stacks fillers in any order — "add a
  // new task for ...", "create an appointment to ..." — and a single
  // regex left fragments like "new task for" behind, which then got
  // picked up as the task name.
  let work = clean.replace(/^event\s*:\s*/i,'').trim();
  const FILLER = /^(?:add|new|create|set|schedule|remind(?:er)?|adauga|pune|a|an|the|task|event|reminder|appointment|me|to|for|un|o)\b[\s:,\-]*/i;
  let guard = 0;
  while (FILLER.test(work) && guard++ < 12) {
    work = work.replace(FILLER,'').trim();
  }

  // 1. Extract NAME — try patterns in order of priority
  let name = null;

  // "named: X" — takes everything after colon to end of string or next comma
  const namedC = work.match(/\bnamed?\s*:\s*([^,\n]+?)\s*(?:,\s*(?:at|la|on|\d)|$)/i)
              || work.match(/\bnamed?\s*:\s*(.+)$/i);
  if(namedC){ name=namedC[1].trim(); work=work.replace(namedC[0],'').trim(); }

  // Quoted name "..." or “...”
  if(!name){
    const qm=work.match(/[\u201c\u201d"]([^\u201c\u201d"]+)[\u201c\u201d"]|"([^"]+)"/);
    if(qm){ name=(qm[1]||qm[2]).trim(); work=work.replace(qm[0],'').trim(); }
  }

  // 2. Extract DATE
  let date=today, dateGiven=false;
  const dps=[
    // DD-MM-YYYY, DD.MM.YYYY, DD/MM/YYYY
    {r:/\b(\d{1,2})[.\-\/](\d{1,2})[.\-\/](\d{4})\b/, f:m=>m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0')},
    // YYYY-MM-DD
    {r:/\b(\d{4})-(\d{2})-(\d{2})\b/, f:m=>m[1]+'-'+m[2]+'-'+m[3]},
    {r:/\b(tomorrow|maine|mâine)\b/i, f:()=>addDays(today,1)},
    {r:/\b(today|azi|astazi|astăzi)\b/i,    f:()=>today},
    {r:/\b(?:next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|luni|marti|miercuri|joi|vineri|sambata|duminica)\b/i,
      f:m=>{const DW={sunday:0,monday:1,tuesday:2,wednesday:3,thursday:4,friday:5,saturday:6,
                     duminica:0,luni:1,marti:2,miercuri:3,joi:4,vineri:5,sambata:6};
            const di=DW[m[1].toLowerCase()];const b=new Date(today+'T00:00:00');
            let diff=di-b.getDay();if(diff<=0)diff+=7;return addDays(today,diff)}},
    {r:/\b(?:on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december|ianuarie|februarie|martie|aprilie|mai|iunie|iulie|august|septembrie|octombrie|noiembrie|decembrie)\s+(\d{1,2})\b/i,
      f:m=>{const MI={january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,
                     september:9,october:10,november:11,december:12,
                     ianuarie:1,februarie:2,martie:3,aprilie:4,mai:5,iunie:6,
                     iulie:7,august:8,septembrie:9,octombrie:10,noiembrie:11,decembrie:12};
            return new Date().getFullYear()+'-'+String(MI[m[1].toLowerCase()]).padStart(2,'0')+'-'+String(parseInt(m[2])).padStart(2,'0')}},
    {r:/\bin\s+(\d+)\s+days?\b/i, f:m=>addDays(today,parseInt(m[1]))},
    // DD.MM or DD/MM with no year (not a time: "at 9.30" is left alone): this year, or next if passed.
    {r:/(?<!\b(?:at|la)\s)\b(\d{1,2})[.\/](\d{1,2})\b(?![.\/:]\d)/i, f:m=>futureDate(+m[2], +m[1])},
    // "15 December", "3 mai"
    {r:/\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december|ianuarie|februarie|martie|aprilie|mai|iunie|iulie|septembrie|octombrie|noiembrie|decembrie)\b/i,
      f:m=>futureDate(MONTH_NO[m[2].toLowerCase()], +m[1])},
  ];
  for(const p of dps){const m=work.match(p.r);if(m){date=p.f(m);dateGiven=true;work=work.replace(m[0],'').trim();break;}}

  // 3. Extract TIME — try patterns from most specific to least
  let time='09:00', timeGiven=false;
  const tmPats=[
    /\b(?:at|la)\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\b/i,  // at 10:00, at 9.30, at 6AM
    /\b(\d{1,2}:\d{2}\s*(?:am|pm)?)\b/i,                     // 22:00, 6:30PM
    /\b(\d{1,2}\s*(?:am|pm))\b/i,                             // 6AM, 10pm
    /\b(morning|afternoon|evening|noon|night|midnight)\b/i,      // morning, evening
  ];
  for(const r of tmPats){
    const m=work.match(r);
    if(m){time=parseTime(m[1].replace(".",":"));timeGiven=true;work=work.replace(m[0],'').trim();break;}
  }

  // 4. Strip leftover date/time keywords
  work=work
    .replace(/\b(morning|afternoon|evening|noon|night|midnight)\b/gi,'')
    .replace(/\b(tomorrow|today|azi|maine)\b/gi,'')
    .replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|luni|marti|miercuri|joi|vineri|sambata|duminica)\b/gi,'')
    .replace(/\s+/g,' ').trim();

  // 5. Name from "- X" or ": X" separator pattern
  if(!name){
    const dashM=work.match(/^[,\s]*[-–:]\s*(.+)$/);
    if(dashM){name=dashM[1].trim();}
  }

  // 6. Fallback: split on commas. When several descriptive fragments
  //    remain, the FIRST is the task name and the rest become notes —
  //    "go to market, don't forget the bags" should keep both halves
  //    rather than discarding one.
  let extraNotes = '';
  if(!name){
    const parts=work.split(',').map(s=>s.trim()).filter(Boolean);
    const looksLikeMeta = p =>
      /^\d{1,2}[:.\-]\d/.test(p) ||        // 07:00
      /^\d{4}/.test(p) ||                   // 2026...
      /^\d{1,2}\s*(am|pm)$/i.test(p) ||     // 7 PM
      /^(at|la|on)\b/i.test(p) ||           // leftover connectors
      p.length <= 1;
    const candidates = parts.filter(p => !looksLikeMeta(p));
    if(candidates.length){
      name = candidates[0];
      if(candidates.length > 1) extraNotes = candidates.slice(1).join(', ');
    } else {
      name = work;
    }
  }

  // Final cleanup — also drop connectors left dangling once the date or
  // time was removed from the middle of the sentence ("pay bill on" →
  // "pay bill").
  if(name){
    name = name.replace(/^[,\s\-–:]+/,'').replace(/[,\s\-–:]+$/,'').trim();
    name = name.replace(/\s+\b(on|at|la|pe|in|the|de)\b$/i,'').trim();
    name = name.replace(/^\b(on|at|la|pe|in|the|de)\b\s+/i,'').trim();
  }

  const groups=(data&&data.groups)||[];
  const grp=name?(groups.find(g=>g.id===guessGroup(name))||groups[0]||{id:'g_pers'}):null;
  return { name: name||'', date, time, dateGiven, timeGiven, notes: extraNotes||'', priority: guessPriority(raw), group: grp?grp.id:null };
}

async function processChatCommand(text, data) {
  const today = getToday();
  const raw   = text.trim();
  // Strip ALL conversational/polite prefixes in any order
  let clean = raw
    .replace(/^(?:hi|hello|hey|buna|salut|ciao)[,!.\s]+/i,'')
    .replace(/^(?:please|can you|could you|would you|te rog|va rog|poti)\s+/i,'')
    .replace(/^(?:i want you to|i'd like you to|i would like you to)\s+/i,'')
    .trim();
  const txt = clean.toLowerCase();

  // ── HELP ──
  if(/^(help|\/?start|\/help)/.test(txt)){
    return `🤖 <b>Personal Organizer Bot</b>\n\nHere's what I understand:\n\n`+
      `📋 <b>Tasks:</b>\n`+
      `• <code>add task dentist tomorrow at 10:00</code>\n`+
      `• <code>add task pay bill on 15.08.2026 at 09:00</code>\n`+
      `• <code>add task work on Monday at 08:00</code>\n\n`+
      `🏆 <b>Sport events:</b>\n`+
      `• <code>add sport F1 Belgian GP on July 26 at 16:00</code>\n\n`+
      `✅ <b>Manage:</b>\n`+
      `• <code>delete dentist</code>\n`+
      `• <code>done dentist</code>\n`+
      `• <code>postpone dentist by 2 days</code>\n`+
      `• <code>remove all tasks</code>\n\n`+
      `📅 <b>Schedule:</b>\n`+
      `• <code>today</code> — today\'s events\n`+
      `• <code>tomorrow</code> — tomorrow\'s events\n`+
      `• <code>week</code> — this week\'s summary\n`+
      `• <code>tasks</code> — all active tasks`;
  }

  // ── TODAY / TOMORROW / WEEK ──
  // Accept natural phrasing, not just the bare keyword — people type
  // "what do I have today?" far more often than "today".
  if(/^(today|azi|astazi|ast\u0103zi|ce am azi)$/.test(txt)
     || /\b(what|ce)\b.*\b(today|azi|astazi)\b/.test(txt)
     || /\b(schedule|agenda|program)\b.*\b(today|azi)\b/.test(txt)){
    // Uses the same grouped layout as the scheduled briefings, so every
    // view of the day reads the same way as the app itself.
    const evs = groupedEventsOnDay(data, today);
    if(!evs.length) return '📅 Nothing scheduled for today!';
    return '📅 <b>Today:</b>\n\n'+evs.map(e=>formatEventLine(data,e).line).join('\n\n');
  }
  if(/^(tomorrow|maine|m\u00e2ine)$/.test(txt)
     || /\b(what|ce)\b.*\b(tomorrow|maine|m\u00e2ine)\b/.test(txt)){
    const tmr = addDays(today,1);
    const evs = groupedEventsOnDay(data, tmr);
    if(!evs.length) return '📅 Nothing scheduled for tomorrow!';
    return '📅 <b>Tomorrow:</b>\n\n'+evs.map(e=>formatEventLine(data,e).line).join('\n\n');
  }
  if(/^(week|sapt|saptamana|this week)/.test(txt)) return buildWeeklyMsg(data).msg; // buttons not shown via chat command, only scheduled briefings
  if(/^(tasks|taskuri|active tasks)/.test(txt)){
    const active=data.tasks.filter(t=>!t.done);
    if(!active.length) return '📋 No active tasks!';
    return '📋 <b>Active tasks ('+active.length+'):</b>\n\n'+
      active.map(t=>'• <b>'+t.name+'</b> — '+t.date+' at '+fmtTime(t.time)+(t.priority!=='normal'?' ⚠️ '+t.priority:'')).join('\n');
  }

  // ── REMOVE ALL ──
  if(/remove all tasks?|delete all tasks?|clear all tasks?/.test(txt)){
    const n=data.tasks.length; data.tasks=[]; writeData(data);
    return '🗑️ Removed all '+n+' tasks.';
  }
  if(/remove all (sport|event)|delete all (sport|event)/.test(txt)){
    const n=(data.sportEvents||[]).length; data.sportEvents=[]; writeData(data);
    return '🗑️ Removed all '+n+' sport events.';
  }

  // ── DELETE ──
  const delM=txt.match(/^(?:delete|remove|sterge)\s+(?:task\s+)?["']?(.+?)["']?\s*$/);
  if(delM&&!/\ball\b/.test(txt)){
    const q=delM[1].toLowerCase();
    const t=data.tasks.find(x=>x.name.toLowerCase().includes(q));
    if(t){ data.tasks=data.tasks.filter(x=>x.id!==t.id); writeData(data); return '🗑️ Deleted: <b>'+t.name+'</b>'; }
    const se=(data.sportEvents||[]).find(x=>x.name.toLowerCase().includes(q));
    if(se){ data.sportEvents=data.sportEvents.filter(x=>x.id!==se.id); writeData(data); return '🗑️ Deleted: <b>'+se.name+'</b>'; }
    return '❌ Could not find "'+delM[1]+'"';
  }

  // ── MARK DONE ──
  const doneM=txt.match(/^(?:done|mark done|gata|rezolvat)\s+["']?(.+?)["']?\s*$/);
  if(doneM){
    const q=doneM[1].toLowerCase();
    const t=data.tasks.find(x=>x.name.toLowerCase().includes(q));
    if(t){
      if(!t.freq || t.freq==='none'){
        t.done=!t.done;
        writeData(data);
        return '✅ Marked <b>'+t.name+'</b> as '+(t.done?'done':'not done');
      }
      // Repeating: toggle just today's occurrence.
      if(!Array.isArray(t.doneDates)) t.doneDates=[];
      const i=t.doneDates.indexOf(today);
      let nowDone;
      if(i===-1){ t.doneDates.push(today); nowDone=true; } else { t.doneDates.splice(i,1); nowDone=false; }
      writeData(data);
      return '✅ Marked <b>'+t.name+'</b> ('+today+') as '+(nowDone?'done':'not done')+'\n<i>Other occurrences are unaffected.</i>';
    }
    return '❌ Could not find that task.';
  }

  // ── POSTPONE ──
  const postM=txt.match(/^postpone\s+["']?(.+?)["']?(?:\s+by\s+(\d+)\s+days?)?\s*$/);
  if(postM){
    const q=postM[1].toLowerCase();
    const t=data.tasks.find(x=>x.name.toLowerCase().includes(q));
    if(t){ const n=parseInt(postM[2])||1; t.date=addDays(t.date,n); writeData(data); return '⏩ Postponed <b>'+t.name+'</b> by '+n+' day(s) → '+t.date; }
    return '❌ Could not find that task.';
  }

  // ── ADD SPORT ──
  const isSportI=/\b(?:f1|formula|grand.?prix|\bgp\b|motogp|tour.de.france|giro|champions.league|ucl|serie.?a|bundesliga|wec|snooker)\b/i.test(raw);
  if(isSportI || /^(?:add|new)\s+sport/i.test(clean)){
    let work=clean.replace(/^(?:add|new|create)\s+(?:sport\s+(?:event\s+)?)?/i,'').trim();
    // Extract name from quotes
    let name=null;
    const qm=work.match(/named?\s+["""]([^"""]+)["""]|["""]([^"""]+)["""]/);
    if(qm){ name=(qm[1]||qm[2]).trim(); work=work.replace(qm[0],'').trim(); }
    // Time
    const tm=work.match(/\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i);
    const time=tm?parseTime(tm[1]):'14:00';
    if(tm) work=work.replace(tm[0],'').trim();
    // Date
    let date=today; const datePatterns=[
      {r:/\b(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})\b/,f:m=>m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0')},
      {r:/\btomorrow\b/i,f:()=>addDays(today,1)},
      {r:/\b(?:next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,f:m=>{const DAYS={sunday:0,monday:1,tuesday:2,wednesday:3,thursday:4,friday:5,saturday:6};const di=DAYS[m[1].toLowerCase()];const base=new Date(today+'T00:00:00');let diff=di-base.getDay();if(diff<=0)diff+=7;return addDays(today,diff)}},
      {r:/\b(?:on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/i,f:m=>{const MI={january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};return new Date().getFullYear()+'-'+String(MI[m[1].toLowerCase()]).padStart(2,'0')+'-'+String(parseInt(m[2])).padStart(2,'0')}},
      {r:/\b(\d{4}-\d{2}-\d{2})\b/,f:m=>m[1]},
    ];
    for(const p of datePatterns){const m=work.match(p.r);if(m){date=p.f(m);work=work.replace(m[0],'').trim();break;}}
    if(!name){
      work=work.replace(/^(?:on|for|a|the)\s+/i,'').replace(/[-–,;:]+/g,' ').trim();
      name=work||'Sport event';
    }
    const SPORT_MAP={f1:'f1',formula:'f1',motogp:'motogp',moto:'motogp','tour de france':'tdf',giro:'giro','champions league':'ucl',ucl:'ucl','serie a':'seriea',bundesliga:'bundesliga',wec:'wec',snooker:'snooker'};
    let sport='other';
    for(const[k,v] of Object.entries(SPORT_MAP)){if(raw.toLowerCase().includes(k)){sport=v;break;}}
    const COLORS={f1:'#e879a0',motogp:'#f97316',tdf:'#fbbf24',giro:'#f87171',ucl:'#4f8ef7',seriea:'#34d399',bundesliga:'#fb923c',wec:'#60a5fa',snooker:'#a78bfa',other:'#94a3b8'};
    if(!data.sportEvents) data.sportEvents=[];
    data.sportEvents.push({id:uid(),name,date,time,sport,notes:'',color:COLORS[sport]||'#94a3b8'});
    writeData(data);
    return '✅ Sport event added:\n🏆 <b>'+name+'</b>\n📅 '+date+' at '+time;
  }

  // ── ADD TASK / EVENT ──
  const isAddI = /^(?:add|new|create|set|schedule|remind(?:er)?|adauga|pune)\b/i.test(clean)
               || /^event\s*:/i.test(clean);
  if(isAddI){
    const q = parseTaskText(clean, raw, data);
    const { name, date, time } = q, extraNotes = q.notes;
    if(!name) return '❓ What should I call this?\nExamples:\n<code>add task dentist tomorrow at 10:00</code>\n<code>add task: tomorrow, 6AM, named: dentist</code>\n<code>add event: 12-08-2026, 22:00, Supercupa Europei</code>';

    data.tasks.push({id:uid(),name,date,time,freq:'none',priority:q.priority,group:q.group,notes:extraNotes||'',done:false});
    writeData(data);
    return '\u2705 Task added:\n\ud83d\udccb <b>'+name+'</b>\n\ud83d\udcc5 '+(date===today?'Today':date)+' at '+time+(extraNotes?'\n\ud83d\udcdd '+extraNotes:'');
  }
  return '❓ I didn\'t understand that.\nSend /help to see what I can do.';
}

// ═══════════════════════════════════════════════════
// API ROUTES
// ═══════════════════════════════════════════════════
// Reports which build is actually running. Deploy problems are otherwise
// invisible — the app looks fine while serving stale code — so this gives
// a definitive answer instead of inferring it from behaviour.
const BUILD_VERSION = '2026-12-26-touchpad-frozen';
// ═══════════════════════════════════════════════════
// WEB PUSH — notifications that arrive when the app is closed. VAPID keys are generated once and kept in
// settings, so there's no extra environment setup: losing them would
// invalidate every existing subscription, which is why they're persisted
// rather than regenerated per boot.
// ═══════════════════════════════════════════════════
let _vapidReady = false;
function ensureVapid() {
  const d = readData();
  if (!d.settings) d.settings = {};
  if (!d.settings.vapidPublicKey || !d.settings.vapidPrivateKey) {
    const keys = webpush.generateVAPIDKeys();
    d.settings.vapidPublicKey = keys.publicKey;
    d.settings.vapidPrivateKey = keys.privateKey;
    writeData(d);
    console.log('   Generated new VAPID keys for web push.');
  }
  webpush.setVapidDetails(
    'mailto:organizer@example.com',
    d.settings.vapidPublicKey,
    d.settings.vapidPrivateKey
  );
  _vapidReady = true;
  return d.settings.vapidPublicKey;
}

app.get('/api/push/key', (req, res) => {
  try { res.json({ key: ensureVapid() }); }
  catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/push/subscribe', (req, res) => {
  try {
    const sub = req.body && req.body.subscription;
    if (!sub || !sub.endpoint) return res.status(400).json({ error: 'Invalid subscription' });
    const d = readData();
    if (!Array.isArray(d.pushSubs)) d.pushSubs = [];
    // Endpoint uniquely identifies a browser/device, so replace rather than
    // duplicate when the same device re-subscribes.
    d.pushSubs = d.pushSubs.filter(x => x.endpoint !== sub.endpoint);
    d.pushSubs.push({ ...sub, label: (req.body.label||'device'), addedAt: new Date().toISOString() });
    writeData(d);
    res.json({ ok:true, devices: d.pushSubs.length });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/push/unsubscribe', (req, res) => {
  try {
    const endpoint = req.body && req.body.endpoint;
    const d = readData();
    d.pushSubs = (d.pushSubs||[]).filter(x => x.endpoint !== endpoint);
    writeData(d);
    res.json({ ok:true, devices: d.pushSubs.length });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.get('/api/push/status', (req, res) => {
  const d = readData();
  res.json({
    configured: !!(d.settings && d.settings.vapidPublicKey),
    devices: (d.pushSubs||[]).map(s=>({ label:s.label, addedAt:s.addedAt, endpoint:s.endpoint.slice(0,40)+'…' }))
  });
});

// Sends to each device individually and reports exactly what the push
// service said. sendWebPush() quietly prunes rejected subscriptions, which
// made a VAPID-key mismatch look like "no devices" — the cause was invisible.
app.post('/api/push/test', async (req, res) => {
  try {
    const d = readData();
    const subs = d.pushSubs || [];
    if (!subs.length) return res.json({ ok:true, sent:0, devices:[], note:'No devices registered.' });
    if (!_vapidReady) ensureVapid();
    const payload = JSON.stringify({ title:'🔔 Test notification', body:'If you can see this, web push is working.' });
    const results = [];
    for (const sub of subs) {
      const host = (()=>{ try { return new URL(sub.endpoint).host; } catch(e){ return 'unknown'; } })();
      try {
        await webpush.sendNotification(sub, payload);
        results.push({ label: sub.label||'device', host, ok:true });
      } catch(e) {
        results.push({
          label: sub.label||'device', host, ok:false,
          status: e.statusCode || null,
          error: (e.body && String(e.body).slice(0,160)) || e.message,
          meaning: e.statusCode===410 || e.statusCode===404
            ? 'Subscription expired or was removed by the device — re-enable on that device.'
            : pushSubIsDead(e)
            ? 'Old registration made with an earlier key. It can never work again and is removed at the next reminder. If that device still needs notifications, tap Enable on it.'
            : (e.statusCode===403
               ? 'VAPID key mismatch — the subscription was created with a different key. Re-enable on that device.'
               : null)
        });
      }
    }
    res.json({ ok:true, sent: results.filter(r=>r.ok).length, devices: results });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

// The reason a push service gives when it refuses a message, e.g. Apple's
// 400 {"reason":"VapidPkHashMismatch"}. Empty when there is none.
function pushRejectReason(e){
  try { const j = JSON.parse(String(e.body||'')); return String(j.reason || j.error || '').slice(0,80); }
  catch(x){ return String(e.body||'').slice(0,80); }
}
// A subscription that can never work again. 404/410: the device removed it.
// 400 VapidPkHashMismatch (Apple): it was made with an earlier VAPID key, so
// every message to it is refused for good — this was the "Push failed: 400".
// Any other 400 may be a one-off problem with our message, so it is kept.
function pushSubIsDead(e){
  if (e.statusCode === 404 || e.statusCode === 410) return true;
  return e.statusCode === 400 && pushRejectReason(e) === 'VapidPkHashMismatch';
}

// Sends to every subscribed device. Subscriptions that can never work again
// (see pushSubIsDead) are pruned automatically — otherwise a reinstalled
// browser or an old key would leave dead entries that fail forever.
async function sendWebPush(title, body, data, opts) {
  const d = readData();
  const subs = d.pushSubs || [];
  if (!subs.length) return 0;
  // His notification settings (Settings → What notifies you): this kind is off, may come now, or
  // waits (one round-up later). Whatever the answer it counts as handled, so the reminder job
  // doesn't retry it every minute.
  if (!(opts && opts.always)) {
    const cfg = notifyCfg(d), kind = (opts && opts.kind) || pushKind(data || {});
    const plan = notifyPlan(cfg, kind, Date.now(), Date.now() + 1000 * ((opts && opts.ttl) || 3600));
    if (plan.act === 'off' || plan.act === 'bell') { console.log('Push not sent (' + kind + ', ' + plan.act + '):', title); return subs.length; }
    if (plan.act === 'later') {
      holdPush((opts && opts.heldTitle) || title, body, data, kind); console.log('Push held (' + kind + '):', title);
      return subs.length;
    }
  }
  if (!_vapidReady) ensureVapid();
  const payload = JSON.stringify({ title, body, data: data||{} });
  // Time-to-live: how long the push service may hold the message for an
  // offline device. The library default is FOUR WEEKS — so a laptop that
  // was shut for hours received every queued reminder in one burst on
  // wake. A reminder is worthless once its event has started, so callers
  // pass a TTL matching that; anything else defaults to one hour.
  const ttl = Math.max(60, Math.floor((opts && opts.ttl) || 3600));
  let sent = 0;
  const dead = [];
  for (const sub of subs) {
    try {
      await webpush.sendNotification(sub, payload, { TTL: ttl, urgency: (opts && opts.urgency) || 'normal' });
      sent++;
    } catch(e) {
      if (pushSubIsDead(e)) dead.push(sub.endpoint);
      else console.log('Push failed:', e.statusCode || e.message, pushRejectReason(e), '(' + (sub.label||'device') + ')');
    }
  }
  if (dead.length) {
    const cur = readData();
    cur.pushSubs = (cur.pushSubs||[]).filter(x => !dead.includes(x.endpoint));
    writeData(cur);
    console.log(`   Pruned ${dead.length} expired push subscription(s).`);
  }
  return sent;
}

// Shows exactly what the reminder cron sees: server clock, every item with
// a reminder set, when each is due to fire, and why it is or isn't firing.
// Reminder problems are otherwise invisible — nothing arrives and there's
// no way to tell whether the cron, the data, or delivery is at fault.
app.get('/api/reminders/debug', (req, res) => {
  try {
    const d = readData();
    const nowMs = Date.now();
    const days = [getToday(), addDays(getToday(),1)];
    const sent = d.sentReminders || {};
    const rows = [];
    const candidates = [
      ...(d.tasks||[]).map(t=>({...t,_type:'task'})),
      ...(d.sportEvents||[]).map(e=>({...e,_type:'sport'}))
    ];
    for (const ev of candidates) {
      for (const mins of remindersOf(ev)) {
      for (const ds of days) {
        if (!matchesDate(ev, ds)) continue;
        const startMs = eventStartMs({ ...ev, date: ds });
        const fireMs = startMs - mins*60000;
        const key = ev.id + '|' + ds + '|' + mins;
        let status;
        if (isNaN(startMs)) status = 'BAD DATE/TIME';
        else if (ev._type==='task' && isDoneOn(ev, ds)) status = 'skipped (marked done)';
        else if (sent[key]) status = 'already sent';
        else if (startMs <= nowMs) status = 'event already started';
        else if (fireMs > nowMs) status = 'waiting — fires in '+Math.round((fireMs-nowMs)/60000)+' min';
        else if (nowMs - fireMs >= 10*60000) status = 'MISSED (fire time passed >10 min ago)';
        else status = 'DUE NOW';
        rows.push({
          name: ev.name, type: ev._type, date: ds, time: fmtTime(ev.time),
          reminderMins: mins,
          startsAt: isNaN(startMs)? null : new Date(startMs).toISOString(),
          firesAt:  isNaN(fireMs) ? null : new Date(fireMs).toISOString(),
          status
        });
      }
      }
    }
    res.json({
      serverTimeUTC: new Date(nowMs).toISOString(),
      serverTimeLocal: new Date(nowMs).toLocaleString('en-GB',{timeZone:'Europe/Bucharest'}),
      serverTZ: process.env.TZ || '(not set — should be Europe/Bucharest)',
      todayAccordingToServer: getToday(),
      pushDevices: (d.pushSubs||[]).length,
      itemsWithReminders: rows.length,
      sentCount: Object.keys(sent).length,
      // Why the last failed delivery failed — the thing that was
      // previously only visible in server logs.
      recentDeliveryErrors: d.reminderErrors || {},
      items: rows
    });
  } catch(e) { console.log('Reminders debug failed:', e.stack); res.status(500).json({ error: friendlyError(e) }); }
});

// Sends a reminder-style notification right now the way the reminder job
// does (sendWebPush, which also removes dead registrations) and reports
// what happened. The Test button only checks each device.
app.post('/api/reminders/test-delivery', async (req, res) => {
  const out = { push: {} };
  try {
    const n = await sendWebPush('⏰ Delivery test', 'If you can see this, reminders work.', {}, { always:true });
    out.push = { ok: n>0, devices: n, error: n===0 ? 'No subscribed devices' : null };
  } catch(e) { out.push = { ok:false, error: friendlyError(e) }; }
  out.summary = out.push.ok ? 'Push delivered.' : 'Push failed — see the error above.';
  res.json(out);
});


app.get('/api/version', (req, res) => {
  res.json({
    version: BUILD_VERSION,
    storageToday: USE_REDIS ? { day:_redisUse.day, commands:_redisUse.commands, saves:_redisUse.sets, mb:+(_redisUse.bytes/1048576).toFixed(1) } : null,
    features: {
      taskNotesFromCommas: true,
      perOccurrenceRecurringDone: true,
      staleWriteMerge: true,
      upstashStorage: USE_REDIS,
      snapshots: true
    },
    startedAt: _startedAt
  });
});

// The in-app chat box. The parser lives on the server so the page doesn't
// need its own copy (the old browser parser understood far less).
app.post('/api/chat', async (req, res) => {
  try {
    const text = (req.body && req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'No text' });
    const data = readData();
    const reply = await processChatCommand(text, data);
    res.json({ reply, _rev: readData()._rev });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

// Quick add (+ sheet): reads "dentist Friday 3pm" and returns the fields. Saves nothing;
// the page fills its form and he checks it before tapping Save.
app.post('/api/quick-parse', (req, res) => {
  try {
    const raw = String((req.body && req.body.text) || '').trim().slice(0, 300);
    if (!raw) return res.status(400).json({ error: 'Type what to add first.' });
    const clean = raw.replace(/^(?:please|te rog)\s+/i, '');
    res.json(parseTaskText(clean, raw, readData()));
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.get('/api/data', (req, res) => res.json(publicView(peekData())));   // publicView copies what it changes

app.post('/api/data', (req, res) => {
  const current = readData();
  const updated = {...current, ...req.body};
  // Notes are never written through here (the browser doesn't even have them).
  for(const k of KEEP_SERVER_SIDE){ updated[k] = current[k]; if(updated[k] === undefined) delete updated[k]; }

  // Settings must be MERGED, not replaced. The spread above is shallow, so
  // a client payload would otherwise drop every server-owned setting the
  // browser doesn't know about — most damagingly the VAPID keys, whose
  // regeneration silently invalidates every existing push subscription.
  if (req.body.settings) {
    updated.settings = { ...(current.settings||{}), ...stripPrivateIncoming(req.body.settings) };
    // Belt and braces: never let these be cleared by a client write.
    if (current.settings) {
      if (current.settings.homeLat)  updated.settings.homeLat  = current.settings.homeLat;
      if (current.settings.homeLon)  updated.settings.homeLon  = current.settings.homeLon;
      if (current.settings.homeName) updated.settings.homeName = current.settings.homeName;
      if (current.settings.homeAddress) updated.settings.homeAddress = current.settings.homeAddress;
      if (current.settings.orsKey) updated.settings.orsKey = current.settings.orsKey;
      if (current.settings.vapidPublicKey)  updated.settings.vapidPublicKey  = current.settings.vapidPublicKey;
      if (current.settings.vapidPrivateKey) updated.settings.vapidPrivateKey = current.settings.vapidPrivateKey;
    }
  }
  // Push subscriptions are server-owned too.
  if (!req.body.pushSubs) updated.pushSubs = current.pushSubs || [];
  // Travel results are server-owned, like pushSubs — a client save must
  // not clear them (the browser never sends this field).
  updated.travelCache = current.travelCache || {};
  updated.pushSubs = current.pushSubs || [];

  // A client sends the revision it last loaded. If the server has moved on
  // since (another device saved, or the chat box or Claude connector added something), this payload
  // is stale and must NOT be treated as the truth — otherwise a phone with
  // yesterday's list silently deletes everything added elsewhere. Merging
  // by id keeps both sides' work; the cost is that a deletion made against
  // a stale view won't apply, which is the safe direction to fail.
  // Stale unless the client can PROVE it saw the latest revision. A missing
  // revision used to count as "fresh", which let a queued offline edit
  // (or any client that loaded before the first write) overwrite newer
  // data from another device. Unproven edits are now merged, never trusted.
  const clientRev = req.body._rev;
  const isStale = current._rev !== undefined && clientRev !== current._rev;

  if (req.body.tasks) {
    if (isStale) {
      const byId = new Map((current.tasks||[]).map(t=>[t.id,t]));
      for (const t of req.body.tasks) byId.set(t.id, t); // client edits win for tasks it knows
      updated.tasks = [...byId.values()];
      console.log(`Stale save merged: client rev ${clientRev} vs server ${current._rev} — tasks ${(req.body.tasks||[]).length} + server-only kept => ${updated.tasks.length}`);
    } else {
      updated.tasks = req.body.tasks;
    }
  }

  if (req.body.sportEvents) {
    // The client only ever sends its MANUAL sport entries — auto-synced
    // fixtures are exclusively managed by syncFixtures(). Naively replacing
    // sportEvents with the client's payload would silently wipe every
    // auto-synced fixture on every ordinary save (e.g. the weather widget
    // auto-saving your location on page load). Preserve them here instead.
    const autoExisting = (current.sportEvents||[]).filter(e=>e.source==='auto');
    if (isStale) {
      const manualById = new Map((current.sportEvents||[]).filter(e=>e.source!=='auto').map(e=>[e.id,e]));
      for (const e of req.body.sportEvents) manualById.set(e.id, e);
      updated.sportEvents = [...manualById.values(), ...autoExisting];
    } else {
      updated.sportEvents = [...req.body.sportEvents, ...autoExisting];
    }
  }

  // sentReminders is server-owned bookkeeping (which reminders already
  // fired) — the client never manages it, so never let a client payload
  // clear it, or reminders would re-fire after every save.
  updated.sentReminders = current.sentReminders || {};
  writeData(updated);
  res.json({ok:true, _rev: updated._rev, merged: isStale});
});

// Settings-only save. The weather widget persists your chosen location on
// load/refresh; routing that through the full save was what let a stale
// browser tab clobber tasks added on another device. This touches nothing
// but settings.
app.post('/api/settings', (req, res) => {
  const current = readData();
  current.settings = { ...(current.settings||{}), ...stripPrivateIncoming(req.body||{}) };
  writeData(current);
  res.json({ ok:true, _rev: current._rev });
});

app.get('/api/sports/next/:league', async (req, res) => {
  try {
    const r = await fetch(`https://www.thesportsdb.com/api/v1/json/3/eventsnextleague.php?id=${req.params.league}`);
    res.json(await r.json());
  } catch(e){ res.status(500).json({error: friendlyError(e)}); }
});

// ═══════════════════════════════════════════════════
// FOLLOWS — teams & competitions the user wants tracked,
// auto-synced into sportEvents.
//   Football        → Highlightly — 100 req/day free, any league/team, lineups/stats/standings
//                      for 12 major competitions, no lineups/live stats
//   Everything else → TheSportsDB — schedule/basic result only
// ═══════════════════════════════════════════════════
// Highlightly — free tier: 100 requests/day, covers 950+ leagues in 170+
// countries, any club or national team, with lineups/stats/standings/live
// events included, for any team or competition worldwide.
// Highlightly — one API key works across all their sport-specific APIs
// (football, handball, basketball, etc.) — same schema, same auth, just a
// different subdomain per sport. Free tier: 100 requests/day, SHARED across
// every Highlightly sport used.
const HL_BASES = { football:'https://soccer.highlightly.net', handball:'https://handball.highlightly.net' };
function hlBase(sport){ return HL_BASES[sport]; }
// Sports on the "other" side all live under TheSportsDB's "Motorsport" bucket
// except cycling, snooker and darts which have their own sport names there.
const TSDB_SPORT_MAP = {
  motorsport:'Motorsport', f1:'Motorsport', motogp:'Motorsport', wec:'Motorsport',
  imsa:'Motorsport', endurance:'Motorsport',
  cycling:'Cycling', snooker:'Snooker', darts:'Darts'
};

function tsdbKeyOf(data){
  const k = data.settings && data.settings.tsdbKey;
  // '3' was an older shared test key that's since become unreliable —
  // auto-upgrade anyone still storing it to the current one, '123'.
  return (!k || k === '3') ? '123' : k;
}
// TheSportsDB's free tier is occasionally flaky (intermittent 503s even on
// known-good requests) — retry once after a short pause before giving up.
async function fetchTsdbWithRetry(url, attempts=2){
  let lastErr;
  for (let i=0;i<attempts;i++){
    try{
      const r = await fetch(url);
      const text = await r.text();
      try { return JSON.parse(text); }
      catch { lastErr = `HTTP ${r.status}: ${text.slice(0,200)}`; }
    } catch(e){ lastErr = e.message; }
    if (i < attempts-1) await sleep(1500);
  }
  return { error: lastErr };
}
function hlKeyOf(data){ return data.settings && data.settings.highlightlyKey; }
function hlHeaders(key){ return { 'x-rapidapi-key': key }; }

// football-data.org — used specifically for the major COMPETITIONS
// (Premier League, La Liga, Serie A, Bundesliga, Champions League, etc).
// Proven reliable for this after removing the status filter (matches move
// through SCHEDULED→TIMED→IN_PLAY→FINISHED and filtering to one status
// caused fixtures to silently disappear — fixed by fetching everything and
// filtering by date range ourselves instead). Highlightly's competition-
// level endpoint has a pagination quirk that doesn't reliably surface
// near-term matches, so competitions specifically stay on football-data.org
// while TEAM/national-squad follows stay on Highlightly (works great there).
const FD_BASE = 'https://api.football-data.org/v4';
const FD_FREE_COMPETITIONS = [
  { code:'PL',  name:'Premier League', country:'England' },
  { code:'BL1', name:'Bundesliga', country:'Germany' },
  { code:'SA',  name:'Serie A', country:'Italy' },
  { code:'PD',  name:'La Liga', country:'Spain' },
  { code:'FL1', name:'Ligue 1', country:'France' },
  { code:'DED', name:'Eredivisie', country:'Netherlands' },
  { code:'PPL', name:'Primeira Liga', country:'Portugal' },
  { code:'ELC', name:'Championship', country:'England' },
  { code:'CL',  name:'UEFA Champions League', country:'Europe' },
  { code:'EC',  name:'European Championship', country:'Europe' },
  { code:'WC',  name:'FIFA World Cup', country:'World' },
  { code:'BSA', name:'Série A', country:'Brazil' }
];
function fdKeyOf(data){ return data.settings && data.settings.footballDataKey; }

// Looks a football-data.org competition up on Highlightly by name and
// returns its near-term matches — used as an automatic fallback when
// football-data.org has no fixtures in our window for that competition.
async function hlFallbackForCompetition(follow, hlKey, windowStartMs, windowEndMs){
  try{
    const base = hlBase('football');
    const headers = hlHeaders(hlKey);
    const r = await fetch(`${base}/leagues?leagueName=${encodeURIComponent(follow.name)}&limit=5`, { headers });
    const d = await r.json();
    if (!d.data || !d.data.length) return null;
    // Prefer an exact-ish name match to avoid picking a same-named league
    // from a different country.
    const wanted = follow.name.toLowerCase();
    const league = d.data.find(l=>(l.name||'').toLowerCase()===wanted) || d.data[0];
    const res = await hlFetchCompetitionMatches(base, headers, league.id, windowStartMs, windowEndMs);
    if (res.error) return null;
    return res.data.filter(m=>{ const t=new Date(m.date).getTime(); return t>=windowStartMs && t<=windowEndMs; });
  }catch(e){ return null; }
}
function normalizeFDMatch(m, followType, followId) {
  const dt = new Date(m.utcDate);
  const _p = toBucharestParts(dt); if(!_p) return null;
  const { date, time } = _p;
  const ft = m.score && m.score.fullTime;
  return {
    id: 'fd_'+m.id, source:'auto', provider:'football-data', providerId:String(m.id),
    sport:'football', freq:'none', date, time,
    name: m.homeTeam.name+' vs '+m.awayTeam.name,
    home: { id:m.homeTeam.id, name:m.homeTeam.name, logo:m.homeTeam.crest||'' },
    away: { id:m.awayTeam.id, name:m.awayTeam.name, logo:m.awayTeam.crest||'' },
    competitionId: followType==='competition' ? followId : null,
    competitionCode: m.competition && m.competition.code,
    competitionName: m.competition && m.competition.name, competitionLogo: m.competition && m.competition.emblem,
    followType, followId,
    status: m.status,
    score: (ft && ft.home!=null) ? { home:ft.home, away:ft.away } : null,
    notes:'', color:'#4f8ef7'
  };
}

// Fetches Highlightly matches for a query, retrying without the season
// param if the first attempt comes back empty — a brand-new season isn't
// always indexed under the current year yet (same issue we hit with other
// providers), so this avoids reporting "0 fixtures" when data does exist
// under a different season labeling.
async function hlFetchMatches(base, headers, params){
  const year = new Date().getFullYear();
  const qs1 = new URLSearchParams({ ...params, season:String(year), limit:'100' });
  let r = await fetch(`${base}/matches?${qs1}`, { headers });
  let d = await r.json();
  if (d.message && !d.data) return { error: d.message };
  if ((d.data||[]).length === 0) {
    const qs2 = new URLSearchParams({ ...params, limit:'100' });
    r = await fetch(`${base}/matches?${qs2}`, { headers });
    d = await r.json();
    if (d.message && !d.data) return { error: d.message };
  }
  return { data: d.data||[] };
}
// Competition-level match lists don't reliably start from "today" — a full
// season easily exceeds the 100-match page size, and the first page can
// land anywhere in the season rather than the near-term games we actually
// want (confirmed directly: Premier League's first page was entirely
// Oct–Dec while near-term August fixtures existed elsewhere). So page
// through (capped, to protect the shared daily quota) until a page
// actually contains something inside our target window, or we run out of
// pages/budget.
async function hlFetchCompetitionMatches(base, headers, leagueId, windowStartMs, windowEndMs, maxPages=3){
  const inWindow = m => { const t=new Date(m.date).getTime(); return t>=windowStartMs && t<=windowEndMs; };
  let all = [];
  for (let page=0; page<maxPages; page++){
    const offset = page*100;
    const qs = new URLSearchParams({ leagueId:String(leagueId), limit:'100', offset:String(offset) });
    let r, d;
    try {
      r = await fetch(`${base}/matches?${qs}`, { headers });
      d = await r.json();
    } catch(e) { return { error: friendlyError(e) }; }
    if (d.message && !d.data) return page===0 ? { error: d.message } : { data: all }; // later pages failing just means we stop, not a hard error
    const batch = d.data || [];
    all = all.concat(batch);
    const hasWindowHit = batch.some(inWindow);
    if (batch.length < 100) break; // reached the end of the dataset
    if (hasWindowHit) break; // found our target range — no need to keep paging
    await sleep(600);
  }
  return { data: all };
}
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

// GET /api/sports/search?sport=football&kind=team&q=Milan
// GET /api/sports/search?sport=motorsport&kind=competition&q=MotoGP
app.get('/api/sports/search', async (req, res) => {
  const { sport, kind, q } = req.query; // kind: 'team' | 'competition'
  const data = readData();
  try {
    if (sport === 'motogp_official') {
      // No search needed — the whole championship calendar is one thing to follow.
      if (kind === 'team') return res.json({ error: 'The MotoGP calendar only supports following the whole championship, not individual riders.' });
      return res.json({ results: [{ id:'motogp', name:'MotoGP World Championship (race weekends)', logo:'', country:'' }] });
    }
    if (sport === 'football' && kind === 'competition') {
      // Fixed free-tier list from football-data.org — no API call needed, so
      // it's never rate-limited, and its date-window matches are reliable.
      let list = FD_FREE_COMPETITIONS;
      if (q && q.trim()) list = list.filter(c=>c.name.toLowerCase().includes(q.trim().toLowerCase()));
      return res.json({ results: list.map(c=>({ id:c.code, name:c.name, logo:`https://crests.football-data.org/${c.code}.png`, country:c.country })) });
    }
    if (sport === 'football' || sport === 'handball') {
      const key = hlKeyOf(data);
      if (!key) return res.status(400).json({ error: 'Add your Highlightly API key in Settings first.' });
      if (!q || q.trim().length < 2) return res.json({ results: [] });
      const headers = hlHeaders(key);
      const base = hlBase(sport);
      if (kind === 'competition') {
        // Handball competitions still go through Highlightly (football-data.org doesn't cover it).
        const r = await fetch(`${base}/leagues?leagueName=${encodeURIComponent(q.trim())}&limit=20`, { headers });
        const d = await r.json();
        if (d.message && !d.data) return res.status(400).json({ error: d.message });
        const results = (d.data||[]).map(l=>({ id:l.id, name:l.name, logo:l.logo||'', country: l.country && l.country.name }));
        return res.json({ results });
      }
      // Team search (both sports) — works for both clubs and national squads in one search.
      const r = await fetch(`${base}/teams?name=${encodeURIComponent(q.trim())}&limit=20`, { headers });
      const d = await r.json();
      if (d.message && !d.data) return res.status(400).json({ error: d.message });
      const results = (d.data||[]).map(t=>({ id:t.id, name:t.name + (t.type && t.type!=='club' ? ' (National team)' : ''), logo:t.logo||'', country:'' }));
      return res.json({ results });
    } else {
      const key = tsdbKeyOf(data);
      const sportName = TSDB_SPORT_MAP[sport] || sport;
      if (kind === 'team') {
        if (!q || q.length < 2) return res.json({ results: [] });
        const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${key}/searchteams.php?t=${encodeURIComponent(q)}`);
        const d = await r.json();
        const results = (d.teams||[])
          .filter(t => !sportName || (t.strSport||'').toLowerCase() === sportName.toLowerCase())
          .map(t=>({ id:t.idTeam, name:t.strTeam, logo:t.strTeamBadge||'', country:t.strCountry }));
        return res.json({ results });
      } else {
        // TheSportsDB has no fuzzy league search on the free tier — list all
        // leagues for the sport and filter by name here.
        const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${key}/search_all_leagues.php?s=${encodeURIComponent(sportName)}`);
        const d = await r.json();
        let list = d.countries || d.leagues || [];
        if (q) list = list.filter(l => (l.strLeague||'').toLowerCase().includes(q.toLowerCase()));
        const results = list.slice(0,40).map(l=>({ id:l.idLeague, name:l.strLeague, logo:l.strBadge||l.strLogo||'', country:l.strCountry||'' }));
        return res.json({ results });
      }
    }
  } catch (e) { res.status(500).json({ error: friendlyError(e) }); }
});

// GET /api/sports/competition-teams?sport=football&leagueId=X
// Lists every club currently in a competition, via its standings table —
// lets someone browse "who's in the Premier League" and follow specific
// clubs directly, instead of only following the whole competition.
app.get('/api/sports/competition-teams', async (req, res) => {
  const { sport, leagueId } = req.query;
  const data = readData();
  const key = hlKeyOf(data);
  if (!key) return res.status(400).json({ error: 'Add your Highlightly API key in Settings first.' });
  if (!leagueId) return res.status(400).json({ error: 'Missing leagueId' });
  const base = hlBase(sport) || hlBase('football');
  const headers = hlHeaders(key);
  try {
    // Season isn't always the current calendar year — resolve it from the
    // league's own reported seasons if the obvious guess comes back empty.
    const year = new Date().getFullYear();
    async function tryStandings(season){
      const r = await fetch(`${base}/standings?leagueId=${leagueId}&season=${season}`, { headers });
      const d = await r.json();
      const groups = d.groups || (Array.isArray(d) ? d : []);
      return groups;
    }
    let groups = await tryStandings(year);
    let flatTeams = (groups||[]).flatMap(g=>(g.standings||g.table||[])).map(t=>t.team).filter(Boolean);
    if (!flatTeams.length) {
      // Fall back to whatever season the league itself last reported.
      const lr = await fetch(`${base}/leagues/${leagueId}`, { headers });
      const ld = await lr.json();
      const league = Array.isArray(ld) ? ld[0] : ld;
      const seasons = (league && league.seasons) || [];
      const latestSeason = seasons.length ? Math.max(...seasons.map(s=>s.season||s)) : null;
      if (latestSeason) {
        groups = await tryStandings(latestSeason);
        flatTeams = (groups||[]).flatMap(g=>(g.standings||g.table||[])).map(t=>t.team).filter(Boolean);
      }
    }
    const seen = new Set();
    const teams = [];
    flatTeams.forEach(t=>{ if(t && !seen.has(t.id)){ seen.add(t.id); teams.push({ id:t.id, name:t.name, logo:t.logo||'' }); } });
    if (!teams.length) return res.json({ results: [], note:'No standings/team list available for this competition (may be a cup or international tournament without a season-long table).' });
    res.json({ results: teams });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.get('/api/follows', (req, res) => {
  const d = readData();
  res.json(d.follows || { teams: [], competitions: [] });
});

app.post('/api/follows', async (req, res) => {
  const { kind, sport, providerId, name, logo } = req.body; // kind: 'team'|'competition'
  if (!kind || !sport || !providerId || !name) return res.status(400).json({ error: 'Missing fields' });
  const d = readData();
  if (!d.follows) d.follows = { teams: [], competitions: [] };
  const provider = (sport === 'football' && kind === 'competition') ? 'football-data'
    : (sport === 'football' || sport === 'handball') ? 'highlightly'
    : (sport === 'motogp_official') ? 'motogp' : 'thesportsdb';
  const listKey = kind === 'team' ? 'teams' : 'competitions';
  if (!d.follows[listKey].find(x => x.providerId === String(providerId) && x.provider === provider)) {
    d.follows[listKey].push({ id: uid(), kind, sport, provider, providerId: String(providerId), name, logo: logo||'' });
  }
  writeData(d);
  res.json({ ok:true, follows: d.follows });
  syncFixtures().catch(e => console.log('Sync after follow-add failed:', e.message));
});

app.delete('/api/follows/:kind/:id', (req, res) => {
  const { kind, id } = req.params;
  const d = readData();
  if (!d.follows) d.follows = { teams: [], competitions: [] };
  const listKey = kind === 'team' ? 'teams' : 'competitions';
  d.follows[listKey] = (d.follows[listKey]||[]).filter(x => x.id !== id);
  // Drop any auto-synced fixtures that came from this follow.
  d.sportEvents = (d.sportEvents||[]).filter(e => !(e.source === 'auto' && e.followId === id));
  writeData(d);
  res.json({ ok:true });
});

// One-off seed for AC Milan's 2026-27 Europa League league-phase fixtures.
// Stored as MANUAL events (source:'manual') so the fixture sync never wipes
// them. Kickoff times below are already converted from Italian local time
// to Romanian local time — Italy and Romania observe DST on identical
// dates, so the offset is a constant +1 hour for every fixture here.
// Removes auto-synced fixtures that share an identical date+time with
// other fixtures involving the same team — the signature of a provider
// placeholder date (a whole campaign stamped onto one slot). Manual events
// are never touched.
// ═══════════════════════════════════════════════════
// BACKUP / RESTORE — lets the whole dataset be exported as a file and
// re-imported on another host, so migrating between platforms doesn't
// mean losing tasks, follows, settings and imported fixtures.
// ═══════════════════════════════════════════════════
app.get('/api/backup', (req, res) => {
  try {
    // Backups leave the secrets out (keys, home address, password hash):
    // restoring keeps whatever is currently saved for those.
    const d = publicView(readData());
    delete d.settings.hasHome; delete d.settings.privateSet;
    const full = peekData(); if(full.shares) d.shares = full.shares;   // My shares: his own typed-in purchases
    const stamp = new Date().toISOString().slice(0,10);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="organizer-backup-${stamp}.json"`);
    res.send(JSON.stringify(d, null, 2));
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/restore', (req, res) => {
  try {
    const incoming = req.body;
    if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'Body must be a JSON object' });
    // Basic shape check so a wrong file can't wipe everything silently.
    if (!Array.isArray(incoming.tasks) && !Array.isArray(incoming.sportEvents) && !incoming.settings) {
      return res.status(400).json({ error: "This doesn't look like an organizer backup (no tasks/sportEvents/settings)." });
    }
    const current = readData();
    const merged = {
      // Start from what's here, so data the backup doesn't carry (notes,
      // shopping lists, concerts, Bible plan…) isn't lost by a restore.
      ...current,
      ...(incoming.shopping ? { shopping: incoming.shopping } : {}),
      ...(incoming.concerts ? { concerts: incoming.concerts } : {}),
      ...(incoming.tithe ? { tithe: incoming.tithe } : {}),
      ...(incoming.bible ? { bible: incoming.bible } : {}),
      notes: current.notes, notesAuth: current.notesAuth, notesImgs: current.notesImgs, alerts: current.alerts, bot: current.bot,
      tasks: Array.isArray(incoming.tasks) ? incoming.tasks : (current.tasks||[]),
      sportEvents: Array.isArray(incoming.sportEvents) ? incoming.sportEvents : (current.sportEvents||[]),
      groups: Array.isArray(incoming.groups) && incoming.groups.length ? incoming.groups : current.groups,
      follows: incoming.follows || current.follows || { teams:[], competitions:[] },
      settings: { ...(current.settings||{}), ...stripPrivateIncoming(incoming.settings||{}) },
      sentReminders: incoming.sentReminders || current.sentReminders || {}
    };
    writeData(merged);
    res.json({
      ok:true,
      tasks: merged.tasks.length,
      sportEvents: merged.sportEvents.length,
      follows: (merged.follows.teams||[]).length + (merged.follows.competitions||[]).length
    });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

// ── Snapshots: list / create / restore ──
app.get('/api/snapshots', async (req, res) => {
  try {
    const ids = await listSnapshots();
    const out = [];
    for (const id of ids) {
      const s = await getSnapshot(id);
      if (!s) continue;
      out.push({
        id,
        label: s.label || 'manual',
        createdAt: s.createdAt || null,
        tasks: (s.data && s.data.tasks || []).length,
        sportEvents: (s.data && s.data.sportEvents || []).length
      });
    }
    res.json({ snapshots: out, keeping: SNAP_KEEP });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/snapshots', async (req, res) => {
  try {
    const id = await saveSnapshot((req.body && req.body.label) || 'manual');
    res.json({ ok:true, id });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/snapshots/:id/restore', async (req, res) => {
  try {
    const snap = await getSnapshot(req.params.id);
    if (!snap || !snap.data) return res.status(404).json({ error: 'Snapshot not found' });
    // Save a safety snapshot of the CURRENT state first, so restoring the
    // wrong one is itself reversible.
    await saveSnapshot('pre-restore');
    // An older snapshot must not undo the current password or keys.
    const cur = readData();
    const restored = { ...snap.data, settings: { ...stripPrivateIncoming((snap.data && snap.data.settings) || {}) } };
    for(const k of PRIVATE_SETTING_KEYS){ if(cur.settings && cur.settings[k] !== undefined) restored.settings[k] = cur.settings[k]; }
    restored.pushSubs = cur.pushSubs || [];
    // Notes keep their current state: rolling the calendar back shouldn't
    // roll your notes back too.
    for(const k of KEEP_SERVER_SIDE){ if(cur[k]) restored[k] = cur[k]; else delete restored[k]; }
    writeData(restored);
    res.json({
      ok:true,
      tasks: (snap.data.tasks||[]).length,
      sportEvents: (snap.data.sportEvents||[]).length
    });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.get('/api/snapshots/:id/download', async (req, res) => {
  try {
    const snap = await getSnapshot(req.params.id);
    if (!snap || !snap.data) return res.status(404).json({ error: 'Snapshot not found' });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="organizer-${req.params.id}.json"`);
    const pv = publicView(snap.data); delete pv.settings.hasHome; delete pv.settings.privateSet;
    res.send(JSON.stringify(pv, null, 2));
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});



app.post('/api/sports/purge-placeholders', (req, res) => {
  try {
    const d = readData();
    const auto = (d.sportEvents||[]).filter(e => e.source === 'auto');
    const others = (d.sportEvents||[]).filter(e => e.source !== 'auto');
    // Count, per team, how many fixtures fall on each exact date+time slot.
    const teamSlot = {};
    auto.forEach(e => {
      const slot = e.date+'T'+e.time;
      [e.home && e.home.name, e.away && e.away.name].filter(Boolean).forEach(team => {
        const k = team+'|'+slot;
        teamSlot[k] = (teamSlot[k]||0)+1;
      });
    });
    const isPlaceholder = e => {
      const slot = e.date+'T'+e.time;
      return [e.home && e.home.name, e.away && e.away.name].filter(Boolean)
        .some(team => teamSlot[team+'|'+slot] > 1);
    };
    const kept = auto.filter(e => !isPlaceholder(e));
    const removed = auto.length - kept.length;
    d.sportEvents = [...others, ...kept];
    writeData(d);
    res.json({ ok:true, removed, remaining: d.sportEvents.length });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/sports/sync-now', async (req, res) => {
  try { const { count, log } = await syncFixtures(); res.json({ ok:true, synced:count, log }); }
  catch(e){
    console.log('Sync-now failed:', e.stack || e.message);
    console.log('Sport sync failed:', e.stack); res.status(500).json({ error: friendlyError(e) });
  }
});

// One-off raw diagnostic against Highlightly, using whatever key is
// currently saved in Settings — shows exact HTTP status + body for a few
// representative calls so we can see precisely what the account allows.
app.get('/api/sports/debug-football', async (req, res) => {
  const d = readData();
  const key = hlKeyOf(d);
  if (!key) return res.json({ error: 'No Highlightly key saved in Settings.' });
  const headers = hlHeaders(key);
  const year = new Date().getFullYear();
  const tests = [
    { label:'League search (Serie A)', url:`${hlBase('football')}/leagues?leagueName=Serie%20A&limit=5` },
    { label:'Team search (AC Milan)', url:`${hlBase('football')}/teams?name=Milan&limit=5` },
    { label:'AC Milan matches (with season)', url:`${hlBase('football')}/matches?homeTeamId=458&season=${year}&limit=5` },
    { label:'AC Milan matches (no season)', url:`${hlBase('football')}/matches?homeTeamId=458&limit=5` },
    { label:'Handball: league search (EHF)', url:`${hlBase('handball')}/leagues?leagueName=EHF&limit=5` }
  ];
  const results = [];
  for (const t of tests) {
    try {
      const r = await fetch(t.url, { headers });
      const text = await r.text();
      let body; try { body = JSON.parse(text); } catch { body = text; }
      results.push({ label:t.label, url:t.url, status:r.status, body });
    } catch(e) {
      results.push({ label:t.label, url:t.url, status:'network-error', body:e.message });
    }
  }
  res.json({ keyPrefix: '…'+key.slice(-4), results });
});

// Diagnostic specifically for the "competition follow shows almost nothing"
// bug: searches for the named league, then pulls its match list both with
// and without a season param, and summarizes total counts + date range so
// we can see exactly what's being returned instead of guessing.
app.get('/api/sports/debug-competition', async (req, res) => {
  const d = readData();
  const key = hlKeyOf(d);
  if (!key) return res.json({ error: 'No Highlightly key saved in Settings.' });
  const sport = req.query.sport || 'football';
  const leagueName = req.query.name || 'Serie A';
  const base = hlBase(sport);
  const headers = hlHeaders(key);
  const year = new Date().getFullYear();
  try {
    const lr = await fetch(`${base}/leagues?leagueName=${encodeURIComponent(leagueName)}&limit=5`, { headers });
    const ld = await lr.json();
    const league = ld.data && ld.data[0];
    if (!league) return res.json({ error: 'League not found: '+leagueName, raw: ld });

    async function summarize(url){
      const r = await fetch(url, { headers });
      const d2 = await r.json();
      if (d2.message && !d2.data) return { error: d2.message };
      const matches = d2.data || [];
      const dates = matches.map(m=>m.date).sort();
      return {
        count: matches.length,
        earliestDate: dates[0]||null,
        latestDate: dates[dates.length-1]||null,
        first5: matches.slice(0,5).map(m=>({date:m.date, home:m.homeTeam.name, away:m.awayTeam.name, status:m.state&&m.state.description})),
        last5: matches.slice(-5).map(m=>({date:m.date, home:m.homeTeam.name, away:m.awayTeam.name, status:m.state&&m.state.description}))
      };
    }
    const withSeason = await summarize(`${base}/matches?leagueId=${league.id}&season=${year}&limit=100`);
    const noSeason    = await summarize(`${base}/matches?leagueId=${league.id}&limit=100`);
    const leagueSeasons = league.seasons || null;

    res.json({ league:{ id:league.id, name:league.name, seasons:leagueSeasons }, withSeason, noSeason, todayIs: getToday() });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

// Same diagnostic, but using the EXACT id already saved for a currently
// followed competition — avoids the ambiguity of re-searching by name
// (e.g. 20 different countries all have a "Premier League"), so this shows
// precisely what the real sync is actually querying.
app.get('/api/sports/debug-followed-competition', async (req, res) => {
  const d = readData();
  const key = hlKeyOf(d);
  if (!key) return res.json({ error: 'No Highlightly key saved in Settings.' });
  const followId = req.query.followId;
  const follow = (d.follows && d.follows.competitions || []).find(c=>c.id===followId);
  if (!follow) return res.json({ error: 'Follow not found' });
  const base = hlBase(follow.sport);
  if (!base) return res.json({ error: 'Not a Highlightly-backed sport: '+follow.sport });
  const headers = hlHeaders(key);
  const year = new Date().getFullYear();
  try {
    async function summarize(url){
      const r = await fetch(url, { headers });
      const d2 = await r.json();
      if (d2.message && !d2.data) return { error: d2.message, status:r.status };
      const matches = d2.data || [];
      const dates = matches.map(m=>m.date).sort();
      return {
        count: matches.length,
        earliestDate: dates[0]||null,
        latestDate: dates[dates.length-1]||null,
        first5: matches.slice(0,5).map(m=>({date:m.date, home:m.homeTeam.name, away:m.awayTeam.name, status:m.state&&m.state.description})),
        last5: matches.slice(-5).map(m=>({date:m.date, home:m.homeTeam.name, away:m.awayTeam.name, status:m.state&&m.state.description}))
      };
    }
    const withSeason = await summarize(`${base}/matches?leagueId=${follow.providerId}&season=${year}&limit=100`);
    const noSeason    = await summarize(`${base}/matches?leagueId=${follow.providerId}&limit=100`);
    let leagueDetail = null;
    try {
      const lr = await fetch(`${base}/leagues/${follow.providerId}`, { headers });
      const ld = await lr.json();
      leagueDetail = Array.isArray(ld) ? ld[0] : ld;
    } catch(e) {}

    // What the real sync now actually does (paginated, window-filtered) —
    // shows directly whether the fix works, without needing a full sync.
    const windowStartMs = Date.now() - 3*86400000;
    const windowEndMs   = Date.now() + 120*86400000; // 120d: long enough to cover a full Champions League phase and multi-week stage races
    const paged = await hlFetchCompetitionMatches(base, headers, follow.providerId, windowStartMs, windowEndMs);
    const pagedInWindow = paged.error ? null : paged.data.filter(m=>{ const t=new Date(m.date).getTime(); return t>=windowStartMs && t<=windowEndMs; });

    res.json({
      follow: { name:follow.name, providerId:follow.providerId, sport:follow.sport },
      leagueDetail: leagueDetail ? { name:leagueDetail.name, country: leagueDetail.country && leagueDetail.country.name, seasons: leagueDetail.seasons } : null,
      withSeason, noSeason, todayIs: getToday(),
      livePagedResult: paged.error ? { error: paged.error } : {
        totalFetchedAcrossPages: paged.data.length,
        matchesInWindow: pagedInWindow.length,
        sample: pagedInWindow.slice(0,5).map(m=>({date:m.date, home:m.homeTeam.name, away:m.awayTeam.name}))
      }
    });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

// Diagnostic for TheSportsDB — tests a specific team id plus a known-good
// one (Manchester United, 133612) side by side, so we can tell whether a
// failure is "this team id is bad" vs "the endpoint/key is broken generally".
// Diagnostic for a followed TheSportsDB COMPETITION (cycling, snooker,
// darts, motorsport): compares the full-season endpoint against the
// next-events endpoint, and lists what each actually returns, so we can
// see exactly why something like the Vuelta shows only one stage.
app.get('/api/sports/debug-tsdb-competition', async (req, res) => {
  const d = readData();
  const key = tsdbKeyOf(d);
  const followId = req.query.followId;
  const follow = (d.follows && d.follows.competitions || []).find(c=>c.id===followId);
  if (!follow) return res.json({ error: 'Follow not found' });
  const year = new Date().getFullYear();
  const out = { follow:{ name:follow.name, providerId:follow.providerId, sport:follow.sport }, key, todayIs:getToday(), tests:[] };
  const urls = [
    { label:'Full season ('+year+')', url:`https://www.thesportsdb.com/api/v1/json/${key}/eventsseason.php?id=${follow.providerId}&s=${year}` },
    { label:'Full season ('+year+'-'+(year+1)+')', url:`https://www.thesportsdb.com/api/v1/json/${key}/eventsseason.php?id=${follow.providerId}&s=${year}-${year+1}` },
    { label:'Next events (next 15)', url:`https://www.thesportsdb.com/api/v1/json/${key}/eventsnextleague.php?id=${follow.providerId}` }
  ];
  for (const t of urls) {
    const r = await fetchTsdbWithRetry(t.url);
    if (r.error) { out.tests.push({ label:t.label, url:t.url, error:r.error }); continue; }
    const evs = r.events || [];
    const dates = evs.map(e=>e.dateEvent).filter(Boolean).sort();
    out.tests.push({
      label: t.label, url: t.url,
      count: evs.length,
      earliest: dates[0]||null, latest: dates[dates.length-1]||null,
      sample: evs.slice(0,8).map(e=>({ date:e.dateEvent, time:(e.strTime||'').slice(0,5), name:e.strEvent }))
    });
  }
  res.json(out);
});

app.get('/api/sports/debug-tsdb', async (req, res) => {
  const d = readData();
  const key = tsdbKeyOf(d);
  const testTeamId = req.query.teamId;
  const tests = [
    { label:'Team lookup (known-good: Man United, 133612)', url:`https://www.thesportsdb.com/api/v1/json/${key}/lookupteam.php?id=133612` },
    { label:'Team next events (known-good: Man United, 133612)', url:`https://www.thesportsdb.com/api/v1/json/${key}/eventsnext.php?id=133612` }
  ];
  if (testTeamId) {
    tests.push({ label:`Team lookup (id ${testTeamId})`, url:`https://www.thesportsdb.com/api/v1/json/${key}/lookupteam.php?id=${testTeamId}` });
    tests.push({ label:`Team next events (id ${testTeamId})`, url:`https://www.thesportsdb.com/api/v1/json/${key}/eventsnext.php?id=${testTeamId}` });
  }
  const results = [];
  for (const t of tests) {
    try {
      const r = await fetch(t.url);
      const text = await r.text();
      let body; try { body = JSON.parse(text); } catch { body = text; }
      results.push({ label:t.label, url:t.url, status:r.status, body });
    } catch(e) {
      results.push({ label:t.label, url:t.url, status:'network-error', body:e.message });
    }
  }
  res.json({ key, results });
});

// Both Highlightly and TheSportsDB return fixture times in UTC. Everywhere
// else in this app, a stored "date"+"time" pair is assumed to already be in
// the user's local time (Europe/Bucharest) — so fixtures must be converted
// here, once, rather than displayed raw. This also means the calendar date
// a late-kickoff fixture lands on is correct even when UTC and Bucharest
// time fall on different calendar days.
function toBucharestParts(dateObj) {
  // Guard against invalid dates: an unparseable value used to fall through
  // and yield a nonsense-but-identical date for every affected fixture,
  // which made whole competitions appear stacked on one day.
  if (!(dateObj instanceof Date) || isNaN(dateObj.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false
  }).formatToParts(dateObj);
  const get = t => parts.find(p=>p.type===t).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

// Parses Highlightly's "3 - 1" score string into {home, away} ints.
function parseHLScore(current){
  if(!current) return null;
  const m = String(current).match(/(\d+)\s*-\s*(\d+)/);
  return m ? { home:Number(m[1]), away:Number(m[2]) } : null;
}
function normalizeHLMatch(m, followType, followId, sport) {
  sport = sport || 'football';
  const dt = new Date(m.date); // ISO UTC from Highlightly
  const parts = toBucharestParts(dt);
  if (!parts) return null; // undated/unparseable — caller filters these out
  const { date, time } = parts;
  return {
    id: 'hl_'+sport+'_'+m.id, source:'auto', provider:'highlightly', providerSport:sport, providerId:String(m.id),
    sport, freq:'none', date, time,
    name: m.homeTeam.name+' vs '+m.awayTeam.name,
    home: { id:m.homeTeam.id, name:m.homeTeam.name, logo:m.homeTeam.logo||'' },
    away: { id:m.awayTeam.id, name:m.awayTeam.name, logo:m.awayTeam.logo||'' },
    competitionId: followType==='competition' ? followId : null,
    competitionHLId: m.league && m.league.id, competitionSeason: m.league && m.league.season,
    competitionName: m.league && m.league.name, competitionLogo: m.league && m.league.logo,
    followType, followId,
    status: m.state && m.state.description,
    liveClock: m.state && m.state.clock,
    score: m.state && parseHLScore(m.state.score && m.state.score.current),
    notes:'', color: sport==='handball' ? '#eab308' : '#4f8ef7'
  };
}
function normalizeTSDBEvent(ev, followType, followId) {
  // strTimestamp is UTC ISO when present; fall back to combining date+time as UTC.
  const iso = ev.strTimestamp ? ev.strTimestamp.replace(' ','T')+(ev.strTimestamp.includes('Z')?'':'Z')
    : `${ev.dateEvent}T${ev.strTime||'00:00:00'}Z`;
  const dt = new Date(iso);
  const _p = isNaN(dt) ? (ev.dateEvent ? { date: ev.dateEvent, time:(ev.strTime||'00:00').slice(0,5) } : null) : toBucharestParts(dt);
  if (!_p || !_p.date) return null; // no usable date — skip rather than store a bogus one
  const { date, time } = _p;
  return {
    id: 'tsdb_'+ev.idEvent, source:'auto', provider:'thesportsdb', providerId:ev.idEvent,
    sport: (ev.strSport||'').toLowerCase(), freq:'none', date, time,
    name: ev.strEvent,
    home: ev.strHomeTeam ? { name:ev.strHomeTeam, logo:ev.strHomeTeamBadge||'' } : null,
    away: ev.strAwayTeam ? { name:ev.strAwayTeam, logo:ev.strAwayTeamBadge||'' } : null,
    competitionId: followType==='competition' ? followId : null,
    competitionName: ev.strLeague, competitionLogo: ev.strLeagueBadge||'',
    followType, followId,
    status: ev.strStatus||'',
    score: (ev.intHomeScore!=null) ? { home:ev.intHomeScore, away:ev.intAwayScore } : null,
    notes:'', color:'#94a3b8'
  };
}

// MotoGP's official (unofficial-but-public) API — no key needed. Each
// "event" is a full race weekend; we anchor the calendar entry to the
// premier-class (MotoGP, not Moto2/Moto3) race session's start time, since
// that's what a fan means by "when is the race".
function normalizeMotoGpEvent(ev, followId) {
  let raceBroadcast = (ev.broadcasts||[]).find(b => b.shortname==='RAC' && b.category && b.category.name==='MotoGP');
  if (!raceBroadcast) raceBroadcast = (ev.broadcasts||[]).find(b => b.shortname==='RAC');
  const dt = raceBroadcast ? new Date(raceBroadcast.date_start) : new Date(ev.date_start);
  const _p = toBucharestParts(dt); if(!_p) return null;
  const { date, time } = _p;
  return {
    id: 'motogp_'+ev.id, source:'auto', provider:'motogp', providerId:ev.id,
    sport:'motogp', freq:'none', date, time,
    name: (ev.name||ev.shortname||'MotoGP').replace(/™/g,'').trim(),
    competitionId: followId, competitionName:'MotoGP', competitionLogo:'',
    followType:'competition', followId,
    status: ev.status||'',
    circuit: ev.circuit && ev.circuit.name, country: ev.country,
    score: null, notes:'', color:'#f97316'
  };
}

// Pulls fresh fixtures for everything followed and replaces the auto-synced
// slice of sportEvents. Manually-added sportEvents (source !== 'auto') are
// left untouched.
async function syncFixtures() {
  const d = readData();
  if (!d.follows) return { count: 0, log: [] };
  const newAuto = [];
  const log = []; // per-follow diagnostic trail, returned to the UI so failures aren't silent
  const hlKey = hlKeyOf(d);
  const fdKey = fdKeyOf(d);
  const tsdbKey = tsdbKeyOf(d);
  const windowStartMs = Date.now() - 3*86400000;
  const windowEndMs   = Date.now() + 120*86400000; // 120d: long enough to cover a full Champions League phase and multi-week stage races
  const inWindow = m => { const t=new Date(m.date).getTime(); return t>=windowStartMs && t<=windowEndMs; };
  const HL_SPORTS = ['football','handball']; // teams (both) + handball competitions go through Highlightly

  const needsHl = d.follows.teams.some(x=>HL_SPORTS.includes(x.sport)) || d.follows.competitions.some(x=>x.sport==='handball');
  if (!hlKey && needsHl) {
    log.push({ name:'Highlightly follows', ok:false, error:'No Highlightly key set in Settings.' });
  }
  const needsFd = d.follows.competitions.some(x=>x.sport==='football');
  if (!fdKey && needsFd) {
    log.push({ name:'Football competitions', ok:false, error:'No football-data.org key set in Settings.' });
  }

  if (hlKey) {
    const headers = hlHeaders(hlKey);
    for (const sport of HL_SPORTS) {
      const base = hlBase(sport);
      for (const t of d.follows.teams.filter(x=>x.sport===sport)) {
        // A follow added before a provider switch can be left with a
        // stale, non-numeric providerId (e.g. an old football-data.org
        // code) — catch that clearly instead of sending "NaN" to the API.
        if (!/^\d+$/.test(String(t.providerId))) { log.push({ name:t.name, followId:t.id, ok:false, error:'This follow has an old/invalid ID (likely from before a data source change) — remove it and re-add via search.' }); continue; }
        try {
          const [rh, ra] = await Promise.all([
            hlFetchMatches(base, headers, { homeTeamId:t.providerId }),
            hlFetchMatches(base, headers, { awayTeamId:t.providerId })
          ]);
          if (rh.error || ra.error) { log.push({ name:t.name, followId:t.id, ok:false, error: rh.error||ra.error }); await sleep(1200); continue; }
          const all = [...rh.data, ...ra.data].filter(inWindow);
          const seen = new Set();
          let normalized = [];
          all.forEach(m => { if(!seen.has(m.id)){ seen.add(m.id); const n=normalizeHLMatch(m,'team',t.id,sport); if(n) normalized.push(n); } });
          // A single team physically cannot play two fixtures at the same
          // minute. When a provider hasn't got real kickoff times yet (e.g.
          // a European league phase drawn but not yet scheduled) it stamps
          // every fixture with the same placeholder date/time — which used
          // to dump the whole campaign onto one day. Detect those clusters
          // and drop them rather than showing wrong dates.
          const slotCounts = {};
          normalized.forEach(n => { const k = n.date+'T'+n.time; slotCounts[k] = (slotCounts[k]||0)+1; });
          const placeholderSlots = Object.keys(slotCounts).filter(k => slotCounts[k] > 1);
          let droppedPlaceholders = 0;
          if (placeholderSlots.length) {
            const before = normalized.length;
            normalized = normalized.filter(n => !placeholderSlots.includes(n.date+'T'+n.time));
            droppedPlaceholders = before - normalized.length;
          }
          normalized.forEach(n => newAuto.push(n));
          log.push({ name:t.name, followId:t.id, ok:true, count:normalized.length,
            note: droppedPlaceholders ? droppedPlaceholders+' fixture(s) skipped — provider has no real kickoff times for them yet' : undefined });
        } catch(e){ log.push({ name:t.name, followId:t.id, ok:false, error: friendlyError(e) }); }
        await sleep(1200);
      }
      // Football competitions are handled by football-data.org below —
      // only handball competitions stay on Highlightly here.
      if (sport === 'handball') {
        for (const c of d.follows.competitions.filter(x=>x.sport==='handball')) {
          if (!/^\d+$/.test(String(c.providerId))) { log.push({ name:c.name, followId:c.id, ok:false, error:'This follow has an old/invalid ID (likely from before a data source change) — remove it and re-add via search.' }); continue; }
          try {
            const r = await hlFetchCompetitionMatches(base, headers, c.providerId, windowStartMs, windowEndMs);
            if (r.error) { log.push({ name:c.name, followId:c.id, ok:false, error: r.error }); await sleep(1200); continue; }
            const found = r.data.filter(inWindow);
            found.forEach(m => { const n=normalizeHLMatch(m,'competition',c.id,sport); if(n) newAuto.push(n); });
            log.push({ name:c.name, followId:c.id, ok:true, count:found.length });
          } catch(e){ log.push({ name:c.name, followId:c.id, ok:false, error: friendlyError(e) }); }
          await sleep(1200);
        }
      }
    }
  }

  if (fdKey) {
    const headers = { 'X-Auth-Token': fdKey };
    for (const c of d.follows.competitions.filter(x=>x.sport==='football')) {
      if (!/^[A-Z0-9]+$/.test(String(c.providerId))) { log.push({ name:c.name, followId:c.id, ok:false, error:'This follow has an old/invalid ID (likely from before a data source change) — remove it and re-add via search.' }); continue; }
      try {
        const r = await fetch(`${FD_BASE}/competitions/${c.providerId}/matches`, { headers });
        const dd = await r.json();
        if (dd.errorCode || dd.message) { log.push({ name:c.name, followId:c.id, ok:false, error: dd.message||JSON.stringify(dd) }); await sleep(6500); continue; }
        const found = (dd.matches||[]).filter(m=>{ const t=new Date(m.utcDate).getTime(); return t>=windowStartMs && t<=windowEndMs; });
        if (found.length === 0 && hlKey) {
          // football-data.org's free tier can be thin for some competitions
          // in the near term (notably Champions League before the league
          // phase is fully published). Fall back to Highlightly rather than
          // showing an empty competition.
          const hlFound = await hlFallbackForCompetition(c, hlKey, windowStartMs, windowEndMs);
          if (hlFound && hlFound.length) {
            hlFound.forEach(m => { const n=normalizeHLMatch(m,'competition',c.id,'football'); if(n) newAuto.push(n); });
            log.push({ name:c.name, followId:c.id, ok:true, count:hlFound.length, note:'via Highlightly fallback' });
            await sleep(6500);
            continue;
          }
        }
        found.forEach(m => { const n=normalizeFDMatch(m,'competition',c.id); if(n) newAuto.push(n); });
        log.push({ name:c.name, followId:c.id, ok:true, count:found.length });
      } catch(e){ log.push({ name:c.name, followId:c.id, ok:false, error: friendlyError(e) }); }
      await sleep(6500); // football-data.org free tier: 10 req/min
    }
  }

  // MotoGP official calendar — no key needed, no rate limit concerns (one call covers the whole season).
  for (const c of d.follows.competitions.filter(x=>x.sport==='motogp_official')) {
    try {
      const year = new Date().getFullYear();
      const r = await fetch(`https://api.motogp.pulselive.com/motogp/v1/events?seasonYear=${year}`);
      const events = await r.json();
      const todayStr = getToday();
      const upcoming = Array.isArray(events) ? events.filter(ev => ev.kind==='GP' && ev.date_end && ev.date_end.slice(0,10) >= todayStr) : [];
      const found = upcoming.map(ev => normalizeMotoGpEvent(ev, c.id)).filter(Boolean);
      found.forEach(n => newAuto.push(n));
      log.push({ name:c.name, followId:c.id, ok:true, count:found.length });
    } catch(e){ log.push({ name:c.name, followId:c.id, ok:false, error: friendlyError(e) }); }
  }

  for (const c of d.follows.competitions.filter(x=>x.sport!=='football' && x.sport!=='motogp_official')) {
    try {
      // eventsnextleague only returns the next ~15 events, which for a
      // stage race (Vuelta/Giro/Tour) or a long season means you see a
      // single upcoming stage rather than the whole competition. Pull the
      // full season schedule first and fall back to next-15 only if the
      // season endpoint has nothing.
      const season = new Date().getFullYear();
      let found = [];
      let note;
      const seasonRes = await fetchTsdbWithRetry(`https://www.thesportsdb.com/api/v1/json/${tsdbKey}/eventsseason.php?id=${c.providerId}&s=${season}`);
      if (!seasonRes.error && seasonRes.events && seasonRes.events.length) {
        found = seasonRes.events;
        note = 'full season';
      } else {
        const nextRes = await fetchTsdbWithRetry(`https://www.thesportsdb.com/api/v1/json/${tsdbKey}/eventsnextleague.php?id=${c.providerId}`);
        if (nextRes.error) { log.push({ name:c.name, followId:c.id, ok:false, error:nextRes.error }); continue; }
        found = nextRes.events||[];
        note = 'next events only';
      }
      // Season lists span the whole year, so trim to our near-term window.
      const windowed = found.filter(ev=>{
        const iso = ev.strTimestamp ? ev.strTimestamp.replace(' ','T')+(ev.strTimestamp.includes('Z')?'':'Z') : `${ev.dateEvent}T${ev.strTime||'00:00:00'}Z`;
        const t = new Date(iso).getTime();
        return !isNaN(t) && t>=windowStartMs && t<=windowEndMs;
      });
      windowed.forEach(ev => { const n=normalizeTSDBEvent(ev,'competition',c.id); if(n) newAuto.push(n); });
      log.push({ name:c.name, followId:c.id, ok:true, count:windowed.length, note });
    } catch(e){ log.push({ name:c.name, followId:c.id, ok:false, error: friendlyError(e) }); }
  }
  for (const t of d.follows.teams.filter(x=>x.sport!=='football')) {
    try {
      const dd = await fetchTsdbWithRetry(`https://www.thesportsdb.com/api/v1/json/${tsdbKey}/eventsnext.php?id=${t.providerId}`);
      if (dd.error) { log.push({ name:t.name, followId:t.id, ok:false, error:dd.error }); continue; }
      const found = dd.events||[];
      if (found.length === 0) { log.push({ name:t.name, followId:t.id, ok:true, count:0, note:'TheSportsDB has no scheduled fixtures listed for this team right now' }); continue; }
      found.forEach(ev => { const n=normalizeTSDBEvent(ev,'team',t.id); if(n) newAuto.push(n); });
      log.push({ name:t.name, followId:t.id, ok:true, count:found.length });
    } catch(e){ log.push({ name:t.name, followId:t.id, ok:false, error: friendlyError(e) }); }
  }

  // A match can legitimately be fetched twice — once via a followed
  // competition, once via a followed team playing in it. Same real match id
  // in both cases, so dedupe here, preferring the 'team' tag (so it always
  // renders with full team names as its own slot rather than folding into
  // the generic competition group).
  const dedup = new Map();
  for (const ev of newAuto) {
    const existing = dedup.get(ev.id);
    if (!existing || (existing.followType !== 'team' && ev.followType === 'team')) dedup.set(ev.id, ev);
  }

  // Carry over any reminder the user set on an auto-synced fixture — the
  // fixture object itself is replaced wholesale on each sync, so without
  // this a reminder set on a match would silently vanish at the next sync.
  const prevById = new Map((d.sportEvents||[]).filter(e=>e.source==='auto').map(e=>[e.id,e]));
  for (const [id, ev] of dedup) {
    const prev = prevById.get(id);
    if (prev && prev.reminder) ev.reminder = prev.reminder;
    if (prev && Array.isArray(prev.reminders)) ev.reminders = prev.reminders;
  }

  // CRITICAL: don't wipe out previously-good fixtures just because this
  // round failed for some (or all) follows — a rate limit or transient
  // network hiccup should never delete data that was working fine before.
  // Only replace a follow's stored fixtures if THIS round actually
  // succeeded for that specific follow; anything that failed keeps
  // whatever was already on disk from the last successful sync.
  const succeededFollowIds = new Set(log.filter(l=>l.ok && l.followId).map(l=>String(l.followId)));
  const oldAuto = (d.sportEvents||[]).filter(e => e.source === 'auto');
  const staleButKept = oldAuto.filter(e => !succeededFollowIds.has(String(e.followId)));
  const manual = (d.sportEvents||[]).filter(e => e.source !== 'auto');
  d.sportEvents = [...manual, ...staleButKept, ...dedup.values()];
  writeData(d);
  console.log(`Synced ${newAuto.length} auto fixtures from ${d.follows.teams.length} teams + ${d.follows.competitions.length} competitions (kept ${staleButKept.length} stale fixtures from failed follows).`, JSON.stringify(log));
  return { count: newAuto.length, log };
}

// GET /api/fixture/:provider/:id?sport=football — full detail for tap-through
app.get('/api/fixture/:provider/:id', async (req, res) => {
  const { provider, id } = req.params;
  const sport = req.query.sport || 'football';
  const d = readData();
  try {
    if (provider === 'highlightly') {
      const key = hlKeyOf(d);
      if (!key) return res.status(400).json({ error: 'No Highlightly key set' });
      const headers = hlHeaders(key);
      const base = hlBase(sport) || hlBase('football');
      const [fxR, lineupR] = await Promise.all([
        fetch(`${base}/matches/${id}`, { headers }),
        fetch(`${base}/lineups/${id}`, { headers })
      ]);
      const fxData = await fxR.json();
      const fixture = Array.isArray(fxData) ? fxData[0] : fxData;
      if (!fixture || fixture.message) return res.status(400).json({ error: (fixture&&fixture.message)||'Highlightly error' });
      let lineups = null;
      try { const l = await lineupR.json(); if(!l.message) lineups = l; } catch(e) {}
      let standings = null;
      if (fixture.league && fixture.league.id && fixture.league.season) {
        try {
          const stR = await fetch(`${base}/standings?leagueId=${fixture.league.id}&season=${fixture.league.season}`, { headers });
          const stD = await stR.json();
          standings = stD.groups && stD.groups[0] && stD.groups[0].standings;
        } catch(e) {}
      }
      return res.json({ fixture, lineups, statistics: fixture.statistics||[], standings });
    } else if (provider === 'football-data') {
      const key = fdKeyOf(d);
      if (!key) return res.status(400).json({ error: 'No football-data.org key set' });
      const headers = { 'X-Auth-Token': key };
      const r = await fetch(`${FD_BASE}/matches/${id}`, { headers });
      const fixture = await r.json();
      if (fixture.errorCode || fixture.message) return res.status(400).json({ error: fixture.message||'football-data.org error' });
      let standings = null;
      if (fixture.competition && fixture.competition.code) {
        try {
          const stR = await fetch(`${FD_BASE}/competitions/${fixture.competition.code}/standings`, { headers });
          const stD = await stR.json();
          standings = stD.standings && stD.standings.find(s=>s.type==='TOTAL');
        } catch(e) {}
      }
      return res.json({ fixture, lineups: [], statistics: [], standings: standings ? standings.table : null, noDeepStats:true });
    } else if (provider === 'thesportsdb') {
      const key = tsdbKeyOf(d);
      const r = await fetch(`https://www.thesportsdb.com/api/v1/json/${key}/lookupevent.php?id=${id}`);
      const dd = await r.json();
      return res.json({ fixture: dd.events && dd.events[0] });
    } else if (provider === 'motogp') {
      const r = await fetch(`https://api.motogp.pulselive.com/motogp/v1/events/${id}`);
      const ev = await r.json();
      return res.json({ fixture: ev });
    }
    res.status(400).json({ error: 'Unknown provider' });
  } catch (e) { res.status(500).json({ error: friendlyError(e) }); }
});

// ═══════════════════════════════════════════════════
// WEATHER — Open-Meteo (free, no API key required)
// ═══════════════════════════════════════════════════
const WMO_COND = {
  0:'sunny', 1:'partly_cloudy', 2:'partly_cloudy', 3:'cloudy',
  45:'fog', 48:'fog',
  51:'rainy', 53:'rainy', 55:'rainy', 56:'rainy', 57:'rainy',
  61:'rainy', 63:'rainy', 65:'rainy', 66:'rainy', 67:'rainy',
  80:'rainy', 81:'rainy', 82:'rainy',
  71:'snow', 73:'snow', 75:'snow', 77:'snow', 85:'snow', 86:'snow',
  95:'storm', 96:'storm', 99:'storm'
};
const WMO_LABEL = {
  sunny:'Sunny', partly_cloudy:'Partly sunny', cloudy:'Cloudy',
  rainy:'Rainy', snow:'Snow', storm:'Thunderstorm', fog:'Foggy'
};
function wmoToCond(code){ return WMO_COND[code] || 'cloudy'; }
// After dark there's no sun: "Sunny" reads "Clear", "Partly sunny" reads "Partly cloudy".
const WMO_LABEL_NIGHT = { sunny:'Clear', partly_cloudy:'Partly cloudy' };
function wmoLabel(cond, isDay){ return (isDay === false && WMO_LABEL_NIGHT[cond]) || WMO_LABEL[cond] || 'Cloudy'; }

async function geocodeLocation(name) {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en&format=json`);
  const d = await r.json();
  if(!d.results || !d.results.length) return null;
  const g = d.results[0];
  const label = [g.name, g.admin1, g.country].filter(Boolean).slice(0,2).join(', ');
  return { lat: g.latitude, lon: g.longitude, label };
}

// GET /api/weather?lat=..&lon=..          -> forecast for coordinates
// ═══════════════════════════════════════════════════
// TRAVEL / "LEAVE BY"
// Works out how long it takes to drive to an event's location, so the app
// can warn you when to LEAVE rather than when the event starts.
// Routing uses OSRM's free public router (no key, no signup). If it's
// unreachable we fall back to a straight-line estimate, clearly flagged as
// an estimate rather than quietly pretending it's a real route.
// ═══════════════════════════════════════════════════
const TRAVEL_TTL_MS = 30*24*3600*1000;   // routes between two towns don't change often
// Per mode: the OSRM routing profile, a fallback speed if routing is
// unavailable, and whether the duration has to come from you. There is no
// free timetable source for Romanian buses/trains, so rather than invent a
// number those modes ask for the journey time once and reuse it.
// OSRM's free public server hosts the CAR profile only — asking it for a
// foot or bike route quietly returns the car route, which is why walking a
// few km once reported the same 8 minutes as driving. So: distance comes
// from the route, and walking/cycling durations are derived from that
// distance at a realistic speed. With an OpenRouteService key we use real
// pedestrian/cycle routing instead (see routeFor).
const TRAVEL_MODES = {
  drive:  { label:'Drive',       emoji:'🚗', osrm:'driving', ors:'driving-car',    kmh:62,  manual:false, traffic:true },
  taxi:   { label:'Taxi',        emoji:'🚕', osrm:'driving', ors:'driving-car',    kmh:62,  manual:false, traffic:true, extraMins:8 },
  bike:   { label:'Bike',        emoji:'🚲', osrm:null,      ors:'cycling-regular',kmh:14,  manual:false, detour:1.05 },
  walk:   { label:'Walk',        emoji:'🚶', osrm:null,      ors:'foot-walking',   kmh:4.7, manual:false, detour:0.92 },
  transit:{ label:'Bus / train', emoji:'🚌', manual:true },
  custom: { label:'Other',       emoji:'⏱',  manual:true }
};
function travelMode(ev){
  const m = ev && ev.travelMode;
  return (m && TRAVEL_MODES[m]) ? m : 'drive';
}

function haversineKm(a, b){
  const R=6371, rad=x=>x*Math.PI/180;
  const dLat=rad(b.lat-a.lat), dLon=rad(b.lon-a.lon);
  const x=Math.sin(dLat/2)**2 + Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2;
  return 2*R*Math.asin(Math.sqrt(x));
}

// True multi-profile routing, if a (free) OpenRouteService key is saved.
async function orsRoute(from, to, cfg, key){
  const url = `https://api.openrouteservice.org/v2/directions/${cfg.ors}?api_key=${encodeURIComponent(key)}`
            + `&start=${from.lon},${from.lat}&end=${to.lon},${to.lat}`;
  const r = await fetch(url, { headers:{ 'Accept':'application/json' } });
  if(!r.ok) throw new Error('ORS HTTP '+r.status);
  const d = await r.json();
  const sum = d.features && d.features[0] && d.features[0].properties && d.features[0].properties.summary;
  if(!sum || sum.duration == null) throw new Error((d.error && (d.error.message||d.error)) || 'no route');
  const geom = d.features[0].geometry;
  return { secs: sum.duration, metres: sum.distance, line: routeLine(geom && geom.coordinates) };
}

// Route shape for the map: [lat,lon] pairs, thinned to at most ~300 points
// and rounded to ~1 m so a cached journey stays small.
function routeLine(coords){
  if(!Array.isArray(coords) || coords.length < 2) return null;
  const step = Math.max(1, Math.ceil(coords.length / 300));
  const out = [];
  for(let i=0;i<coords.length;i+=step) out.push([+coords[i][1].toFixed(5), +coords[i][0].toFixed(5)]);
  const last = coords[coords.length-1];
  out.push([+last[1].toFixed(5), +last[0].toFixed(5)]);
  return out;
}

// Car distance/duration from OSRM (the only profile it serves publicly).
async function osrmDriving(from, to){
  const url = `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=geojson&alternatives=false`;
  const r = await fetch(url, { headers:{ 'User-Agent':'personal-organizer/1.0 (personal calendar app)' } });
  if(!r.ok) throw new Error('HTTP '+r.status);
  const d = await r.json();
  const route = d.routes && d.routes[0];
  if(!route) throw new Error(d.message || 'no route');
  return { secs: route.duration, metres: route.distance, line: routeLine(route.geometry && route.geometry.coordinates) };
}

async function drivingRoute(from, to, mode, data){
  const cfg = TRAVEL_MODES[mode] || TRAVEL_MODES.drive;
  const st = (data && data.settings) || {};
  const orsKey = (st.orsKey||'').trim();
  // Traffic allowance: routers quote free-flow speeds, which run optimistic
  // in town. Applies to car-based modes only.
  const trafficPct = cfg.traffic ? (parseInt(st.trafficPct != null ? st.trafficPct : 20) || 0) : 0;
  const withExtras = (mins) => Math.max(1, Math.round(mins * (1 + trafficPct/100)) + (cfg.extraMins||0));

  if(orsKey && cfg.ors){
    try{
      const o = await orsRoute(from, to, cfg, orsKey);
      return { mins: withExtras(o.secs/60), km: +(o.metres/1000).toFixed(1), estimated:false, source:'ors', mode, trafficPct, line:o.line };
    }catch(e){ console.log('ORS routing failed, falling back:', e.message); }
  }
  try{
    const o = await osrmDriving(from, to);
    const km = o.metres/1000;
    if(cfg.osrm === 'driving'){
      return { mins: withExtras(o.secs/60), km:+km.toFixed(1), estimated:false, source:'osrm', mode, trafficPct, line:o.line };
    }
    // Walking/cycling: keep the road distance, apply a sensible speed.
    const dist = km * (cfg.detour || 1);
    // The car road is drawn as an approximation of the walking/cycling path.
    return { mins: withExtras(dist/(cfg.kmh||5)*60), km:+dist.toFixed(1), estimated:false, derived:true, source:'osrm-distance', mode, line:o.line };
  }catch(e){
    // Nothing reachable: straight-line distance with a road factor.
    const km = haversineKm(from, to) * 1.28 * (cfg.detour || 1);
    return { mins: withExtras(km/(cfg.kmh||62)*60), km:+km.toFixed(1), estimated:true, source:'estimate', mode, error: friendlyError(e) };
  }
}

// Street-level geocoding. Open-Meteo (used for the weather search) only
// knows towns, so "Str. Lazar 12, Timisoara" would collapse to the city
// centre — useless for a trip across the same city. Nominatim understands
// full addresses. It's free but rate-limited, hence the cache and the
// identifying User-Agent its usage policy requires.
async function geocodeAddress(q){
  const query = String(q||'').trim();
  if(!query) return null;
  try{
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q='+encodeURIComponent(query);
    const r = await fetch(url, { headers:{ 'User-Agent':'personal-organizer/1.0 (personal calendar app)', 'Accept-Language':'ro,en' } });
    if(!r.ok) throw new Error('HTTP '+r.status);
    const d = await r.json();
    if(Array.isArray(d) && d.length){
      const h = d[0];
      // Keep the label short — the full display_name is a paragraph.
      const label = (h.display_name||query).split(',').slice(0,3).join(',').trim();
      return { lat:+h.lat, lon:+h.lon, label, precise:true };
    }
  }catch(e){ console.log('Nominatim lookup failed:', e.message); }
  // Falls back to the town-level geocoder so a plain city name still works.
  const g = await geocodeLocation(query);
  return g ? { ...g, precise:false } : null;
}

function homeOf(data){
  const st = data.settings || {};
  if (st.homeLat && st.homeLon) return { lat:+st.homeLat, lon:+st.homeLon, name: st.homeName || 'Home', precise:true };
  // Falls back to the weather location, which is already where you are.
  if (st.wxLat && st.wxLon) return { lat:+st.wxLat, lon:+st.wxLon, name: st.wxLocName || 'Home' };
  return null;
}

// "home" means the saved starting address; anything else is the event's own
// From field. Keying on the text keeps the cache lookup synchronous, which
// the reminder check needs.
function fromSig(fromPlace){
  const f = String(fromPlace||'').trim().toLowerCase();
  return f || 'home';
}
function travelKey(fromPlace, place, mode){
  return fromSig(fromPlace)+'|'+String(place).trim().toLowerCase()+'|'+(mode||'drive');
}
function travelCached(data, place, mode, fromPlace){
  if(!place) return null;
  if(fromSig(fromPlace)==='home' && !homeOf(data)) return null;
  const hit = (data.travelCache||{})[travelKey(fromPlace, place, mode)];
  if(!hit) return null;
  if(Date.now() - (hit.at||0) > TRAVEL_TTL_MS) return null;
  return hit;
}

// Resolves (and caches) the drive from home to a place name.
async function travelFor(data, place, force, mode, fromPlace){
  mode = (mode && TRAVEL_MODES[mode]) ? mode : 'drive';
  if(!place || !String(place).trim()) return { error:'No destination given.' };
  // Bus/train/other can't be routed: the time comes from what you entered.
  if(TRAVEL_MODES[mode].manual) return { manual:true, mode, needsMinutes:true };
  const key = travelKey(fromPlace, place, mode);
  if(!force){
    const hit = travelCached(data, place, mode, fromPlace);
    if(hit) return hit;
  }
  // Origin: the event's own From field if given, otherwise your saved
  // starting address.
  let home;
  if(String(fromPlace||'').trim()){
    const g = await geocodeAddress(fromPlace);
    if(!g) return { error:'Could not find the starting point “'+fromPlace+'”.' };
    home = { lat:g.lat, lon:g.lon, name:g.label, precise:g.precise!==false };
  } else {
    home = homeOf(data);
    if(!home) return { error:'No starting address set — add one in Settings, or fill in the From field.' };
  }
  const geo = await geocodeAddress(place);
  if(!geo) return { error:'Could not find “'+place+'” on the map.' };
  const route = await drivingRoute(home, { lat:geo.lat, lon:geo.lon }, mode, data);
  const entry = { ...route, place, mode, toName: geo.label || place, lat:geo.lat, lon:geo.lon,
                  precise: geo.precise !== false, fromPrecise: !!home.precise,
                  fromPlace: String(fromPlace||'').trim(), fromName: home.name,
                  fromLat: home.lat, fromLon: home.lon, at: Date.now() };
  const cur = readData();
  if(!cur.travelCache) cur.travelCache = {};
  cur.travelCache[key] = entry;
  writeData(cur);
  return entry;
}

// Called before the reminder check so the (synchronous) due-calculation can
// read travel times straight from the cache.
async function ensureTravelForUpcoming(data){
  const st = data.settings || {};
  if(st.leaveBy === false) return;
  const days = [getToday(), addDays(getToday(),1)];
  const items = [
    ...(data.tasks||[]),
    ...(data.sportEvents||[])
  ].filter(ev => ev.location && String(ev.location).trim() && days.some(ds => matchesDate(ev, ds)));
  const seen = new Set();
  for(const ev of items){
    const place = String(ev.location).trim();
    const sig = fromSig(ev.travelFrom)+'|'+place.toLowerCase()+'|'+travelMode(ev);
    if(seen.has(sig)) continue;
    seen.add(sig);
    const mode = travelMode(ev);
    if(TRAVEL_MODES[mode].manual) continue;            // you supplied the duration
    if(travelCached(data, place, mode, ev.travelFrom)) continue;
    try{ await travelFor(data, place, false, mode, ev.travelFrom); }catch(e){ console.log('Travel lookup failed for', place, e.message); }
    await sleep(400);   // be polite to the free router
  }
}

// ═══════════════════════════════════════════════════
// BIBLE READING PLAN (T4T)
// Chapters are never split, so each day lands as close to the target verse
// count as possible. Verse counts are the standard versification
// (1,189 chapters / 31,103 verses); T4T follows it.
// ═══════════════════════════════════════════════════
const BIBLE_BOOKS = [{"n":"Genesis","c":"GEN","v":[31,25,24,26,32,22,24,22,29,32,32,20,18,24,21,16,27,33,38,18,34,24,20,67,34,35,46,22,35,43,55,32,20,31,29,43,36,30,23,23,57,38,34,34,28,34,31,22,33,26]},{"n":"Exodus","c":"EXO","v":[22,25,22,31,23,30,25,32,35,29,10,51,22,31,27,36,16,27,25,26,36,31,33,18,40,37,21,43,46,38,18,35,23,35,35,38,29,31,43,38]},{"n":"Leviticus","c":"LEV","v":[17,16,17,35,19,30,38,36,24,20,47,8,59,57,33,34,16,30,37,27,24,33,44,23,55,46,34]},{"n":"Numbers","c":"NUM","v":[54,34,51,49,31,27,89,26,23,36,35,16,33,45,41,50,13,32,22,29,35,41,30,25,18,65,23,31,40,16,54,42,56,29,34,13]},{"n":"Deuteronomy","c":"DEU","v":[46,37,29,49,33,25,26,20,29,22,32,32,18,29,23,22,20,22,21,20,23,30,25,22,19,19,26,68,29,20,30,52,29,12]},{"n":"Joshua","c":"JOS","v":[18,24,17,24,15,27,26,35,27,43,23,24,33,15,63,10,18,28,51,9,45,34,16,33]},{"n":"Judges","c":"JDG","v":[36,23,31,24,31,40,25,35,57,18,40,15,25,20,20,31,13,31,30,48,25]},{"n":"Ruth","c":"RUT","v":[22,23,18,22]},{"n":"1 Samuel","c":"1SA","v":[28,36,21,22,12,21,17,22,27,27,15,25,23,52,35,23,58,30,24,42,15,23,29,22,44,25,12,25,11,31,13]},{"n":"2 Samuel","c":"2SA","v":[27,32,39,12,25,23,29,18,13,19,27,31,39,33,37,23,29,33,43,26,22,51,39,25]},{"n":"1 Kings","c":"1KI","v":[53,46,28,34,18,38,51,66,28,29,43,33,34,31,34,34,24,46,21,43,29,53]},{"n":"2 Kings","c":"2KI","v":[18,25,27,44,27,33,20,29,37,36,21,21,25,29,38,20,41,37,37,21,26,20,37,20,30]},{"n":"1 Chronicles","c":"1CH","v":[54,55,24,43,26,81,40,40,44,14,47,40,14,17,29,43,27,17,19,8,30,19,32,31,31,32,34,21,30]},{"n":"2 Chronicles","c":"2CH","v":[17,18,17,22,14,42,22,18,31,19,23,16,22,15,19,14,19,34,11,37,20,12,21,27,28,23,9,27,36,27,21,33,25,33,27,23]},{"n":"Ezra","c":"EZR","v":[11,70,13,24,17,22,28,36,15,44]},{"n":"Nehemiah","c":"NEH","v":[11,20,32,23,19,19,73,18,38,39,36,47,31]},{"n":"Esther","c":"EST","v":[22,23,15,17,14,14,10,17,32,3]},{"n":"Job","c":"JOB","v":[22,13,26,21,27,30,21,22,35,22,20,25,28,22,35,22,16,21,29,29,34,30,17,25,6,14,23,28,25,31,40,22,33,37,16,33,24,41,30,24,34,17]},{"n":"Psalms","c":"PSA","v":[6,12,8,8,12,10,17,9,20,18,7,8,6,7,5,11,15,50,14,9,13,31,6,10,22,12,14,9,11,12,24,11,22,22,28,12,40,22,13,17,13,11,5,26,17,11,9,14,20,23,19,9,6,7,23,13,11,11,17,12,8,12,11,10,13,20,7,35,36,5,24,20,28,23,10,12,20,72,13,19,16,8,18,12,13,17,7,18,52,17,16,15,5,23,11,13,12,9,9,5,8,28,22,35,45,48,43,13,31,7,10,10,9,8,18,19,2,29,176,7,8,9,4,8,5,6,5,6,8,8,3,18,3,3,21,26,9,8,24,13,10,7,12,15,21,10,20,14,9,6]},{"n":"Proverbs","c":"PRO","v":[33,22,35,27,23,35,27,36,18,32,31,28,25,35,33,33,28,24,29,30,31,29,35,34,28,28,27,28,27,33,31]},{"n":"Ecclesiastes","c":"ECC","v":[18,26,22,16,20,12,29,17,18,20,10,14]},{"n":"Song of Songs","c":"SNG","v":[17,17,11,16,16,13,13,14]},{"n":"Isaiah","c":"ISA","v":[31,22,26,6,30,13,25,22,21,34,16,6,22,32,9,14,14,7,25,6,17,25,18,23,12,21,13,29,24,33,9,20,24,17,10,22,38,22,8,31,29,25,28,28,25,13,15,22,26,11,23,15,12,17,13,12,21,14,21,22,11,12,19,12,25,24]},{"n":"Jeremiah","c":"JER","v":[19,37,25,31,31,30,34,22,26,25,23,17,27,22,21,21,27,23,15,18,14,30,40,10,38,24,22,17,32,24,40,44,26,22,19,32,21,28,18,16,18,22,13,30,5,28,7,47,39,46,64,34]},{"n":"Lamentations","c":"LAM","v":[22,22,66,22,22]},{"n":"Ezekiel","c":"EZK","v":[28,10,27,17,17,14,27,18,11,22,25,28,23,23,8,63,24,32,14,49,32,31,49,27,17,21,36,26,21,26,18,32,33,31,15,38,28,23,29,49,26,20,27,31,25,24,23,35]},{"n":"Daniel","c":"DAN","v":[21,49,30,37,31,28,28,27,27,21,45,13]},{"n":"Hosea","c":"HOS","v":[11,23,5,19,15,11,16,14,17,15,12,14,16,9]},{"n":"Joel","c":"JOL","v":[20,32,21]},{"n":"Amos","c":"AMO","v":[15,16,15,13,27,14,17,14,15]},{"n":"Obadiah","c":"OBA","v":[21]},{"n":"Jonah","c":"JON","v":[17,10,10,11]},{"n":"Micah","c":"MIC","v":[16,13,12,13,15,16,20]},{"n":"Nahum","c":"NAM","v":[15,13,19]},{"n":"Habakkuk","c":"HAB","v":[17,20,19]},{"n":"Zephaniah","c":"ZEP","v":[18,15,20]},{"n":"Haggai","c":"HAG","v":[15,23]},{"n":"Zechariah","c":"ZEC","v":[21,13,10,14,11,15,14,23,17,12,17,14,9,21]},{"n":"Malachi","c":"MAL","v":[14,17,18,6]},{"n":"Matthew","c":"MAT","v":[25,23,17,25,48,34,29,34,38,42,30,50,58,36,39,28,27,35,30,34,46,46,39,51,46,75,66,20]},{"n":"Mark","c":"MRK","v":[45,28,35,41,43,56,37,38,50,52,33,44,37,72,47,20]},{"n":"Luke","c":"LUK","v":[80,52,38,44,39,49,50,56,62,42,54,59,35,35,32,31,37,43,48,47,38,71,56,53]},{"n":"John","c":"JHN","v":[51,25,36,54,47,71,53,59,41,42,57,50,38,31,27,33,26,40,42,31,25]},{"n":"Acts","c":"ACT","v":[26,47,26,37,42,15,60,40,43,48,30,25,52,28,41,40,34,28,41,38,40,30,35,27,27,32,44,31]},{"n":"Romans","c":"ROM","v":[32,29,31,25,21,23,25,39,33,21,36,21,14,23,33,27]},{"n":"1 Corinthians","c":"1CO","v":[31,16,23,21,13,20,40,13,27,33,34,31,13,40,58,24]},{"n":"2 Corinthians","c":"2CO","v":[24,17,18,18,21,18,16,24,15,18,33,21,14]},{"n":"Galatians","c":"GAL","v":[24,21,29,31,26,18]},{"n":"Ephesians","c":"EPH","v":[23,22,21,32,33,24]},{"n":"Philippians","c":"PHP","v":[30,30,21,23]},{"n":"Colossians","c":"COL","v":[29,23,25,18]},{"n":"1 Thessalonians","c":"1TH","v":[10,20,13,18,28]},{"n":"2 Thessalonians","c":"2TH","v":[12,17,18]},{"n":"1 Timothy","c":"1TI","v":[20,15,16,16,25,21]},{"n":"2 Timothy","c":"2TI","v":[18,26,17,22]},{"n":"Titus","c":"TIT","v":[16,15,15]},{"n":"Philemon","c":"PHM","v":[25]},{"n":"Hebrews","c":"HEB","v":[14,18,19,16,14,20,28,13,28,39,40,29,25]},{"n":"James","c":"JAS","v":[27,26,18,17,20]},{"n":"1 Peter","c":"1PE","v":[25,25,22,19,14]},{"n":"2 Peter","c":"2PE","v":[21,22,18]},{"n":"1 John","c":"1JN","v":[10,29,24,21,21]},{"n":"2 John","c":"2JN","v":[13]},{"n":"3 John","c":"3JN","v":[15]},{"n":"Jude","c":"JUD","v":[25]},{"n":"Revelation","c":"REV","v":[20,29,22,11,14,17,17,13,21,11,19,17,18,20,8,21,18,24,21,15,27,21]}];

// The plan is a POSITION in the text, not a dated schedule: you read at
// your own pace, tick chapters as you go, and the next session is suggested
// from wherever you stopped. Reaching Revelation 22 wraps back to Genesis 1
// and starts another cycle.
function bibleChapters(){
  const out = [];
  BIBLE_BOOKS.forEach((b,bi)=> b.v.forEach((verses,ci)=> out.push({
    i: out.length, bi, book: b.n, code: b.c, ch: ci+1, verses
  })));
  return out;
}
const BIBLE_CHAPTERS = bibleChapters();
const BIBLE_TOTAL_VERSES = BIBLE_CHAPTERS.reduce((s,c)=>s+c.verses,0);

function bibleChapterUrl(c){
  const pad = c.code === 'PSA' ? String(c.ch).padStart(3,'0') : String(c.ch).padStart(2,'0');
  return 'https://ebible.org/eng-t4t/' + c.code + pad + '.htm';
}

// The next chapters from `pos` that together reach the target. Wraps around
// the end of the text, so there is always a suggestion.
function bibleSuggestion(pos, target){
  const want = Math.max(1, parseInt(target)||50);
  const picked = [];
  let total = 0, i = pos;
  while(total < want && picked.length < BIBLE_CHAPTERS.length){
    const c = BIBLE_CHAPTERS[i % BIBLE_CHAPTERS.length];
    picked.push(c); total += c.verses; i++;
  }
  return { chapters: picked, verses: total, nextPos: i % BIBLE_CHAPTERS.length, wraps: i > BIBLE_CHAPTERS.length };
}

function bibleRangeLabel(chapters){
  const parts = [];
  let cur = null;
  for(const c of chapters){
    if(!cur || cur.book !== c.book || c.ch !== cur.b + 1){ cur = { book:c.book, a:c.ch, b:c.ch }; parts.push(cur); }
    else cur.b = c.ch;
  }
  return parts.map(p => p.book + ' ' + (p.a===p.b ? p.a : p.a+'\u2013'+p.b)).join(', ');
}

const BIBLE_PLAN_ID = 'bible-t4t';

function biblePlanState(cfg){
  const pos = Math.max(0, Math.min(BIBLE_CHAPTERS.length-1, parseInt(cfg.pos)||0));
  const sug = bibleSuggestion(pos, cfg.versesPerDay);
  const versesRead = BIBLE_CHAPTERS.slice(0, pos).reduce((s,c)=>s+c.verses,0);
  return {
    active: true,
    versesPerDay: cfg.versesPerDay,
    pos, cycle: cfg.cycle || 1,
    totalChapters: BIBLE_CHAPTERS.length,
    totalVerses: BIBLE_TOTAL_VERSES,
    chaptersRead: pos,
    versesRead,
    lastReadAt: cfg.lastReadAt || null,
    suggestion: {
      label: bibleRangeLabel(sug.chapters),
      verses: sug.verses,
      count: sug.chapters.length,
      from: sug.chapters[0].i,
      to: sug.chapters[sug.chapters.length-1].i,
      wraps: sug.wraps,
      url: bibleChapterUrl(sug.chapters[0])
    },
    chapters: BIBLE_CHAPTERS.map(c => ({
      i:c.i, label:c.book+' '+c.ch, verses:c.verses, url:bibleChapterUrl(c),
      read: c.i < pos,
      inSuggestion: sug.chapters.some(x=>x.i===c.i)
    }))
  };
}

app.get('/api/bible/plan', (req, res) => {
  try{
    const d = readData();
    if(!d.biblePlan) return res.json({ active:false, defaultVerses:50 });
    res.json(biblePlanState(d.biblePlan));
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/bible/plan', (req, res) => {
  try{
    const { versesPerDay = 50, reset = false } = req.body || {};
    const d = readData();
    const prev = d.biblePlan || {};
    d.biblePlan = {
      versesPerDay: Math.max(5, parseInt(versesPerDay)||50),
      // Changing the target must not lose your place.
      pos: reset ? 0 : (parseInt(prev.pos)||0),
      cycle: reset ? 1 : (prev.cycle || 1),
      startedAt: prev.startedAt || new Date().toISOString(),
      lastReadAt: reset ? null : (prev.lastReadAt || null)
    };
    writeData(d);
    res.json(biblePlanState(d.biblePlan));
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// Tick (or untick) a chapter. Reading is sequential, so marking a chapter
// read means everything before it is read too — and unticking rewinds.
app.post('/api/bible/read', (req, res) => {
  try{
    const { index, read = true } = req.body || {};
    const d = readData();
    if(!d.biblePlan) return res.status(400).json({ error:'No plan' });
    const i = Math.max(0, Math.min(BIBLE_CHAPTERS.length-1, parseInt(index)||0));
    let pos = read ? i+1 : i;
    if(pos >= BIBLE_CHAPTERS.length){ pos = 0; d.biblePlan.cycle = (d.biblePlan.cycle||1) + 1; }
    d.biblePlan.pos = pos;
    d.biblePlan.lastReadAt = new Date().toISOString();
    writeData(d);
    res.json(biblePlanState(d.biblePlan));
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// "Done for today" — advances past the whole suggested batch at once.
app.post('/api/bible/session', (req, res) => {
  try{
    const d = readData();
    if(!d.biblePlan) return res.status(400).json({ error:'No plan' });
    const sug = bibleSuggestion(d.biblePlan.pos||0, d.biblePlan.versesPerDay);
    if(sug.wraps) d.biblePlan.cycle = (d.biblePlan.cycle||1) + 1;
    d.biblePlan.pos = sug.nextPos;
    d.biblePlan.lastReadAt = new Date().toISOString();
    writeData(d);
    res.json(biblePlanState(d.biblePlan));
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/bible/plan/remove', (req, res) => {
  try{
    const d = readData();
    delete d.biblePlan;
    d.tasks = (d.tasks||[]).filter(t => t.planId !== BIBLE_PLAN_ID);
    writeData(d);
    res.json({ ok:true });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// ═══════════════════════════════════════════════════
// MCP ENDPOINT — lets Claude read and update this organizer.
// Speaks JSON-RPC over HTTP (MCP streamable transport). The URL carries a
// long random secret because custom connectors can't send auth headers:
// anyone holding the URL has full access, so it is treated like a password
// and can be rotated from Settings.
// ═══════════════════════════════════════════════════
function mcpSecret(data, create){
  const d = data || readData();
  if(!d.settings) d.settings = {};
  if(!d.settings.mcpSecret && create){
    d.settings.mcpSecret = crypto.randomBytes(16).toString('hex');   // strong random (was Math.random)
    writeData(d);
  }
  return d.settings.mcpSecret || null;
}

const MCP_TOOLS = [
  { name:'list_day', description:"What is scheduled on a given day: tasks and sport fixtures.",
    inputSchema:{ type:'object', properties:{ date:{type:'string', description:'YYYY-MM-DD, or omit for today'} } } },
  { name:'add_task', description:'Add a task or reminder to the organizer.',
    inputSchema:{ type:'object', required:['name','date'], properties:{
      name:{type:'string'}, date:{type:'string', description:'YYYY-MM-DD'},
      time:{type:'string', description:'HH:MM, 24h. Defaults to 09:00'},
      notes:{type:'string'}, location:{type:'string', description:'Enables a leave-by warning'},
      remindMinutes:{type:'array', items:{type:'number'}, description:'e.g. [15, 120]'} } } },
  { name:'add_sport_event', description:'Add a one-off sport event (race, match, classic) to the organizer. Shown as a sport card, not a personal task.',
    inputSchema:{ type:'object', required:['name','date'], properties:{
      name:{type:'string'}, date:{type:'string', description:'YYYY-MM-DD'},
      time:{type:'string', description:'HH:MM, 24h, Bucharest time. Defaults to 12:00'},
      sport:{type:'string', description:'One of: f1, motogp, wec, n24h, cycling, tdf, giro, football, snooker, other'},
      competitionName:{type:'string', description:'e.g. "IMSA", "UCI World Tour"'},
      notes:{type:'string'},
      remindMinutes:{type:'array', items:{type:'number'}, description:'e.g. [60]. Defaults to none'} } } },
  { name:'delete_sport_event', description:'Delete a manually added sport event by name.',
    inputSchema:{ type:'object', required:['name'], properties:{ name:{type:'string'}, date:{type:'string', description:'YYYY-MM-DD, to pick one if several match'} } } },
  { name:'follow_artist', description:'Follow a music artist: their concerts in Europe show in the Concerts widget and new dates send a notification.',
    inputSchema:{ type:'object', required:['name'], properties:{ name:{type:'string', description:'Artist or band name'} } } },
  { name:'shares_status', description:'The user\'s REAL shares bought in Revolut and typed into the Organizer\'s "My shares" (tracked only: nothing is bought or sold from here). Per share: shares held, average price paid, price now, today\'s change, value in the share\'s currency and in €, gain/loss after fees, sold shares, and their price alerts. Read-only.',
    inputSchema:{ type:'object', properties:{} } },
  { name:'bot_status', description:'Status of every trading bot that reports to the Organizer (main and practice bots): value now, profit/loss, position, last report, recent trades and recent bot messages.',
    inputSchema:{ type:'object', properties:{} } },
  { name:'bot_pause', description:'Emergency stop for the user\'s trading bots (PAPER MONEY — nothing real is traded). pause:true = no new buys and no signal sells (stop-losses stay active, entries can still sell by their rules); add sellAll:true to sell everything in all bots and open entries at the next check (≈5 min; stocks only when their market is open). pause:false resumes. Only when the user asks.',
    inputSchema:{ type:'object', required:['pause'], properties:{ pause:{type:'boolean'}, sellAll:{type:'boolean'}, reason:{type:'string', description:'Short reason, shown in the Organizer'} } } },
  { name:'entries_list', description:'The user\'s trading-bot entries (their own buy/sell plans, PAPER MONEY ONLY — nothing real is bought): rules, state reported by the bot, value and profit/loss. Optional filter by state (waiting, open, partial, closed, expired, cancelled, error, pending = not reported yet).',
    inputSchema:{ type:'object', properties:{ state:{type:'string'} } } },
  { name:'entry_add', description:'Create a trading-bot entry — a PAPER MONEY plan the bot follows (never real money). symbol: BTC/EUR, ETH/EUR or a Yahoo symbol (AAPL, VWCE.DE). amount in €. buy: "now" or {price_below: number € or "$160", from_date, expires (YYYY-MM-DD)}. sell (at least one rule): {targets:["2x","+25%","€300","$350"], steps:[{at:"3x",sell:"50%"}], stop:"-10%", trailing:"-8%", after_days:90, on_date:"YYYY-MM-DD"}. Returns the stored entry or what is wrong.',
    inputSchema:{ type:'object', required:['symbol','amount','sell'], properties:{ symbol:{type:'string'}, name:{type:'string'}, amount:{type:'number'}, buy:{}, sell:{type:'object'}, note:{type:'string'} } } },
  { name:'entry_cancel', description:'Cancel a trading-bot entry (paper money). If it was already bought, the bot sells it at its next check (for stocks: when the market is open).',
    inputSchema:{ type:'object', required:['id'], properties:{ id:{type:'string'} } } },
  { name:'dev_roadmap', description:'Dev tracker (Investment Bot development plan kept in the Organizer): every phase with its task counts by status, the current phase, and what can be worked on next (tasks whose dependencies are all done). Used by Claude in the Investment Bot project — a different project — to see the plan.',
    inputSchema:{ type:'object', properties:{ project:{type:'string', description:'Defaults to invest-bot'} } } },
  { name:'dev_tasks_list', description:'List Dev tracker tasks (id, title, phase, owner, priority, status, test status, what blocks them). Filter by project, phase (P1…P10), status (todo, in_progress, blocked, done) or owner (bot, organizer, both).',
    inputSchema:{ type:'object', properties:{ project:{type:'string'}, phase:{type:'string'}, status:{type:'string'}, owner:{type:'string'} } } },
  { name:'dev_task_get', description:'One Dev tracker task in full: description, objective, expected behaviour, required changes, dependencies (and which still block it), acceptance criteria, testing requirements, notes and its change log.',
    inputSchema:{ type:'object', required:['id'], properties:{ id:{type:'string', description:'e.g. IB-03'} } } },
  { name:'dev_task_update', description:'Update a Dev tracker task. This is how Claude in the Investment Bot project (another project) reports progress. The Organizer enforces the rules: a task cannot become in_progress or done while a task it depends on is not done, and done needs testStatus passing (set testStatus:"passing" in the same call or before). Always add a note saying what changed and how it was tested. Text fields (description, objective, expected, changes, acceptance, testing) can be filled in too. Returns the task, or the reason it was refused.',
    inputSchema:{ type:'object', required:['id'], properties:{ id:{type:'string'}, status:{type:'string', enum:['todo','in_progress','blocked','done']}, testStatus:{type:'string', enum:['not_tested','failing','passing']},
      note:{type:'string', description:'What changed and how it was tested'}, description:{type:'string'}, objective:{type:'string'}, expected:{type:'string'}, changes:{type:'string'},
      acceptance:{type:'array', items:{type:'string'}}, testing:{type:'array', items:{type:'string'}} } } },
  { name:'dev_task_add', description:'Add a task to the Dev tracker (used by Claude in the Investment Bot project when the plan needs a new task). Gets the next free id (IB-23 …).',
    inputSchema:{ type:'object', required:['title','phase'], properties:{ project:{type:'string', description:'Defaults to invest-bot'}, phase:{type:'string', description:'P1…P10'}, title:{type:'string'},
      owner:{type:'string', enum:['bot','organizer','both']}, priority:{type:'string', enum:['P0','P1','P2']}, dependsOn:{type:'array', items:{type:'string'}},
      description:{type:'string'}, acceptance:{type:'array', items:{type:'string'}}, testing:{type:'array', items:{type:'string'}} } } },
  { name:'concerts_upcoming', description:'Upcoming European concerts of the followed artists, with whether each is in the calendar.',
    inputSchema:{ type:'object', properties:{} } },
  { name:'add_to_shopping_list', description:'Add items to the shopping list (the next planned shopping trip, or the first list). Several at once, comma-separated; quantities allowed (e.g. "2 kg roșii, lapte, ouă x10").',
    inputSchema:{ type:'object', required:['items'], properties:{ items:{type:'string'} } } },
  { name:'shopping_list', description:'All shopping lists with their planned trip (date, time, store) and what is already bought.',
    inputSchema:{ type:'object', properties:{} } },
  { name:'exchange_rate', description:'Convert between currencies at the official BNR (National Bank of Romania) reference rate of the day.',
    inputSchema:{ type:'object', required:['from','to'], properties:{ from:{type:'string', description:'ISO code, e.g. EUR'}, to:{type:'string', description:'ISO code, e.g. RON'}, amount:{type:'number', description:'Defaults to 1'} } } },
  { name:'smart_plug', description:'Turn a Shelly smart plug on or off, optionally for N minutes, or report the plugs\' state and power use. Plug names are the ones set in the Smart plugs widget.',
    inputSchema:{ type:'object', properties:{ name:{type:'string', description:'Plug name, e.g. TV. Leave out for all plugs\' status.'}, action:{type:'string', enum:['on','off','status'], description:'Defaults to status'}, minutes:{type:'number', description:'With on: switch off again after this many minutes. With off: switch on again after.'} } } },
  { name:'complete_task', description:'Mark a task done (or not done) by name.',
    inputSchema:{ type:'object', required:['name'], properties:{ name:{type:'string'}, done:{type:'boolean'} } } },
  { name:'delete_task', description:'Delete a task by name.',
    inputSchema:{ type:'object', required:['name'], properties:{ name:{type:'string'} } } },
  { name:'upcoming', description:'Everything scheduled over the next N days (default 7).',
    inputSchema:{ type:'object', properties:{ days:{type:'number'} } } },
  { name:'bible_status', description:'Current Bible reading position and the next suggested session.',
    inputSchema:{ type:'object', properties:{} } },
  { name:'bible_mark_session', description:'Mark the suggested Bible reading session as read.',
    inputSchema:{ type:'object', properties:{} } }
];

function mcpText(obj){ return { content:[{ type:'text', text: typeof obj==='string'?obj:JSON.stringify(obj,null,2) }] }; }

function mcpFindTask(d, name){
  const n = String(name||'').toLowerCase().trim();
  return (d.tasks||[]).find(t => (t.name||'').toLowerCase() === n)
      || (d.tasks||[]).find(t => (t.name||'').toLowerCase().includes(n));
}

async function mcpCall(name, args){
  const d = readData();
  args = args || {};
  switch(name){
    case 'list_day': {
      const ds = /^\d{4}-\d{2}-\d{2}$/.test(args.date||'') ? args.date : getToday();
      const evs = groupedEventsOnDay(d, ds);
      if(!evs.length) return mcpText('Nothing scheduled on '+ds+'.');
      return mcpText({ date: ds, items: evs.map(e=>({
        type: e._type,
        name: (e._type==='sport' && e._display==='collapsed') ? e.name+' ('+e.count+' fixtures)' : e.name,
        time: fmtTime(e.time), done: !!e.done, location: e.location || undefined })) });
    }
    case 'upcoming': {
      const days = Math.min(60, Math.max(1, parseInt(args.days)||7));
      const out = [];
      for(let i=0;i<days;i++){
        const ds = addDays(getToday(), i);
        const evs = groupedEventsOnDay(d, ds);
        if(evs.length) out.push({ date: ds, items: evs.map(e=>({ name:e.name, time:fmtTime(e.time), type:e._type })) });
      }
      return mcpText(out.length ? out : 'Nothing scheduled in the next '+days+' days.');
    }
    case 'add_task': {
      if(!args.name || !args.date) return mcpText('A name and a date are required.');
      const grp = (d.groups||[])[0] || { id:'g_pers' };
      const reminders = Array.isArray(args.remindMinutes) ? args.remindMinutes.map(String) : ['15'];
      const task = { id: uid(), name: String(args.name), date: args.date, time: fmtTime(args.time||'09:00'),
        freq:'none', group: grp.id, priority:'normal', notes: args.notes||'',
        location: args.location||'', reminders, reminder: reminders[0]||'', done:false };
      d.tasks = d.tasks || []; d.tasks.push(task);
      writeData(d);
      return mcpText('Added "'+task.name+'" on '+task.date+' at '+task.time+'.');
    }
    case 'add_sport_event': {
      if(!args.name || !/^\d{4}-\d{2}-\d{2}$/.test(args.date||'')) return mcpText('A name and a YYYY-MM-DD date are required.');
      const COLORS={f1:'#e879a0',motogp:'#f97316',tdf:'#fbbf24',giro:'#f87171',ucl:'#4f8ef7',seriea:'#34d399',bundesliga:'#fb923c',
        wec:'#60a5fa',n24h:'#2dd4bf',cycling:'#fbbf24',snooker:'#a78bfa',football:'#4f8ef7',other:'#94a3b8'};
      const sport = COLORS[String(args.sport||'').toLowerCase()] ? String(args.sport).toLowerCase() : 'other';
      d.sportEvents = d.sportEvents || [];
      const dup = d.sportEvents.find(e => e.date===args.date && (e.name||'').toLowerCase()===String(args.name).toLowerCase());
      if(dup) return mcpText('"'+dup.name+'" is already on '+dup.date+'.');
      const reminders = Array.isArray(args.remindMinutes) ? args.remindMinutes.map(String) : [];
      const ev = { id: uid(), source:'manual', provider:'manual', freq:'none',
        name: String(args.name), date: args.date, time: fmtTime(args.time||'12:00'), sport,
        competitionName: args.competitionName || '', notes: args.notes || '',
        color: COLORS[sport], reminders, reminder: reminders[0] || '' };
      d.sportEvents.push(ev);
      writeData(d);
      return mcpText('Added sport event "'+ev.name+'" ('+sport+') on '+ev.date+' at '+ev.time+'.');
    }
    case 'delete_sport_event': {
      const n = String(args.name||'').toLowerCase().trim();
      const list = (d.sportEvents||[]).filter(e => e.source==='manual' || !e.provider || e.provider==='manual');
      const hit = list.find(e => (e.name||'').toLowerCase()===n && (!args.date || e.date===args.date))
               || list.find(e => (e.name||'').toLowerCase().includes(n) && (!args.date || e.date===args.date));
      if(!hit) return mcpText('No manually added sport event matching "'+args.name+'".');
      d.sportEvents = d.sportEvents.filter(e => e.id !== hit.id);
      writeData(d);
      return mcpText('Deleted "'+hit.name+'" ('+hit.date+').');
    }
    case 'follow_artist': {
      const key = tmKey(d);
      if(!key) return mcpText('No Ticketmaster key yet — it goes in Settings → Private in the app.');
      const j = await tmGet('/attractions.json?keyword='+encodeURIComponent(String(args.name||''))+'&classificationName=music&size=5&sort=relevance,desc', key);
      const a = ((j._embedded && j._embedded.attractions) || [])[0];
      if(!a) return mcpText('Ticketmaster has no artist matching "'+args.name+'".');
      const c = concertsOf(d);
      if(!c.artists.some(x => x.id === a.id)) c.artists.push({ id:a.id, name:a.name, image: tmBestImage(a.images), since:new Date().toISOString() });
      writeData(d);
      const r = await syncConcerts([a.id], [a.id]);
      const n = concertsOf(readData()).events.filter(e => e.artistId === a.id).length;
      return mcpText('Now following '+a.name+'. '+n+' upcoming European date'+(n===1?'':'s')+' found.'+(r.error?' ('+r.error+')':''));
    }
    case 'concerts_upcoming': {
      const c = concertsOf(d);
      const inCal = new Set((d.tasks||[]).filter(t=>t.concertId).map(t=>t.concertId));
      const list = c.events.filter(e => e.date >= getToday()).map(e => ({ artist:e.artistName, date:e.date, time:e.time, venue:e.venue, city:e.city, country:e.country, inCalendar: inCal.has(e.id), tickets:e.url }));
      return mcpText(list.length ? { following: c.artists.map(a=>a.name), concerts: list } : (c.artists.length ? 'No upcoming European dates for '+c.artists.map(a=>a.name).join(', ')+'.' : 'Not following any artists yet.'));
    }
    case 'add_to_shopping_list': {
      const sh = shopOf(d);
      const l = shopDefaultList(d);
      const added = shopAdd(sh, args.items, l);
      shopSyncTrip(d); writeData(d);
      const t = shopTripOf(d, l);
      return mcpText(added.length ? 'Added to the shopping list'+(t?' for '+t.date+(t.location?' ('+t.location+')':''):'')+': '+added.join(', ')+'.' : 'Nothing to add.');
    }
    case 'shopping_list': {
      const lists = shopSorted(d).map(l => { const t = shopTripOf(d, l); return {
        trip: t ? { date:t.date, time:t.time, store:t.location||'' } : null,
        items: l.items.map(i=>(i.done?'[x] ':'[ ] ')+i.name+(i.qty?' ('+i.qty+')':'')) }; });
      return mcpText(lists.some(x=>x.items.length) ? { lists } : 'The shopping list is empty.');
    }
    case 'dev_roadmap': {
      const had = !!(d.dev && d.dev.tasks); const dv = devView(devOf(d)); if(!had || _devDirty){ _devDirty = false; writeData(d); }
      const pr = args.project || 'invest-bot';
      return mcpText({ project: (dv.projects.find(p=>p.id===pr)||dv.projects[0]).name, currentPhase: dv.current,
        phases: dv.phases.filter(p=>p.project===pr).map(p => ({ id:p.id, name:p.name, tasks:p.total, ...p.counts })),
        readyToStart: dv.tasks.filter(t => dv.next.includes(t.id) && t.project===pr).map(t => ({ id:t.id, title:t.title, owner:t.owner, priority:t.priority })),
        inProgress: dv.tasks.filter(t => t.status==='in_progress' && t.project===pr).map(t => ({ id:t.id, title:t.title, owner:t.owner, testStatus:t.testStatus })) });
    }
    case 'dev_tasks_list': {
      const had = !!(d.dev && d.dev.tasks); const dv = devView(devOf(d)); if(!had || _devDirty){ _devDirty = false; writeData(d); }
      const list = dv.tasks.filter(t => (!args.project || t.project===args.project) && (!args.phase || t.phase===args.phase) && (!args.status || t.status===args.status) && (!args.owner || t.owner===args.owner));
      return mcpText(list.map(t => ({ id:t.id, phase:t.phase, title:t.title, owner:t.owner, priority:t.priority, status:t.status, testStatus:t.testStatus, dependsOn:t.dependsOn, waitingFor:t.blockers })));
    }
    case 'dev_task_get': {
      const had = !!(d.dev && d.dev.tasks); const dv = devView(devOf(d)); if(!had || _devDirty){ _devDirty = false; writeData(d); }
      const t = dv.tasks.find(x => x.id === String(args.id||'').toUpperCase());
      if(!t) return mcpText('No task '+args.id+'.');
      return mcpText({ ...t, notes: t.notes.map(n => ({ ...n, at:new Date(n.at).toISOString() })), updatedAt:new Date(t.updatedAt).toISOString(),
        history: dv.log.filter(l => l.task===t.id).slice(0,20).map(l => ({ at:new Date(l.at).toISOString(), by:l.by, what:l.what })) });
    }
    case 'dev_task_update': {
      const dev = devOf(d);
      const r = devUpdate(dev, String(args.id||'').toUpperCase(), args, 'claude-bot', false);
      if(!r.ok) return mcpText({ refused:true, reason:r.error, waitingFor:r.blockers||[] });
      writeData(d); devNotify(r, 'claude-bot');
      return mcpText({ ok:true, id:r.task.id, status:r.task.status, testStatus:r.task.testStatus, changes:r.changes||[], unchanged:!!r.unchanged });
    }
    case 'dev_task_add': {
      const dev = devOf(d);
      const r = devAdd(dev, args, 'claude-bot');
      if(!r.ok) return mcpText({ refused:true, reason:r.error });
      writeData(d);
      return mcpText({ ok:true, id:r.task.id, task:r.task });
    }
    case 'entries_list': {
      const v = await entriesView(d); const want = String(args.state||'').toLowerCase();
      const list = v.entries.filter(x => !want || (x.rep ? x.rep.state : (x.status==='cancelled'?'cancelled':'pending')) === want);
      return mcpText({ paperMoneyOnly:true, summary: entryOneLine(v), totals:v.totals, entries: list.map(x => ({ id:x.id, symbol:x.symbol, name:x.name, amount:x.amount, buy:x.buy, sell:x.sell, note:x.note, status:x.status, source:x.source||'organizer',
        state: x.rep ? x.rep.state : (x.status==='cancelled'?'cancelled':'pending (bot not reported yet)'), message: x.rep && x.rep.message, priceNow: x.rep && x.rep.priceNow, valueNow: x.rep && x.rep.valueNow, pnl: x.rep && x.rep.pnl, pnlPct: x.rep && x.rep.pnlPct, multipleNow: x.rep && x.rep.multipleNow, firedRule: x.rep && x.rep.firedRule })) });
    }
    case 'entry_add': {
      const r = entryCreate(d, args);
      if(r.error) return mcpText({ refused:true, reason:r.error });
      writeData(d);
      return mcpText({ ok:true, paperMoneyOnly:true, entry:r.spec, note:'The bot picks it up within 5 minutes.' });
    }
    case 'entry_cancel': {
      const r = await entryCancel(d, String(args.id||''));
      if(r.error) return mcpText({ refused:true, reason:r.error });
      writeData(d);
      return mcpText({ ok:true, entry:r.spec, note:'If it was bought, the bot sells it (paper) at its next check.' });
    }
    case 'bot_pause': {
      if(typeof args.pause !== 'boolean') return mcpText({ refused:true, reason:'pause must be true or false.' });
      const c = botControlSet(d, { pause:args.pause, sellAll:args.sellAll === true, reason:args.reason || (args.pause ? 'Paused by Claude' : '') }, 'claude');
      writeData(d);
      return mcpText({ ok:true, paperMoneyOnly:true, control:c, note: c.pause ? (c.sellAll ? 'The bots sell everything at their next check (≈5 min; stocks when their market is open) and stay paused.' : 'The bots stop buying and stop selling on signals at their next check (≈5 min). Stop-losses stay active.') : 'The bots trade by their rules again from their next check.' });
    }
    case 'shares_status': {
      const v = await sharesView(peekData());
      if(!v.holdings.length) return mcpText('No shares in My shares yet. They are added by hand in the Organizer: Trading bot → My shares.');
      return mcpText({ note:'Real money, tracked only. Prices from Yahoo Finance; € at the BNR/ECB rate of '+((v.fx&&v.fx.date)||'today')+'.',
        totals: v.totals,
        shares: v.holdings.map(h => ({ name:h.name, symbol:h.symbol, exchange:h.exchange, currency:h.currency, held:h.calc.held, averagePrice:h.calc.avg,
          price:h.calc.price ?? null, marketOpen:h.calc.open ?? null, priceTime: h.calc.time ? new Date(h.calc.time).toISOString() : null, todayPct:h.calc.dayPct ?? null,
          value:h.calc.value ?? null, valueEur:h.calc.valueEur ?? null, gain:h.calc.gain ?? null, gainEur:h.calc.gainEur ?? null, gainPct:h.calc.gainPct ?? null,
          fees:h.calc.fees, realisedEur:h.calc.realisedEur ?? null, lots:h.lots.map(l => ({ date:l.date, shares:l.shares, price:l.price })),
          sold:h.sold.map(l => ({ date:l.date, shares:l.shares, price:l.price })),
          alerts:h.alerts.map(a => ({ kind:a.kind, dir:a.dir, value:a.value, on:a.on, mode:a.mode, name:a.name||undefined, lastFired: a.lastFiredAt ? new Date(a.lastFiredAt).toISOString() : null })),
          ...(h.error ? { priceError:h.error } : {}) })) });
    }
    case 'bot_status': {
      const b = botPublic(d);
      if(!b.connected) return mcpText('The trading bot is not connected yet (Settings → Private → Trading bot).');
      if(!b.bots.length) return mcpText('The bot is connected but has not reported yet.');
      const ev = await entriesView(d);
      let fundLine = null; try{ const mx = await botxGet('main'); fundLine = botFundLine(mx.itemsFund); }catch(e){}
      return mcpText({ ...(fundLine ? { itemsFund: fundLine } : {}), emergencyStop: { ...b.control, botConfirmed: b.controlAck.ack }, entries: entryOneLine(ev), bots: b.bots.map(x => ({ paused: !!(x.status && x.status.paused), runningOn: x.status && x.status.runningOn || null, runningTwice: x.places.length > 1 ? x.places : undefined, id:x.id, name:x.name, role:x.role, symbol:x.symbol, timeframe:x.timeframe, market:x.market, marketOpen: x.status && x.status.marketOpen !== undefined ? x.status.marketOpen : true, currency: x.status && x.status.currency || null, contract:x.contract, simulations:x.simCount, items:x.itemCount,
        running:x.running, lastReport: x.lastSeen ? new Date(x.lastSeen).toLocaleString('en-GB',{timeZone:'Europe/Bucharest'}) : null,
        ...(x.status||{}), change:x.perf, recentTrades: x.trades.slice(-5) })),
        recentMessages: b.events.slice(0,10).map(e => ({ bot:e.botName||e.bot||'main', kind:e.kind, title:e.title, body:e.body, at:new Date(e.at).toISOString() })) });
    }
    case 'exchange_rate': {
      const fx = await bnrRates();
      const from = String(args.from||'').toUpperCase(), to = String(args.to||'').toUpperCase();
      const amt = +args.amount || 1;
      const v = fxConvert(fx, amt, from, to);
      if(v == null) return mcpText('BNR has no rate for '+(fx.rates[from]?to:from)+'.');
      return mcpText(amt+' '+from+' = '+v.toFixed(4)+' '+to+' (BNR reference rate of '+fx.date+')');
    }
    case 'smart_plug': {
      const plugs = plugList(d);
      if(!plugs.length) return mcpText('No smart plugs set up yet — add them in the Smart plugs widget.');
      const act = String(args.action||'status').toLowerCase();
      const q = String(args.name||'').trim().toLowerCase();
      const pl = q ? (plugs.find(p=>p.name.toLowerCase()===q) || plugs.find(p=>p.name.toLowerCase().includes(q))) : null;
      if(act !== 'status'){
        if(!pl) return mcpText('No plug called "'+(args.name||'')+'". Plugs: '+plugs.map(p=>p.name).join(', '));
        const mins = +args.minutes || 0;
        await plugSet(pl.id, act==='on', mins);
        return mcpText(pl.name+' switched '+act+(mins?' — back '+(act==='on'?'off':'on')+' in '+mins+' min':'')+'.');
      }
      const st = await plugStatus(true);
      const rows = st.plugs.filter(p => !pl || p.id===pl.id).map(p => p.name+': '+(!p.online?'offline':(p.on?'ON':'off'))+(p.watts!=null&&p.online?' · '+p.watts+' W':''));
      return mcpText(rows.join('\n') || 'No plug status.');
    }
    case 'complete_task': {
      const t = mcpFindTask(d, args.name);
      if(!t) return mcpText('No task matching "'+args.name+'".');
      t.done = args.done === false ? false : true;
      writeData(d);
      return mcpText('"'+t.name+'" marked '+(t.done?'done':'not done')+'.');
    }
    case 'delete_task': {
      const t = mcpFindTask(d, args.name);
      if(!t) return mcpText('No task matching "'+args.name+'".');
      d.tasks = d.tasks.filter(x => x.id !== t.id);
      writeData(d);
      return mcpText('Deleted "'+t.name+'".');
    }
    case 'bible_status': {
      if(!d.biblePlan) return mcpText('No Bible reading plan has been started.');
      const st = biblePlanState(d.biblePlan);
      return mcpText({ next: st.suggestion.label, verses: st.suggestion.verses,
        chaptersRead: st.chaptersRead, of: st.totalChapters, timeThrough: st.cycle });
    }
    case 'bible_mark_session': {
      if(!d.biblePlan) return mcpText('No Bible reading plan has been started.');
      const sug = bibleSuggestion(d.biblePlan.pos||0, d.biblePlan.versesPerDay);
      if(sug.wraps) d.biblePlan.cycle = (d.biblePlan.cycle||1)+1;
      d.biblePlan.pos = sug.nextPos; d.biblePlan.lastReadAt = new Date().toISOString();
      writeData(d);
      const st = biblePlanState(d.biblePlan);
      return mcpText('Marked as read. Next: '+st.suggestion.label+' ('+st.suggestion.verses+' verses).');
    }
    default:
      return mcpText('Unknown tool: '+name);
  }
}

async function mcpHandle(msg){
  const id = msg.id;
  const reply = (result) => ({ jsonrpc:'2.0', id, result });
  switch(msg.method){
    case 'initialize':
      return reply({ protocolVersion:'2024-11-05',
        capabilities:{ tools:{} },
        serverInfo:{ name:'personal-organizer', version: BUILD_VERSION } });
    case 'notifications/initialized':
      return null;                       // a notification: no response
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: MCP_TOOLS });
    case 'tools/call': {
      try{
        const out = await mcpCall(msg.params && msg.params.name, msg.params && msg.params.arguments);
        return reply(out);
      }catch(e){
        return reply({ content:[{ type:'text', text:'Error: '+e.message }], isError:true });
      }
    }
    default:
      return { jsonrpc:'2.0', id, error:{ code:-32601, message:'Method not found: '+msg.method } };
  }
}

app.post('/mcp/:secret', async (req, res) => {
  const want = mcpSecret(null, false);
  if(!want || req.params.secret !== want) return res.status(404).json({ error:'Not found' });
  const body = req.body;
  const msgs = Array.isArray(body) ? body : [body];
  const out = [];
  for(const m of msgs){
    const r = await mcpHandle(m || {});
    if(r) out.push(r);
  }
  if(!out.length) return res.status(202).end();     // notifications only
  res.json(Array.isArray(body) ? out : out[0]);
});

app.get('/mcp/:secret', (req, res) => {
  const want = mcpSecret(null, false);
  if(!want || req.params.secret !== want) return res.status(404).json({ error:'Not found' });
  res.status(405).json({ error:'Use POST (JSON-RPC)' });
});

app.get('/api/mcp/info', (req, res) => {
  const d = readData();
  const secret = mcpSecret(d, true);
  res.json({ url: (APP_URL||'') + '/mcp/' + secret, tools: MCP_TOOLS.map(t=>t.name) });
});
app.post('/api/mcp/rotate', (req, res) => {
  const d = readData();
  if(!d.settings) d.settings = {};
  d.settings.mcpSecret = null;
  writeData(d);
  const secret = mcpSecret(readData(), true);
  res.json({ url: (APP_URL||'') + '/mcp/' + secret });
});



// ═══════════════════════════════════════════════════
// CONCERTS — follow artists, get told about European dates
// Data: Ticketmaster Discovery API (free key, 5,000 calls/day), checked twice
// a day. New European dates send a push notification; nothing goes into the
// calendar until you add it from the Concerts widget. An added concert is an
// ordinary task (group "Concerts"), so reminders, leave-by and the map all
// work on it. Ticketmaster doesn't sell in Romania, so shows ticketed only via
// iabilet/Eventim.ro won't appear.
// ═══════════════════════════════════════════════════
const EUROPE_CC = new Set(['AL','AD','AT','BY','BE','BA','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IS','IE','IT','XK',
  'LV','LI','LT','LU','MT','MD','MC','ME','NL','MK','NO','PL','PT','RO','SM','RS','SK','SI','ES','SE','CH','UA','GB','VA']);
const TM_BASE = 'https://app.ticketmaster.com/discovery/v2';
const CONCERT_GROUP = { id:'g_concert', name:'Concerts', color:'#f472b6' };

function concertsOf(d){
  if(!d.concerts) d.concerts = { artists:[], events:[], seen:{}, lastSync:null, lastError:null };
  const c = d.concerts;
  c.artists = c.artists || []; c.events = c.events || []; c.seen = c.seen || {};
  return c;
}
function tmKey(d){ return ((d.settings && d.settings.ticketmasterKey) || '').trim(); }
async function tmGet(pathAndQuery, key){
  const url = TM_BASE + pathAndQuery + (pathAndQuery.includes('?') ? '&' : '?') + 'apikey=' + encodeURIComponent(key);
  const r = await fetch(url, { headers:{ 'Accept':'application/json' } });
  if(r.status === 401) throw new Error('Ticketmaster rejected the key — check it in Settings → Private.');
  if(r.status === 429) throw new Error('Ticketmaster rate limit reached — try again later.');
  if(!r.ok) throw new Error('Ticketmaster HTTP ' + r.status);
  return r.json();
}
function tmBestImage(images){
  if(!Array.isArray(images) || !images.length) return '';
  const pick = images.filter(i => i.ratio === '1_1' || i.ratio === '4_3').sort((a,b)=>a.width-b.width).find(i=>i.width>=100);
  return (pick || images[0]).url || '';
}
// "2027-05-14T18:30:00Z" -> date/time in Bucharest (the server runs in that TZ).
function bucharestDateTime(iso){
  const dt = new Date(iso);
  if(isNaN(dt)) return null;
  const p = n => String(n).padStart(2,'0');
  return { date: dt.getFullYear()+'-'+p(dt.getMonth()+1)+'-'+p(dt.getDate()), time: p(dt.getHours())+':'+p(dt.getMinutes()) };
}
function tmEventToConcert(e, artist){
  const v = (e._embedded && e._embedded.venues && e._embedded.venues[0]) || {};
  const cc = (v.country && v.country.countryCode) || '';
  const st = (e.dates && e.dates.start) || {};
  const local = bucharestDateTime(st.dateTime);
  return {
    id: e.id, artistId: artist.id, artistName: artist.name, name: e.name || artist.name,
    date: local ? local.date : (st.localDate || null),
    time: local ? local.time : (st.localTime ? st.localTime.slice(0,5) : ''),
    localDate: st.localDate || null, localTime: st.localTime ? st.localTime.slice(0,5) : '',
    timeTbc: !!(st.timeTBA || st.noSpecificTime || !st.localTime),
    venue: v.name || '', city: (v.city && v.city.name) || '', country: (v.country && v.country.name) || '', countryCode: cc,
    address: (v.address && v.address.line1) || '',
    lat: v.location ? +v.location.latitude : null, lon: v.location ? +v.location.longitude : null,
    url: e.url || '', status: (e.dates && e.dates.status && e.dates.status.code) || ''
  };
}
async function fetchArtistEuropeDates(artist, key){
  const out = [];
  for(let page = 0; page < 3; page++){
    const j = await tmGet('/events.json?attractionId='+encodeURIComponent(artist.id)+'&size=100&sort=date,asc&page='+page, key);
    const evs = (j._embedded && j._embedded.events) || [];
    for(const e of evs){
      const c = tmEventToConcert(e, artist);
      if(EUROPE_CC.has(c.countryCode) && c.date && c.date >= getToday() && c.status !== 'cancelled') out.push(c);
    }
    const pg = j.page || {};
    if(!pg.totalPages || page+1 >= pg.totalPages) break;
    await new Promise(r=>setTimeout(r, 250));
  }
  return out;
}
function fmtConcertDay(ds){
  const d = new Date(ds+'T12:00:00');
  return d.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', year:'numeric' });
}
// Refreshes followed artists' European dates. `onlyIds` limits the fetch to
// those artists (e.g. one just followed) and keeps everyone else's dates as
// they are; `quietFor` = artist ids whose new dates must not notify (just
// followed: you're looking at the list). One sync at a time.
let _ccSyncing = null;
function syncConcerts(quietFor, onlyIds){
  if(_ccSyncing && !onlyIds) return _ccSyncing;
  const run = (async () => {
    const d0 = readData();
    const key = tmKey(d0);
    if(!key) return { error:'No Ticketmaster key yet — add it in Settings → Private.' };
    const only = onlyIds ? new Set(onlyIds.map(String)) : null;
    const artists = concertsOf(d0).artists.filter(a => !only || only.has(a.id));
    const fresh = []; const done = new Set(); let err = null;
    for(const a of artists){
      try{ fresh.push(...await fetchArtistEuropeDates(a, key)); done.add(a.id); }
      catch(e){ err = e.message; console.log('Concert sync failed for', a.name, e.message); }
      await new Promise(r=>setTimeout(r, 220));   // Ticketmaster allows 5 requests/second
    }
    const d = readData();
    const c = concertsOf(d);
    const followed = new Set(c.artists.map(a=>a.id));
    // Anyone not refreshed this time (not in this run, or their fetch failed)
    // keeps the dates already known.
    const kept = c.events.filter(e => followed.has(e.artistId) && !done.has(e.artistId) && e.date >= getToday());
    const byId = new Map();
    for(const e of [...kept, ...fresh]) if(followed.has(e.artistId)) byId.set(e.id, e);
    const events = [...byId.values()].sort((a,b)=> (a.date+a.time).localeCompare(b.date+b.time));
    const newOnes = events.filter(e => !c.seen[e.id]);
    for(const e of events) c.seen[e.id] = c.seen[e.id] || Date.now();
    c.events = events;
    if(!only){ c.lastSync = new Date().toISOString(); c.lastError = err; }
    else if(!c.lastSync) c.lastSync = new Date().toISOString();
    writeData(d);
    const quiet = new Set(quietFor || []);
    const toTell = newOnes.filter(e => !quiet.has(e.artistId));
    for(const e of toTell.slice(0, 6)){
      try{
        await sendWebPush('🎤 New concert: '+e.artistName,
          [e.venue, e.city + (e.countryCode ? ' ('+e.countryCode+')' : '')].filter(Boolean).join(', ') + ' · ' + fmtConcertDay(e.date),
          { concert: e.id, tag: 'concert-'+e.id }, { ttl: 3*24*3600 });
      }catch(x){ console.log('Concert push failed:', x.message); }
    }
    if(toTell.length > 6){
      try{ await sendWebPush('🎤 '+(toTell.length-6)+' more new concerts', 'Open Concerts to see them all.', { concert: 'list', tag:'concert-more' }, { ttl: 3*24*3600 }); }catch(x){}
    }
    return { ok:true, events: events.length, newOnes: newOnes.length, error: err };
  })();
  if(!onlyIds){ _ccSyncing = run; run.finally(() => { _ccSyncing = null; }); }
  return run;
}
function concertTaskId(eventId){ return 'cc_' + String(eventId).replace(/[^A-Za-z0-9_-]/g,''); }
function addConcertToCalendar(d, e){
  d.groups = d.groups || [];
  if(!d.groups.some(g => g.id === CONCERT_GROUP.id)) d.groups.push({ ...CONCERT_GROUP });
  d.tasks = d.tasks || [];
  const id = concertTaskId(e.id);
  if(d.tasks.some(t => t.id === id || t.concertId === e.id)) return false;
  const where = [e.venue, e.city].filter(Boolean).join(', ');
  d.tasks.push({
    id, concertId: e.id, name: '🎤 ' + e.artistName + ' — ' + (e.city || e.venue || 'concert'),
    date: e.date, time: e.time || '20:00', freq:'none', priority:'normal', group: CONCERT_GROUP.id,
    notes: [e.name !== e.artistName ? e.name : '', where + (e.country ? ', ' + e.country : ''),
            e.localTime && !e.timeTbc ? 'Starts ' + e.localTime + ' local time' + (e.time !== e.localTime ? ' (' + e.time + ' in Bucharest)' : '') : 'Start time to be confirmed',
           ].filter(Boolean).join('\n'),
    location: [e.address, e.city, e.country].filter(Boolean).join(', ') || where,
    ticketUrl: e.url || '', reminders: ['1440'], reminder: '1440', done:false
  });
  return true;
}

app.get('/api/concerts', (req, res) => {
  const d = readData(); const c = concertsOf(d);
  const inCal = new Set((d.tasks||[]).filter(t=>t.concertId).map(t=>t.concertId));
  res.json({ hasKey: !!tmKey(d), artists: c.artists, lastSync: c.lastSync, lastError: c.lastError,
    events: c.events.filter(e => e.date >= getToday()).map(e => ({ ...e, inCalendar: inCal.has(e.id) })) });
});
app.get('/api/concerts/search', async (req, res) => {
  try{
    const d = readData(); const key = tmKey(d);
    if(!key) return res.json({ error:'No Ticketmaster key yet — add it in Settings → Private.' });
    const q = String(req.query.q||'').trim();
    if(!q) return res.json({ results:[] });
    const j = await tmGet('/attractions.json?keyword='+encodeURIComponent(q)+'&classificationName=music&size=12&sort=relevance,desc', key);
    const list = ((j._embedded && j._embedded.attractions) || []).map(a => ({
      id: a.id, name: a.name, image: tmBestImage(a.images),
      genre: (a.classifications && a.classifications[0] && a.classifications[0].genre && a.classifications[0].genre.name) || '',
      upcoming: (a.upcomingEvents && a.upcomingEvents._total) || 0
    }));
    res.json({ results: list });
  }catch(e){ res.json({ error: friendlyError(e) }); }
});
app.post('/api/concerts/follow', async (req, res) => {
  const { id, name, image } = req.body || {};
  if(!id || !name) return res.status(400).json({ error:'Artist id and name are required.' });
  const d = readData(); const c = concertsOf(d);
  if(!c.artists.some(a => a.id === id)) c.artists.push({ id: String(id), name: String(name), image: image || '', since: new Date().toISOString() });
  writeData(d);
  const r = await syncConcerts([String(id)], [String(id)]).catch(e => ({ error: friendlyError(e) }));
  res.json({ ok:true, sync: r });
});
app.delete('/api/concerts/follow/:id', (req, res) => {
  const d = readData(); const c = concertsOf(d);
  c.artists = c.artists.filter(a => a.id !== req.params.id);
  c.events = c.events.filter(e => e.artistId !== req.params.id);
  writeData(d);
  res.json({ ok:true });
});
app.post('/api/concerts/sync', (req, res) => {
  const d = readData();
  if(!tmKey(d)) return res.json({ error:'No Ticketmaster key yet — add it in Settings → Private.' });
  const before = concertsOf(d).lastSync;
  syncConcerts().catch(e => console.log('Concert sync error:', e.message));
  res.json({ started:true, before, artists: concertsOf(d).artists.length });
});
app.post('/api/concerts/add', (req, res) => {
  const d = readData(); const c = concertsOf(d);
  const e = c.events.find(x => x.id === (req.body && req.body.id));
  if(!e) return res.status(404).json({ error:'That concert is no longer listed — refresh and try again.' });
  const added = addConcertToCalendar(d, e);
  writeData(d);
  res.json({ ok:true, added, date: e.date });
});
app.post('/api/concerts/remove', (req, res) => {
  const id = req.body && req.body.id;
  const d = readData();
  const before = (d.tasks||[]).length;
  d.tasks = (d.tasks||[]).filter(t => t.concertId !== id);
  writeData(d);
  res.json({ ok:true, removed: before - d.tasks.length });
});


// ═══════════════════════════════════════════════════
// WORLD CLOCKS & PUBLIC HOLIDAYS (widgets) — no keys needed
// Places and temperatures come from Open-Meteo (free, no key; Windy's own
// API only gives real data on a paid plan, so the widget links to Windy for
// the maps instead). Holidays come from Nager.Date (free, no key), with
// Romania's legal holidays worked out locally as a fallback.
// ═══════════════════════════════════════════════════
app.get('/api/places', async (req, res) => {
  try{
    const q = String(req.query.q||'').trim();
    if(!q) return res.json({ results:[] });
    const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?name='+encodeURIComponent(q)+'&count=6&language=en&format=json');
    const d = await r.json();
    res.json({ results: (d.results||[]).map(g => ({ name:g.name, region:g.admin1||'', country:g.country||'', cc:g.country_code||'',
      lat:g.latitude, lon:g.longitude, tz:g.timezone||'' })) });
  }catch(e){ res.json({ error:'Place search failed: '+e.message }); }
});
const _tempCache = new Map();   // "lat,lon" -> { at, data }
app.get('/api/clocks/temps', async (req, res) => {
  try{
    const pts = String(req.query.pts||'').split(';').map(p=>p.split(',').map(Number)).filter(p=>p.length===2 && p.every(isFinite)).slice(0,12);
    if(!pts.length) return res.json({ temps:[] });
    const key = p => p[0].toFixed(2)+','+p[1].toFixed(2);
    const need = pts.filter(p => { const h=_tempCache.get(key(p)); return !h || Date.now()-h.at > 10*60000; });
    if(need.length){
      const url = 'https://api.open-meteo.com/v1/forecast?latitude='+need.map(p=>p[0]).join(',')+'&longitude='+need.map(p=>p[1]).join(',')+
        '&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto';
      const r = await fetch(url); const d = await r.json();
      const arr = Array.isArray(d) ? d : [d];
      arr.forEach((x,i) => { if(x && x.current) _tempCache.set(key(need[i]), { at:Date.now(), data:{
        t: x.current.temperature_2m, code: x.current.weather_code, day: !!x.current.is_day,
        hi: x.daily && x.daily.temperature_2m_max ? x.daily.temperature_2m_max[0] : null,
        lo: x.daily && x.daily.temperature_2m_min ? x.daily.temperature_2m_min[0] : null } }); });
    }
    res.json({ temps: pts.map(p => (_tempCache.get(key(p))||{}).data || null) });
  }catch(e){ res.json({ error:'Weather lookup failed: '+e.message, temps:[] }); }
});

// Orthodox Easter (Julian computus + 13 days; valid 1900–2099).
function orthodoxEaster(y){
  const a=y%4, b=y%7, c=y%19, d=(19*c+15)%30, e=(2*a+4*b-d+34)%7;
  const m=Math.floor((d+e+114)/31), day=((d+e+114)%31)+1;
  const t = new Date(Date.UTC(y, m-1, day)); t.setUTCDate(t.getUTCDate()+13);
  return t;
}
function romaniaHolidays(y){
  const iso = t => t.toISOString().slice(0,10);
  const plus = (t,n) => { const x=new Date(t); x.setUTCDate(x.getUTCDate()+n); return x; };
  const E = orthodoxEaster(y);
  const L = [
    [y+'-01-01','Anul Nou','New Year’s Day'], [y+'-01-02','Anul Nou','Day after New Year’s Day'],
    [y+'-01-06','Boboteaza','Epiphany'], [y+'-01-07','Sf. Ioan Botezătorul','St John the Baptist'],
    [y+'-01-24','Ziua Unirii Principatelor Române','Union Day'],
    [iso(plus(E,-2)),'Vinerea Mare','Orthodox Good Friday'], [iso(E),'Paștele','Orthodox Easter'], [iso(plus(E,1)),'A doua zi de Paște','Orthodox Easter Monday'],
    [y+'-05-01','Ziua Muncii','Labour Day'], [y+'-06-01','Ziua Copilului','Children’s Day'],
    [iso(plus(E,49)),'Rusaliile','Orthodox Pentecost'], [iso(plus(E,50)),'A doua zi de Rusalii','Orthodox Whit Monday'],
    [y+'-08-15','Adormirea Maicii Domnului','Assumption Day'], [y+'-11-30','Sfântul Andrei','St Andrew’s Day'],
    [y+'-12-01','Ziua Națională a României','National Day'],
    [y+'-12-25','Crăciunul','Christmas Day'], [y+'-12-26','A doua zi de Crăciun','Second day of Christmas']
  ];
  return L.map(([date, localName, name]) => ({ date, localName, name })).sort((a,b)=>a.date.localeCompare(b.date));
}
const _holCache = new Map();    // "RO-2027" -> { at, list }
app.get('/api/holidays', async (req, res) => {
  const y = parseInt(req.query.year) || new Date().getFullYear();
  const cc = /^[A-Za-z]{2}$/.test(req.query.country||'') ? String(req.query.country).toUpperCase() : 'RO';
  const ck = cc+'-'+y;
  const hit = _holCache.get(ck);
  if(hit && Date.now()-hit.at < 7*24*3600*1000) return res.json({ country:cc, year:y, holidays:hit.list, source:hit.source });
  try{
    const r = await fetch('https://date.nager.at/api/v3/PublicHolidays/'+y+'/'+cc, { headers:{ 'Accept':'application/json' } });
    if(!r.ok) throw new Error('HTTP '+r.status);
    const d = await r.json();
    const list = (Array.isArray(d)?d:[]).filter(h => !h.types || h.types.includes('Public'))
      .map(h => ({ date:h.date, localName:h.localName, name:h.name }));
    if(!list.length) throw new Error('empty');
    _holCache.set(ck, { at:Date.now(), list, source:'nager' });
    res.json({ country:cc, year:y, holidays:list, source:'nager' });
  }catch(e){
    if(cc === 'RO'){ const list = romaniaHolidays(y); _holCache.set(ck, { at:Date.now()-6*24*3600*1000, list, source:'local' }); return res.json({ country:cc, year:y, holidays:list, source:'local' }); }
    res.json({ error:'Holidays for '+cc+' could not be loaded right now.', holidays:[] });
  }
});


// ═══════════════════════════════════════════════════
// SHOPPING LIST (widget)
// Server-owned, so a phone and a laptop always see the same list. Items are
// grouped by aisle automatically (Romanian + English keywords), the things
// you buy most become one-tap suggestions, and "Plan a shopping trip" puts
// the list in the calendar as a personal event that stays in sync.
// ═══════════════════════════════════════════════════
const SHOP_AISLES = [
  ['produce','Fruit & veg','🥬',['legum','fruct','mere','măr','mar ','pere','banan','portocal','lămâi','lamai','struguri','căpșun','capsun','roșii','rosii','castrave','ardei','ceapă','ceapa','usturoi','cartof','morcov','varză','varza','salat','spanac','dovlec','vinete','ciuperc','avocado','kiwi','lime','apple','banana','orange','lemon','tomato','cucumber','pepper','onion','garlic','potato','carrot','lettuce','spinach','mushroom','grape','berry','pătrunjel','patrunjel','mărar','marar','broccoli','conopid']],
  ['bakery','Bakery','🥖',['pâine','paine','franzel','baghet','chifl','covrig','cozonac','croissant','lipii','bread','bagel','bun ','toast','tortilla']],
  ['dairy','Dairy & eggs','🥛',['lapte','iaurt','brânz','branz','cașcaval','cascaval','telemea','smântân','smantan','unt','frișc','frisc','chefir','sana','ouă','oua','ou ','milk','yogurt','cheese','butter','cream','eggs','egg','mozzarella','parmezan']],
  ['meat','Meat & fish','🍗',['carne','pui','piept','pulp','porc','vită','vita','miel','curcan','mici','cârnați','carnati','salam','șuncă','sunca','parizer','pește','peste','somon','ton ','creveți','creveti','chicken','beef','pork','turkey','ham','sausage','bacon','fish','salmon','tuna','shrimp']],
  ['frozen','Frozen','🧊',['congelat','înghețat','inghetat','frozen','ice cream','pizza congel']],
  ['pantry','Pantry','🥫',['orez','paste','spaghet','făină','faina','zahăr','zahar','sare','piper','ulei','oțet','otet','conserv','fasole','linte','năut','naut','mălai','malai','cereal','fulgi','ovăz','ovaz','miere','gem','dulceaț','dulceat','ciocolat','biscuiț','biscuit','cafea','ceai','condiment','sos','ketchup','maionez','muștar','mustar','rice','pasta','flour','sugar','salt','oil','vinegar','beans','cereal','oats','honey','jam','chocolate','cookies','coffee','tea','sauce','spice','nuts','nuci','alune','migdale']],
  ['drinks','Drinks','🧃',['apă','apa ','suc','bere','vin ','vin,','cola','pepsi','fanta','sprite','limonad','energizant','water','juice','beer','wine','soda']],
  ['household','Household','🧽',['detergent','balsam rufe','burete','hârtie','hartie','șervețel','servetel','prosop','saci','pungi','folie','bec','baterii','vase','clor','dezinfect','odorizant','sponge','paper towel','toilet paper','trash bag','foil','battery','bulb','dish']],
  ['care','Personal care','🧴',['șampon','sampon','săpun','sapun','gel de duș','gel dus','pastă de dinți','pasta de dinti','periuț','periut','deodorant','cremă','crema','scutec','absorbant','servețele umede','servetele umede','shampoo','soap','toothpaste','toothbrush','razor','lotion','diaper']],
  ['other','Other','🛍️',[]]
];
function shopAisle(name){
  const n = ' ' + String(name||'').toLowerCase() + ' ';
  for(const [id,,,words] of SHOP_AISLES){ if(words.some(w => n.includes(w))) return id; }
  return 'other';
}
// "2 kg roșii", "ouă x10", "pâine 2", "lapte 2l" -> { name, qty }
function shopParse(raw){
  let t = String(raw||'').trim().replace(/\s+/g,' ');
  if(!t) return null;
  let qty = '';
  let m = t.match(/^(x\s?\d+|\d+(?:[.,]\d+)?\s*(?:kg|g|gr|l|ml|buc|pcs|bucăți|bucati|x)?)\s+(.+)$/i);
  if(m){ qty = m[1]; t = m[2]; }
  else if((m = t.match(/^(.+?)\s+(x\s?\d+|\d+(?:[.,]\d+)?\s*(?:kg|g|gr|l|ml|buc|pcs|x)?)$/i))){ t = m[1]; qty = m[2]; }
  qty = qty.replace(/\s+/g,'').replace(/^x(\d)/i,'$1').replace(/x$/i,'');
  const name = t.charAt(0).toUpperCase() + t.slice(1);
  return { name, qty };
}
// Several lists can exist side by side (e.g. "today · Lidl" and "tomorrow ·
// Kaufland"); each may be linked to its own calendar event. The "usual"
// suggestions are shared by all lists.
function shopOf(d){
  if(!d.shopping) d.shopping = { lists:[], history:{} };
  const s = d.shopping; s.history = s.history || {};
  if(!Array.isArray(s.lists)) s.lists = [];
  // One-off migration from the single-list version.
  if(Array.isArray(s.items) || s.trip){
    s.lists.unshift({ id: 'l_' + uid(), items: s.items || [], trip: s.trip || null, at: Date.now() });
    delete s.items; delete s.trip;
  }
  if(!s.lists.length) s.lists.push({ id: 'l_' + uid(), items: [], trip: null, at: Date.now() });
  for(const l of s.lists){ l.items = l.items || []; }
  return s;
}
function shopTripOf(d, l){
  const t = l.trip && (d.tasks||[]).find(x => x.id === l.trip);
  if(l.trip && !t) l.trip = null;              // event deleted from the calendar
  return t || null;
}
function shopList(d, id){
  const s = shopOf(d);
  return s.lists.find(l => l.id === id) || s.lists[0];
}
// Lists with a trip come first, soonest first; unscheduled ones after.
function shopSorted(d){
  const s = shopOf(d);
  return s.lists.slice().sort((a,b) => {
    const ta = shopTripOf(d,a), tb = shopTripOf(d,b);
    if(ta && tb) return (ta.date+ta.time).localeCompare(tb.date+tb.time);
    if(ta) return -1; if(tb) return 1;
    return (a.at||0) - (b.at||0);
  });
}
function shopView(d, listId){
  const s = shopOf(d);
  const cur = shopList(d, listId);
  const usual = Object.values(s.history).filter(h => h.count >= 2 || Object.keys(s.history).length < 12)
    .sort((a,b) => b.count - a.count || (b.last||0) - (a.last||0)).slice(0, 14)
    .filter(h => !cur.items.some(i => i.name.toLowerCase() === h.name.toLowerCase()))
    .map(h => ({ name:h.name }));
  const tripView = l => { const t = shopTripOf(d, l); return t ? { id:t.id, date:t.date, time:t.time, location:t.location||'' } : null; };
  return {
    current: cur.id,
    lists: shopSorted(d).map(l => ({ id:l.id, trip: tripView(l), open: l.items.filter(i=>!i.done).length, total: l.items.length })),
    items: cur.items, usual, trip: tripView(cur)
  };
}
// Keeps each list's calendar event title and notes in step with the list.
function shopSyncTrip(d){
  for(const l of shopOf(d).lists){
    const t = shopTripOf(d, l); if(!t) continue;
    const open = l.items.filter(i => !i.done);
    t.name = '🛒 Shopping' + (t.location ? ' · ' + t.location.split(',')[0] : '') +
      (open.length ? ' · ' + open.length + ' item' + (open.length === 1 ? '' : 's') : ' · all bought');
    const lines = [];
    if(open.length) lines.push(open.map(i => i.name + (i.qty ? ' (' + i.qty + ')' : '')).join(', '));
    const cart = l.items.filter(i => i.done);
    if(cart.length) lines.push('✓ In the cart: ' + cart.map(i => i.name).join(', '));
    t.notes = lines.join('\n') || 'List is empty';
    t.shoppingTrip = true; t.shopListId = l.id;
  }
}
function shopAdd(s, raw, list){
  const added = [];
  for(const part of String(raw||'').split(/[,;\n]+/)){
    const p = shopParse(part); if(!p) continue;
    const key = p.name.toLowerCase();
    const ex = list.items.find(i => i.name.toLowerCase() === key);
    const cat = (s.history[key] && s.history[key].cat) || shopAisle(p.name);
    if(ex){ ex.done = false; if(p.qty) ex.qty = p.qty; }
    else list.items.push({ id: uid(), name: p.name, qty: p.qty, cat, done:false, at: Date.now() });
    const h = s.history[key] || { name: p.name, count: 0, cat };
    h.count++; h.last = Date.now(); h.cat = cat; s.history[key] = h;
    added.push(p.name);
  }
  return added;
}
// The list Claude adds to when no list is named: the next planned trip,
// otherwise the first list.
function shopDefaultList(d){ return shopSorted(d)[0]; }
app.get('/api/shopping', (req, res) => {
  const d = readData();
  const before = JSON.stringify(d.shopping || null);
  const v = shopView(d, req.query.list);
  // Migrating old data or creating the first list must be saved straight
  // away, otherwise the list id would change between requests.
  if(JSON.stringify(d.shopping) !== before) writeData(d);
  res.json(v);
});
app.post('/api/shopping', (req, res) => {
  const d = readData(); const s = shopOf(d);
  const b = req.body || {};
  let l = shopList(d, b.list);
  const it = b.id ? l.items.find(i => i.id === b.id) : null;
  switch(b.op){
    case 'add': shopAdd(s, b.text, l); break;
    case 'toggle': if(it){ it.done = !it.done; it.doneAt = it.done ? Date.now() : null; } break;
    case 'remove': l.items = l.items.filter(i => i.id !== b.id); break;
    case 'edit':
      if(it){
        if(typeof b.name === 'string' && b.name.trim()) it.name = b.name.trim();
        if(typeof b.qty === 'string') it.qty = b.qty.trim();
      }
      break;
    case 'clearDone': l.items = l.items.filter(i => !i.done); break;
    case 'newList': {
      l = { id: 'l_' + uid(), items: [], trip: null, at: Date.now() };
      s.lists.push(l);
      break;
    }
    case 'deleteList': {
      if(l.trip) d.tasks = (d.tasks||[]).filter(x => x.id !== l.trip);
      s.lists = s.lists.filter(x => x.id !== l.id);
      shopOf(d);                                   // keeps at least one (empty) list
      l = shopSorted(d)[0];
      break;
    }
    case 'plan': {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date||'') ? b.date : getToday();
      const time = /^\d{1,2}:\d{2}$/.test(b.time||'') ? b.time : '18:00';
      d.tasks = d.tasks || [];
      let t = shopTripOf(d, l);
      if(!t){
        const grp = (d.groups||[]).find(g => /pers/i.test(g.id) || /personal/i.test(g.name)) || (d.groups||[])[0] || { id:'g_pers' };
        t = { id: 'shop_' + uid(), freq:'none', priority:'normal', group: grp.id, reminders:['60'], reminder:'60', done:false };
        d.tasks.push(t); l.trip = t.id;
      }
      t.date = date; t.time = fmtTime(time);
      // The store is always taken from the form, so it's kept on every save
      // and can be cleared by emptying the field.
      if(typeof b.location === 'string'){ const loc = b.location.trim(); if(loc) t.location = loc; else delete t.location; }
      break;
    }
    case 'unplan': { const t = shopTripOf(d, l); if(t) d.tasks = (d.tasks||[]).filter(x => x.id !== t.id); l.trip = null; break; }
    default: return res.status(400).json({ error:'Unknown action.' });
  }
  shopSyncTrip(d);
  writeData(d);
  res.json(shopView(d, l && l.id));
});


// ═══════════════════════════════════════════════════
// CURRENCY (widget) — official BNR reference rates
// BNR publishes the day's rates around 13:00 on banking days as a free XML
// feed (no key). The 10-day feed gives today's rates plus a short history for
// the trend. All rates are "RON per unit" (some per 100 units: HUF, JPY…).
// ═══════════════════════════════════════════════════
let _fxCache = null;   // { at, data }
function parseBnrXml(xml){
  const days = [];
  // Tolerant of attribute order and extra attributes on <Cube> and <Rate>.
  const cubeRe = /<Cube\b[^>]*\bdate="(\d{4}-\d{2}-\d{2})"[^>]*>([\s\S]*?)<\/Cube>/g;
  let m;
  while((m = cubeRe.exec(xml))){
    const rates = { RON: 1 };
    const rateRe = /<Rate\b([^>]*)>\s*([\d.]+)\s*<\/Rate>/g;
    let r;
    while((r = rateRe.exec(m[2]))){
      const cur = (r[1].match(/currency="([A-Z]{3})"/)||[])[1];
      const mul = (r[1].match(/multiplier="(\d+)"/)||[])[1];
      if(cur) rates[cur] = parseFloat(r[2]) / (mul ? parseInt(mul) : 1);
    }
    if(Object.keys(rates).length > 3) days.push({ date: m[1], rates });
  }
  return days.sort((a,b) => a.date.localeCompare(b.date));
}
// ECB reference rates (per 1 EUR), turned into "RON per unit" like BNR.
// Only used when BNR can't be reached; the widget says so.
function parseEcbXml(xml){
  const days = [];
  const dayRe = /<Cube\s+time="(\d{4}-\d{2}-\d{2})"\s*>([\s\S]*?)<\/Cube>\s*(?=<Cube\s+time=|<\/Cube>)/g;
  let m;
  while((m = dayRe.exec(xml))){
    const perEur = { EUR: 1 };
    const re = /currency="([A-Z]{3})"\s+rate="([\d.]+)"/g; let r;
    while((r = re.exec(m[2]))) perEur[r[1]] = parseFloat(r[2]);
    if(!perEur.RON) continue;
    const rates = {};
    for(const [c, v] of Object.entries(perEur)) rates[c] = perEur.RON / v;
    rates.RON = 1;
    days.push({ date: m[1], rates });
  }
  return days.sort((a,b) => a.date.localeCompare(b.date)).slice(-10);
}
const BNR_URLS = [
  'https://curs.bnr.ro/nbrfxrates10days.xml',
  'https://www.bnr.ro/nbrfxrates10days.xml',
  'https://curs.bnr.ro/nbrfxrates.xml',
  'https://www.bnr.ro/nbrfxrates.xml'
];
const ECB_URLS = [
  'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml',
  'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
];
let _fxLastErrors = [];
async function fxFetch(url){
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
  try{
    const r = await fetch(url, { redirect:'follow', signal: ctl.signal,
      headers:{ 'User-Agent':'Mozilla/5.0 (personal-organizer; +exchange-rates)', 'Accept':'application/xml,text/xml,*/*' } });
    if(!r.ok) throw new Error('HTTP '+r.status);
    return await r.text();
  }catch(e){
    const why = e.name === 'AbortError' ? 'timed out' : (e.cause && (e.cause.code || e.cause.message)) || e.message;
    throw new Error(String(why).replace(/^request to \S+ failed, reason: /,''));
  }finally{ clearTimeout(t); }
}
async function bnrRates(force){
  if(!force && _fxCache && Date.now() - _fxCache.at < 60*60*1000) return _fxCache.data;
  const errors = [];
  let days = [], source = 'BNR';
  for(const url of BNR_URLS){
    try{
      const txt = await fxFetch(url);
      days = parseBnrXml(txt);
      if(days.length) break;
      errors.push(url+': not a rates file ('+txt.slice(0,40).replace(/\s+/g,' ')+'…)');
    }catch(e){ errors.push(url+': '+e.message); }
  }
  if(!days.length){
    for(const url of ECB_URLS){
      try{
        days = parseEcbXml(await fxFetch(url));
        if(days.length){ source = 'ECB'; break; }
        errors.push(url+': not a rates file');
      }catch(e){ errors.push(url+': '+e.message); }
    }
  }
  _fxLastErrors = errors;
  if(errors.length) console.log('Exchange-rate feeds:', errors.join(' | '));
  if(!days.length){
    if(_fxCache) return { ..._fxCache.data, stale:true };   // keep showing the last good rates
    throw new Error('The exchange rates could not be loaded right now.');
  }
  const latest = days[days.length-1];
  const data = { date: latest.date, rates: latest.rates, history: days, source };
  _fxCache = { at: Date.now(), data };
  return data;
}
function fxConvert(data, amount, from, to){
  const a = data.rates[from], b = data.rates[to];
  if(!a || !b) return null;
  return amount * a / b;
}
app.get('/api/fx', async (req, res) => {
  const debug = req.query.debug === '1';
  try{
    const data = await bnrRates(debug);
    res.json(debug ? { ...data, feedErrors: _fxLastErrors } : data);
  }
  catch(e){ res.json({ error: friendlyError(e), feedErrors: _fxLastErrors }); }
});

// ═══════════════════════════════════════════════════
// SCREEN REMOTE
// The phone picks how the laptop uses the TV (laptop only / mirror /
// extend / TV only). The Organizer runs in the cloud and can't reach the
// laptop, so a small helper on the laptop keeps a request open here
// ("long poll") and runs Windows' own DisplaySwitch when a command arrives.
// The helper proves itself with settings.remoteKey (private, never sent to
// browsers). Queue and status live in memory: a command is only useful for
// a minute or so anyway.
// ═══════════════════════════════════════════════════
const REMOTE_MODES = { internal:'Laptop only', clone:'Mirror both screens', extend:'Extend (one wide screen)', external:'TV only' };
const REMOTE_CMD_TTL = 60*1000;          // a tap older than this is dropped, not run late
let _rmQueue = null;                      // { id, cmd, at }
let _rmWaiter = null;                     // the helper's open request
let _rmSeen = 0, _rmHost = '', _rmLast = null;   // last result {cmd, ok, msg, at}
function remoteKeyOf(d){ return (d.settings && d.settings.remoteKey) || ''; }
function remoteKeyOk(req){
  const k = remoteKeyOf(readData());
  const got = req.get('X-Remote-Key') || '';
  if(!k || got.length !== k.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(k));
}
function remoteHand(){
  if(!_rmQueue || _rmQueue.sentAt) return;
  if(Date.now() - _rmQueue.at > REMOTE_CMD_TTL){ _rmQueue = null; return; }
  if(rmLaptopOpen()){
    try{ _rmLaptop.send('mode '+_rmQueue.cmd+' '+_rmQueue.id); _rmQueue.sentAt = Date.now(); return; }catch(e){}
  }
  if(!_rmWaiter) return;
  const w = _rmWaiter; _rmWaiter = null;
  clearTimeout(w.timer);
  try{ w.res.json({ id:_rmQueue.id, cmd:_rmQueue.cmd }); }catch(e){}
  _rmQueue.sentAt = Date.now();
}
function remoteStatus(){
  const online = rmLaptopOpen() || Date.now() - _rmSeen < 75*1000;
  return {
    paired: !!remoteKeyOf(readData()), online, host:_rmHost || null,
    lastSeen: _rmSeen ? new Date(_rmSeen).toISOString() : null,
    pending: _rmQueue ? { cmd:_rmQueue.cmd, sent: !!_rmQueue.sentAt } : null,
    last: _rmLast, modes: REMOTE_MODES,
    touchpad: rmLaptopOpen(),          // the live connection the touchpad needs (new helper)
    phones: ((readData().settings||{}).remotePhones||[]).length
  };
}
app.get('/api/remote/status', (req, res) => res.json(remoteStatus()));
// From the phone. Switching the screen layout is harmless, so it works like
// the rest of the calendar; pairing the laptop is what needs the password.
app.post('/api/remote/cmd', (req, res) => {
  const cmd = String((req.body||{}).cmd||'');
  if(!REMOTE_MODES[cmd]) return res.status(400).json({ error:'Unknown screen mode.' });
  if(!remoteKeyOf(readData())) return res.status(400).json({ error:'Set up the laptop first.' });
  _rmQueue = { id: crypto.randomBytes(6).toString('hex'), cmd, at: Date.now() };
  remoteHand();
  res.json({ ok:true, id:_rmQueue.id, ...remoteStatus() });
});
// From the laptop helper: wait up to 25 s for a command.
app.get('/api/remote/poll', (req, res) => {
  if(!remoteKeyOk(req)) return res.status(401).json({ error:'Wrong or missing remote key — download the helper again.' });
  _rmSeen = Date.now();
  _rmHost = String(req.get('X-Remote-Host')||'').slice(0,60);
  if(_rmWaiter){ clearTimeout(_rmWaiter.timer); try{ _rmWaiter.res.json({}); }catch(e){} }
  _rmWaiter = { res, timer: setTimeout(() => { if(_rmWaiter && _rmWaiter.res === res){ _rmWaiter = null; _rmSeen = Date.now(); res.json({}); } }, 25000) };
  req.on('close', () => { if(_rmWaiter && _rmWaiter.res === res){ clearTimeout(_rmWaiter.timer); _rmWaiter = null; } });
  remoteHand();
});
app.post('/api/remote/done', (req, res) => {
  if(!remoteKeyOk(req)) return res.status(401).json({ error:'Wrong remote key.' });
  const b = req.body || {};
  _rmSeen = Date.now();
  if(_rmQueue && b.id === _rmQueue.id){
    _rmLast = { cmd:_rmQueue.cmd, ok: !!b.ok, msg: String(b.msg||'').slice(0,300), at: new Date().toISOString() };
    _rmQueue = null;
  }
  res.json({ ok:true });
});
// Pairing: make a key and hand out the helper with it built in.
app.post('/api/remote/pair', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  if(!d.settings.remoteKey || (req.body||{}).renew){ d.settings.remoteKey = crypto.randomBytes(24).toString('hex'); writeData(d); }
  res.json({ ok:true });
});
app.post('/api/remote/unpair', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  delete d.settings.remoteKey; delete d.settings.remotePhones; writeData(d);
  try{ if(_rmLaptop) _rmLaptop.close(4401,'unpaired'); }catch(e){}
  for(const p of _rmPhones){ try{ p.close(4401,'unpaired'); }catch(e){} }
  _rmQueue = null; _rmSeen = 0; _rmHost = ''; _rmLast = null;
  if(_rmWaiter){ clearTimeout(_rmWaiter.timer); try{ _rmWaiter.res.status(401).json({ error:'Unpaired' }); }catch(e){} _rmWaiter = null; }
  res.json({ ok:true });
});
app.get('/api/remote/helper', requirePrivate, (req, res) => {
  const key = remoteKeyOf(readData());
  if(!key) return res.status(400).json({ error:'Pair first.' });
  let origin = String(req.query.origin||'');
  if(!/^https?:\/\/[^\s'"`$]+$/.test(origin)) origin = APP_URL || (req.protocol+'://'+req.get('host'));
  origin = origin.replace(/\/$/,'');
  res.set('Content-Type','application/octet-stream');
  res.set('Content-Disposition','attachment; filename="Organizer-Screen-Remote.cmd"');
  res.send(remoteHelperScript(origin, key).replace(/\r?\n/g,'\r\n'));
});
// ── Live link for the touchpad ──
// Mouse moves need a connection that stays open; separate requests would
// make the pointer jump. The laptop helper and the phone each keep a
// WebSocket here and the server passes the phone's input straight through.
// The phone must be trusted once with the private-settings password; it
// then keeps its own token (only a hash is stored).
let _rmLaptop = null;
const _rmPhones = new Set();
function rmLaptopOpen(){ return !!(_rmLaptop && _rmLaptop.readyState === 1); }
function rmSha(t){ return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function rmPhoneOk(tok){
  if(!tok || tok.length < 20) return false;
  const h = rmSha(tok);
  return ((readData().settings||{}).remotePhones||[]).some(p => p.hash === h);
}
function rmTellPhones(msg){ for(const p of _rmPhones){ try{ if(p.readyState===1) p.send(msg); }catch(e){} } }
// What a phone may send: relative moves, clicks, scroll, text, a few keys.
const RM_INPUT_RE = /^(m -?\d{1,4} -?\d{1,4}|s -?\d{1,5} -?\d{1,5}|c [lr]|dbl|d l|u l|k (enter|back|del|esc|tab|space|up|down|left|right|home|end|pgup|pgdn|win|alttab|altf4|f5|f11|volup|voldn|mute|play|next|prev|ctrlc|ctrlv|ctrlz|ctrla|ctrlw|ctrlt|ctrll)|t [\s\S]{1,200})$/;
app.post('/api/remote/phone-pair', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  if(!d.settings.remoteKey) return res.status(400).json({ error:'Set up the laptop first.' });
  const tok = crypto.randomBytes(32).toString('hex');
  const list = (d.settings.remotePhones||[]).slice(-4);       // keep at most 5 trusted phones
  list.push({ id: crypto.randomBytes(4).toString('hex'), hash: rmSha(tok), label: String((req.body||{}).label||'Phone').slice(0,40), at: new Date().toISOString() });
  d.settings.remotePhones = list; writeData(d);
  res.json({ ok:true, token: tok });
});
let _rmWss = null;
// Is the laptop really there? Asked when a phone asks; no answer in 8 s = its link is dead, and the phone is told
// (it used to take up to 50 s). Not while the laptop is changing its screens: it can't answer then.
function rmLaptopCheck(){
  const l = _rmLaptop; if(!rmLaptopOpen() || l.ask || (_rmQueue && _rmQueue.sentAt && Date.now() - _rmQueue.sentAt < 30000)) return;
  l.ask = setTimeout(() => { l.ask = null; if(_rmQueue && _rmQueue.sentAt && Date.now() - _rmQueue.sentAt < 30000) return; try{ l.terminate(); }catch(e){} }, 8000);
  try{ l.ping(); }catch(e){}
}
function attachRemoteSockets(httpServer){
  let WebSocketServer;
  try{ ({ WebSocketServer } = require('ws')); }
  catch(e){ console.log('   Touchpad: the "ws" package is missing — add it to package.json.'); return; }
  _rmWss = new WebSocketServer({ noServer:true, maxPayload: 4096 });
  httpServer.on('upgrade', (req, socket, head) => {
    let url; try{ url = new URL(req.url, 'http://x'); }catch(e){ socket.destroy(); return; }
    const role = url.pathname === '/ws/remote/laptop' ? 'laptop' : url.pathname === '/ws/remote/phone' ? 'phone' : null;
    if(!role){ socket.destroy(); return; }
    if(role === 'laptop'){
      const k = remoteKeyOf(readData()), got = String(req.headers['x-remote-key']||'');
      if(!k || got.length !== k.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(k))){
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
      }
    }
    _rmWss.handleUpgrade(req, socket, head, ws => {
      ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; clearTimeout(ws.ask); ws.ask = null; });
      if(role === 'laptop'){
        if(_rmLaptop){ try{ _rmLaptop.close(4000,'replaced'); }catch(e){} }
        _rmLaptop = ws; _rmSeen = Date.now();
        _rmHost = String(req.headers['x-remote-host']||'').slice(0,60);
        rmTellPhones('laptop on');
        remoteHand();
        ws.on('message', buf => {
          _rmSeen = Date.now();
          const m = String(buf).slice(0,400);
          const p = m.match(/^done (\S+) ([01]) ?([\s\S]*)$/);
          if(p && _rmQueue && p[1] === _rmQueue.id){
            _rmLast = { cmd:_rmQueue.cmd, ok: p[2]==='1', msg: p[3].slice(0,300), at: new Date().toISOString() };
            _rmQueue = null;
          }
        });
        ws.on('close', () => { clearTimeout(ws.ask); if(_rmLaptop === ws){ _rmLaptop = null; _rmSeen = Date.now(); rmTellPhones('laptop off'); } });
      } else {
        // The phone proves itself with its first message: "auth <token>".
        let authed = false;
        const t = setTimeout(() => { if(!authed) try{ ws.close(4401,'no auth'); }catch(e){} }, 8000);
        ws.on('message', buf => {
          const m = String(buf);
          if(!authed){
            const a = m.match(/^auth (\S+)$/);
            if(a && rmPhoneOk(a[1])){ authed = true; clearTimeout(t); _rmPhones.add(ws); ws.send(rmLaptopOpen() ? 'laptop on' : 'laptop off'); }
            else { try{ ws.close(4401,'bad token'); }catch(e){} }
            return;
          }
          if(m === 'ping'){ try{ ws.send('pong'); }catch(e){} rmLaptopCheck(); return; }
          if(!RM_INPUT_RE.test(m)) return;
          // Remember a held left button, so it is let go even if the phone vanishes (Dec 2026).
          if(m === 'd l') ws.held = true; else if(m === 'u l' || m === 'c l') ws.held = false;
          if(rmLaptopOpen()){ try{ _rmLaptop.send(m); }catch(e){} }
        });
        ws.on('close', () => { clearTimeout(t); _rmPhones.delete(ws);
          if(ws.held && rmLaptopOpen()){ try{ _rmLaptop.send('u l'); }catch(e){} } ws.held = false; });
      }
    });
  });
  // Ping both ends so proxies keep idle connections open and dead ones go.
  setInterval(() => {
    for(const ws of _rmWss.clients){
      if(ws.isAlive === false){ try{ ws.terminate(); }catch(e){} continue; }
      ws.isAlive = false; try{ ws.ping(); }catch(e){}
    }
  }, 25000);
  console.log('   Touchpad: live link ready');
}

// One file the user double-clicks. The top is a batch stub that runs the
// PowerShell below the marker; the first run installs itself to start with
// Windows (hidden), later runs just replace it with the new copy.
function remoteHelperScript(origin, key){
  return `@echo off
title Organizer screen remote
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=(Get-Content -LiteralPath '%~f0' -Raw -Encoding UTF8) -split ('#'+'PS1'+'#'); $global:OrgInstall=$t[-1]; Invoke-Expression $t[-1]"
pause
exit /b
#PS1#
$Server = '${origin}'
$Key    = '${key}'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Dir  = Join-Path $env:APPDATA 'OrganizerRemote'
$Ps1  = Join-Path $Dir 'remote.ps1'
$Link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Organizer screen remote.lnk'

if($global:OrgInstall){
  # ---- Install (double-clicked from Downloads) ----
  Write-Host ''
  Write-Host '  Organizer screen remote - setup' -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path $Dir | Out-Null
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*OrganizerRemote*remote.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Set-Content -LiteralPath $Ps1 -Value $global:OrgInstall -Encoding UTF8
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($Link)
  $sc.TargetPath = (Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  $sc.Arguments  = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $Ps1 + '"'
  $sc.WindowStyle = 7
  $sc.Description = 'Lets the Organizer on your phone switch the TV screen mode'
  $sc.Save()
  Start-Process -FilePath $sc.TargetPath -ArgumentList $sc.Arguments -WindowStyle Hidden
  Write-Host '  Installed. It starts by itself with Windows and runs hidden.' -ForegroundColor Green
  Write-Host '  You can close this window and use the Screen remote on your phone.'
  Write-Host ''
  Write-Host '  To remove it: Organizer > Screen remote > Unpair laptop, then delete'
  Write-Host ('  ' + $Link)
  Write-Host ''
  return
}

# ---- Run (hidden, from Startup) ----
$mutex = New-Object System.Threading.Mutex($false, 'Local\\OrganizerScreenRemote')
if(-not $mutex.WaitOne(0)){ return }
$Switch = Join-Path $env:WINDIR 'System32\\DisplaySwitch.exe'

# Mouse and keyboard through Windows' SendInput (the same way a real
# mouse or keyboard reports to Windows).
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OrgInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  static void Send(INPUT[] a){ SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT M(uint flags, int dx, int dy, int data){ INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = (uint)data; i.u.mi.dwFlags = flags; return i; }
  static INPUT K(ushort vk, ushort scan, uint flags){ INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  public static void Move(int dx, int dy){ Send(new INPUT[]{ M(0x0001, dx, dy, 0) }); }
  public static void Click(bool right){ uint d = right ? 0x0008u : 0x0002u, u = right ? 0x0010u : 0x0004u; Send(new INPUT[]{ M(d,0,0,0), M(u,0,0,0) }); }
  public static void Down(){ Send(new INPUT[]{ M(0x0002,0,0,0) }); }
  public static void Up(){ Send(new INPUT[]{ M(0x0004,0,0,0) }); }
  public static void Wheel(int dy, int dx){
    if(dy != 0) Send(new INPUT[]{ M(0x0800,0,0,dy) });
    if(dx != 0) Send(new INPUT[]{ M(0x1000,0,0,dx) });
  }
  public static void Text(string s){
    foreach(char c in s){
      if(c == '\\n'){ Key(0x0D, false); continue; }
      Send(new INPUT[]{ K(0, c, 0x0004), K(0, c, 0x0004 | 0x0002) });
    }
  }
  public static void Key(ushort vk, bool ext){ uint e = ext ? 1u : 0u; Send(new INPUT[]{ K(vk,0,e), K(vk,0,e | 2u) }); }
  public static void Combo(ushort mod, ushort vk, bool ext){ uint e = ext ? 1u : 0u; Send(new INPUT[]{ K(mod,0,0), K(vk,0,e), K(vk,0,e | 2u), K(mod,0,2u) }); }
  [DllImport("user32.dll")] static extern int SetDisplayConfig(uint nPaths, IntPtr paths, uint nModes, IntPtr modes, uint flags);
  // Same call Windows+P makes: 1 internal, 2 clone, 4 extend, 8 external; 0x80 = apply now.
  public static int Topology(uint t){ return SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, t | 0x80u); }
}
'@

# key name -> virtual key, extended flag
$Keys = @{
  'enter'=@(0x0D,0); 'back'=@(0x08,0); 'del'=@(0x2E,1); 'esc'=@(0x1B,0); 'tab'=@(0x09,0); 'space'=@(0x20,0)
  'up'=@(0x26,1); 'down'=@(0x28,1); 'left'=@(0x25,1); 'right'=@(0x27,1); 'home'=@(0x24,1); 'end'=@(0x23,1); 'pgup'=@(0x21,1); 'pgdn'=@(0x22,1)
  'win'=@(0x5B,1); 'f5'=@(0x74,0); 'f11'=@(0x7A,0)
  'volup'=@(0xAF,1); 'voldn'=@(0xAE,1); 'mute'=@(0xAD,1); 'play'=@(0xB3,1); 'next'=@(0xB0,1); 'prev'=@(0xB1,1)
}
$Combos = @{ 'alttab'=@(0x12,0x09); 'altf4'=@(0x12,0x73); 'ctrlc'=@(0x11,0x43); 'ctrlv'=@(0x11,0x56); 'ctrlz'=@(0x11,0x5A); 'ctrla'=@(0x11,0x41); 'ctrlw'=@(0x11,0x57); 'ctrlt'=@(0x11,0x54); 'ctrll'=@(0x11,0x4C) }

function Send-Text($ws, [string]$text){
  $bytes = [Text.Encoding]::UTF8.GetBytes($text)
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), [Net.WebSockets.WebSocketMessageType]::Text, $true, [Threading.CancellationToken]::None).Wait()
}
function Run-Mode($ws, $cmd, $id){
  $ok = 1; $msg = ''
  try{
    $flags = @{ 'internal'=1; 'clone'=2; 'extend'=4; 'external'=8 }
    $nums  = @{ 'internal'='1'; 'clone'='2'; 'extend'='3'; 'external'='4' }
    if(-not $flags.ContainsKey($cmd)){ throw ('Unknown mode ' + $cmd) }
    # Ask Windows directly (works on Windows 10 and 11). If that is refused,
    # fall back to the display-switch program, newer numbered form first.
    $rc = [OrgInput]::Topology([uint32]$flags[$cmd])
    if($rc -ne 0){
      # Never wait on it for long: on some Windows 11 builds it stays open.
      foreach($a in @($nums[$cmd], ('/' + $cmd))){
        $pr = Start-Process -FilePath $Switch -ArgumentList $a -PassThru
        if(-not $pr.WaitForExit(4000)){ try{ $pr.Kill() }catch{} }
        Start-Sleep -Milliseconds 600
      }
    }
    Start-Sleep -Milliseconds 1200
    $n = @(Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue | Where-Object { $_.Active }).Count
    if(($cmd -eq 'clone' -or $cmd -eq 'extend') -and $n -le 1){
      $ok = 0; $msg = 'Only one screen found — is the TV plugged in and switched on?'
    } elseif($n -eq 1){ $msg = '1 screen on' } elseif($n){ $msg = "$n screens on" }
    if($rc -ne 0 -and $ok -eq 1){ $msg = $msg + ' (via DisplaySwitch)' }
  }catch{ $ok = 0; $msg = $_.Exception.Message }
  Send-Text $ws ('done ' + $id + ' ' + $ok + ' ' + $msg)
}
function Handle($ws, [string]$m){
  $sp = $m.IndexOf(' ')
  $op = if($sp -lt 0){ $m } else { $m.Substring(0,$sp) }
  $arg = if($sp -lt 0){ '' } else { $m.Substring($sp+1) }
  switch($op){
    'm'    { $p = $arg.Split(' '); [OrgInput]::Move([int]$p[0], [int]$p[1]) }
    's'    { $p = $arg.Split(' '); [OrgInput]::Wheel([int]$p[0], [int]$p[1]) }
    'c'    { [OrgInput]::Click($arg -eq 'r') }
    'dbl'  { [OrgInput]::Click($false); Start-Sleep -Milliseconds 40; [OrgInput]::Click($false) }
    'd'    { [OrgInput]::Down() }
    'u'    { [OrgInput]::Up() }
    't'    { [OrgInput]::Text($arg) }
    'k'    {
      if($Keys.ContainsKey($arg)){ $k = $Keys[$arg]; [OrgInput]::Key([uint16]$k[0], [bool]$k[1]) }
      elseif($Combos.ContainsKey($arg)){ $k = $Combos[$arg]; [OrgInput]::Combo([uint16]$k[0], [uint16]$k[1], $false) }
    }
    'mode' { $p = $arg.Split(' '); Run-Mode $ws $p[0] $p[1] }
  }
}

$WsUrl = ($Server -replace '^http', 'ws') + '/ws/remote/laptop'
$buf = New-Object byte[] 8192
while($true){
  $ws = $null
  try{
    $ws = New-Object System.Net.WebSockets.ClientWebSocket
    $ws.Options.SetRequestHeader('X-Remote-Key', $Key)
    $ws.Options.SetRequestHeader('X-Remote-Host', $env:COMPUTERNAME)
    $ws.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(20)
    $ws.ConnectAsync([Uri]$WsUrl, [Threading.CancellationToken]::None).Wait()
    $seg = [ArraySegment[byte]]::new($buf)
    while($ws.State -eq [Net.WebSockets.WebSocketState]::Open){
      $sb = New-Object System.Text.StringBuilder
      do{
        $r = $ws.ReceiveAsync($seg, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
        if($r.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close){ break }
        [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
      } while(-not $r.EndOfMessage)
      if($r.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close){ break }
      try{ Handle $ws $sb.ToString() }catch{}
    }
  }catch{}
  try{ if($ws){ $ws.Dispose() } }catch{}
  Start-Sleep -Seconds 5
}
`;
}

// ═══════════════════════════════════════════════════
// SMART PLUGS (Shelly Cloud Control API v2)
// The cloud key and server address are private settings; the plug list
// (Shelly device id + a name) is ordinary settings. Shelly allows one call
// per second, so calls go through a small queue. Status is cached briefly.
// Daily schedules run here on the server (Romanian time), so they work
// with the phone and the laptop switched off.
// ═══════════════════════════════════════════════════
const PLUG_GAP_MS = 1100;
let _plugLast = 0, _plugChain = Promise.resolve(), _plugCache = null, _plugLog = [];
function plugList(d){ return ((d.settings||{}).plugs||[]).filter(p => p && p.id); }
function plugRules(d){ return ((d.settings||{}).plugRules||[]).filter(r => r && r.plug); }
function shellyCfg(d){
  const st = d.settings || {};
  const host = String(st.shellyServer||'').trim().replace(/^https?:\/\//i,'').replace(/[\/?#].*$/,'');
  return { key: String(st.shellyKey||'').trim(), host };
}
function plugErr(msg){
  const m = String(msg||'');
  if(/DEVICE_OFFLINE/i.test(m)) return 'The plug is offline — is it plugged in and on Wi-Fi?';
  if(/NOT_FOUND/i.test(m)) return 'Shelly doesn’t know that Device ID — check it in the Shelly app.';
  if(/UNAUTH|401|auth/i.test(m)) return 'Shelly didn’t accept the cloud key — check it in Settings → Private.';
  if(/429|LIMIT/i.test(m)) return 'Shelly is busy (too many requests) — try again in a moment.';
  return m;
}
function shellyCall(path, body){
  const run = async () => {
    const wait = _plugLast + PLUG_GAP_MS - Date.now();
    if(wait > 0) await sleep(wait);
    _plugLast = Date.now();
    const { key, host } = shellyCfg(readData());
    if(!key || !host) throw new Error('Add the Shelly cloud key and server in Settings → Private first.');
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
    try{
      const r = await fetch('https://'+host+path+'?auth_key='+encodeURIComponent(key), {
        method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      const txt = await r.text(); let j = null; try{ j = txt ? JSON.parse(txt) : null; }catch(e){}
      if(!r.ok){
        const why = (j && (j.error || (j.data && Array.isArray(j.data.messages) && j.data.messages.join(', ')))) || ('HTTP '+r.status);
        throw new Error(plugErr(why));
      }
      return j;
    }catch(e){
      if(e.name === 'AbortError') throw new Error('Shelly’s cloud didn’t answer in time.');
      // Network errors quote the full address, which contains the key:
      // never pass that text on.
      const raw = String((e.cause && e.cause.code) || e.code || e.message || '');
      if(/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNRESET|ETIMEDOUT|CERT|certificate|request to/i.test(raw))
        throw new Error('Couldn’t reach Shelly’s server “'+host+'” — check the server address in Settings → Private.');
      throw new Error(plugErr(String(e.message||'').replace(/auth_key=[^&\s]+/g,'auth_key=…')));
    }finally{ clearTimeout(t); }
  };
  const p = _plugChain.then(run, run); _plugChain = p.catch(()=>{}); return p;
}
async function plugStatus(fresh){
  const d = readData(); const plugs = plugList(d);
  const { key, host } = shellyCfg(d);
  const base = { hasKey: !!(key && host), plugs: [], rules: plugRules(d), log: _plugLog.slice(0,8) };
  if(!plugs.length) return base;
  if(!base.hasKey) return { ...base, plugs: plugs.map(p => ({ ...p, online:false, on:null })) };
  if(!fresh && _plugCache && Date.now() - _plugCache.at < 4000) return { ...base, plugs: _plugCache.plugs, error: _plugCache.error };
  const byId = {}; let error = null;
  try{
    for(let i=0; i<plugs.length; i+=10){
      const arr = await shellyCall('/v2/devices/api/get', { ids: plugs.slice(i,i+10).map(p=>p.id), select:['status'] });
      for(const x of (Array.isArray(arr)?arr:[])) byId[String(x.id).toLowerCase()] = x;
    }
  }catch(e){ error = e.message; }
  const out = plugs.map(p => {
    const x = byId[p.id.toLowerCase()];
    if(!x) return { ...p, online:false, on:null, missing: !error };
    const sw = (x.status && (x.status['switch:0'] || x.status['relays'] && x.status['relays'][0])) || {};
    const on = typeof sw.output === 'boolean' ? sw.output : (typeof sw.ison === 'boolean' ? sw.ison : null);
    const watts = typeof sw.apower === 'number' ? Math.round(sw.apower*10)/10 : (x.status && x.status.meters && x.status.meters[0] ? x.status.meters[0].power : null);
    const timerEnds = (sw.timer_started_at && sw.timer_duration) ? Math.round((sw.timer_started_at + sw.timer_duration)*1000) : null;
    return { ...p, online: !!x.online, on, watts, energyKWh: sw.aenergy && typeof sw.aenergy.total==='number' ? Math.round(sw.aenergy.total/10)/100 : null,
      timerEnds: timerEnds && timerEnds > Date.now() ? timerEnds : null, model: x.code || '' };
  });
  _plugCache = { at: Date.now(), plugs: out, error };
  return { ...base, plugs: out, error };
}
async function plugSet(id, on, minutes){
  const body = { id, channel: 0, on: !!on };
  if(minutes > 0) body.toggle_after = Math.round(Math.min(minutes, 24*60) * 60);
  await shellyCall('/v2/devices/api/set/switch', body);
  _plugCache = null;
}
app.get('/api/plugs', async (req, res) => {
  try{ res.json(await plugStatus(req.query.fresh === '1')); }
  catch(e){ res.json({ error: friendlyError(e), plugs: [] }); }
});
// Switching a plug works like the rest of the calendar (no password);
// adding or removing plugs and the Shelly key need the private password.
app.post('/api/plugs/set', async (req, res) => {
  const b = req.body || {};
  const p = plugList(readData()).find(x => x.id === b.id);
  if(!p) return res.status(400).json({ error:'Unknown plug.' });
  try{ await plugSet(p.id, !!b.on, +b.minutes || 0); res.json({ ok:true }); }
  catch(e){ res.status(502).json({ error: friendlyError(e) }); }
});
app.post('/api/plugs/config', requirePrivate, (req, res) => {
  const list = Array.isArray((req.body||{}).plugs) ? req.body.plugs : null;
  if(!list) return res.status(400).json({ error:'No plugs.' });
  const clean = [];
  for(const p of list.slice(0, 12)){
    const id = String(p.id||'').trim().toLowerCase().replace(/[^0-9a-f]/g,'');
    const name = String(p.name||'').trim().slice(0, 30);
    if(id.length < 6 || id.length > 16 || !name) return res.status(400).json({ error:'Each plug needs a name and its Device ID (letters a–f and numbers, from the Shelly app).' });
    if(clean.some(x => x.id === id)) continue;
    clean.push({ id, name, icon: /^[a-z-]{2,30}$/.test(p.icon||'') ? p.icon : 'plug' });
  }
  const d = readData(); d.settings = d.settings || {};
  d.settings.plugs = clean;
  d.settings.plugRules = plugRules(d).filter(r => clean.some(p => p.id === r.plug));
  writeData(d); _plugCache = null;
  res.json({ ok:true, plugs: clean });
});
app.post('/api/plugs/rules', (req, res) => {
  const list = Array.isArray((req.body||{}).rules) ? req.body.rules : null;
  if(!list) return res.status(400).json({ error:'No schedules.' });
  const d = readData(); const plugs = plugList(d);
  const clean = list.slice(0, 30).map(r => ({
    id: /^[a-z0-9]{4,16}$/.test(r.id||'') ? r.id : uid(),
    plug: String(r.plug||''), on: !!r.on,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time||'') ? r.time : null,
    days: Array.isArray(r.days) ? [...new Set(r.days.map(Number).filter(n => n>=0 && n<=6))].sort() : [0,1,2,3,4,5,6],
    active: r.active !== false
  })).filter(r => r.time && plugs.some(p => p.id === r.plug) && r.days.length);
  d.settings = d.settings || {}; d.settings.plugRules = clean; writeData(d);
  res.json({ ok:true, rules: clean });
});
// Schedules: checked every minute in Romanian time.
let _plugFired = new Set();
function bucharestNow(){
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Bucharest', hour:'2-digit', minute:'2-digit', weekday:'short', hour12:false })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const wd = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday);
  return { hm: (parts.hour==='24'?'00':parts.hour)+':'+parts.minute, wd };
}
let _plugCron = cron.schedule('* * * * *', async () => {
  try{
    const d = readData(); const rules = plugRules(d).filter(r => r.active !== false); if(!rules.length) return;
    const { hm, wd } = bucharestNow();
    const stamp = new Date().toISOString().slice(0,16);
    for(const r of rules){
      if(r.time !== hm || !r.days.includes(wd)) continue;
      const k = r.id + '|' + stamp; if(_plugFired.has(k)) continue; _plugFired.add(k);
      const p = plugList(d).find(x => x.id === r.plug); if(!p) continue;
      let ok = true, msg = '';
      try{ await plugSet(p.id, r.on, 0); }catch(e){ ok = false; msg = e.message; }
      _plugLog.unshift({ at: new Date().toISOString(), plug: p.name, on: r.on, ok, msg, by:'schedule' });
      _plugLog = _plugLog.slice(0, 20);
      try{ await sendWebPush(ok ? '🔌 '+p.name+' switched '+(r.on?'on':'off') : '⚠️ '+p.name+' schedule failed',
        ok ? 'Your '+r.time+' schedule' : msg, { tag:'plug-'+r.id, noBadge:true }, { ttl: 3600 }); }catch(e){}
    }
    if(_plugFired.size > 500) _plugFired = new Set([..._plugFired].slice(-100));
  }catch(e){ console.log('Plug schedule error:', e.message); }
}, { timezone: 'UTC' });

// ═══════════════════════════════════════════════════
// NOTES (widget) — behind a PIN or the device's Face ID / fingerprint
// Stored with the rest of the data (so every device sees the same notes)
// but never in /api/data or backup files: only these endpoints serve them,
// and only with a notes token from the PIN or a passkey (WebAuthn).
//  • PIN: 4–8 digits, scrypt hash; setting it the first time (or changing
//    it) needs the private-settings password. Wrong PINs lock it for a while.
//  • Face ID / Touch ID / Windows Hello: a passkey per device. The browser
//    hands over the public key at registration; each unlock is a signature
//    over a fresh challenge, checked here with Node's crypto.
// ═══════════════════════════════════════════════════
const NOTES_TTL_MS = 15*60*1000;                // renewed while in use
const _notesSessions = new Map();               // token -> expiry
const _notesChallenges = new Map();             // challenge -> { kind, exp }
let _pinFails = 0, _pinLockUntil = 0;
function notesAuthOf(d){ if(!d.notesAuth) d.notesAuth = { creds:[] }; d.notesAuth.creds = d.notesAuth.creds || []; return d.notesAuth; }
function notesOf(d){ if(!d.notes) d.notes = { items:[] }; d.notes.items = d.notes.items || []; return d.notes; }
function notesTokOk(req){
  const t = req.get('X-Notes-Token') || (req.query && req.query.t) || '';
  const exp = t && _notesSessions.get(t);
  if(!exp) return false;
  if(exp < Date.now()){ _notesSessions.delete(t); return false; }
  _notesSessions.set(t, Date.now() + NOTES_TTL_MS);
  return true;
}
function requireNotes(req, res, next){
  if(notesTokOk(req)) return next();
  res.status(401).json({ error:'Notes are locked.', locked:true });
}
function notesNewSession(){ const t = crypto.randomBytes(24).toString('hex'); _notesSessions.set(t, Date.now()+NOTES_TTL_MS); return t; }
const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u = str => Buffer.from(String(str||'').replace(/-/g,'+').replace(/_/g,'/'), 'base64');
function notesChallenge(kind){
  const c = b64u(crypto.randomBytes(32));
  for(const [k,v] of _notesChallenges) if(v.exp < Date.now()) _notesChallenges.delete(k);
  // The sign-in screen asks for these before anyone is signed in: keep at most 200.
  while(_notesChallenges.size >= 200) _notesChallenges.delete(_notesChallenges.keys().next().value);
  _notesChallenges.set(c, { kind, exp: Date.now() + 3*60*1000 });
  return c;
}
function takeChallenge(c, kind){
  const v = _notesChallenges.get(c); _notesChallenges.delete(c);
  return !!(v && v.kind === kind && v.exp >= Date.now());
}
app.get('/api/notes/status', (req, res) => {
  const d = readData(); const a = d.notesAuth || {};
  res.json({ pinSet: !!(a.pin && a.pin.hash), unlocked: notesTokOk(req),
    bio: (a.creds||[]).map(c => ({ id:c.id, label:c.label, at:c.at })),
    count: ((d.notes && d.notes.items) || []).filter(n => !n.deleted).length,
    pinLen: (a.pin && a.pin.len) || 0,
    lockedFor: _pinLockUntil > Date.now() ? Math.ceil((_pinLockUntil-Date.now())/1000) : 0 });
});
// Set (or change) the PIN: needs the private-settings password.
app.post('/api/notes/pin', requirePrivate, (req, res) => {
  const pin = String((req.body||{}).pin||'');
  if(!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error:'The PIN must be 4 to 8 digits.' });
  const d = readData(); const a = notesAuthOf(d);
  const salt = crypto.randomBytes(16).toString('hex');
  a.pin = { salt, hash: crypto.scryptSync(pin, salt, 64).toString('hex'), at: new Date().toISOString(), len: pin.length };
  writeData(d);
  _notesSessions.clear(); _pinFails = 0; _pinLockUntil = 0;
  res.json({ ok:true, token: notesNewSession() });
});
app.post('/api/notes/unlock', (req, res) => {
  const now = Date.now();
  if(now < _pinLockUntil) return res.status(429).json({ error:'Too many wrong PINs — try again in '+Math.ceil((_pinLockUntil-now)/60000)+' min.', lockedFor: Math.ceil((_pinLockUntil-now)/1000) });
  const d = readData(); const a = d.notesAuth || {};
  if(!a.pin || !a.pin.hash) return res.status(400).json({ error:'No PIN set yet.', needsSetup:true });
  const pin = String((req.body||{}).pin||'');
  const got = crypto.scryptSync(pin, a.pin.salt, 64), want = Buffer.from(a.pin.hash, 'hex');
  if(got.length === want.length && crypto.timingSafeEqual(got, want)){
    _pinFails = 0;
    // Remember the PIN's length (PINs set before this was stored) so the
    // keypad can check it as soon as the last digit is typed.
    if(!a.pin.len){ a.pin.len = pin.length; writeData(d); }
    return res.json({ ok:true, token: notesNewSession() });
  }
  _pinFails++;
  // 5 tries, then 1 min, 5 min, 15 min, 1 h…
  if(_pinFails >= 5){ const steps=[60,300,900,3600]; _pinLockUntil = now + 1000*steps[Math.min(steps.length-1, _pinFails-5)]; }
  res.status(401).json({ error: _pinFails>=5 ? 'Wrong PIN — locked for a while.' : 'Wrong PIN.', triesLeft: Math.max(0, 5-_pinFails) });
});
app.post('/api/notes/lock', (req, res) => { const t = req.get('X-Notes-Token'); if(t) _notesSessions.delete(t); res.json({ ok:true }); });
// ── Passkeys (Face ID / fingerprint) ──
function rpFromOrigin(origin){ try{ return new URL(origin).hostname; }catch(e){ return null; } }
// Shared by Notes and sign-in. A new passkey: the browser hands over its public key.
function passkeyCreate(b, kind){
  const cd = JSON.parse(unb64u(b.clientDataJSON).toString('utf8'));
  if(cd.type !== 'webauthn.create') throw new Error('Wrong type.');
  if(!takeChallenge(cd.challenge, kind)) throw new Error('This request expired — try again.');
  const rp = rpFromOrigin(cd.origin); if(!rp) throw new Error('Bad origin.');
  const spki = unb64u(b.publicKey);
  crypto.createPublicKey({ key: spki, format:'der', type:'spki' });     // throws if it isn't a key
  if(![-7,-257,-8].includes(Number(b.alg))) throw new Error('Unsupported key type.');
  return { id:String(b.id), pub: b64u(spki), alg:Number(b.alg), rp, origin: cd.origin, label:'Device', count:0, at:new Date().toISOString() };
}
// An unlock: a signature over a fresh challenge. Throws if anything is off;
// on success updates cred.count / cred.last (the caller saves).
function passkeyVerify(cred, b, kind){
  const cdRaw = unb64u(b.clientDataJSON), ad = unb64u(b.authenticatorData), sig = unb64u(b.signature);
  const cd = JSON.parse(cdRaw.toString('utf8'));
  if(cd.type !== 'webauthn.get') throw new Error('Wrong type.');
  if(!takeChallenge(cd.challenge, kind)) throw new Error('This request expired — try again.');
  if(rpFromOrigin(cd.origin) !== cred.rp) throw new Error('Wrong site.');
  if(ad.length < 37) throw new Error('Bad data.');
  const rpHash = crypto.createHash('sha256').update(cred.rp).digest();
  if(!ad.subarray(0,32).equals(rpHash)) throw new Error('Wrong site.');
  const flags = ad[32];
  if(!(flags & 0x01) || !(flags & 0x04)) throw new Error('Face ID / fingerprint wasn’t confirmed.');
  const signed = Buffer.concat([ad, crypto.createHash('sha256').update(cdRaw).digest()]);
  const key = crypto.createPublicKey({ key: unb64u(cred.pub), format:'der', type:'spki' });
  const ok = cred.alg === -8 ? crypto.verify(null, signed, key, sig) : crypto.verify('sha256', signed, key, sig);
  if(!ok) throw new Error('Signature didn’t match.');
  const count = ad.readUInt32BE(33);
  if(count && cred.count && count <= cred.count) throw new Error('This key looks copied — set it up again.');
  cred.count = count; cred.last = new Date().toISOString();
}
app.post('/api/notes/bio/register-begin', requireNotes, (req, res) => {
  const d = readData(); const a = notesAuthOf(d);
  if(!a.userId){ a.userId = b64u(crypto.randomBytes(16)); writeData(d); }
  res.json({ challenge: notesChallenge('create'), userId: a.userId, exclude: a.creds.map(c => c.id) });
});
app.post('/api/notes/bio/register-finish', requireNotes, (req, res) => {
  try{
    const b = req.body || {};
    const cred = passkeyCreate(b, 'create');
    const d = readData(); const a = notesAuthOf(d);
    a.creds = a.creds.filter(c => c.id !== cred.id).slice(-7);
    cred.label = String(b.label||'Device').slice(0,40);
    a.creds.push(cred);
    writeData(d);
    res.json({ ok:true });
  }catch(e){ res.status(400).json({ error:'Couldn’t set up Face ID / fingerprint: '+e.message }); }
});
app.post('/api/notes/bio/begin', (req, res) => {
  const a = readData().notesAuth || {};
  if(!(a.creds||[]).length) return res.status(400).json({ error:'No Face ID / fingerprint set up yet.' });
  res.json({ challenge: notesChallenge('get'), allow: a.creds.map(c => c.id) });
});
app.post('/api/notes/bio/finish', (req, res) => {
  try{
    const b = req.body || {};
    const d = readData(); const a = notesAuthOf(d);
    const cred = a.creds.find(c => c.id === b.id); if(!cred) throw new Error('This device isn’t registered any more.');
    passkeyVerify(cred, b, 'get');
    writeData(d);
    _pinFails = 0;
    res.json({ ok:true, token: notesNewSession() });
  }catch(e){ res.status(401).json({ error: friendlyError(e) }); }
});
app.post('/api/notes/bio/remove', requireNotes, (req, res) => {
  const d = readData(); const a = notesAuthOf(d);
  a.creds = a.creds.filter(c => c.id !== String((req.body||{}).id||'')); writeData(d);
  res.json({ ok:true, bio: a.creds.map(c => ({ id:c.id, label:c.label, at:c.at })) });
});
// ── The notes themselves ──
const NOTE_COLORS = ['', 'yellow','green','blue','purple','pink','orange'];
function noteClean(n){
  return { id:n.id, title:String(n.title||'').slice(0,200), body:String(n.body||''), fmt: n.fmt==='html' ? 'html' : 'text',
    color: NOTE_COLORS.includes(n.color) ? n.color : '', pinned: !!n.pinned,
    created:n.created, updated:n.updated, ...(n.deleted ? { deleted:n.deleted } : {}) };
}
// Formatted notes are HTML made by the editor. Even though only the owner
// sees them, anything that could run code is removed before storing:
// scripts, frames, event handlers, javascript: links, and picture sources
// (pictures are referenced by id only: <img data-nimg="…">).
const NOTE_MAX = 300000;
function noteSafeHtml(html){
  let h = String(html||'').slice(0, NOTE_MAX);
  h = h.replace(/<(script|style|iframe|object|embed|svg|math|template|link|meta|base|form|textarea|select|button)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  h = h.replace(/<\/?(script|style|iframe|object|embed|svg|math|template|link|meta|base|form|input|textarea|select|button)\b[^>]*>/gi, '');
  h = h.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  h = h.replace(/(href|src|xlink:href|action|formaction)\s*=\s*("|')?\s*(javascript|vbscript|data):[^"'>\s]*("|')?/gi, '');
  h = h.replace(/<img\b[^>]*>/gi, m => { const id = (m.match(/data-nimg\s*=\s*["']?([a-z0-9]{6,40})/i)||[])[1]; return id ? '<img data-nimg="'+id+'">' : ''; });
  return h;
}
// ── Note pictures ── stored apart from the main record (which stays small
// and is rewritten on every save): Redis key organizer:nimg:<id>, or a file.
const NIMG_DIR = path.join(DATA_DIR, 'note-images');
async function nimgPut(id, buf){
  if(USE_REDIS) return redisCmd(['SET', 'organizer:nimg:'+id, buf.toString('base64')]);
  fs.mkdirSync(NIMG_DIR, { recursive:true }); fs.writeFileSync(path.join(NIMG_DIR, id+'.jpg'), buf);
}
async function nimgGet(id){
  if(USE_REDIS){ const v = await redisCmd(['GET', 'organizer:nimg:'+id]); return v ? Buffer.from(v, 'base64') : null; }
  try{ return fs.readFileSync(path.join(NIMG_DIR, id+'.jpg')); }catch(e){ return null; }
}
async function nimgDel(id){
  if(USE_REDIS) return redisCmd(['DEL', 'organizer:nimg:'+id]).catch(()=>{});
  try{ fs.unlinkSync(path.join(NIMG_DIR, id+'.jpg')); }catch(e){}
}
const _nimgCache = new Map();        // a few recent pictures in memory
// Pictures no note refers to any more (deleted from the note, or the note
// deleted forever) are removed — after a day, so Undo still works.
async function noteImgsGc(){
  try{
    const d = readData(); const idx = d.notesImgs || {};
    const used = new Set();
    for(const n of ((d.notes && d.notes.items) || [])) String(n.body||'').replace(/data-nimg="([a-z0-9]+)"/g, (m, id) => used.add(id));
    const cut = Date.now() - 24*3600*1000; let changed = false;
    for(const id of Object.keys(idx)){
      if(!used.has(id) && idx[id].at < cut){ await nimgDel(id); _nimgCache.delete(id); delete idx[id]; changed = true; }
    }
    if(changed){ const cur = readData(); cur.notesImgs = idx; writeData(cur); }
  }catch(e){ console.log('Note picture clean-up failed:', e.message); }
}
app.post('/api/notes/img', requireNotes, async (req, res) => {
  try{
    const m = String((req.body||{}).data||'').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if(!m) return res.status(400).json({ error:'That doesn’t look like a picture.' });
    const buf = Buffer.from(m[2], 'base64');
    if(buf.length > 4*1024*1024) return res.status(413).json({ error:'Picture too large.' });
    const id = 'i'+crypto.randomBytes(9).toString('hex');
    await nimgPut(id, buf);
    const d = readData(); d.notesImgs = d.notesImgs || {}; d.notesImgs[id] = { at: Date.now(), size: buf.length, type: m[1] }; writeData(d);
    res.json({ ok:true, id });
  }catch(e){ res.status(500).json({ error:'Couldn’t store the picture.' }); }
});
app.get('/api/notes/img/:id', requireNotes, async (req, res) => {
  const id = String(req.params.id||'');
  if(!/^i[0-9a-f]{18}$/.test(id)) return res.status(404).end();
  let buf = _nimgCache.get(id);
  if(!buf){ buf = await nimgGet(id).catch(()=>null); if(buf && buf.length < 600000){ _nimgCache.set(id, buf); if(_nimgCache.size > 40) _nimgCache.delete(_nimgCache.keys().next().value); } }
  if(!buf) return res.status(404).end();
  const t = ((readData().notesImgs||{})[id]||{}).type || 'jpeg';
  res.set('Content-Type', 'image/'+t).set('Cache-Control', 'private, max-age=86400').send(buf);
});
app.get('/api/notes', requireNotes, (req, res) => {
  const d = readData(); const N = notesOf(d);
  // Bin empties itself after 30 days.
  const cut = Date.now() - 30*24*3600*1000, before = N.items.length;
  N.items = N.items.filter(n => !n.deleted || n.deleted > cut);
  if(N.items.length !== before){ writeData(d); setTimeout(noteImgsGc, 50); }
  res.json({ notes: N.items.map(noteClean) });
});
app.post('/api/notes/save', requireNotes, (req, res) => {
  const b = (req.body||{}).note || {};
  const d = readData(); const N = notesOf(d); const now = Date.now();
  const fmt = b.fmt === 'html' ? 'html' : 'text';
  const body = fmt === 'html' ? noteSafeHtml(b.body) : String(b.body||'').slice(0, NOTE_MAX);
  const title = String(b.title||'').slice(0,200);
  let n = b.id && N.items.find(x => x.id === b.id);
  let conflict = null;
  if(n && b.base && n.updated > b.base && (n.body !== body || n.title !== title)){
    // Changed on another device since this one loaded it: keep both.
    conflict = { id:'n'+uid(), title:(title||n.title||'Note')+' (copy from this device)', body, fmt, color:b.color, pinned:false, created:now, updated:now };
    N.items.push(conflict);
  } else if(n){
    n.title = title; n.body = body; n.fmt = fmt;
    n.color = NOTE_COLORS.includes(b.color) ? b.color : ''; n.pinned = !!b.pinned; n.updated = now;
  } else {
    n = { id:'n'+uid(), title, body, fmt, color: NOTE_COLORS.includes(b.color) ? b.color : '', pinned: !!b.pinned, created:now, updated:now };
    N.items.push(n);
  }
  writeData(d);
  res.json({ ok:true, note: noteClean(conflict || n), conflict: !!conflict });
});
app.post('/api/notes/delete', requireNotes, (req, res) => {
  const b = req.body || {}; const d = readData(); const N = notesOf(d);
  const n = N.items.find(x => x.id === b.id); if(!n) return res.status(404).json({ error:'Not found.' });
  if(b.forever){ N.items = N.items.filter(x => x.id !== b.id); setTimeout(noteImgsGc, 50); }
  else if(b.restore){ delete n.deleted; n.updated = Date.now(); }
  else n.deleted = Date.now();
  writeData(d); res.json({ ok:true });
});

// ═══════════════════════════════════════════════════
// GIVING / TITHE TRACKER
// Income entries and gifts given, with the share due worked out per month.
// Figures are rounded to whole currency units only for display; the stored
// values stay exact.
// ═══════════════════════════════════════════════════
function titheData(d){
  if(!d.tithe) d.tithe = { percent:10, currency:'RON', entries:[] };
  if(!Array.isArray(d.tithe.entries)) d.tithe.entries = [];
  return d.tithe;
}
function titheMonthKey(ds){ return String(ds||'').slice(0,7); }

function titheSummary(t, month, carryIn){
  const rows = t.entries.filter(e => titheMonthKey(e.date) === month);
  const income = rows.filter(e=>e.type==='income').reduce((s,e)=>s+(+e.amount||0),0);
  const given  = rows.filter(e=>e.type==='given').reduce((s,e)=>s+(+e.amount||0),0);
  const due = income * (t.percent/100);
  // What's left to give takes the earlier balance into account: give extra
  // one month and less is owed the next; fall short and it rolls forward.
  const carry = carryIn || 0;                 // positive = given ahead
  const remaining = round2(due - given - carry);
  return { month, income, given, due,
           outstanding: remaining,            // may be negative = still ahead
           entries: rows.sort((a,b)=> (a.date<b.date?1:-1)) };
}
function round2(n){ return Math.round((+n||0)*100)/100; }

// Everything before this month, so you can see if you are ahead or behind
// overall rather than only within the current month.
function titheCarry(t, month){
  const past = t.entries.filter(e => titheMonthKey(e.date) < month);
  const income = past.filter(e=>e.type==='income').reduce((s,e)=>s+(+e.amount||0),0);
  const given  = past.filter(e=>e.type==='given').reduce((s,e)=>s+(+e.amount||0),0);
  return round2(given - income*(t.percent/100));   // positive = given ahead
}

app.get('/api/tithe', (req, res) => {
  try{
    const d = readData();
    const t = titheData(d);
    const month = /^\d{4}-\d{2}$/.test(req.query.month||'') ? req.query.month : getToday().slice(0,7);
    const months = [...new Set(t.entries.map(e=>titheMonthKey(e.date)))].sort().reverse();
    const carry = round2(titheCarry(t, month));
    res.json({ percent:t.percent, currency:t.currency, month,
               ...titheSummary(t, month, carry), carry, months });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/tithe/entry', (req, res) => {
  try{
    const { type, amount, date, note } = req.body || {};
    if(!['income','given'].includes(type)) return res.status(400).json({ error:'type must be income or given' });
    const amt = Math.round((parseFloat(amount)||0)*100)/100;
    if(!(amt > 0)) return res.status(400).json({ error:'Amount must be more than zero' });
    const d = readData();
    const t = titheData(d);
    t.entries.push({ id: uid(), type, amount: amt,
      date: /^\d{4}-\d{2}-\d{2}$/.test(date||'') ? date : getToday(),
      note: String(note||'').slice(0,120) });
    writeData(d);
    res.json({ ok:true });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/tithe/delete', (req, res) => {
  try{
    const d = readData();
    const t = titheData(d);
    t.entries = t.entries.filter(e => e.id !== (req.body||{}).id);
    writeData(d);
    res.json({ ok:true });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.post('/api/tithe/settings', (req, res) => {
  try{
    const d = readData();
    const t = titheData(d);
    if(req.body.percent != null) t.percent = Math.min(100, Math.max(0, parseFloat(req.body.percent)||10));
    if(req.body.currency) t.currency = String(req.body.currency).slice(0,6);
    writeData(d);
    res.json({ ok:true, percent:t.percent, currency:t.currency });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

app.get('/api/home', async (req, res) => {
  try{
    const q = (req.query.q||'').trim();
    if(!q){
      const d = readData(); const h = homeOf(d);
      return res.json(h ? { ...h, address: d.settings && d.settings.homeAddress || '' } : { error:'No home set' });
    }
    const geo = await geocodeAddress(q);
    if(!geo) return res.json({ error:'Could not find “'+q+'”.' });
    const d = readData();
    d.settings = d.settings || {};
    d.settings.homeAddress = q;
    d.settings.homeLat = geo.lat; d.settings.homeLon = geo.lon; d.settings.homeName = geo.label;
    // Starting point changed, so every cached journey is now wrong.
    d.travelCache = {};
    writeData(d);
    res.json({ ok:true, lat:geo.lat, lon:geo.lon, name:geo.label, precise:geo.precise!==false });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// Settings that change the maths (traffic allowance, routing key) make the
// cached journeys wrong, so the app clears them after saving.
app.post('/api/travel/clear', (req, res) => {
  try{ const d=readData(); d.travelCache={}; writeData(d); res.json({ok:true}); }
  catch(e){ res.status(500).json({error: friendlyError(e)}); }
});

// GET /api/travel?to=Timisoara[&force=1]
app.get('/api/travel', async (req, res) => {
  try{
    const data = readData();
    const out = await travelFor(data, req.query.to, req.query.force === '1', req.query.mode, req.query.from);
    const { line, fromLat, fromLon, ...rest } = out || {};
    res.json(rest);
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// CARTO's map tiles need a (free) key since Aug 2026, otherwise they carry an
// "API key required" watermark. Tiles are loaded by the browser, so this key
// has to reach it — it's a public map key, unlike the private API keys.
function mapTileKey(data){ return ((data.settings && data.settings.cartoKey) || '').trim(); }
// GET /api/travel/map?to=…&mode=…&from=…  -> start, end and route shape
// for the map dialog. Bus/train/other have no router, so those show the two
// ends only.
app.get('/api/travel/map', async (req, res) => {
  try{
    const data = readData();
    const to = req.query.to, from = req.query.from, mode = (req.query.mode && TRAVEL_MODES[req.query.mode]) ? req.query.mode : 'drive';
    if(!to || !String(to).trim()) return res.json({ error:'No destination given.' });
    if(TRAVEL_MODES[mode].manual){
      let start;
      if(String(from||'').trim()){ const g = await geocodeAddress(from); if(g) start = { lat:g.lat, lon:g.lon, name:g.label }; }
      else { const h = homeOf(data); if(h) start = { lat:h.lat, lon:h.lon, name:h.name }; }
      const g = await geocodeAddress(to);
      if(!g) return res.json({ error:'Could not find “'+to+'” on the map.' });
      return res.json({ mode, manual:true, from: start || null, to:{ lat:g.lat, lon:g.lon, name:g.label }, line:null, tileKey: mapTileKey(data) });
    }
    let e = await travelFor(data, to, false, mode, from);
    // Journeys cached before maps existed have no start point or shape.
    if(e && !e.error && (e.fromLat == null || (!e.line && !e.estimated))) e = await travelFor(readData(), to, true, mode, from);
    if(!e || e.error) return res.json({ error: (e && e.error) || 'No route.' });
    res.json({ mode, mins:e.mins, km:e.km, estimated:!!e.estimated, derived:!!e.derived,
      from:{ lat:e.fromLat, lon:e.fromLon, name:e.fromName }, to:{ lat:e.lat, lon:e.lon, name:e.toName }, line:e.line || null,
      tileKey: mapTileKey(data) });
  }catch(err){ res.status(500).json({ error: friendlyError(err) }); }
});

// ─── Measured weather: the nearest ANM station (Dec 2026) ───
// The national weather service (Administrația Națională de Meteorologie)
// publishes what its ~160 stations measured, once an hour, as open data
// (CC BY 4.0, credit "ANM"). Lugoj has its own station. We keep the latest
// list in memory only (never in Upstash) and fetch it at most every 20
// minutes; if it fails, the forecast still shows, just without this line.
const ANM_STATIONS_URL = process.env.ANM_STATIONS_URL || 'https://www.meteoromania.ro/wp-json/meteoapi/v2/starea-vremii';
const ANM_TTL_MS = 20 * 60 * 1000, ANM_MAX_KM = 25;
let _anm = { at: 0, list: null, pending: null };
const ANM_PHEN = [   // longest first: "burnita cu depunere de polei" before "burnita"
  ['burnita cu depunere de polei','freezing drizzle'], ['ploaie cu depunere de polei','freezing rain'],
  ['ceata cu depunere de chiciura','freezing fog'], ['aversa de ninsoare','snow showers'], ['aversa ninsoare','snow showers'],
  ['aversa de ploaie','rain showers'], ['aversa ploaie','rain showers'], ['ninsoare viscolita','blowing snow'],
  ['aer cetos','misty'], ['ceata','fog'], ['burnita','drizzle'], ['lapovita','sleet'], ['ninsoare','snow'],
  ['ploaie','rain'], ['grindina','hail'], ['descarcari electrice','thunder'], ['oraj','thunderstorm'],
  ['vijelie','squall'], ['viscol','blizzard'], ['polei','glaze ice'], ['chiciura','rime'], ['bruma','frost'], ['roua','dew'],
  ['vant tare','strong wind'], ['furtuna','storm']];
const ANM_SKY = { 'cer senin':'clear sky', 'cer partial noros':'partly cloudy', 'cer variabil':'variable cloud',
  'cer mai mult noros':'mostly cloudy', 'cer noros':'cloudy', 'cer acoperit':'overcast', 'cer invizibil':'sky hidden' };
const ANM_TREND = { 'in scadere':'falling', 'in crestere':'rising', 'stationara':'steady', 'variabila':'changing' };
const anmFold = v => String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const anmAvail = v => { const t = anmFold(v); return t && t !== 'indisponibil' ? t : ''; };
function anmPhen(v){
  const t = anmAvail(v); if(!t) return null;
  for(const [ro, en] of ANM_PHEN) if(t.includes(ro)) return en;
  return t;                                   // unknown wording: show it as published
}
function anmDir(d){ return String(d||'').toUpperCase().replace(/V/g,'W'); }   // Romanian V(est) = W
// One station from the feed -> our own shape (or null if it can't be read).
function anmStation(f){
  const p = (f && f.properties) || {}, c = (f && f.geometry && f.geometry.coordinates) || [];
  const x = parseFloat(c[0]), y = parseFloat(c[1]);
  if(!isFinite(x) || !isFinite(y)) return null;
  // Coordinates are Web Mercator metres (EPSG:3857).
  const R = 6378137, lon = x / R * 180 / Math.PI, lat = (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI;
  const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : null; };
  const m = /(\d{1,2})-(\d{1,2})-(\d{4})\D+(\d{1,2}):(\d{2})/.exec(String(p.actualizat || ''));
  const time = m ? `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}T${m[4].padStart(2,'0')}:${m[5]}` : null;
  const w = /([\d.,]+)\s*m\/s(?:.*?:\s*([A-Z]+))?/i.exec(String(p.vant || ''));
  const pr = /([\d.,]+)\s*mb\s*,?\s*(.*)$/i.exec(String(p.presiunetext || ''));
  const sn = anmAvail(p.zapada), snm = /(\d+)\s*cm/.exec(sn);
  const name = String(p.nume || '').trim().toLowerCase().replace(/(^|[\s-])\S/g, ch => ch.toUpperCase());
  const temp = num(p.tempe);
  if(!name || temp == null) return null;
  return { name, lat, lon, time, temp,
    humidity: num(p.umezeala),
    wind: w ? Math.round(num(w[1]) * 3.6) : null, windDir: w && w[2] ? anmDir(w[2]) : null,
    pressure: pr ? Math.round(num(pr[1])) : null, trend: pr ? (ANM_TREND[anmFold(pr[2])] || null) : null,
    phen: anmPhen(p.fenomen_e), sky: ANM_SKY[anmAvail(p.nebulozitate)] || (anmAvail(p.nebulozitate) || null),
    snow: snm ? +snm[1] : (sn.includes('discontinuu') ? 'patchy' : null) };
}
async function anmStations(){
  if(_anm.list && Date.now() - _anm.at < ANM_TTL_MS) return _anm.list;
  if(_anm.pending) return _anm.pending;
  _anm.pending = (async () => {
    try{
      const r = await fetch(ANM_STATIONS_URL, { signal: AbortSignal.timeout(8000), headers: { 'Accept': 'application/json' } });
      if(!r.ok) throw new Error('ANM ' + r.status);
      const j = await r.json();
      const list = (Array.isArray(j && j.features) ? j.features : []).map(anmStation).filter(Boolean);
      if(list.length){ _anm.list = list; _anm.at = Date.now(); }
      else _anm.at = Date.now() - ANM_TTL_MS + 5 * 60 * 1000;           // empty: try again in 5 min
    }catch(e){ console.log('ANM stations:', e.message); _anm.at = Date.now() - ANM_TTL_MS + 5 * 60 * 1000; }
    finally{ _anm.pending = null; }
    return _anm.list;
  })();
  return _anm.pending;
}
function kmBetween(a, b, c, d){ const r = x => x * Math.PI / 180, R = 6371;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
// The nearest station within 25 km whose reading is under 3 hours old, else null.
async function anmNearest(lat, lon){
  const list = await anmStations(); if(!list) return null;
  let best = null, bd = Infinity;
  for(const s of list){ const d = kmBetween(lat, lon, s.lat, s.lon); if(d < bd){ bd = d; best = s; } }
  if(!best || bd > ANM_MAX_KM) return null;
  if(best.time){ const nowLocal = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Bucharest' }));
    if(nowLocal - new Date(best.time) > 3 * 3600 * 1000) return null; }
  const { lat: _a, lon: _b, ...out } = best;
  return { ...out, km: Math.round(bd), source: 'ANM' };
}

// ─── Air quality and pollen (Dec 2026) ───
// Copernicus (CAMS) air quality forecast through Open-Meteo: free, no key. Kept in memory
// per place for 30 minutes (never in Upstash). European AQI bands from the EEA; pollen
// levels are rough grains-per-m³ bands per plant (ragweed and mugwort count at lower levels).
const AIR_URL = process.env.AIR_URL || 'https://air-quality-api.open-meteo.com/v1/air-quality';
const AIR_TTL_MS = 30 * 60 * 1000;
const AIR_POLLEN = [ ['grass','Grass',[5,30,100]], ['birch','Birch',[10,50,200]], ['alder','Alder',[10,50,200]],
  ['ragweed','Ragweed',[5,20,50]], ['mugwort','Mugwort',[5,20,50]], ['olive','Olive',[10,50,200]] ];
const POLLEN_LEVELS = ['low','moderate','high','very high'];
const _airCache = new Map();
function aqiBand(v){ if(v == null || !isFinite(v)) return null;
  return v <= 20 ? 'good' : v <= 40 ? 'fair' : v <= 60 ? 'moderate' : v <= 80 ? 'poor' : v <= 100 ? 'very poor' : 'extremely poor'; }
function pollenLevel(v, t){ if(v == null || !isFinite(v) || v < 1) return null; let i = 0; while(i < 3 && v >= t[i]) i++; return i; }
// Open-Meteo's answer -> { aqi, band, pm25, pm10, todayMax, todayBand, pollen:[…], season }
function airSummary(d){
  const c = d && d.current || {}, H = d && d.hourly || {}, times = H.time || [];
  const r1 = v => v == null || !isFinite(v) ? null : Math.round(v);
  const today = String(c.time || times[0] || '').slice(0, 10);
  // Today's daytime hours (07–21) decide "today": what he is out in.
  const idx = times.map((t, i) => [t, i]).filter(([t]) => t.slice(0, 10) === today && t.slice(11, 13) >= '07' && t.slice(11, 13) <= '21').map(([, i]) => i);
  const maxOf = arr => { let m = null; for(const i of idx){ const v = arr && arr[i]; if(v != null && isFinite(v) && (m == null || v > m)) m = v; } return m; };
  const todayMax = r1(maxOf(H.european_aqi));
  let season = false;
  const pollen = [];
  for(const [k, name, t] of AIR_POLLEN){
    const arr = H[k + '_pollen'];
    if(Array.isArray(arr) && arr.some(v => v != null)) season = season || arr.some(v => v != null && v >= 1);
    const m = maxOf(arr), lv = pollenLevel(m, t);
    if(lv != null) pollen.push({ key: k, name, level: lv, label: POLLEN_LEVELS[lv], max: r1(m) });
  }
  pollen.sort((a, b) => b.level - a.level || b.max - a.max);
  const aqi = r1(c.european_aqi);
  return { time: c.time || null, aqi, band: aqiBand(aqi), pm25: r1(c.pm2_5), pm10: r1(c.pm10),
    todayMax, todayBand: aqiBand(todayMax), pollen, season, source: 'Copernicus CAMS' };
}
async function airFor(lat, lon){
  const key = (+lat).toFixed(2) + ',' + (+lon).toFixed(2), hit = _airCache.get(key);
  if(hit && hit.val && Date.now() - hit.at < AIR_TTL_MS) return hit.val;
  if(hit && hit.pending) return hit.pending;
  const pending = (async () => {
    try{
      const url = AIR_URL + '?latitude=' + (+lat) + '&longitude=' + (+lon) +
        '&current=european_aqi,pm2_5,pm10&hourly=european_aqi,' + AIR_POLLEN.map(p => p[0] + '_pollen').join(',') +
        '&forecast_days=2&timezone=auto';
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if(!r.ok) throw new Error('air ' + r.status);
      const val = airSummary(await r.json());
      if(val.aqi == null && !val.pollen.length) throw new Error('air: empty answer');
      _airCache.set(key, { at: Date.now(), val });
      if(_airCache.size > 20) _airCache.delete(_airCache.keys().next().value);
      return val;
    }catch(e){ console.log('Air quality:', e.message); _airCache.delete(key); return (hit && hit.val) || null; }
  })();
  _airCache.set(key, { ...(hit || {}), pending });
  return pending;
}
// One push a day (08:00 unless he picks another time) when today's air is poor or worse, or a pollen is high. Kind "air"
// (Settings → What notifies you). At most once a day; only a day that sends writes data.
function airAlertText(a, place){
  if(!a) return null;
  const bad = a.todayMax != null && a.todayMax > 60, high = a.pollen.filter(p => p.level >= 2);
  if(!bad && !high.length) return null;
  const where = String(place || 'your area').replace(/,\s*[A-Z]{2}$/, '');
  const pol = high.map(p => p.name.toLowerCase() + ' ' + p.label);
  const title = bad ? 'Air quality ' + a.todayBand + ' today in ' + where
                    : (high.length === 1 ? high[0].name + ' pollen ' + high[0].label : 'High pollen') + ' today in ' + where;
  const lines = [];
  if(bad) lines.push('Air index up to ' + a.todayMax + ' this daytime (' + a.todayBand + ').' + (a.pm25 != null ? ' Fine dust (PM2.5) now ' + a.pm25 + ' µg/m³.' : ''));
  if(high.length) lines.push('Pollen: ' + pol.join(', ') + '.');
  lines.push(bad ? 'Better to keep windows shut and outdoor effort short.' : 'If you have hay fever, take your medicine before going out.');
  return { title, body: lines.join('\n') };
}
async function sendAirAlert(force){
  const d = readData(), today = getToday();
  if(!force){
    const now = new Date(), hm = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    const cfg = notifyCfg(d);
    if(cfg.kinds.air.off || hm !== cfg.airAt || (d.notifyState && d.notifyState.airLast === today)) return 0;
  }
  const st = d.settings || {}, lat = +st.wxLat || 45.689, lon = +st.wxLon || 21.903;
  const t = airAlertText(await airFor(lat, lon), st.wxLocName || 'Lugoj');
  if(!t) return 0;
  if(!force){ const cur = readData(); cur.notifyState = { ...(cur.notifyState||{}), airLast: today }; writeData(cur); }
  return sendWebPush(t.title, t.body, { date: today, tag: 'air', noBadge: true, kind: 'air' }, { kind: 'air', ttl: 6 * 3600 });
}

// GET /api/weather?q=Timisoara            -> geocodes the name first
app.get('/api/weather', async (req, res) => {
  try {
    let { lat, lon, q } = req.query;
    let label = null;

    if (q && (!lat || !lon)) {
      const g = await geocodeLocation(q);
      if (!g) return res.status(404).json({ error: 'Location not found' });
      lat = g.lat; lon = g.lon; label = g.label;
    }
    if (!lat || !lon) { lat = 45.689; lon = 21.903; label = label || 'Lugoj, RO'; }

    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,is_day,precipitation` +
      `&hourly=temperature_2m,weather_code,precipitation_probability,precipitation,wind_speed_10m,uv_index` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,uv_index_max,wind_speed_10m_max,wind_gusts_10m_max` +
      `&forecast_days=7&timezone=auto`;
    // Air quality is asked for at the same time; it waits at most 3 s like the station.
    const airP = Promise.race([airFor(lat, lon), new Promise(r => setTimeout(() => r(null), 3000))]).catch(() => null);
    const r = await fetch(url);
    const d = await r.json();
    if (!d.current || !d.daily) return res.status(502).json({ error: 'Weather provider error' });

    const hm = t => String(t||'').slice(11,16);           // "2026-10-21T07:43" -> "07:43"
    const rnd = v => (v==null || isNaN(v)) ? null : Math.round(v);
    // The weather code alone can say "overcast" while rain is clearly
    // expected (ensemble rain chance, forecast millimetres). Show it as rain.
    const DRYISH = ['sunny','partly_cloudy','cloudy'];
    const wet = (cond, mm, prob, mmMin) => (DRYISH.includes(cond) && ((mm||0) >= mmMin || (prob||0) >= 70)) ? 'rainy' : cond;
    const forecast = d.daily.time.slice(0, 7).map((t, i) => ({
      date: t,
      dow: new Date(t + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short' }),
      high: Math.round(d.daily.temperature_2m_max[i]),
      low: Math.round(d.daily.temperature_2m_min[i]),
      rain: Math.round(d.daily.precipitation_probability_max?.[i] || 0),
      cond: wet(wmoToCond(d.daily.weather_code[i]), d.daily.precipitation_sum?.[i], (d.daily.precipitation_sum?.[i]||0) >= 0.3 ? d.daily.precipitation_probability_max?.[i] : 0, 1),
      mm: d.daily.precipitation_sum ? Math.round((d.daily.precipitation_sum[i]||0)*10)/10 : null,
      sunrise: hm(d.daily.sunrise?.[i]), sunset: hm(d.daily.sunset?.[i]),
      uv: d.daily.uv_index_max ? Math.round((d.daily.uv_index_max[i]||0)*10)/10 : null,
      wind: rnd(d.daily.wind_speed_10m_max?.[i]), gust: rnd(d.daily.wind_gusts_10m_max?.[i])
    }));
    // Hour by hour for the whole week, in the place's own time zone.
    const H = d.hourly || {};
    const hourly = (H.time || []).map((t, i) => ({
      t, temp: rnd(H.temperature_2m?.[i]), cond: wet(wmoToCond(H.weather_code?.[i]), H.precipitation?.[i], H.precipitation_probability?.[i], 0.2),
      mm: H.precipitation ? Math.round((H.precipitation[i]||0)*10)/10 : null,
      rain: Math.round(H.precipitation_probability?.[i] || 0), wind: rnd(H.wind_speed_10m?.[i]),
      uv: H.uv_index ? Math.round((H.uv_index[i]||0)*10)/10 : null
    }));
    const nowKey = String(d.current.time||'').slice(0,13);
    const nowH = hourly.find(h => h.t.slice(0,13) === nowKey);
    const baseCond = wmoToCond(d.current.weather_code);
    const cond = (DRYISH.includes(baseCond) && ((d.current.precipitation||0) > 0 || (nowH && nowH.cond==='rainy'))) ? 'rainy' : baseCond;
    const showers = cond==='rainy' && (baseCond==='sunny' || baseCond==='partly_cloudy');

    res.json({
      lat: Number(lat), lon: Number(lon),
      locName: label,
      tempC: Math.round(d.current.temperature_2m),
      cond, text: showers ? 'Showers' : wmoLabel(cond, d.current.is_day == null ? undefined : !!d.current.is_day),
      high: forecast[0]?.high ?? null,
      low: forecast[0]?.low ?? null,
      now: {
        time: d.current.time, feels: rnd(d.current.apparent_temperature), humidity: rnd(d.current.relative_humidity_2m),
        wind: rnd(d.current.wind_speed_10m), gust: rnd(d.current.wind_gusts_10m), isDay: !!d.current.is_day,
        mm: d.current.precipitation ?? null,
        uv: nowH ? nowH.uv : null
      },
      tz: d.timezone || null,
      // What the nearest official station measured (null if none close or no fresh reading).
      // Waits at most 3 s, so a slow ANM never holds up the forecast.
      air: await airP,
      station: await Promise.race([anmNearest(Number(lat), Number(lon)), new Promise(r => setTimeout(() => r(null), 3000))]).catch(() => null),
      forecast, hourly
    });
  } catch (e) {
    res.status(500).json({ error: friendlyError(e) });
  }
});

// ═══════════════════════════════════════════════════
// DEBUG ENDPOINTS
// ═══════════════════════════════════════════════════
app.get('/api/status', async (req, res) => {
  const data = readData();
  res.json({
    ok: true,
    appUrl: APP_URL,
    port: PORT,
    taskCount: data.tasks?.length || 0,
    sportCount: data.sportEvents?.length || 0
  });
});

// ═══════════════════════════════════════════════════
// CRON SCHEDULING
// ═══════════════════════════════════════════════════
// Fixture sync — refreshes followed teams/competitions into sportEvents.
// Monthly snapshot on the 1st at 03:30. A copy outside the app is the
// folder backup on your PC (see Settings).
let _backupCron = cron.schedule('30 3 1 * *', async () => {
  console.log('Running monthly backup...');
  try {
    const id = await saveSnapshot('monthly');
    console.log('   Snapshot saved:', id);
  } catch(e) { console.log('Monthly backup error:', e.message); }
});

// New European concert dates: checked at 07:40 and 19:40.
let _concertCron = cron.schedule('40 7,19 * * *', async () => {
  try{
    const d = readData();
    if(tmKey(d) && concertsOf(d).artists.length){ const r = await syncConcerts(); console.log('Concert sync:', JSON.stringify(r)); }
  }catch(e){ console.log('Concert sync error:', e.message); }
});

let _fixtureSyncCron = cron.schedule('17 */6 * * *', async () => {
  console.log('Running scheduled fixture sync...');
  try { await syncFixtures(); } catch(e){ console.log('Scheduled sync error:', e.message); }
});

// ═══════════════════════════════════════════════════
// EVENT REMINDERS — server-side, so they arrive by web push whether or not
// the app is open in a browser (the old browser-notification-only version
// silently did nothing when the tab was closed).
// ═══════════════════════════════════════════════════
function eventStartMs(ev){
  if(!ev.date) return NaN;
  const t = fmtTime(ev.time||'00:00');
  // Stored dates/times are already local (Europe/Bucharest). Build the UTC
  // instant that corresponds to that local wall-clock time.
  const [y,mo,dd] = ev.date.split('-').map(Number);
  const [hh,mi] = t.split(':').map(Number);
  // Determine Bucharest's UTC offset for that date (handles DST correctly).
  const guess = Date.UTC(y, mo-1, dd, hh, mi);
  const asBuch = new Date(guess).toLocaleString('en-US',{timeZone:'Europe/Bucharest'});
  const offsetMs = new Date(guess).getTime() - new Date(asBuch+' UTC').getTime();
  return guess + offsetMs;
}

// Which upcoming occurrences need a reminder right now. Handles recurring
// tasks by resolving the reminder against today's/tomorrow's occurrence.
// An event may carry several reminders (e.g. 1 day, 2 hours, 15 min before).
// Older data stored one "reminder" string, so both shapes are accepted.
function remindersOf(ev){
  let list = Array.isArray(ev && ev.reminders) && ev.reminders.length ? ev.reminders
           : (ev && ev.reminder ? [ev.reminder] : []);
  return [...new Set(list.map(x=>parseInt(x)).filter(n=>n>0))];
}

function dueReminders(data, nowMs, windowMs){
  const due = [];
  const sent = data.sentReminders || {};
  const candidates = [
    ...(data.tasks||[]).map(t=>({...t,_type:'task'})),
    ...(data.sportEvents||[]).map(e=>({...e,_type:'sport'}))
  ];
  // Today and tomorrow cover leave-by warnings and short reminders. Longer
  // ones (days, weeks, months ahead) only need the day(s) on which an event
  // would have to start for the reminder to be due right now, so those are
  // added per reminder rather than scanning months of dates every minute.
  const baseDays = [getToday(), addDays(getToday(),1)];
  const dayOfMs = ms => { const t = new Date(ms), p = n => String(n).padStart(2,'0'); return t.getFullYear()+'-'+p(t.getMonth()+1)+'-'+p(t.getDate()); };
  for (const ev of candidates) {
    const list = remindersOf(ev);
    // An event may want ONLY a leave-by warning and no ordinary reminder,
    // so don't skip it just because the reminder list is empty.
    const wantsLeave = (data.settings||{}).leaveBy !== false && !!ev.location;
    if (!list.length && !wantsLeave) continue;
    const daySet = new Set(baseDays);
    for (const mins of list) {
      if (mins < 1440) continue;
      // ±1 h so a daylight-saving change in between can't skip the day.
      for (const off of [-windowMs-3600000, -windowMs, 0, 3600000]) daySet.add(dayOfMs(nowMs + mins*60000 + off));
    }
    for (const ds of daySet) {
      if (!matchesDate(ev, ds)) continue;
      if (ev._type === 'task' && isDoneOn(ev, ds)) continue; // already ticked off for this date
      const startMs = eventStartMs({ ...ev, date: ds });
      if (isNaN(startMs)) continue;
      // A "leave by" warning is a reminder derived from travel time rather
      // than a fixed number of minutes, so it's added alongside the others.
      const stx = data.settings || {};
      if (stx.leaveBy !== false && ev.location) {
        const mode = travelMode(ev);
        // A manually entered duration (bus, train, anything we can't route)
        // takes precedence over a computed one.
        const manualMins = parseInt(ev.travelMins);
        const tr = (manualMins > 0)
          ? { mins: manualMins, manual:true, mode, toName: ev.location }
          : travelCached(data, ev.location, mode, ev.travelFrom);
        if (tr && tr.mins != null) {
          const buffer = parseInt(stx.leaveBuffer != null ? stx.leaveBuffer : 10) || 0;
          const leaveMs = startMs - (tr.mins + buffer)*60000;
          const lkey = ev.id + '|' + ds + '|leave';
          if (!sent[lkey] && leaveMs <= nowMs && nowMs - leaveMs < windowMs && startMs > nowMs) {
            due.push({ ev, ds, startMs, mins: Math.round((startMs-nowMs)/60000), key: lkey, leave: true, travel: tr, buffer });
          }
        }
      }
      for (const mins of list) {
        // Whole-day reminders ("3 days", "2 weeks", "1 month") keep the
        // clock time, even across a daylight-saving change.
        let fireMs = startMs - mins*60000;
        if (mins % 1440 === 0) { const t = new Date(startMs); t.setDate(t.getDate() - mins/1440); fireMs = t.getTime(); }
        // Each reminder is tracked separately, so "2 hours before" going
        // out doesn't suppress "15 min before" later on.
        const key = ev.id + '|' + ds + '|' + mins;
        if (sent[key]) continue;
        // Reminders sent before multi-reminder support used the key
        // "id|date"; honour those so nothing fires twice after the update.
        if (sent[ev.id + '|' + ds] && String(mins) === String(parseInt(ev.reminder))) continue;
        if (fireMs <= nowMs && nowMs - fireMs < windowMs && startMs > nowMs) {
          due.push({ ev, ds, startMs, mins, key });
        }
      }
    }
  }
  return due;
}

// Months count as 30 days and weeks as 7 — reminders are stored in minutes.
function reminderLabel(mins){
  mins = parseInt(mins);
  const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  if (mins >= 43200 && mins % 43200 === 0) return pl(mins/43200, 'month');
  if (mins >= 10080 && mins % 10080 === 0) return pl(mins/10080, 'week');
  if (mins >= 1440) return pl(Math.round(mins/1440), 'day');
  if (mins >= 60) return pl(Math.round(mins/60), 'hour');
  return mins+' min';
}

// ═══════════════════════════════════════════════════
// TRADING BOT — the BTC bot running on the PC reports here.
//   POST /api/bot/report   (header X-Bot-Key = settings.botKey, private)
//     { status:{…}, trades:[…], equity:[…], events:[{id,kind,title,body}] }
//   Sent every 5 minutes as a heartbeat; events (a buy, a sell, a stop-loss,
//   the bot halting, repeated errors) become a push + an entry in the bell.
//   Events carry the bot's own id, so a report re-sent after a network
//   hiccup never notifies twice.
// d.bot = { status, trades, equity, lastSeen, seen:[ids], summary:{on,time,last} }
// Kept server-side (KEEP_SERVER_SIDE): a browser save never touches it.
// ═══════════════════════════════════════════════════
const BOT_STALE_MS = 15*60*1000;              // no heartbeat for 15 min = not running
// Bot events (buys, sells, stop-loss, halted…) no longer send notifications
// or go in the bell: they're counted on the Trading bot widget instead
// ("N new since you last opened it"). Set to true to bring the pushes back.
const BOT_PUSH = true;    // 2026-11-02: notifications for everything again (the widget counter stays too)
function botKeyOk(req){
  const want = (peekData().settings||{}).botKey || '';
  const got = String(req.get('X-Bot-Key') || '');
  if(!want || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
function botNum(v){ const n = +v; return isFinite(n) ? n : null; }
// ── Contract v2: simulations and items ──
// Big, so kept apart from the main record (which is rewritten on every
// save): Redis key organizer:botx:<bot id>, or a file — like note pictures.
// Replaced whenever a report brings them; a report without them keeps the old ones.
const BOT_ORIGINS = ['live','cached','historical','hypothetical'];
const BOT_ITEM_STATES = ['watching','bought','sold','target_hit','unsellable','worthless','partly_sold'];
const BOTX_DIR = path.join(DATA_DIR, 'bot-extra');
const _botx = new Map();                      // bot id -> { simulations, items, at }
const _botxDirty = new Map();                 // bot id -> timer of the coming save
async function botxWrite(id){
  _botxDirty.delete(id);
  const obj = _botx.get(id); if(!obj) return;
  const txt = JSON.stringify(obj);
  if(USE_REDIS) return redisCmd(['SET', 'organizer:botx:'+id, txt]);
  fs.mkdirSync(BOTX_DIR, { recursive:true }); fs.writeFileSync(path.join(BOTX_DIR, id+'.json'), txt);
}
// Kept in memory at once; written to storage at most every 15 minutes per bot
// (the bot sends all of it again 5 minutes later anyway).
async function botxPut(id, obj){
  _botx.set(id, obj);
  if(!USE_REDIS) return botxWrite(id);
  if(_botxDirty.has(id)) return;
  _botxDirty.set(id, setTimeout(() => botxWrite(id).catch(e => console.log('Bot extra save failed:', e.message)), LAZY_SAVE_MS));
}
async function botxFlushAll(){
  for(const [id, t] of [..._botxDirty]){ clearTimeout(t); await botxWrite(id).catch(() => {}); }
}
async function botxGet(id){
  if(_botx.has(id)) return _botx.get(id);
  let v = null;
  try{
    if(USE_REDIS){ const r = await redisCmd(['GET', 'organizer:botx:'+id]); v = r ? JSON.parse(r) : null; }
    else v = JSON.parse(fs.readFileSync(path.join(BOTX_DIR, id+'.json'), 'utf8'));
  }catch(e){ v = null; }
  v = v || { simulations:[], items:[], at:0 };
  _botx.set(id, v); return v;
}
const bStr = (v, n) => v==null ? '' : String(v).slice(0, n||200);
const bTime = v => v==null ? null : String(v).slice(0, 30);
const bOrigin = v => BOT_ORIGINS.includes(v) ? v : null;
function bParams(p){
  const o = {}; if(!p || typeof p !== 'object' || Array.isArray(p)) return o;
  for(const [k, v] of Object.entries(p).slice(0, 20)){
    if(typeof v === 'number' && isFinite(v)) o[bStr(k,40)] = v;
    else if(typeof v === 'boolean') o[bStr(k,40)] = v;
    else if(v != null) o[bStr(k,40)] = typeof v === 'object' ? bStr(JSON.stringify(v), 100) : bStr(v, 100);
  }
  return o;
}
function botCleanSims(arr){
  return arr.slice(0, 20).filter(s => s && typeof s === 'object').map((s, i) => ({
    id: bStr(s.id || ('sim'+(i+1)), 64), kind: ['dca','timing','items'].includes(s.kind) ? s.kind : 'dca',
    title: bStr(s.title, 120), generatedAt: bTime(s.generatedAt), dataOrigin: bOrigin(s.dataOrigin),
    period: s.period && typeof s.period === 'object' ? { from: bTime(s.period.from), to: bTime(s.period.to) } : null,
    params: bParams(s.params),
    strategies: (Array.isArray(s.strategies) ? s.strategies : []).slice(0, 8).filter(x => x && typeof x === 'object').map(x => ({
      name: bStr(x.name, 80), invested: botNum(x.invested), value: botNum(x.value), pnl: botNum(x.pnl), pnlPct: botNum(x.pnlPct),
      best: !!x.best, worst: !!x.worst,
      series: (Array.isArray(x.series) ? x.series : []).slice(-400).filter(p => p && typeof p === 'object').map(p => ({ t: bTime(p.t), invested: botNum(p.invested), value: botNum(p.value) })) })),
    // Future values are always hypothetical, whatever the bot says.
    projection: s.projection && typeof s.projection === 'object' ? { hypothetical: true, method: bStr(s.projection.method, 200),
      points: (Array.isArray(s.projection.points) ? s.projection.points : []).slice(0, 400).filter(p => p && typeof p === 'object').map(p => ({ t: bTime(p.t), low: botNum(p.low), mid: botNum(p.mid), high: botNum(p.high) })) } : null,
    notes: bStr(s.notes, 500) }));
}
function botCleanItems(arr){
  const fill = (o, keys) => { if(!o || typeof o !== 'object') return null; const r = {}; for(const k of keys) r[k] = k==='time' ? bTime(o[k]) : k==='reason' ? bStr(o[k],80) : botNum(o[k]); return r; };
  return arr.slice(0, 50).filter(x => x && typeof x === 'object').map((x, i) => ({
    id: bStr(x.id || ('item'+(i+1)), 64), symbol: bStr(x.symbol, 30), name: bStr(x.name, 80), source: bStr(x.source, 80), firstSeen: bTime(x.firstSeen),
    state: BOT_ITEM_STATES.includes(x.state) ? x.state : 'watching',
    buy: fill(x.buy, ['time','price','qty','cost','fee']), sell: fill(x.sell, ['time','price','value','fee','reason']),
    priceNow: botNum(x.priceNow), valueNow: botNum(x.valueNow), pnl: botNum(x.pnl), pnlPct: botNum(x.pnlPct), realized: !!x.realized,
    targets: (Array.isArray(x.targets) ? x.targets : []).slice(0, 12).filter(t => t && typeof t === 'object').map(t => ({ label: bStr(t.label, 20), price: botNum(t.price), reached: !!t.reached })),
    signals: x.signals && typeof x.signals === 'object' ? { volumeChange24h: botNum(x.signals.volumeChange24h), momentum7d: botNum(x.signals.momentum7d), liquidity: botNum(x.signals.liquidity), ageDays: botNum(x.signals.ageDays) } : null,
    series: (Array.isArray(x.series) ? x.series : []).slice(-500).filter(p => p && typeof p === 'object').map(p => ({ t: bTime(p.t), price: botNum(p.price) })),
    dataOrigin: bOrigin(x.dataOrigin), ...botCleanSplit(x) }));
}
// Items strategy v2 (IB-30/31): split items have parts A (2× ladder) and B (€1 target).
// Missing strategy = 'legacy': the item renders exactly as before.
const BOT_PART_STATES = ['open','sold','worthless','unsellable'];
function botCleanSplit(x){
  const o = {};
  o.strategy = x.strategy === 'split' ? 'split' : 'legacy';
  if(x.network != null) o.network = bStr(x.network, 20).toLowerCase().replace(/[^a-z0-9-]/g,'');
  if(x.address != null) o.address = bStr(x.address, 100).replace(/[^\w.:-]/g,'');
  if(typeof x.url === 'string' && /^https:\/\/[^\s"'<>]{4,300}$/.test(x.url)) o.url = x.url;
  if(o.strategy !== 'split') return o;
  o.origin = x.origin === 'converted' ? 'converted' : 'fund';
  if(x.switchedAt) o.switchedAt = bTime(x.switchedAt);
  o.cost = botNum(x.cost); o.setAside = botNum(x.setAside);
  const trig = t => t && typeof t === 'object' ? { value: botNum(t.value), price: botNum(t.price) } : null;
  o.parts = (Array.isArray(x.parts) ? x.parts : []).slice(0, 2).filter(p => p && (p.id === 'A' || p.id === 'B')).map(p => ({
    id: p.id, rule: bStr(p.rule, 20), amount: botNum(p.amount), qty: botNum(p.qty), valueNow: botNum(p.valueNow),
    state: BOT_PART_STATES.includes(p.state) ? p.state : 'open', setAside: botNum(p.setAside),
    ...(p.id === 'A' ? { cycles: Math.max(0, parseInt(p.cycles)||0), nextTrigger: trig(p.nextTrigger) }
                     : { triggerPrice: botNum(p.triggerPrice) ?? 1, multipleToTarget: botNum(p.multipleToTarget),
                         sell: p.sell && typeof p.sell === 'object' ? { time: bTime(p.sell.time), price: botNum(p.sell.price), value: botNum(p.sell.value), fee: botNum(p.sell.fee) } : null }) }));
  o.takeProfits = (Array.isArray(x.takeProfits) ? x.takeProfits : []).slice(-50).filter(t => t && typeof t === 'object').map(t => ({
    time: bTime(t.time), part: t.part === 'B' ? 'B' : 'A', cycle: Math.max(0, parseInt(t.cycle)||0), price: botNum(t.price), qtySold: botNum(t.qtySold),
    value: botNum(t.value), fee: botNum(t.fee), setAside: botNum(t.setAside),
    rebuy: t.rebuy && typeof t.rebuy === 'object' ? { price: botNum(t.rebuy.price), qty: botNum(t.rebuy.qty), cost: botNum(t.rebuy.cost), fee: botNum(t.rebuy.fee) } : null }));
  return o;
}
// The items fund summary (main bot only). Kept apart with the items (botx).
function botCleanFund(f){
  if(!f || typeof f !== 'object') return null;
  const n = botNum, cnt = v => Math.max(0, parseInt(v)||0);
  const names = a => (Array.isArray(a) ? a : []).slice(0, 30).map(x => bStr(x, 60));
  const c = f.counts && typeof f.counts === 'object' ? f.counts : {};
  return {
    strategy: bStr(f.strategy, 30), startedAt: bTime(f.startedAt), size: n(f.size), perItem: n(f.perItem),
    parts: (Array.isArray(f.parts) ? f.parts : []).slice(0, 4).map(p => ({ id: bStr(p && p.id, 4), amount: n(p && p.amount), rule: bStr(p && p.rule, 20) })),
    available: n(f.available), capital: n(f.capital), inItems: n(f.inItems), valueNow: n(f.valueNow), setAside: n(f.setAside), lost: n(f.lost),
    pnlRealized: n(f.pnlRealized), pnlUnrealized: n(f.pnlUnrealized), pnlTotal: n(f.pnlTotal), pnlPct: n(f.pnlPct),
    cycles: cnt(f.cycles), itemsActive: cnt(f.itemsActive), itemsTotal: cnt(f.itemsTotal), fromFund: cnt(f.fromFund),
    counts: { open: cnt(c.open), partlySold: cnt(c.partlySold), sold: cnt(c.sold), worthless: cnt(c.worthless), unsellable: cnt(c.unsellable) },
    converted: f.converted && typeof f.converted === 'object' ? { at: bTime(f.converted.at), count: cnt(f.converted.count), names: names(f.converted.names), costOriginal: n(f.converted.costOriginal), valueAtSwitch: n(f.converted.valueAtSwitch) } : null,
    series: (Array.isArray(f.series) ? f.series : []).slice(-400).filter(p => p && typeof p === 'object').map(p => ({ t: bTime(p.t), value: n(p.value), setAside: n(p.setAside), available: n(p.available) })),
    removed: f.removed && typeof f.removed === 'object' ? { at: bTime(f.removed.at), count: cnt(f.removed.count), names: names(f.removed.names), pnlRealized: n(f.removed.pnlRealized) } : null,
    note: bStr(f.note, 300) };
}
function botFundLine(f){
  if(!f) return null;
  const m = v => v == null ? '–' : botMoney(v), sg = v => v == null ? '–' : (v >= 0 ? '+' : '−') + botMoney(Math.abs(v));
  const n = f.counts ? f.counts.open + f.counts.partlySold : f.itemsActive;
  return 'Items fund: '+m(f.available)+' available · '+m(f.inItems)+' in '+n+' items (value '+m(f.valueNow)+') · '+m(f.setAside)+' set aside · '+f.cycles+' cycles · P&L '+sg(f.pnlTotal)+
    ' · '+f.fromFund+' bought from the fund, '+(f.converted ? f.converted.count : 0)+' converted';
}
function botClean(st){
  st = st || {};
  const o = {};
  for(const k of ['cash','btc','price','equity','budget','pnl','pnlPct','entry','stop','stopPct']) o[k] = botNum(st[k]);
  // Contract v2 (all optional): money split, counts, where the numbers come from, active settings.
  for(const k of ['pnlRealized','pnlUnrealized','invested','allocated','available','reserved','withdrawn']) if(st[k] !== undefined) o[k] = botNum(st[k]);
  if(st.investCount !== undefined){ const n = parseInt(st.investCount); o.investCount = isFinite(n) && n >= 0 ? n : null; }
  if(st.dataOrigin !== undefined) o.dataOrigin = BOT_ORIGINS.includes(st.dataOrigin) ? st.dataOrigin : null;
  if(st.configSummary !== undefined) o.configSummary = String(st.configSummary||'').slice(0, 200);
  // Stocks and ETFs (IB-28): market, asset, units, trading currency, exchange open?, price source.
  if(st.market !== undefined) o.market = st.market === 'stock' ? 'stock' : 'crypto';
  if(st.asset !== undefined) o.asset = String(st.asset||'').slice(0, 20);
  if(st.qty !== undefined) o.qty = botNum(st.qty);
  if(st.currency !== undefined) o.currency = String(st.currency||'').toUpperCase().replace(/[^A-Z]/g,'').slice(0, 5);
  if(st.marketOpen !== undefined) o.marketOpen = st.marketOpen !== false;
  if(st.priceSource !== undefined) o.priceSource = String(st.priceSource||'').slice(0, 40);
  // Emergency stop (IB-29): is this bot honouring a pause, and where does it run.
  if(st.paused !== undefined) o.paused = st.paused === true;
  if(st.sellAll !== undefined) o.sellAll = st.sellAll === true;
  if(st.runningOn !== undefined) o.runningOn = String(st.runningOn||'').replace(/[^\w .-]/g,'').slice(0, 20);
  o.mode = st.mode === 'live' ? 'live' : 'paper';
  o.position = (st.position && st.position !== 'cash') ? 'btc' : 'cash';   // 'btc' = holding the coin (any coin)
  o.halted = !!st.halted;
  o.symbol = String(st.symbol || 'BTC/EUR').slice(0, 20);
  o.note = String(st.note || '').slice(0, 200);
  return o;
}
// Several bots report (main, practice-btc, practice-eth …): each has its own
// slot in d.bot.bots. Reports without a "bot" field are the main bot. Data
// from the time there was only one bot (d.bot.status …) is moved into "main".
const BOT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
function botMigrate(bot){
  bot.bots = bot.bots || {};
  if(bot.status || bot.trades || bot.equity){
    const m = bot.bots.main = bot.bots.main || { name:'Main bot', role:'main' };
    if(!m.status && bot.status) m.status = bot.status;
    if(!m.trades && bot.trades) m.trades = bot.trades;
    if(!m.equity && bot.equity) m.equity = bot.equity;
    if(!m.lastSeen && bot.lastSeen) m.lastSeen = bot.lastSeen;
    delete bot.status; delete bot.trades; delete bot.equity; delete bot.lastSeen;
  }
  return bot;
}
function botList(d){
  const bot = botMigrate(JSON.parse(JSON.stringify(d.bot || {})));
  const arr = Object.entries(bot.bots).map(([id, x]) => ({ id, name:x.name||id, role:x.role||'main', symbol:x.symbol||(x.status&&x.status.symbol)||'BTC/EUR',
    timeframe:x.timeframe||'', market:x.market||(x.status&&x.status.market)||'crypto', contract:x.contract||1, simCount:x.sims||0, itemCount:x.items||0, status:x.status||null, perf:botPerf(x), hist:(x.hist||[]).slice(-840), trades:x.trades||[], equity:x.equity||[], lastSeen:x.lastSeen||0,
    running: !!(x.lastSeen && Date.now()-x.lastSeen < BOT_STALE_MS),
    // More than one place in the last 15 minutes = the same bot runs twice (e.g. PC and Northflank).
    places: Object.entries(x.where||{}).filter(([k,t]) => Date.now()-t < BOT_TWICE_MS).map(([k]) => k) }));
  // Main bot(s) first, then practice ones, then by name.
  arr.sort((a,b) => (a.role==='main'?0:1)-(b.role==='main'?0:1) || (a.id==='main'?-1:b.id==='main'?1:0) || a.name.localeCompare(b.name));
  return arr;
}
// Change in value over the last day / 7 days / 30 days: now vs. the newest
// point that is at least that old (from both the Organizer's hourly record and
// the bot's own equity list). null when the history is too short.
function botPerf(x){
  const st = x.status || {}; const now = x.lastSeen || Date.now(), v = st.equity;
  if(v == null) return null;
  const pts = [ ...(x.hist||[]).map(p => [p[0], p[1]]), ...(x.equity||[]).map(e => [Date.parse(e.time), e.equity]) ].filter(p => isFinite(p[0]) && p[1] != null);
  const at = ms => { let best = null; for(const p of pts) if(p[0] <= now - ms && (!best || p[0] > best[0])) best = p; return best; };
  const ch = ms => { const p = at(ms); return p && p[1] ? { abs: v - p[1], pct: (v - p[1]) / p[1], from: new Date(p[0]).toISOString() } : null; };
  return { day: ch(24*3600e3 - 5*60e3), week: ch(7*24*3600e3 - 5*60e3), month: ch(30*24*3600e3 - 5*60e3),
    overall: st.pnl != null ? { abs: st.pnl, pct: st.pnlPct } : null };
}
function botMain(d, list){ const l = list || botList(d); return l.find(x => x.id==='main') || l.find(x => x.role==='main') || l[0] || null; }
// ── Emergency stop (IB-29) ──
// d.bot.control = { pause, sellAll, reason, updatedAt, by }. The bot reads it
// every ~5 minutes (GET /api/bot/control with its key) and keeps the last state
// it knew if the Organizer doesn't answer. sellAll only counts while paused.
const BOT_TWICE_MS = 15*60*1000;
function botControl(d){
  const c = (d.bot && d.bot.control) || {};
  const pause = c.pause === true;
  return { pause, sellAll: pause && c.sellAll === true, reason: String(c.reason||'').slice(0,200), updatedAt: c.updatedAt || null, by: c.by || null,
    since: pause ? (c.since || c.updatedAt || null) : null };       // when the pause started (sell-all later keeps it)
}
function botControlSet(d, inp, by){
  d.bot = botMigrate(d.bot || {});
  const pause = inp && inp.pause === true, prev = botControl(d), now = new Date().toISOString();
  d.bot.control = { since: pause ? (prev.pause ? prev.since || now : now) : null, pause, sellAll: pause && inp.sellAll === true, reason: pause ? String((inp && inp.reason) || '').trim().slice(0,200) : '',
    updatedAt: now, by: by === 'claude' ? 'claude' : 'user' };
  return botControl(d);
}
// Has the bot acted on the latest change? A report after updatedAt whose status.paused matches.
function botControlAck(d, list){
  const c = botControl(d); if(!c.updatedAt) return { ack:true, at:null };
  const t = Date.parse(c.updatedAt);
  const hit = (list || botList(d)).filter(x => x.lastSeen > t && x.status && !!x.status.paused === c.pause).sort((a,b) => a.lastSeen-b.lastSeen)[0];
  return hit ? { ack:true, at:new Date(hit.lastSeen).toISOString() } : { ack:false, at:null };
}
function botPublic(d){
  const b = d.bot || {};
  const on = !!(d.settings && d.settings.botKey);
  const sum = b.summary || {};
  const bots = botList(d), m = botMain(d, bots) || {};   // one list: each botList copies all bot data
  return { connected:on, bots,
    // The main bot's fields at the top level too, as before (launcher tile, older pages).
    status:m.status||null, trades:m.trades||[], equity:m.equity||[], lastSeen:m.lastSeen||0, running:!!m.running,
    events: (b.log||[]).slice(-30).reverse(), openedAt: b.openedAt||0,
    unseen: (b.log||[]).filter(e => e.at > (b.openedAt||0)).length,
    summary:{ on: sum.on !== false, time: sum.time || '08:00' },
    control: botControl(d), controlAck: botControlAck(d, bots) };
}
function botMoney(v){ return v==null ? '–' : v.toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})+' €'; }
function botPct(v){ return v==null ? '' : (v>0?'+':'')+(v*100).toFixed(2)+'%'; }
function botSummaryText(d){
  const bots = botList(d).filter(x => x.status);
  if(!bots.length) return null;
  const line = x => { const st = x.status;
    const pos = st.halted ? 'stopped' : (st.position==='btc' ? 'in '+String(x.symbol||'BTC').split('/')[0] : 'in cash');
    const late = Date.now()-(x.lastSeen||0) > BOT_STALE_MS ? ' · not running' : '';
    return x.name+': '+botMoney(st.equity)+' ('+botPct(st.pnlPct)+') · '+pos+late; };
  const m = bots.find(x => x.id==='main') || bots[0];
  const st = m.status;
  const first = '₿ Bot '+(st.mode==='live'?'(real money)':'(paper)')+': '+botPct(st.pnlPct);
  const body = bots.length===1
    ? botMoney(st.equity)+' ('+(st.pnl>=0?'+':'')+botMoney(st.pnl)+', '+botPct(st.pnlPct)+') · '+(st.halted?'stopped':st.position==='btc'?'in '+String(m.symbol||'BTC').split('/')[0]:'in cash')+' · '+String(m.symbol||'BTC/EUR').split('/')[0]+' '+botMoney(st.price)+(Date.now()-(m.lastSeen||0) > BOT_STALE_MS ? ' · last report '+new Date(m.lastSeen).toLocaleString('en-GB',{timeZone:'Europe/Bucharest',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}) : '')
    : bots.map(line).join('\n');
  return { title:first, body };
}

// ── Entries (IB-28): the user's own paper plans — "buy when / sell at / sell when" ──
// The specs live here (d.bot.entries, server-side). The bot fetches them every
// 5 minutes (GET /api/bot/entries with its key, cancelled ones included so it
// can sell), acts on them with paper money, and sends their state back in the
// main bot's report (entries[]), kept apart like simulations (botx 'main').
// The app merges the two by id (GET /api/entries).
const ENTRY_MAX = 100, ENTRY_ACTIVE_MAX = 50;
const ENTRY_SYM_RE = /^[A-Z0-9.\-^=]{1,20}(\/[A-Z]{3,5})?$/;
const ENTRY_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ENTRY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENTRY_TARGET_RES = [/^\d+(\.\d+)?x$/, /^\+\d+(\.\d+)?%$/, /^€\d+(\.\d+)?$/, /^\$\d+(\.\d+)?$/];
const ENTRY_STATES = ['waiting','open','partial','closed','expired','cancelled','error'];
const ENTRY_BOUGHT = ['open','partial'];
const ENTRY_DELETABLE = ['closed','expired','cancelled','error'];
function entryDateOk(s){ if(!ENTRY_DATE_RE.test(s)) return false; const t = new Date(s+'T00:00:00Z'); return !isNaN(t) && t.toISOString().slice(0,10) === s; }
// "2×" / "2X" / " 2 x " → "2x"; "€ 300" → "€300". Returns null when it isn't a valid target.
function entryTarget(v){
  let s = String(v==null?'':v).trim().replace(/\s+/g,'').replace(/[×X]$/,'x').replace(/^EUR/i,'€').replace(/^USD/i,'$').replace(',', '.');
  if(/^\d+(\.\d+)?%$/.test(s)) s = '+'+s;              // "25%" means +25%
  if(!ENTRY_TARGET_RES.some(r => r.test(s))) return null;
  const n = parseFloat(s.replace(/[^\d.]/g,''));
  if(!(n > 0)) return null;
  if(/x$/.test(s) && n <= 1) return null;               // 1× or less isn't a gain
  return s;
}
// 5, "5%", "-5%" → "-5%" (between 0 and 100 %).
function entryPctDown(v){
  const s = String(v==null?'':v).trim().replace(/\s+/g,'').replace(',', '.');
  const m = s.match(/^-?(\d+(\.\d+)?)%?$/); if(!m) return null;
  const n = +m[1]; if(!(n > 0 && n < 100)) return null;
  return '-'+n+'%';
}
function entryMarket(sym){ return String(sym||'').includes('/') ? 'crypto' : 'stock'; }
function entryGroup(sym){ sym = String(sym||''); return sym.includes('/') ? 'crypto' : sym.includes('.') ? 'etf' : 'stock'; }
// Checks a spec from the app (or the MCP tool). prev = the stored spec when editing.
// Returns { spec } or { errors:[…] } — every problem, in plain words.
function entryValidate(inp, prev){
  const e = [], o = {};
  inp = inp && typeof inp === 'object' ? inp : {};
  const sym = String(inp.symbol==null ? (prev?prev.symbol:'') : inp.symbol).trim().toUpperCase();
  if(!ENTRY_SYM_RE.test(sym)) e.push('Symbol: use letters and digits, like AAPL, VWCE.DE or BTC/EUR.');
  o.symbol = sym;
  const name = inp.name==null ? (prev&&prev.name||'') : String(inp.name).trim();
  if(name.length > 80) e.push('Name: at most 80 characters.');
  if(name) o.name = name.slice(0,80);
  const amount = inp.amount==null ? (prev?prev.amount:NaN) : +String(inp.amount).replace(',', '.');
  if(!(amount >= 1 && amount <= 1000000)) e.push('Amount: between 1 € and 1,000,000 €.');
  o.amount = Math.round(amount*100)/100;
  // Buy
  const b = inp.buy===undefined ? (prev?prev.buy:'now') : inp.buy;
  if(b === 'now' || b == null || b === '') o.buy = 'now';
  else if(typeof b !== 'object' || Array.isArray(b)) e.push('Buy: "now" or a rule.');
  else {
    const bb = {};
    if(b.price_below != null && b.price_below !== ''){
      const pb = b.price_below;
      if(typeof pb === 'number'){ if(pb > 0) bb.price_below = pb; else e.push('Buy price: must be more than 0.'); }
      else { const s = String(pb).trim().replace(/\s+/g,'').replace(',', '.');
        if(/^\$\d+(\.\d+)?$/.test(s) && parseFloat(s.slice(1)) > 0) bb.price_below = s;
        else if(/^€?\d+(\.\d+)?$/.test(s) && parseFloat(s.replace('€','')) > 0) bb.price_below = parseFloat(s.replace('€',''));
        else e.push('Buy price: a number in €, or like $160 in the exchange currency.'); }
    }
    for(const k of ['from_date','expires']) if(b[k]){ if(entryDateOk(String(b[k]))) bb[k] = String(b[k]); else e.push((k==='from_date'?'"Not before"':'"Give up after"')+' date: use YYYY-MM-DD.'); }
    if(bb.from_date && bb.expires && bb.expires < bb.from_date) e.push('"Give up after" must be after "not before".');
    o.buy = Object.keys(bb).length ? bb : 'now';
  }
  // Sell
  const s = inp.sell===undefined ? (prev?prev.sell:null) : inp.sell;
  const so = {};
  if(!s || typeof s !== 'object' || Array.isArray(s)) e.push('Sell: add at least one rule (a target, a stop, a date …).');
  else {
    if(s.targets != null){
      if(!Array.isArray(s.targets)) e.push('Sell targets must be a list.');
      else { const t = [];
        for(const x of s.targets.slice(0, 12)){ const n = entryTarget(x); if(n) { if(!t.includes(n)) t.push(n); } else e.push('Target "'+String(x).slice(0,20)+'": use 3x, +40%, €300 or $350.'); }
        if(t.length) so.targets = t; }
    }
    if(s.steps != null){
      if(!Array.isArray(s.steps)) e.push('Sell steps must be a list.');
      else { let tot = 0; const st = [];
        for(const x of s.steps.slice(0, 10)){
          const at = entryTarget(x && x.at), pc = parseFloat(String(x && x.sell || '').replace('%',''));
          if(!at) e.push('Step "'+String(x && x.at || '').slice(0,20)+'": the target must look like 3x, +40%, €300 or $350.');
          else if(!(pc > 0 && pc <= 100)) e.push('Step at '+at+': sell between 1% and 100%.');
          else { tot += pc; st.push({ at, sell: pc+'%' }); }
        }
        if(tot > 100.0001) e.push('Steps sell '+tot+'% in total — at most 100%.');
        if(st.length) so.steps = st; }
    }
    for(const k of ['stop','trailing']) if(s[k] != null && s[k] !== ''){ const v = entryPctDown(s[k]); if(v) so[k] = v; else e.push((k==='stop'?'Stop-loss':'Trailing stop')+': a percentage between 0 and 100, like 10%.'); }
    if(s.after_days != null && s.after_days !== ''){ const n = +s.after_days; if(Number.isInteger(n) && n > 0 && n <= 3650) so.after_days = n; else e.push('"After N days": a whole number from 1 to 3650.'); }
    if(s.on_date){ if(entryDateOk(String(s.on_date))) so.on_date = String(s.on_date); else e.push('"Sell on" date: use YYYY-MM-DD.'); }
    if(!Object.keys(so).length && !e.some(x => /^(Target|Step|Stop|Trailing|"After|"Sell on)/.test(x))) e.push('Sell: add at least one rule (a target, a stop, a date …).');
  }
  o.sell = so;
  const note = inp.note==null ? (prev&&prev.note||'') : String(inp.note).trim();
  if(note.length > 300) e.push('Note: at most 300 characters.');
  if(note) o.note = note.slice(0,300);
  return e.length ? { errors:e } : { spec:o };
}
// What the bot sent back for its entries (in the main bot's report).
function botCleanEntries(arr){
  const n = botNum, s = bStr, t = bTime;
  const fill = (x, keys) => { if(!x || typeof x !== 'object') return null; const r = {}; for(const k of keys) r[k] = k==='time' ? t(x[k]) : k==='reason' ? s(x[k],80) : n(x[k]); return r; };
  return arr.slice(0, ENTRY_MAX).filter(x => x && typeof x === 'object' && ENTRY_ID_RE.test(String(x.id||''))).map(x => ({
    id: String(x.id), symbol: s(x.symbol,24), name: s(x.name,80), market: x.market==='stock' ? 'stock' : x.market==='crypto' ? 'crypto' : entryMarket(x.symbol),
    currency: s(x.currency,6), source: x.source==='file' ? 'file' : 'organizer',
    state: ENTRY_STATES.includes(x.state) ? x.state : 'error',
    amount: n(x.amount), created: t(x.created), note: s(x.note,300), message: s(x.message,300),
    rules: x.rules && typeof x.rules === 'object' ? { buy: s(x.rules.buy,160), sell: (Array.isArray(x.rules.sell)?x.rules.sell:[]).slice(0,16).map(r => s(r,80)) } : null,
    buy: fill(x.buy, ['time','price','qty','cost','fee','marketPrice']),
    sells: (Array.isArray(x.sells)?x.sells:[]).slice(0,20).map(y => fill(y, ['time','marketPrice','price','qty','value','fee','realized','reason'])).filter(Boolean),
    qtyLeft: n(x.qtyLeft), priceNow: n(x.priceNow), priceOriginal: n(x.priceOriginal), priceTime: t(x.priceTime),
    marketOpen: x.marketOpen === false ? false : x.marketOpen === true ? true : null, priceStale: !!x.priceStale,
    valueNow: n(x.valueNow), realized: n(x.realized), pnl: n(x.pnl), pnlPct: n(x.pnlPct), multipleNow: n(x.multipleNow),
    peak: n(x.peak), stopPrice: n(x.stopPrice), trailingStop: n(x.trailingStop),
    targets: (Array.isArray(x.targets)?x.targets:[]).slice(0,16).filter(y => y && typeof y === 'object').map(y => ({ label: s(y.label,24), price: n(y.price), reached: !!y.reached })),
    firedRule: s(x.firedRule,80), closedReason: s(x.closedReason,120), dataOrigin: bOrigin(x.dataOrigin) || 'live', paper: true }));
}
function entrySpecs(d){ return (d.bot && Array.isArray(d.bot.entries)) ? d.bot.entries : []; }
async function entryReported(){ const x = await botxGet('main'); return { list: Array.isArray(x.entries) ? x.entries : [], at: x.entriesAt || 0 }; }
function entryNewId(d){
  const used = new Set([...(d.bot.entryUsed||[]), ...entrySpecs(d).map(x => x.id)]);
  let id; do { id = 'e-'+crypto.randomBytes(10).toString('base64').replace(/[^a-z0-9]/gi,'').toLowerCase().padEnd(10,'0').slice(0,10); } while(used.has(id));
  d.bot.entryUsed = [...(d.bot.entryUsed||[]), id].slice(-1000);
  return id;
}
// Specs + what the bot last said about each, and the bot's own file entries.
async function entriesView(d){
  const rep = await entryReported(), byId = new Map(rep.list.map(r => [r.id, r]));
  const out = entrySpecs(d).map(sp => ({ ...sp, group: entryGroup(sp.symbol), rep: byId.get(sp.id) || null }));
  // The bot's own entries from entries.yaml on the PC (read-only here). An entry deleted here
  // but still in the bot's last report is not shown again.
  for(const r of rep.list) if(r.source === 'file')
    if(!out.some(x => x.id === r.id)) out.push({ id:r.id, symbol:r.symbol, name:r.name, amount:r.amount, note:r.note, status: r.state==='cancelled'?'cancelled':'active',
      created:r.created, source:r.source, readonly:true, group: entryGroup(r.symbol), rep:r });
  const state = x => x.rep ? x.rep.state : (x.status === 'cancelled' ? 'cancelled' : 'pending');
  const counts = {}; for(const x of out){ const k = state(x); counts[k] = (counts[k]||0) + 1; }
  let invested = 0, realized = 0, unrealized = 0;
  for(const x of out){ const r = x.rep; if(!r || !r.buy) continue;
    invested += r.buy.cost != null ? r.buy.cost : (r.amount||0);
    realized += r.realized || 0;
    if(r.pnl != null) unrealized += r.pnl - (r.realized || 0); }
  return { entries: out, reportedAt: rep.at || null, counts, totals: { invested, realized, unrealized, pnl: realized + unrealized } };
}
function entryOneLine(v){
  const c = v.counts, parts = Object.entries(c).map(([k, n]) => n+' '+k);
  return parts.length ? parts.join(', ')+' · P&L '+botSigned(v.totals.pnl)+' ('+botSigned(v.totals.realized)+' realized, '+botSigned(v.totals.unrealized)+' unrealized)' : 'No entries.';
}
function botSigned(v){ return (v>0?'+':v<0?'−':'')+botMoney(Math.abs(v||0)); }
function entryCreate(d, body){
  d.bot = botMigrate(d.bot || {});
  const list = d.bot.entries = entrySpecs(d);
  if(list.length >= ENTRY_MAX) return { status:409, error:'There are already '+ENTRY_MAX+' entries. Delete some closed ones first.' };
  if(list.filter(x => x.status !== 'cancelled').length >= ENTRY_ACTIVE_MAX) return { status:409, error:'At most '+ENTRY_ACTIVE_MAX+' active entries. Cancel or delete one first.' };
  const v = entryValidate(body, null);
  if(v.errors) return { status:400, error:v.errors.join(' '), errors:v.errors };
  const now = new Date().toISOString();
  const sp = { id: entryNewId(d), ...v.spec, status:'active', created:now, updated:now };
  list.push(sp);
  return { spec: sp };
}
async function entryCancel(d, id){
  const sp = entrySpecs(d).find(x => x.id === id);
  if(!sp) return { status:404, error:'No entry with that id.' };
  if(sp.status !== 'cancelled'){ sp.status = 'cancelled'; sp.updated = new Date().toISOString(); }
  return { spec: sp };
}

app.post('/api/bot/report', async (req, res) => {
  if(!botKeyOk(req)) return res.status(401).json({ error:'Wrong or missing bot key — copy it again from Settings → Private → Trading bot.' });
  const b = req.body;
  if(!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error:'The report must be a JSON object.' });
  if(JSON.stringify(b).length > BOT_REPORT_MAX) return res.status(413).json({ error:'Report too large. The limit is 1 MB — send fewer points in the series.' });
  for(const k of ['status','bot']) if(b[k] != null && (typeof b[k] !== 'object' || Array.isArray(b[k]))) return res.status(400).json({ error:'"'+k+'" must be an object.' });
  for(const k of ['trades','equity','events','simulations','items','entries']) if(b[k] != null && !Array.isArray(b[k])) return res.status(400).json({ error:'"'+k+'" must be a list.' });
  const contract = parseInt(b.contract) === 2 ? 2 : 1;           // missing = 1
  const d = readData();
  const bot = botMigrate(d.bot = d.bot || {});
  // Which bot is this? No "bot" field = the main bot (contract v1).
  const meta = (b.bot && typeof b.bot === 'object') ? b.bot : {};
  const bid = BOT_ID_RE.test(String(meta.id||'')) ? String(meta.id) : 'main';
  const one = bot.bots[bid] = bot.bots[bid] || {};
  one.name = String(meta.name || one.name || (bid==='main'?'Main bot':bid)).slice(0,40);
  one.role = meta.role === 'practice' ? 'practice' : (meta.role === 'main' ? 'main' : (one.role || (bid==='main'?'main':'practice')));
  if(meta.symbol) one.symbol = String(meta.symbol).slice(0,20);
  if(meta.timeframe) one.timeframe = String(meta.timeframe).slice(0,10);
  if(meta.market) one.market = meta.market === 'stock' ? 'stock' : 'crypto';
  one.lastSeen = Date.now();
  one.contract = contract;
  if(b.status) one.status = botClean(b.status);
  if(one.status && one.status.runningOn){ one.where = one.where || {}; one.where[one.status.runningOn] = Date.now();
    for(const k of Object.keys(one.where)) if(Date.now() - one.where[k] > 24*3600e3) delete one.where[k]; }
  // The Organizer's own record of the bot's value, at most one point an hour
  // for ~35 days: the day / week / month changes come from it (and from the bot's equity list).
  if(one.status && one.status.equity != null){
    const h = one.hist = Array.isArray(one.hist) ? one.hist : [], now = Date.now();
    if(!h.length || now - h[h.length-1][0] >= 55*60000) h.push([now, one.status.equity]); else h[h.length-1][1] = one.status.equity;
    if(h.length > 840) one.hist = h.slice(-840);
  }
  if(Array.isArray(b.simulations) || Array.isArray(b.items) || Array.isArray(b.entries) || (b.itemsFund && typeof b.itemsFund === 'object')){
    const x = { ...(await botxGet(bid)) };
    if(Array.isArray(b.simulations)) x.simulations = botCleanSims(b.simulations);
    if(Array.isArray(b.items)) x.items = botCleanItems(b.items);
    if(b.itemsFund && typeof b.itemsFund === 'object') x.itemsFund = botCleanFund(b.itemsFund);
    // Entries (IB-28): replaced on every report that brings them.
    if(Array.isArray(b.entries)){ x.entries = botCleanEntries(b.entries); x.entriesAt = Date.now(); one.entries = x.entries.length; }
    x.simulations = x.simulations || []; x.items = x.items || [];
    x.at = Date.now();
    try{ await botxPut(bid, x); }catch(e){ console.log('Bot extra save failed:', e.message); }
    one.sims = x.simulations.length; one.items = x.items.length;      // counts in the main record, data apart
  }
  if(Array.isArray(b.trades)) one.trades = b.trades.slice(-30).map(t => ({
    time:String(t.time||'').slice(0,30), side:t.side==='sell'?'sell':'buy', price:botNum(t.price), qty:botNum(t.qty),
    quote:botNum(t.quote), reason:String(t.reason||'').slice(0,60), pnl:botNum(t.pnl) }));
  if(Array.isArray(b.equity)) one.equity = b.equity.slice(-400).map(e => ({ time:String(e.time||'').slice(0,30), price:botNum(e.price), equity:botNum(e.equity) }));
  const seen = new Set(bot.seen || []);
  const fresh = (Array.isArray(b.events) ? b.events : []).filter(e => e && e.id && !seen.has(String(e.id))).slice(0, 20);
  const made = [], info = [];
  bot.log = bot.log || [];
  for(const e of fresh){
    const id = String(e.id).slice(0, 64);
    seen.add(id);
    // Event kinds: trade · alert · target · sim. Anything else counts as an alert.
    let kind = String(e.kind||'alert').toLowerCase().slice(0,20);
    if(!['trade','alert','target','sim'].includes(kind)) kind = 'alert';
    const title = String(e.title||'Trading bot').slice(0,120), body = String(e.body||'').slice(0,300);
    // Every event goes into the widget's own list; the widget shows how many
    // arrived since it was last opened (bot.openedAt).
    bot.log.push({ id, bot:bid, botName:one.name, kind, title, body, at:Date.now(), ...(typeof e.item === 'string' ? { item:e.item.slice(0,64) } : {}) });
    if(!BOT_PUSH) continue;
    // The user's own entries always notify (they were made on purpose) and open the Entries tab.
    const isEntry = !!e.entry || /\bEntry\b/.test(title);
    const itemId = typeof e.item === 'string' ? e.item.slice(0, 64) : null;        // an item's event opens its detail
    if(kind === 'trade' && one.role === 'practice' && !isEntry) continue;          // practice bots trade quietly
    if(kind === 'sim'){ info.push({ title, body, item:itemId }); continue; }       // information only: no bell, no badge
    const evId = 'bot-'+id;
    const shown = one.role === 'practice' ? one.name+': '+title : title;
    const a = recordAlert(d, { ev:{ id:evId, _type:'task' }, key:evId, ds:getToday(), mins:0 }, shown.slice(0,120), body);
    a.type = 'bot'; a.kind = kind; a.bot = bid; if(isEntry) a.tab = 'entries'; if(itemId){ a.tab = 'items'; a.item = itemId; }
    made.push(a);
  }
  bot.log = bot.log.slice(-100);
  bot.seen = [...seen].slice(-300);
  writeData(d, { lazy: fresh.length === 0 });
  for(const a of made){
    try{ await sendWebPush(a.title, a.body, { bot:1, ...(a.tab ? { tab:a.tab } : {}), ...(a.item ? { item:a.item } : {}), date:a.date, id:a.evId, tag:'bot-'+a.evId, alertId:a.id, badge: alertsCount(d) }, { kind: BOT_EVENT_KIND[a.kind] || 'bwarn', ttl: 24*3600, urgency: a.kind==='trade' ? 'normal' : 'high' }); }
    catch(e){ console.log('Bot push failed:', e.message); }
  }
  for(const x of info){
    try{ await sendWebPush(x.title, x.body, { bot:1, tag:'bot-sim-'+bid, noBadge:true, ...(x.item ? { tab:'items', item:x.item } : {}) }, { kind:'bsim', ttl: 12*3600 }); }catch(e){}
  }
  res.json({ ok:true, bot:bid, contract, notified: made.length + info.length, logged: fresh.length,
    stored:{ simulations: one.sims||0, items: one.items||0, entries: one.entries||0 } });
});
// What the widget shows. Same visibility as the calendar itself; the key is never included.
app.get('/api/bot', async (req, res) => {
  const pub = botPublic(peekData());
  for(const x of pub.bots){ const e = await botxGet(x.id); x.simulations = e.simulations || []; x.items = e.items || []; if(e.itemsFund) x.itemsFund = e.itemsFund; }
  res.json(pub);
});
// Emergency stop. The bot (its key) reads it; the app reads and sets it.
app.get('/api/bot/control', (req, res) => {
  if(!botKeyOk(req)) return res.status(401).json({ error:'Wrong or missing bot key.' });
  const c = botControl(peekData());
  res.json({ control:{ pause:c.pause, sellAll:c.sellAll, reason:c.reason, updatedAt:c.updatedAt } });
});
app.get('/api/bot/control/state', (req, res) => { const d = peekData(); res.json({ control: botControl(d), ack: botControlAck(d) }); });
app.post('/api/bot/control', (req, res) => {
  const b = req.body || {};
  if(typeof b.pause !== 'boolean') return res.status(400).json({ error:'pause must be true or false.' });
  const d = readData(); const c = botControlSet(d, b, 'user'); writeData(d);
  res.json({ control: c, ack: botControlAck(d) });
});
// For the bot (its key): every spec, cancelled ones too — a cancelled bought entry means "sell it".
app.get('/api/bot/entries', (req, res) => {
  if(!botKeyOk(req)) return res.status(401).json({ error:'Wrong or missing bot key.' });
  res.json({ entries: entrySpecs(readData()) });
});
// For the app (same visibility as the Trading bot widget).
app.get('/api/entries', async (req, res) => { res.json(await entriesView(readData())); });
app.post('/api/entries', (req, res) => {
  const d = readData(); const r = entryCreate(d, req.body);
  if(r.error) return res.status(r.status).json({ error:r.error, errors:r.errors });
  writeData(d); res.json(r.spec);
});
app.patch('/api/entries/:id', async (req, res) => {
  const d = readData(); const sp = entrySpecs(d).find(x => x.id === req.params.id);
  if(!sp) return res.status(404).json({ error:'No entry with that id.' });
  if(sp.status === 'cancelled') return res.status(409).json({ error:'This entry is cancelled — make a new one instead.' });
  const rep = (await entryReported()).list.find(x => x.id === sp.id);
  const st = rep ? rep.state : null;
  if(st && !ENTRY_BOUGHT.includes(st) && st !== 'waiting' && st !== 'error') return res.status(409).json({ error:'This entry is '+st+' — it can’t be changed any more.' });
  const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
  // Once bought, only the sell rules, the name and the note can change.
  if(st && ENTRY_BOUGHT.includes(st)){
    const locked = [];
    if(body.symbol != null && String(body.symbol).trim().toUpperCase() !== sp.symbol) locked.push('symbol');
    if(body.amount != null && +body.amount !== sp.amount) locked.push('amount');
    if(body.buy !== undefined && JSON.stringify(body.buy === 'now' || body.buy == null ? 'now' : body.buy) !== JSON.stringify(sp.buy)) locked.push('buy rule');
    if(locked.length) return res.status(409).json({ error:'Already bought — the '+locked.join(', ')+' can’t change now. Only the sell rules, name and note can.' });
    delete body.symbol; delete body.amount; delete body.buy;
  }
  const v = entryValidate(body, sp);
  if(v.errors) return res.status(400).json({ error:v.errors.join(' '), errors:v.errors });
  Object.assign(sp, v.spec, { updated: new Date().toISOString() });
  if(!v.spec.name) delete sp.name; if(!v.spec.note) delete sp.note;
  writeData(d); res.json(sp);
});
app.post('/api/entries/:id/cancel', async (req, res) => {
  const d = readData(); const r = await entryCancel(d, req.params.id);
  if(r.error) return res.status(r.status).json({ error:r.error });
  writeData(d); res.json(r.spec);
});
app.delete('/api/entries/:id', async (req, res) => {
  const d = readData(); const list = entrySpecs(d), i = list.findIndex(x => x.id === req.params.id);
  if(i < 0) return res.status(404).json({ error:'No entry with that id.' });
  const rep = (await entryReported()).list.find(x => x.id === list[i].id);
  if(rep && !ENTRY_DELETABLE.includes(rep.state)) return res.status(409).json({ error:'The bot still holds or watches this entry ('+rep.state+'). Cancel it first; delete it once it shows as closed or cancelled.' });
  list.splice(i, 1); writeData(d); res.json({ ok:true });
});

// ═══════════════════════════════════════════════════
// DEV TRACKER — plans and tracks the Investment Bot's development (phases,
// tasks, dependencies, implementation and test status). Server-owned
// (d.dev, in KEEP_SERVER_SIDE, never in /api/data). Claude in the bot
// project reads and updates it through the MCP tools dev_*; the user through
// the Dev tracker widget. The rules are enforced here, for both:
//   • a task can't start or be done while a task it depends on isn't done
//   • done needs passing tests
//   (the user may override both from the widget: "Start anyway" / "Done anyway")
//   • when a task is done, tasks waiting only on it go from blocked back to to-do
//   • every change is logged with who made it
// ═══════════════════════════════════════════════════
const DEV_STATUS = ['todo','in_progress','blocked','done'];
const DEV_TEST = ['not_tested','failing','passing'];
const DEV_BY = ['user','claude-bot','claude-organizer'];
const DEV_SEED_PHASES = [
  ['P1','Existing architecture analysis'],['P2','Investment simulation engine'],['P3','Monthly investment simulation (€100 per month)'],
  ['P4','Strategic investment timing'],['P5','Item discovery and monitoring'],['P6','Multi-item portfolio simulation'],
  ['P7','Selling strategies'],['P8','Overall status dashboard'],['P9','Testing and validation'],['P10','Final integration']
];
// [id, phase, title, owner, priority, dependsOn, description, acceptance[], testing[]]
const DEV_SEED_TASKS = [
 ['IB-01','P1','Map the current bot','bot','P0',[],'Document the current modules (runner, strategy, risk, broker paper/live, report Excel, organizer client, backtest), the data files (BTC daily since 2016, 4h, 1h since 2025-01), the fees model (0.09% taker + 0.05% slippage), and what can be extended rather than duplicated.',['A short architecture note is written into the task notes','Every later task names the module it extends'],[]],
 ['IB-02','P1','Data source inventory','bot','P0',['IB-01'],'List what is really available: Revolut X public candles, the list of markets Revolut X offers, local historical CSVs, and candidate discovery sources (public DEX/aggregator APIs) with their rate limits and terms.',['Every data source is labelled live, cached or historical, with limits noted','Assets not tradable on Revolut X are marked "simulation only"'],[]],
 ['IB-03','P2','Reusable simulation engine','bot','P0',['IB-01'],'One engine for all simulations: price series + a schedule of buys and sells; fees, slippage, a ledger of transactions, realized/unrealized P&L. Reproducible (seed, parameters and data version recorded with each result).',['Same inputs always give identical output','Fees and slippage on every fill','Realized + unrealized = total P&L to the cent'],['Unit tests with hand-calculated cases (one buy, buy and sell, several buys)','Regression test pinned to a CSV snapshot']],
 ['IB-04','P2','Transaction ledger','bot','P0',['IB-03'],'Every simulated or paper fill is recorded once, and all P&L is derived from the ledger.',['The dashboard numbers can be recomputed from the ledger alone'],[]],
 ['IB-05','P2','Organizer: contract v2 storage','organizer','P0',[],'Accept and store status v2 fields, simulations and items (contract v2). Backward compatible with v1.',['A v1 report still works unchanged','A v2 report is stored and returned by GET /api/bot','Oversized or bad bodies are rejected with a clear message'],['curl with v1, v2 and malformed bodies against a local server']],
 ['IB-06','P3','Fixed monthly DCA','bot','P0',['IB-03','IB-04'],'€100 on a configurable day each month from a configurable start date for a configurable horizon, in EUR, with a configurable strategy. Outputs: invested, current value, unrealized and realized P&L, return %, and the series over time.',['With BTC history it matches a hand check for 3 sample months','Each result states its data origin'],[]],
 ['IB-07','P3','Value on a chosen date','both','P1',['IB-06','IB-09'],'Bot: past dates = the actual simulated value; future dates = a hypothetical projection with a low/mid/high band and the method named. Organizer: a date picker that reads from the series and the projection, and labels any future value "hypothetical, not a forecast".',['Past dates return exact series values','Future dates always show the band and the label, never a single "expected" number alone'],[]],
 ['IB-08','P4','Timing comparison','bot','P1',['IB-06'],'Compare (1) €100 every month, (2) €100 only when a "favourable" rule is true (unspent money kept as cash), (3) a configurable strategy. Same total money and period for all three.',['Comparison table: strategy, invested, value, P&L, return %, best and worst across several start dates','A plain-language note says why results differ and that favourable moments cannot be predicted reliably'],['Results for at least 3 different start years']],
 ['IB-09','P4','Organizer: simulations view','organizer','P1',['IB-05'],'In the Trading bot widget, a "Simulations" tab: comparison table (best/worst highlighted), capital-growth chart (invested vs value per strategy), data-origin badge, notes.',['Renders correctly with 1 to 5 strategies','Hypothetical parts are visibly marked','Works on a phone (375 px)'],[]],
 ['IB-10','P5','Discovery scanner (paper only)','bot','P1',['IB-02'],'Detect newly listed items, low initial prices, rising volume, positive momentum and growing demand, using the sources from IB-02. Score candidates and keep a watch list. Never trades real money.',['Every item carries its source and first-seen time','Respects rate limits; keeps working when a source is down'],[]],
 ['IB-11','P5','Price monitoring for held items','bot','P1',['IB-10'],'Track the prices of watched and bought items; mark an item "unsellable" when there is no market or liquidity.',['Item state changes are logged','A missing price never silently becomes a zero price'],[]],
 ['IB-12','P6','Portfolio simulation','bot','P1',['IB-03','IB-10','IB-11'],'Buy 10–15 items at €100 each when the entry rule holds. Total invested, number of items, market value, realized, unrealized and total P&L, return %, per-item performance.',['Scenarios include big risers, moderate risers, flat, losers, worthless and unsellable items','Historical results labelled historical, the rest hypothetical'],[]],
 ['IB-13','P6','Organizer: items view','organizer','P1',['IB-05'],'A tab with the item list (state chips, buy price, price now, P&L, targets reached), filters (active, sold, waiting for target, positive, negative, target hit, unsellable), and a per-item mini chart.',['Counts by state match the list','Handles 50 items smoothly on a phone'],[]],
 ['IB-14','P7','Target maths','bot','P1',['IB-03'],'Per item: purchase price, quantity, cost incl. fees, and the price needed for a multiple of the investment (buy and sell fees included). E.g. 50,000× on €100 = €5,000,000. Also the "price reaches €1" target: selling value, gross and net profit, return %.',['Worked examples in the tests: €0.0001 per unit → 1,000,000 units; at €1 ≈ €1,000,000 before fees (≈10,000×); 50,000× from that entry needs €5 per unit plus fees'],[]],
 ['IB-15','P7','Configurable targets per item','bot','P1',['IB-14'],'2×, 5×, 10×, 100×, 50,000×, €1, custom, and an optional stop — independent per item.',['Each item can carry different targets','The first target reached triggers the simulated sale with the reason recorded'],[]],
 ['IB-16','P7','Organizer: target alerts','organizer','P2',['IB-05'],'Bot events of kind "target" become a push plus a bell entry with an item-specific title.',['The same target never notifies twice'],[]],
 ['IB-17','P8','Bot: dashboard metrics','bot','P1',['IB-04'],'Send the contract v2 status fields: realized, unrealized, invested, allocated, available, reserved, withdrawn, count, data origin, config summary.',['allocated + available + reserved = budget (within rounding)'],[]],
 ['IB-18','P8','Organizer: dashboard v2','organizer','P1',['IB-05'],'Per bot: A. P&L (realized, unrealized, total, %, day/week/month/overall from the equity history) · B. Investments · C. Active budget · D. Items by state · E. Charts. Realized and unrealized always shown separately.',['Each section hides itself when its data is missing (v1 bots still look right)','Phone layout checked by screenshot'],[]],
 ['IB-19','P9','Bot test suite','bot','P0',['IB-03','IB-04','IB-05','IB-06','IB-07','IB-08','IB-09','IB-10','IB-11','IB-12','IB-13','IB-14','IB-15','IB-16','IB-17'],'Unit tests for the engine, targets, DCA and timing. A reproducibility test (run twice, compare). A contract test validating a v2 report against the schema.',[],[]],
 ['IB-20','P9','Organizer end-to-end','organizer','P0',['IB-05','IB-09','IB-13','IB-18'],'Local server + a fake bot posting v1 and v2 reports. Check widget screenshots, MCP bot_status, the dev_* tools, the dependency rules and notifications.',[],[]],
 ['IB-21','P10','Live paper run','both','P0',['IB-19','IB-20'],'Run all bots on the PC for 7 days against the deployed Organizer. Check daily that reports are fresh and the numbers agree with the bot\'s Excel report.',['No "Not running" gaps except when the PC was off','The numbers match'],[]],
 ['IB-22','P10','Documentation','both','P1',['IB-21'],'Update the bot README and the Organizer HANDOFF (contract v2, Dev tracker, new MCP tools).',[],[]]
];
function devSeed(){
  const now = Date.now();
  return {
    projects:[{ id:'invest-bot', name:'Investment Bot', color:'#F7931A' }],
    phases: DEV_SEED_PHASES.map(([id,name],i) => ({ id, project:'invest-bot', name, order:i+1 })),
    tasks: DEV_SEED_TASKS.map(([id,phase,title,owner,priority,dependsOn,description,acceptance,testing]) => ({
      id, project:'invest-bot', phase, title, owner, feature:'', priority, dependsOn,
      status:'todo', testStatus:'not_tested', description, objective:'', expected:'', changes:'',
      acceptance, testing, notes:[], updatedAt:now, doneAt:null })),
    log:[{ at:now, task:'*', by:'claude-organizer', what:'Roadmap created from the coordination plan (22 tasks, 10 phases)' }]
  };
}
// Organizer-side tasks finished and tested in this build (2026-11-02). Applied
// once to the tracker (new or already created), as Claude in the Organizer project.
const DEV_ORG_DONE = [
  ['IB-05','Contract v2 storage: v1 report unchanged, v2 status fields, simulations (≤10) and items (≤50) stored per bot apart from the main record; >1 MB → 413, invalid JSON / wrong shapes → 400 with a clear message. Tested with curl on a local server (v1, v2, status-only, 1.6 MB, broken JSON, array body, wrong types, no key) and a restart (data kept).'],
  ['IB-18','Dashboard v2 in the Trading bot widget: A. P&L (realized / unrealized / total, last 24 h, 7 days, 30 days, overall from an hourly value record + the bot\'s equity list), B. investments, C. budget bar (active / reserved / available, in use %), D. items by state, E. charts (value with buys/sells, profit/loss, vs holding). Sections hide without data. Tested with a fake bot (v1 practice + v2 main) at 375 px: no sideways scroll, v1 bot shows only P&L + charts.'],
  ['IB-09','Simulations tab: one chip per simulation, table with best/worst highlighted, capital-growth chart (invested dashed, value solid per strategy), data-origin badge, params, notes; the projection band is labelled "hypothetical, not a forecast". Tested with 1 and 3 strategies at 375 px.'],
  ['IB-13','Items tab: totals, filters with counts (all, active, sold, waiting for target, positive, negative, target hit, unsellable) checked against the list, share of items that reached each target, tap for a price chart with the buy price, details, signals, origin. 50 items render in ~5 ms.'],
  ['IB-16','Bot events of kind "target" → push + bell entry with the bot\'s title; the same event id never notifies twice (re-sent report → notified 0). Tested with the fake bot.'],
  ['IB-20','End-to-end: local server + fake bot posting v1 and v2 reports; widget screenshots at 375 px; MCP bot_status (all bots, contract, counts, day/week/month change); dev_* tools and dependency rules; notifications (trade, alert, target, sim info-only, practice trades quiet); notification taps survive the new-day reload.']
];
const DEV_ORG_NOTES = [
  ['IB-07','Organizer side done (2026-11-02): "Value on a date" picker in Simulations — past dates show the exact simulated value per strategy (last point on or before the date); future dates show the low / middle / high band labelled "hypothetical, not a forecast", or say that no projection was sent. Waiting for the bot side (IB-06) before this task can be done.'],
  ['IB-22','Organizer side done (2026-11-02): HANDOFF.md updated with contract v2, multi-bot storage, Dev tracker and its MCP tools, dashboard/simulations/items views.']
];
function devOrgMarks(dev){
  if(dev.orgMarks === '2026-11-02') return false;
  const now = Date.now();
  for(const [id, note] of DEV_ORG_DONE){
    const t = dev.tasks.find(x => x.id === id); if(!t || t.status === 'done') continue;
    t.testStatus = 'passing'; t.status = 'done'; t.doneAt = now; t.updatedAt = now;
    t.notes.push({ at:now, by:'claude-organizer', text:note });
    devLog(dev, id, 'claude-organizer', 'tests: passing; status: done; note added');
  }
  for(const [id, note] of DEV_ORG_NOTES){
    const t = dev.tasks.find(x => x.id === id); if(!t) continue;
    t.notes.push({ at:now, by:'claude-organizer', text:note }); t.updatedAt = now;
    devLog(dev, id, 'claude-organizer', 'note added');
  }
  dev.orgMarks = '2026-11-02';
  return true;
}
let _devDirty = false;            // the marks above were just applied: the next read saves
function devOf(d){ if(!d.dev || !Array.isArray(d.dev.tasks)) d.dev = devSeed(); if(devOrgMarks(d.dev)) _devDirty = true; return d.dev; }
function devBlockers(dev, t){ return (t.dependsOn||[]).filter(id => { const x = dev.tasks.find(k => k.id===id); return !x || x.status !== 'done'; }); }
function devLog(dev, task, by, what){ dev.log.push({ at:Date.now(), task, by, what }); dev.log = dev.log.slice(-300); }
const devStr = (v, n) => String(v==null?'':v).slice(0, n||2000);
const devList = v => (Array.isArray(v) ? v : (v ? String(v).split(/\n+/) : [])).map(x => devStr(x,500).trim()).filter(Boolean).slice(0,30);
// Applies a change with the rules. Returns { ok, task, blockers?, error?, needsOverride? }.
function devUpdate(dev, id, ch, by, force){
  const t = dev.tasks.find(x => x.id === id);
  if(!t) return { ok:false, error:'No task '+id+'.' };
  by = DEV_BY.includes(by) ? by : 'user';
  const changes = [];
  if(ch.testStatus !== undefined){
    if(!DEV_TEST.includes(ch.testStatus)) return { ok:false, error:'testStatus must be one of '+DEV_TEST.join(', ')+'.' };
    if(ch.testStatus !== t.testStatus){ changes.push('tests: '+t.testStatus+' → '+ch.testStatus); t.testStatus = ch.testStatus; }
  }
  if(ch.status !== undefined && ch.status !== t.status){
    if(!DEV_STATUS.includes(ch.status)) return { ok:false, error:'status must be one of '+DEV_STATUS.join(', ')+'.' };
    if(ch.status === 'in_progress' || ch.status === 'done'){
      const bl = devBlockers(dev, t);
      if(bl.length && !force) return { ok:false, needsOverride:true, blockers:bl, error:'Waiting for '+bl.join(', ')+' — '+(bl.length===1?'it isn’t':'they aren’t')+' done yet.' };
      if(bl.length) changes.push('started before '+bl.join(', ')+' (override)');
    }
    if(ch.status === 'done' && t.testStatus !== 'passing'){
      if(!force) return { ok:false, needsOverride:true, error:'Tests aren’t passing yet ('+t.testStatus.replace('_',' ')+'). Mark the tests passing first.' };
      changes.push('done without passing tests (override)');
    }
    changes.push('status: '+t.status+' → '+ch.status);
    t.status = ch.status;
    t.doneAt = ch.status === 'done' ? Date.now() : null;
    if(ch.status === 'done'){
      // Tasks that were blocked only by finished tasks can go ahead.
      for(const x of dev.tasks) if(x.status==='blocked' && (x.dependsOn||[]).includes(t.id) && !devBlockers(dev, x).length){
        x.status = 'todo'; x.updatedAt = Date.now(); devLog(dev, x.id, by, 'blocked → todo ('+t.id+' is done)');
      }
    }
  }
  for(const k of ['title','description','objective','expected','changes','feature']) if(ch[k] !== undefined){ t[k] = devStr(ch[k], k==='title'?160:4000); changes.push(k+' updated'); }
  for(const k of ['acceptance','testing']) if(ch[k] !== undefined){ t[k] = devList(ch[k]); changes.push(k+' updated'); }
  if(ch.priority !== undefined && ['P0','P1','P2'].includes(ch.priority)){ t.priority = ch.priority; changes.push('priority '+ch.priority); }
  if(ch.note){ t.notes.push({ at:Date.now(), by, text:devStr(ch.note, 4000) }); t.notes = t.notes.slice(-100); changes.push('note added'); }
  if(!changes.length) return { ok:true, task:t, unchanged:true };
  t.updatedAt = Date.now();
  devLog(dev, t.id, by, changes.join('; '));
  return { ok:true, task:t, changes };
}
function devAdd(dev, b, by){
  const title = devStr(b.title, 160).trim(); if(!title) return { ok:false, error:'A title is needed.' };
  const project = dev.projects.some(p => p.id===b.project) ? b.project : dev.projects[0].id;
  const phase = dev.phases.some(p => p.id===b.phase) ? b.phase : (dev.phases[0]||{}).id;
  const pre = project==='invest-bot' ? 'IB-' : String(project).slice(0,3).toUpperCase()+'-';
  const n = Math.max(0, ...dev.tasks.filter(t => t.id.startsWith(pre)).map(t => parseInt(t.id.slice(pre.length))||0)) + 1;
  const t = { id: pre+String(n).padStart(2,'0'), project, phase, title, owner: ['bot','organizer','both'].includes(b.owner)?b.owner:'both',
    feature:devStr(b.feature,200), priority:['P0','P1','P2'].includes(b.priority)?b.priority:'P1',
    dependsOn:(Array.isArray(b.dependsOn)?b.dependsOn:[]).map(String).filter(id => dev.tasks.some(x => x.id===id)),
    status:'todo', testStatus:'not_tested', description:devStr(b.description,4000), objective:devStr(b.objective,4000), expected:devStr(b.expected,4000), changes:devStr(b.changes,4000),
    acceptance:devList(b.acceptance), testing:devList(b.testing), notes:[], updatedAt:Date.now(), doneAt:null };
  dev.tasks.push(t);
  devLog(dev, t.id, DEV_BY.includes(by)?by:'user', 'task added');
  return { ok:true, task:t };
}
function devView(dev){
  const tasks = dev.tasks.map(t => ({ ...t, blockers: devBlockers(dev, t), dependents: dev.tasks.filter(x => (x.dependsOn||[]).includes(t.id)).map(x => x.id) }));
  const phases = dev.phases.slice().sort((a,b)=>a.order-b.order).map(p => {
    const ts = tasks.filter(t => t.phase===p.id), c = { todo:0, in_progress:0, blocked:0, done:0 };
    ts.forEach(t => c[t.status]++);
    return { ...p, total:ts.length, counts:c };
  });
  const current = (phases.find(p => p.total && p.counts.done < p.total) || {}).id || null;
  const next = tasks.filter(t => t.status==='todo' && !t.blockers.length).map(t => t.id);
  return { projects:dev.projects, phases, tasks, current, next, log:dev.log.slice(-60).reverse() };
}
// Pushes to the phone when Claude in the bot project finishes a task or a test fails (info only, not in the bell).
async function devNotify(res, by){
  if(by !== 'claude-bot' || !res.ok || !res.changes) return;
  const t = res.task;
  const done = res.changes.some(c => /status: .* → done/.test(c)), failing = res.changes.some(c => /tests: .* → failing/.test(c));
  if(!done && !failing) return;
  try{ await sendWebPush(done ? '✅ '+t.id+' done: '+t.title : '⚠️ '+t.id+' tests failing', done ? 'Marked done by Claude in the bot project.' : t.title, { dev:t.id, tag:'dev-'+t.id, noBadge:true }, { ttl: 12*3600 }); }catch(e){}
}
app.get('/api/dev', (req, res) => { const d = readData(); const had = !!d.dev; const dev = devOf(d); if(!had || _devDirty){ _devDirty = false; writeData(d); } res.json(devView(dev)); });
app.post('/api/dev/task', (req, res) => {
  const b = req.body || {}; const d = readData(); const dev = devOf(d);
  const r = devUpdate(dev, String(b.id||''), b, 'user', !!b.force);
  if(!r.ok) return res.status(r.needsOverride ? 409 : 400).json(r);
  writeData(d); res.json({ ...r, dev: devView(dev) });
});
app.post('/api/dev/task/add', (req, res) => {
  const d = readData(); const dev = devOf(d);
  const r = devAdd(dev, req.body || {}, 'user');
  if(!r.ok) return res.status(400).json(r);
  writeData(d); res.json({ ...r, dev: devView(dev) });
});

// ═══════════════════════════════════════════════════
// GAMES — personal records only (games themselves aren't saved).
// d.games = { tetris:{ best, lines, at, scoreV, oldBest }, sudoku:{ beginner:{best,at,solved}, advanced, expert },
//            hangman:{ wins, played, en:{ easy:{best,bestStreak,wins,at}, medium, hard }, ro:{…} } }
// ═══════════════════════════════════════════════════
// Blocks scoring version 2 (2026-11-04): drop points were removed, so the best
// score starts again (the old one is kept as oldBest). Most lines stays.
const TB_SCORE_V = 2;
function gamesMigrate(g){
  const t = g.tetris;
  if(t && t.scoreV !== TB_SCORE_V){ if(t.best) t.oldBest = t.best; t.best = 0; delete t.at; t.scoreV = TB_SCORE_V; return true; }
  return false;
}
app.get('/api/games/records', (req, res) => {
  const d = readData(); const g = d.games || {};
  if(gamesMigrate(g)){ d.games = g; writeData(d); }
  res.json(g);
});
app.post('/api/games/records', (req, res) => {
  const b = req.body || {}; const d = readData(); const g = d.games = d.games || {}; const now = new Date().toISOString();
  let newRecord = false;
  if(b.game === 'tetris'){
    const t = g.tetris = g.tetris || { best:0, lines:0, scoreV:TB_SCORE_V };
    gamesMigrate(g);
    const sc = Math.max(0, Math.min(1e8, parseInt(b.score)||0)), ln = Math.max(0, Math.min(1e5, parseInt(b.lines)||0));
    // A score from an old copy of the app (still counting drop points) isn't used for the best score.
    if(+b.v === TB_SCORE_V && sc > (t.best||0)){ t.best = sc; t.at = now; newRecord = true; }
    if(ln > (t.lines||0)){ t.lines = ln; newRecord = true; }
    t.played = (t.played||0) + 1;
  } else if(b.game === 'sudoku' && ['beginner','advanced','expert'].includes(b.level)){
    const sd = g.sudoku = g.sudoku || {}; const r = sd[b.level] = sd[b.level] || {};
    const secs = Math.max(1, Math.min(86400*3, parseInt(b.secs)||0));
    r.solved = (r.solved||0) + 1;
    if(!r.best || secs < r.best){ r.best = secs; r.at = now; newRecord = true; }
  } else if(b.game === 'hangman' && ['en','ro'].includes(b.lang) && ['easy','medium','hard'].includes(b.level)){
    // Hangman: total wins, and per language + level the best round score and best streak.
    const h = g.hangman = g.hangman || { wins:0, played:0 };
    const r = (h[b.lang] = h[b.lang] || {})[b.level] = (h[b.lang][b.level] || {});
    const sc = Math.max(0, Math.min(1e6, parseInt(b.score)||0)), st = Math.max(0, Math.min(1e5, parseInt(b.streak)||0));
    h.played = (h.played||0) + 1;
    if(b.won === true){ h.wins = (h.wins||0) + 1; r.wins = (r.wins||0) + 1; }
    if(sc > (r.best||0)){ r.best = sc; r.at = now; newRecord = true; }
    if(st > (r.bestStreak||0)){ r.bestStreak = st; newRecord = true; }
  } else if(b.game === 'bubbles' && ['easy','medium','hard'].includes(b.level)){
    // Bubbles (Dec 2026): best score per level, and games played.
    const bb = g.bubbles = g.bubbles || { played:0 };
    const r = bb[b.level] = bb[b.level] || {};
    const sc = Math.max(0, Math.min(1e8, parseInt(b.score)||0));
    bb.played = (bb.played||0) + 1;
    if(sc > (r.best||0)){ r.best = sc; r.at = now; newRecord = true; }
  } else if(b.game === 'paper' && ['easy','medium','hard'].includes(b.level)){
    // Paper football against the computer (Dec 2026): won, drawn, played and the biggest win per level.
    const pf = g.paper = g.paper || {}; const r = pf[b.level] = pf[b.level] || { won:0, drawn:0, played:0 };
    const us = Math.max(0, Math.min(99, parseInt(b.us)||0)), them = Math.max(0, Math.min(99, parseInt(b.them)||0));
    r.played++; if(us > them) r.won++; else if(us === them) r.drawn++;
    if(us - them > (r.best||0)){ r.best = us - them; r.at = now; newRecord = true; }
  } else if(b.game === 'tomapan' && ['easy','medium','hard','expert'].includes(b.level)){
    // Țomapan against the computer (Dec 2026): won, drawn, played and the best single round (at most 7 × 20).
    const tm = g.tomapan = g.tomapan || {}; const r = tm[b.level] = tm[b.level] || { won:0, drawn:0, played:0 };
    const us = Math.max(0, Math.min(1400, parseInt(b.us)||0)), them = Math.max(0, Math.min(1400, parseInt(b.them)||0)), rd = Math.max(0, Math.min(140, parseInt(b.round)||0));
    r.played++; if(us > them) r.won++; else if(us === them) r.drawn++;
    if(rd > (r.best||0)){ r.best = rd; r.at = now; newRecord = true; }
  } else if(b.game === 'planes' && ['easy','medium','hard'].includes(b.level) && ['won','drawn','lost'].includes(b.result)){
    // Plane battle against the computer (Dec 2026): won, drawn, played and the fewest shots of a won game per level.
    const pl = g.planes = g.planes || {}; const r = pl[b.level] = pl[b.level] || { won:0, drawn:0, played:0 };
    const n = Math.max(3, Math.min(100, parseInt(b.shots)||100));
    r.played++; if(b.result !== 'lost') r[b.result]++;
    if(b.result === 'won' && (!r.best || n < r.best)){ r.best = n; r.at = now; newRecord = true; }
  } else return res.status(400).json({ error:'Unknown game.' });
  writeData(d);
  res.json({ ok:true, newRecord, records: g });
});
// The widget was opened: the "new" counter starts again from zero (on every device).
app.post('/api/bot/opened', (req, res) => {
  const d = readData(); d.bot = d.bot || {};
  const before = d.bot.openedAt || 0; d.bot.openedAt = Date.now(); writeData(d);
  res.json({ ok:true, before, ...botPublic(d) });
});
app.post('/api/bot/summary', (req, res) => {
  const b = req.body || {}; const d = readData();
  d.bot = d.bot || {}; const s = d.bot.summary = d.bot.summary || {};
  if(typeof b.on === 'boolean') s.on = b.on;
  if(/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time||'')) s.time = b.time;
  writeData(d);
  res.json(botPublic(d));
});
// The key itself: only behind the private unlock.
app.get('/api/bot/key', requirePrivate, (req, res) => { res.json({ key: (readData().settings||{}).botKey || '' }); });
app.post('/api/bot/key', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  d.settings.botKey = crypto.randomBytes(24).toString('hex');
  writeData(d);
  res.json({ key: d.settings.botKey });
});
app.post('/api/bot/key/remove', requirePrivate, (req, res) => {
  const d = readData(); d.settings = d.settings || {};
  delete d.settings.botKey; writeData(d);
  res.json({ ok:true });
});
// Morning summary: one push a day at the chosen time (Bucharest), info only
// — it doesn't go to the bell or the badge.
async function sendBotSummary(force){
  const d = readData(); const b = d.bot;
  if(!b || !botList(d).some(x => x.status) || !(d.settings && d.settings.botKey)) return 0;
  const s = b.summary || {};
  if(!force){
    if(s.on === false) return 0;
    const now = new Date(), hm = String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
    if(hm !== (s.time||'08:00') || s.last === getToday()) return 0;
  }
  const t = botSummaryText(d); if(!t) return 0;
  if(!force){ const cur = readData(); cur.bot = cur.bot || {}; cur.bot.summary = { ...(cur.bot.summary||{}), last:getToday() }; writeData(cur); }
  return sendWebPush(t.title, t.body, { bot:1, tag:'bot-summary', noBadge:true }, { kind:'bsummary', ttl: 6*3600, ...(force ? { always:true } : {}) });
}
app.post('/api/bot/summary/test', async (req, res) => {
  try{ const n = await sendBotSummary(true); res.json({ ok:true, sent:n }); }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});
let _botCron = cron.schedule('* * * * *', async () => {
  try{ await sendBotSummary(false); }catch(e){ console.log('Bot summary failed:', e.message); }
});

// ═══════════════════════════════════════════════════
// NOTIFICATION CENTRE — every reminder that reached a device is kept here
// until it is cleared (or snoozed), separately from the task itself:
// clearing a reminder never ticks the task off. The app's bell and the
// app-icon badge both show how many are still waiting. A reminder stops
// counting on its own when its task is marked Done, the task is deleted
// or moved, or two days after the event.
// ═══════════════════════════════════════════════════
const ALERT_KEEP_MS = 2*24*3600*1000;
function alertEvent(d, a){
  return (a.type==='sport' ? (d.sportEvents||[]) : (d.tasks||[])).find(x => x.id === a.evId) || null;
}
// Trading-bot alerts have no calendar event behind them: they stay until
// cleared or snoozed, and drop out on their own after a week.
const BOT_ALERT_KEEP_MS = 7*24*3600*1000;
function alertState(d, a, now){
  if(a.cleared) return 'cleared';
  if(a.type==='bot'){
    if(now - (a.at||0) > BOT_ALERT_KEEP_MS) return 'old';
    return a.snooze && a.snooze > now ? 'snoozed' : 'active';
  }
  const ev = alertEvent(d, a);
  if(!ev || !matchesDate(ev, a.date)) return 'gone';
  if(a.type!=='sport' && isDoneOn(ev, a.date)) return 'done';
  const st = eventStartMs({ ...ev, date:a.date });
  if(!isNaN(st) && now - st > ALERT_KEEP_MS) return 'old';
  if(a.snooze && a.snooze > now) return 'snoozed';
  return 'active';
}
function alertsList(d){
  const now = Date.now(), active = [], snoozed = [];
  for(const a of (d.alerts||[])){
    const s = alertState(d, a, now); if(s!=='active' && s!=='snoozed') continue;
    if(a.type==='bot'){
      const row = { id:a.id, evId:a.evId, date:a.date, type:'bot', kind:a.kind||'', bot:a.bot||'', ...(a.tab ? { tab:a.tab } : {}), ...(a.item ? { item:a.item } : {}), title:a.title, body:a.body, at:a.at, snooze:a.snooze||0, name:a.title, time:'' };
      (s==='active' ? active : snoozed).push(row);
      continue;
    }
    const ev = alertEvent(d, a);
    const row = { id:a.id, evId:a.evId, date:a.date, type:a.type, mins:a.mins, leave:!!a.leave, title:a.title, body:a.body, at:a.at, snooze:a.snooze||0,
      name: ev.name, time: ev.time||'', group: ev.group||'', color: a.type==='task' ? groupColor(d, ev.group) : null, location: ev.location||'', notes: ev.notes||'',
      competition: ev.competitionName||'', priority: ev.priority||'normal' };
    (s==='active' ? active : snoozed).push(row);
  }
  active.sort((x,y)=>y.at-x.at); snoozed.sort((x,y)=>x.snooze-y.snooze);
  // How many *events* are waiting — two reminders for the same task count once.
  const count = new Set(active.map(a => a.evId+'|'+a.date)).size;
  return { active, snoozed, count };
}
function alertsCount(d){ return alertsList(d).count; }
function recordAlert(d, item, title, body){
  if(!d.alerts) d.alerts = [];
  const ev = item.ev, key = item.key;
  let a = d.alerts.find(x => x.key === key);
  if(!a){ a = { id:'a'+crypto.createHash('sha1').update(key).digest('hex').slice(0,14), key }; d.alerts.push(a); }
  Object.assign(a, { evId:ev.id, date:item.ds, type:ev._type==='sport'?'sport':'task', mins:item.mins, leave:!!item.leave, title, body, at:Date.now(), cleared:0, snooze:0 });
  // Older entries go once they can no longer matter.
  const cut = Date.now() - 10*24*3600*1000;
  d.alerts = d.alerts.filter(x => (x.at||0) > cut && !(x.cleared && x.cleared < Date.now() - 3*24*3600*1000));
  return a;
}
app.get('/api/alerts', (req, res) => { res.json(alertsList(peekData())); });
// Clear: one reminder, every reminder of one event, or everything.
app.post('/api/alerts/clear', (req, res) => {
  const b = req.body || {}; const d = readData(); const now = Date.now(); let n = 0;
  for(const a of (d.alerts||[])){
    if(a.cleared) continue;
    const hit = b.all || (b.ids && b.ids.includes(a.id)) || (b.evId && a.evId===b.evId && (!b.date || a.date===b.date));
    if(hit){ a.cleared = now; n++; }
  }
  writeData(d);
  res.json({ ok:true, cleared:n, ...alertsList(d) });
});
// Snooze an event's reminders: they disappear from the bell and come back
// as one new notification after the chosen time.
app.post('/api/alerts/snooze', (req, res) => {
  const b = req.body || {}; const mins = Math.max(1, Math.min(7*24*60, parseInt(b.mins)||10));
  const d = readData(); const now = Date.now();
  const mine = (d.alerts||[]).filter(a => !a.cleared && a.evId===b.evId && (!b.date || a.date===b.date)).sort((x,y)=>y.at-x.at);
  if(!mine.length) return res.status(404).json({ error:'Nothing to snooze.' });
  mine.forEach((a,i) => { if(i===0) a.snooze = now + mins*60000; else a.cleared = now; });
  writeData(d);
  res.json({ ok:true, until: mine[0].snooze, ...alertsList(d) });
});
// Called by the reminder cron every minute.
async function sendSnoozedAlerts(){
  const d = readData(); const now = Date.now();
  const due = (d.alerts||[]).filter(a => a.snooze && a.snooze <= now && !a.cleared);
  if(!due.length) return;
  for(const a of due){
    a.snooze = 0;
    if(a.type==='bot'){
      if(alertState(d, a, now) !== 'active') continue;
      a.at = now;
      try{ await sendWebPush('🔔 '+a.title, a.body||'', { bot:1, ...(a.tab ? { tab:a.tab } : {}), date:a.date, id:a.evId, tag:'bot-'+a.evId, alertId:a.id, badge: alertsCount(d) }, { kind: a.kind==='shares' ? 'shares' : (BOT_EVENT_KIND[a.kind] || 'bwarn'), ttl: 6*3600, urgency:'high' }); }
      catch(e){ console.log('Snoozed bot alert failed:', e.message); }
      continue;
    }
    const ev = alertEvent(d, a);
    if(!ev || alertState(d, a, now) !== 'active') continue;
    const st = eventStartMs({ ...ev, date:a.date });
    const mins = Math.round((st - now)/60000);
    const when = isNaN(st) ? '' : mins > 0 ? 'Starts '+fmtTime(ev.time)+' (in '+reminderLabel(mins)+')' : (ev.time ? 'Started '+fmtTime(ev.time) : 'Today');
    a.at = now; a.title = '🔔 '+ev.name; a.body = when;
    const tag = 'rem-'+ev.id+'-'+a.date+(a.leave?'-leave':'');
    try{ await sendWebPush(a.title, when + (a.date!==getToday() ? ' · '+a.date : ''), { date:a.date, id:ev.id, tag, alertId:a.id, badge: alertsCount(d) }, { kind: a.leave ? 'leave' : a.type==='sport' ? 'match' : 'task', heldTitle: '🔔 '+ev.name+(ev.time ? ' · '+fmtTime(ev.time) : ''), ttl: mins > 0 ? mins*60 : 6*3600, urgency:'high' }); }
    catch(e){ console.log('Snoozed reminder failed:', e.message); }
  }
  const cur = readData(); cur.alerts = d.alerts; writeData(cur);
}

// ═══════════════════════════════════════════════════
// BIBLE VERSE WALLPAPERS — fetches one reference in three languages:
//   • English: T4T (Translation for Translators, Ellis Deibler, CC BY-SA)
//     from the Free Use Bible API (bible.helloao.org), else ebible.org.
//   • Hebrew: Westminster Leningrad Codex (Old Testament) or Delitzsch
//     (New Testament) from bolls.life, written out in Latin letters here.
//   • Romanian: Cornilescu (VDC) from bolls.life. EDCR is copyrighted and
//     not offered by any free source, so Cornilescu is used.
// Hebrew verse numbers differ from English ones in some chapters; the
// table below maps the common cases.
// ═══════════════════════════════════════════════════
// [USFM, bolls book number, short label, names…] — names are matched
// lower-case with spaces and dots removed.
const VERSE_BOOKS = [
 ['GEN',1,'Gen.','genesis','gen','ge','gn'],['EXO',2,'Exod.','exodus','exod','exo','ex'],['LEV',3,'Lev.','leviticus','lev','le','lv'],
 ['NUM',4,'Num.','numbers','num','nu','nm'],['DEU',5,'Deut.','deuteronomy','deut','deu','dt'],['JOS',6,'Josh.','joshua','josh','jos'],
 ['JDG',7,'Judg.','judges','judg','jdg','jg'],['RUT',8,'Ruth','ruth','rut','ru'],['1SA',9,'1 Sam.','1samuel','1sam','1sa','1sm'],
 ['2SA',10,'2 Sam.','2samuel','2sam','2sa','2sm'],['1KI',11,'1 Kings','1kings','1kgs','1ki','1kg'],['2KI',12,'2 Kings','2kings','2kgs','2ki','2kg'],
 ['1CH',13,'1 Chron.','1chronicles','1chron','1chr','1ch'],['2CH',14,'2 Chron.','2chronicles','2chron','2chr','2ch'],['EZR',15,'Ezra','ezra','ezr'],
 ['NEH',16,'Neh.','nehemiah','neh','ne'],['EST',17,'Esth.','esther','esth','est'],['JOB',18,'Job','job','jb'],
 ['PSA',19,'Ps.','psalms','psalm','psa','ps','pss'],['PRO',20,'Prov.','proverbs','proverb','prov','pro','pr','prv'],['ECC',21,'Eccl.','ecclesiastes','eccles','eccl','ecc','ec','qoh'],
 ['SNG',22,'Song','songofsongs','songofsolomon','song','sos','sng','canticles'],['ISA',23,'Isa.','isaiah','isa','is'],['JER',24,'Jer.','jeremiah','jer','je'],
 ['LAM',25,'Lam.','lamentations','lam','la'],['EZK',26,'Ezek.','ezekiel','ezek','eze','ezk'],['DAN',27,'Dan.','daniel','dan','da','dn'],
 ['HOS',28,'Hos.','hosea','hos','ho'],['JOL',29,'Joel','joel','jl','joe'],['AMO',30,'Amos','amos','amo','am'],['OBA',31,'Obad.','obadiah','obad','oba','ob'],
 ['JON',32,'Jonah','jonah','jon','jnh'],['MIC',33,'Mic.','micah','mic','mi'],['NAM',34,'Nah.','nahum','nah','na'],['HAB',35,'Hab.','habakkuk','hab','hb'],
 ['ZEP',36,'Zeph.','zephaniah','zeph','zep','zp'],['HAG',37,'Hag.','haggai','hag','hg'],['ZEC',38,'Zech.','zechariah','zech','zec','zc'],['MAL',39,'Mal.','malachi','mal','ml'],
 ['MAT',40,'Matt.','matthew','matt','mat','mt'],['MRK',41,'Mark','mark','mrk','mk','mr'],['LUK',42,'Luke','luke','luk','lk'],['JHN',43,'John','john','jhn','jn','joh'],
 ['ACT',44,'Acts','acts','act','ac'],['ROM',45,'Rom.','romans','rom','ro','rm'],['1CO',46,'1 Cor.','1corinthians','1cor','1co'],['2CO',47,'2 Cor.','2corinthians','2cor','2co'],
 ['GAL',48,'Gal.','galatians','gal','ga'],['EPH',49,'Eph.','ephesians','eph','ep'],['PHP',50,'Phil.','philippians','phil','php','pp'],['COL',51,'Col.','colossians','col','co'],
 ['1TH',52,'1 Thess.','1thessalonians','1thess','1thes','1th'],['2TH',53,'2 Thess.','2thessalonians','2thess','2thes','2th'],['1TI',54,'1 Tim.','1timothy','1tim','1ti'],
 ['2TI',55,'2 Tim.','2timothy','2tim','2ti'],['TIT',56,'Titus','titus','tit'],['PHM',57,'Philem.','philemon','philem','phm','phlm'],['HEB',58,'Heb.','hebrews','heb'],
 ['JAS',59,'James','james','jas','jm'],['1PE',60,'1 Pet.','1peter','1pet','1pe','1pt'],['2PE',61,'2 Pet.','2peter','2pet','2pe','2pt'],['1JN',62,'1 John','1john','1jn','1jo'],
 ['2JN',63,'2 John','2john','2jn','2jo'],['3JN',64,'3 John','3john','3jn','3jo'],['JUD',65,'Jude','jude','jud','jd'],['REV',66,'Rev.','revelation','revelations','rev','re','apocalypse']
];
function parseBibleRef(ref){
  let s = String(ref||'').trim().replace(/[–—]/g,'-');
  s = s.replace(/^(i{1,3})\s+(?=[a-z])/i, m => String(m.trim().length)+' ');      // "II Kings" → "2 Kings"
  s = s.replace(/^(first|second|third)\s+/i, m => ({first:'1',second:'2',third:'3'})[m.trim().toLowerCase()]+' ');
  const m = s.match(/^([1-3]?\s*[a-z][a-z .]*?)\s*(\d{1,3})\s*[:.,]\s*(\d{1,3})(?:\s*-\s*(\d{1,3}))?\s*$/i);
  if(!m) return null;
  const key = m[1].toLowerCase().replace(/[\s.]/g,'');
  const b = VERSE_BOOKS.find(x => x.slice(3).includes(key)) || VERSE_BOOKS.find(x => x[3].startsWith(key) && key.length >= 3);
  if(!b) return null;
  const ch = +m[2], v1 = +m[3], v2 = Math.max(v1, +(m[4]||m[3]));
  if(v2 - v1 > 7) return null;
  return { usfm:b[0], num:b[1], ot: b[1] <= 39, ch, v1, v2, label: b[2]+' '+ch+':'+v1+(v2>v1?'-'+v2:'') };
}
// English (KJV-style) → Hebrew numbering: [book, ch, from, to, hebCh, add]
const HEB_VERSE_MAP = [
 ['GEN',31,55,55,32,-54],['GEN',32,1,32,32,1],['EXO',8,1,4,7,25],['EXO',8,5,32,8,-4],['NUM',16,36,50,17,-35],['NUM',17,1,13,17,15],
 ['NUM',29,40,40,30,-39],['NUM',30,1,16,30,1],['DEU',12,32,32,13,-31],['DEU',13,1,18,13,1],['DEU',22,30,30,23,-29],['DEU',23,1,25,23,1],
 ['DEU',29,1,1,28,68],['DEU',29,2,29,29,-1],['1SA',23,29,29,24,-28],['1SA',24,1,22,24,1],['2SA',18,33,33,19,-32],['2SA',19,1,43,19,1],
 ['1KI',4,21,34,5,-20],['1KI',5,1,18,5,14],['2KI',11,21,21,12,-20],['2KI',12,1,21,12,1],['1CH',6,1,15,5,26],['1CH',6,16,81,6,-15],
 ['NEH',4,1,6,3,32],['NEH',4,7,23,4,-6],['JOB',41,1,8,40,24],['JOB',41,9,34,41,-8],['ECC',5,1,1,4,16],['ECC',5,2,20,5,-1],
 ['SNG',6,13,13,7,-12],['SNG',7,1,13,7,1],['ISA',9,1,1,8,22],['ISA',9,2,21,9,-1],['ISA',64,2,12,64,-1],['JER',9,1,1,8,22],['JER',9,2,26,9,-1],
 ['EZK',20,45,49,21,-44],['EZK',21,1,32,21,5],['DAN',4,1,3,3,30],['DAN',4,4,37,4,-3],['DAN',5,31,31,6,-30],['DAN',6,1,28,6,1],
 ['HOS',1,10,11,2,-9],['HOS',2,1,23,2,2],['HOS',11,12,12,12,-11],['HOS',12,1,14,12,1],['HOS',13,16,16,14,-15],['HOS',14,1,9,14,1],
 ['JOL',2,28,32,3,-27],['JOL',3,1,21,4,0],['JON',1,17,17,2,-16],['JON',2,1,10,2,1],['MIC',5,1,1,4,13],['MIC',5,2,15,5,-1],
 ['NAM',1,15,15,2,-14],['NAM',2,1,13,2,1],['ZEC',1,18,21,2,-17],['ZEC',2,1,13,2,4],['MAL',4,1,6,3,18]
];
function hebVerse(r, v){
  for(const m of HEB_VERSE_MAP) if(m[0]===r.usfm && m[1]===r.ch && v>=m[2] && v<=m[3]) return { ch:m[4], v:v+m[5] };
  return { ch:r.ch, v };
}
// ── Hebrew → Latin letters (readable, Israeli-style; no doubled letters) ──
function transliterateHebrew(input){
  const H = String(input||'')
    .replace(/<[^>]+>/g,'')
    .replace(/[֑-ֽֿ֯׀ׅׄ׆]/g,'')   // cantillation, meteg, rafe, paseq…
    .replace(/־/g,'-').replace(/׃/g,'').replace(/[׳]/g,"'").replace(/[״]/g,'"')
    .replace(/ׇ/g,'ָ');                                       // qamats qatan → qamats
  const V = { 'ְ':'@', 'ֱ':'e', 'ֲ':'a', 'ֳ':'o', 'ִ':'i', 'ֵ':'e', 'ֶ':'e', 'ַ':'a', 'ָ':'a', 'ֹ':'o', 'ֺ':'o', 'ֻ':'u' };
  const isL = c => c >= 'א' && c <= 'ת';
  const words = H.split(/(\s+|-|\.|,|;|:)/);
  const out = words.map(w => {
    if(!w || !/[א-ת]/.test(w)) return w;
    // Group into letters with their marks.
    const L = [];
    for(const ch of w){
      if(isL(ch)) L.push({ c:ch, dag:false, shin:null, v:'' });
      else if(L.length){
        const x = L[L.length-1];
        if(ch === 'ּ') x.dag = true;
        else if(ch === 'ׁ') x.shin = 'sh'; else if(ch === 'ׂ') x.shin = 's';
        else if(V[ch]) x.v = x.v ? x.v : V[ch];
      }
    }
    // God's name is read "Adonai" (or "Elohim" when pointed that way).
    const cons = L.map(x=>x.c).join('');
    const yhwh = cons.match(/^([ובלמכהש]?)יהוה$/);
    if(yhwh){ const pre = yhwh[1] ? transliterateHebrew(w.slice(0, w.indexOf('י'))).replace(/[.-]$/,'') : ''; const elo = L.some(x=>x.c==='ה' && x.v==='i'); return pre+(elo?'Elohim':'Adonai'); }
    let s = ''; let prevSilentShva = false;
    for(let i=0;i<L.length;i++){
      const x = L[i], nx = L[i+1], pv = L[i-1], first = i===0, last = i===L.length-1;
      let c = '';
      switch(x.c){
        case 'א': case 'ע': { const voweled = (x.v && x.v!=='@') || !!(nx && nx.c==='ו' && (nx.dag || nx.v==='o')); c = (!first && voweled && /[aeiou]$/.test(s)) ? "'" : ''; break; }
        case 'ב': c = x.dag || first ? 'b' : 'v'; break;
        case 'ג': c='g'; break; case 'ד': c='d'; break;
        case 'ה': c = (last && !x.v && !x.dag && /[aeiou]$/.test(s) && s.length>1 && /a$/.test(s)) ? 'h' : (last && !x.v ? 'h' : 'h'); break;
        case 'ו':
          if(x.dag && !x.v){ s += 'u'; prevSilentShva=false; continue; }                       // shureq
          if(x.v==='o' && pv && !pv.v){ s += 'o'; prevSilentShva=false; continue; }           // holam male
          if(!x.v && pv && pv.v==='o'){ continue; }                                          // written after a holam
          c = 'v'; break;
        case 'ז': c='z'; break; case 'ח': c='ch'; break; case 'ט': c='t'; break;
        case 'י':
          if(!x.v && !x.dag && pv && pv.v==='i') continue;                                   // i written with yod
          if(!x.v && !x.dag && pv && pv.v==='e'){ if(!/ei$/.test(s)) s += 'i'; continue; }     // tsere + yod → ei
          if(!x.v && !x.dag && nx && nx.c==='\u05D5' && !nx.v && !nx.dag && i===L.length-2) continue;   // -ָיו is read "-av": panav
          if(!x.v && !x.dag && pv && (pv.v==='a' || pv.v==='o' || pv.v==='u')){ s += 'i'; continue; }
          c = 'y'; break;
        case 'כ': case 'ך': c = x.dag || first ? 'k' : 'ch'; break;
        case 'ל': c='l'; break; case 'מ': case 'ם': c='m'; break; case 'נ': case 'ן': c='n'; break;
        case 'ס': c='s'; break;
        case 'פ': case 'ף': c = x.dag || first ? 'p' : 'f'; break;
        case 'צ': case 'ץ': c='tz'; break; case 'ק': c='k'; break; case 'ר': c='r'; break;
        case 'ש': c = x.shin==='s' ? 's' : 'sh'; break; case 'ת': c='t'; break;
      }
      // Furtive patah under a final het/ayin/he is said before it: ruach.
      if(last && x.v==='a' && /[חעה]/.test(x.c)){ s += 'a'+c; continue; }
      s += c;
      if(x.v==='@'){
        // Vocal shva at the start of a word, after a silent shva, or under a doubled letter.
        // …and before the ending ־ךָ ("-echa": yevarechecha, veyishmerecha), as it's commonly read.
        const beforeKha = !!nx && nx.c==='\u05DA' && nx.v==='a' && i===L.length-2;
        const vocal = !last && (first || prevSilentShva || beforeKha || (x.dag && !first && !!pv && !!pv.v && pv.v!=='@'));
        if(vocal){ s += 'e'; prevSilentShva = false; } else prevSilentShva = true;
      } else { s += x.v; prevSilentShva = false; }
      if(x.c==='ו' && first && x.v==='@'){ /* ve- */ }
    }
    s = s.replace(/'+/g,"'").replace(/^'/,'');
    return /^(v|u|ha|le|be|ke|me|she|ve)?eloh/.test(s) ? s.replace(/eloh/,'Eloh') : s;
  });
  let r = out.join('').replace(/\s+/g,' ').replace(/\s+([.,;:])/g,'$1').trim();
  r = r.replace(/(^|[.!?]\s+)([a-z])/g, (m,a,b)=>a+b.toUpperCase());
  return r;
}
// ── fetching (cached per chapter) ──
const _bibleCache = new Map();
async function bibleFetchJson(url){
  if(_bibleCache.has(url)) return _bibleCache.get(url);
  const ctl = new AbortController(); const t = setTimeout(()=>ctl.abort(), 12000);
  try{
    const r = await fetch(url, { signal: ctl.signal, headers:{ 'User-Agent':'PersonalOrganizer/1.0' } });
    if(!r.ok) throw new Error('HTTP '+r.status);
    const ct = r.headers.get('content-type')||'';
    const v = ct.includes('json') || /\.json(\?|$)/.test(url) || url.includes('bolls.life') ? await r.json() : await r.text();
    _bibleCache.set(url, v); if(_bibleCache.size > 250) _bibleCache.delete(_bibleCache.keys().next().value);
    return v;
  } finally { clearTimeout(t); }
}
const BIBLE_HELLOAO = 'https://bible.helloao.org';
const BIBLE_BOLLS = 'https://bolls.life';
const BIBLE_EBIBLE = 'https://ebible.org';
let _t4tId = null;
async function t4tId(){
  if(_t4tId) return _t4tId;
  const list = await bibleFetchJson(BIBLE_HELLOAO+'/api/available_translations.json');
  const arr = (list && (list.translations || list)) || [];
  const hit = arr.find(t => /t4t/i.test(t.id||'')) || arr.find(t => /translation for translators/i.test((t.name||'')+' '+(t.englishName||'')));
  if(!hit) throw new Error('T4T not listed');
  return (_t4tId = hit.id);
}
function cleanT4T(t){
  return String(t||'')
    .replace(/\[[A-Z]{2,5}(?:,\s*[A-Z]{2,5})*\]/g,'')          // [MET], [RHQ] translator codes
    .replace(/\(OR,[^)]*\)/g,'')                             // alternative renderings
    .replace(/[◄►]/g,'')
    .replace(/[ \t]+/g,' ').replace(/ +([,.;:!?’”])/g,'$1').replace(/\n /g,'\n').replace(/ \n/g,'\n').trim();
}
async function englishT4T(r){
  try{
    const id = await t4tId();
    const j = await bibleFetchJson(BIBLE_HELLOAO+'/api/'+id+'/'+r.usfm+'/'+r.ch+'.json');
    const lines = [];
    for(const it of ((j.chapter||{}).content||[])){
      if(it.type!=='verse' || it.number < r.v1 || it.number > r.v2) continue;
      let cur = '';
      const flush = () => { if(cur.trim()) lines.push(cur.trim()); cur=''; };
      for(const c of (it.content||[])){
        if(typeof c === 'string') cur += c;
        else if(c && typeof c.text === 'string'){ if(c.poem) flush(); cur += c.text; }
        else if(c && c.lineBreak) flush();
      }
      flush();
    }
    if(!lines.length) throw new Error('verse not found');
    return cleanT4T(lines.join('\n'));
  }catch(e){
    // ebible.org chapter page: <span class="verse" id="V9">9&#160;</span>…
    const pad = r.usfm==='PSA' ? String(r.ch).padStart(3,'0') : String(r.ch).padStart(2,'0');
    const html = await bibleFetchJson(BIBLE_EBIBLE+'/eng-t4t/'+r.usfm+pad+'.htm');
    let body = String(html);
    const cut = body.search(/<div class=["']footnote|<ul class=["']tnav|<div class=["']copyright|<div class=["']pageFooter/i);
    if(cut > 0) body = body.slice(0, cut);
    body = body.replace(/<a [^>]*class=["']notemark[^>]*>[\s\S]*?<\/a>/gi,'').replace(/<span class=["']popup[^>]*>[\s\S]*?<\/span>/gi,'');
    const parts = body.split(/<span class=["']verse["'] id=["']V(\d+)["'][^>]*>[\s\S]*?<\/span>/i);
    const lines = [];
    for(let i=1;i<parts.length;i+=2){
      const v = +parts[i]; if(v < r.v1 || v > r.v2) continue;
      const txt = parts[i+1].replace(/<\/div>\s*<div[^>]*>/gi,'\n').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]+>/g,'')
        .replace(/&#160;|&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&#(\d+);/g,(m,n)=>String.fromCharCode(+n)).replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
      txt.split('\n').map(x=>x.trim()).filter(Boolean).forEach(x=>lines.push(x));
    }
    if(!lines.length) throw new Error('English verse not found');
    return cleanT4T(lines.join('\n'));
  }
}
function stripBolls(t){ return String(t||'').replace(/<sup>[\s\S]*?<\/sup>/gi,'').replace(/<S>\d+<\/S>/g,'').replace(/<br\s*\/?>/gi,' ').replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim(); }
async function bollsChapter(tr, book, ch){
  const arr = await bibleFetchJson(BIBLE_BOLLS+'/get-text/'+tr+'/'+book+'/'+ch+'/');
  return Array.isArray(arr) ? arr : [];
}
// Standard Cornilescu (1924) from getBible; bolls.life only has the later
// "literal" Cornilescu edition, which reads differently, so it's a fallback.
const BIBLE_GETBIBLE = 'https://api.getbible.net';
async function romanianVDC(r){
  try{
    const j = await bibleFetchJson(BIBLE_GETBIBLE+'/v2/cornilescu/'+r.num+'/'+r.ch+'.json');
    const arr = (j && j.verses) || [];
    const vs = arr.filter(x => x.verse >= r.v1 && x.verse <= r.v2).map(x => String(x.text||'').replace(/\s+/g,' ').trim());
    if(vs.length) return { text: vs.join(' '), count: arr.length };
  }catch(e){}
  const arr = await bollsChapter('VDCL', r.num, r.ch);
  const vs = arr.filter(x => x.verse >= r.v1 && x.verse <= r.v2).map(x => stripBolls(x.text));
  if(!vs.length) throw new Error('Romanian verse not found');
  return { text: vs.join(' '), count: arr.length };
}
async function hebrewTranslit(r, roCount){
  const tr = r.ot ? 'WLC' : 'DHNT';
  const out = [];
  for(let v=r.v1; v<=r.v2; v++){
    let m = hebVerse(r, v);
    let arr = await bollsChapter(tr, r.num, m.ch);
    // Psalm titles count as verse 1 in Hebrew: shift by the difference.
    if(r.usfm==='PSA' && m.ch===r.ch && roCount && arr.length > roCount) m = { ch:m.ch, v: v + (arr.length - roCount) };
    const hit = arr.find(x => x.verse === m.v);
    if(hit) out.push(stripBolls(hit.text));
  }
  if(!out.length) throw new Error('Hebrew verse not found');
  const heb = out.join(' ');
  // The Hebrew itself is shown with vowels but without the chanting marks.
  // Hebrew letters with vowel points, without the chanting marks (and the
  // paseq divider), e.g. יֵשׁוּעַ. The Latin-letter version is kept as heLatin.
  return { hebrew: heb.replace(/[\u0591-\u05AF\u05BD\u05C0]/g,'').replace(/\s+/g,' ').trim(), text: transliterateHebrew(heb) };
}
app.get('/api/verse', async (req, res) => {
  const r = parseBibleRef(req.query.ref);
  if(!r) return res.status(400).json({ error:'I couldn’t read that reference — try e.g. “Prov 12:9” or “John 3:16-17”.' });
  const out = { ref: r.label, book: r.usfm, en:null, he:null, ro:null, errors:{} };
  const [en, ro] = await Promise.allSettled([ englishT4T(r), romanianVDC(r) ]);
  if(en.status==='fulfilled') out.en = en.value; else out.errors.en = 'English (T4T) unavailable right now';
  if(ro.status==='fulfilled') out.ro = ro.value.text; else out.errors.ro = 'Romanian (Cornilescu) unavailable right now';
  try{ const he = await hebrewTranslit(r, ro.status==='fulfilled' ? ro.value.count : 0); out.he = he.hebrew; out.hebrew = he.hebrew; out.heLatin = he.text; }
  catch(e){ out.errors.he = 'Hebrew unavailable right now'; }
  if(!out.en && !out.ro && !out.he) return res.status(502).json({ error:'Couldn’t reach the Bible sources — check the connection and try again.', ref:r.label });
  res.json(out);
});

// ═══════════════════════════════════════════════════
// MY SHARES (Dec 2026): real shares bought in Revolut, typed in by hand and only TRACKED.
// Nothing here buys or sells, and no bot can see it. Prices: Yahoo Finance (free, no key,
// the same source the bots use), kept in memory only — never saved in Upstash. d.shares is
// saved only when he changes something or an alert fires / re-arms (lazily).
// d.shares = { holdings:[{ id, symbol, name, exchange, currency, type, lots:[], sold:[], alerts:[], lastAlertDay }] }
// ═══════════════════════════════════════════════════
const SH_YH = 'https://query1.finance.yahoo.com';
const SH_OPEN_MS = 5*60*1000, SH_CLOSED_MS = 60*60*1000;
const _shQuotes = new Map(), _shHist = new Map(), _shSearch = new Map();
const SH_KINDS = { mine:['up','down'], level:['up','down'], day:['up','down','either'], start:['up','down','either'], value:['up','down'] };
async function shYahoo(path){
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try{
    const r = await fetch(SH_YH + path, { signal: ctl.signal, headers:{ 'User-Agent':'Mozilla/5.0 (personal-organizer; share prices)', 'Accept':'application/json' } });
    if(!r.ok) throw new Error(r.status === 404 ? 'That share was not found.' : 'The price service answered ' + r.status + '.');
    return await r.json();
  }catch(e){ throw new Error(e.name === 'AbortError' ? 'The price service took too long to answer.' : e.message); }
  finally{ clearTimeout(t); }
}
const shSym = s => String(s||'').trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g,'').slice(0,20);
function shQuoteFromChart(j){
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if(!r || !r.meta) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'No price for that share.');
  const m = r.meta, reg = (m.currentTradingPeriod && m.currentTradingPeriod.regular) || {};
  const price = +m.regularMarketPrice, prev = +(m.chartPreviousClose ?? m.previousClose);
  if(!isFinite(price) || price <= 0) throw new Error('No price for that share right now.');
  const now = Date.now()/1000;
  return { price, prev: isFinite(prev) && prev > 0 ? prev : null, currency: m.currency || 'USD',
    exchange: m.fullExchangeName || m.exchangeName || '', name: m.longName || m.shortName || m.symbol,
    time: m.regularMarketTime ? m.regularMarketTime*1000 : Date.now(),
    open: !!(reg.start && reg.end && now >= reg.start && now < reg.end), start: reg.start || null, tz: m.exchangeTimezoneName || '' };
}
// One quote per share: every 5 min while its market is open, else hourly (and once just after
// the usual opening time), whoever asks — the page, the alert check or the connector.
function shQuoteTtl(q){
  if(q.open) return SH_OPEN_MS;
  if(q.start){ let next = q.start*1000; while(next <= Date.now()) next += 24*3600*1000; return Math.min(SH_CLOSED_MS, Math.max(60*1000, next - Date.now() + 30*1000)); }
  return SH_CLOSED_MS;
}
async function shQuote(sym){
  const c = _shQuotes.get(sym);
  if(c && c.q && Date.now() - c.at < shQuoteTtl(c.q)) return c.q;
  if(c && !c.q && Date.now() - c.at < 5*60*1000) throw new Error(c.err);
  try{
    const q = shQuoteFromChart(await shYahoo('/v8/finance/chart/' + encodeURIComponent(sym) + '?range=1d&interval=5m'));
    _shQuotes.set(sym, { at: Date.now(), q });
    return q;
  }catch(e){
    if(c && c.q){ _shQuotes.set(sym, { at: Date.now() - shQuoteTtl(c.q) + 5*60*1000, q: c.q }); return { ...c.q, stale: true }; }  // keep the last good price, try again in 5 min
    _shQuotes.set(sym, { at: Date.now(), err: e.message }); throw e;
  }
}
async function shSearch(q){
  const key = String(q||'').trim().toLowerCase().slice(0,60);
  if(key.length < 1) return [];
  const c = _shSearch.get(key); if(c && Date.now() - c.at < 10*60*1000) return c.list;
  const j = await shYahoo('/v1/finance/search?q=' + encodeURIComponent(key) + '&quotesCount=8&newsCount=0&listsCount=0');
  const list = ((j && j.quotes) || []).filter(x => x.symbol && ['EQUITY','ETF'].includes(x.quoteType))
    .map(x => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || '', type: x.quoteType === 'ETF' ? 'fund' : 'share' }));
  _shSearch.set(key, { at: Date.now(), list }); if(_shSearch.size > 50) _shSearch.delete(_shSearch.keys().next().value);
  return list;
}
const SH_RANGES = { '1d':['1d','5m',10], '1w':['5d','30m',30], '1m':['1mo','1d',60], '1y':['1y','1d',60] };
async function shHistory(sym, range, since){
  let path, ttl;
  if(SH_RANGES[range]){ const [r, i, m] = SH_RANGES[range]; path = '?range='+r+'&interval='+i; ttl = m*60*1000; }
  else { const p1 = Math.floor((Date.parse(since+'T00:00:00Z') || Date.now()-365*86400000)/1000) - 3*86400;
         path = '?period1='+p1+'&period2='+Math.floor(Date.now()/1000)+'&interval='+(Date.now()/1000 - p1 > 3*365*86400 ? '1wk' : '1d'); ttl = 60*60*1000; }
  const key = sym+'|'+path.replace(/period2=\d+/,'');
  const c = _shHist.get(key); if(c && Date.now() - c.at < ttl) return c.pts;
  const j = await shYahoo('/v8/finance/chart/' + encodeURIComponent(sym) + path);
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  const ts = (r && r.timestamp) || [], cl = (r && r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close) || [];
  const pts = []; ts.forEach((t, i) => { const v = cl[i]; if(v != null && isFinite(v) && v > 0) pts.push({ t, v: +v }); });
  _shHist.set(key, { at: Date.now(), pts }); if(_shHist.size > 40) _shHist.delete(_shHist.keys().next().value);
  return pts;
}
// € per one unit of the share's currency (BNR / ECB rates the app already has). GBp = pence.
async function shEurPer(cur){
  if(!cur || cur === 'EUR') return 1;
  try{ const fx = await bnrRates(); const pence = cur === 'GBp' || cur === 'GBX';
       const v = fxConvert(fx, 1, pence ? 'GBP' : String(cur).toUpperCase(), 'EUR'); return v == null ? null : (pence ? v/100 : v); }
  catch(e){ return null; }
}
const shR = (v, n) => v == null || !isFinite(v) ? null : Math.round(v * Math.pow(10, n == null ? 2 : n)) / Math.pow(10, n == null ? 2 : n);
// The maths, in the share's own currency. Average price = price paid only (as Revolut shows it);
// fees are taken off the gain/loss. Fees in € become the share's currency at today's rate.
function shCalc(h, q, eurPer){
  const lots = h.lots || [], sold = h.sold || [];
  const feeCur = x => !x.fees ? 0 : (x.feesCur && x.feesCur !== h.currency ? (eurPer ? x.fees / eurPer : 0) : x.fees);
  const bought = lots.reduce((s, x) => s + x.shares, 0), soldN = sold.reduce((s, x) => s + x.shares, 0);
  const held = Math.max(0, bought - soldN);
  const avg = bought ? lots.reduce((s, x) => s + x.shares * x.price, 0) / bought : null;
  const buyFees = lots.reduce((s, x) => s + feeCur(x), 0), sellFees = sold.reduce((s, x) => s + feeCur(x), 0);
  const openFees = bought ? buyFees * held / bought : 0;
  const realised = sold.length ? sold.reduce((s, x) => s + x.shares * (x.price - avg), 0) - sellFees - (bought ? buyFees * soldN / bought : 0) : 0;
  const out = { held: shR(held, 6), avg: shR(avg, 4), bought: shR(bought, 6), cost: shR(held * (avg||0) + openFees), fees: shR(buyFees + sellFees), realised: shR(realised), eurPer };
  if(q){
    const value = held * q.price, gain = value - held * (avg||0) - openFees;
    Object.assign(out, { price: q.price, prev: q.prev, dayPct: q.prev ? shR((q.price / q.prev - 1) * 100) : null, dayAbs: q.prev ? shR(held * (q.price - q.prev)) : null,
      value: shR(value), gain: shR(gain), gainPct: (held * (avg||0) + openFees) > 0 ? shR(gain / (held * (avg||0) + openFees) * 100) : null,
      fromAvgPct: avg ? shR((q.price / avg - 1) * 100) : null, open: q.open, time: q.time, stale: !!q.stale });
    if(eurPer){ out.valueEur = shR(value * eurPer); out.gainEur = shR(gain * eurPer); out.dayEur = out.dayAbs == null ? null : shR(out.dayAbs * eurPer); }
  }
  if(eurPer) out.realisedEur = shR(realised * eurPer);
  return out;
}
const SH_SIGN = { USD:'$', EUR:'€', GBP:'£', GBp:'p', CHF:'CHF ', JPY:'¥', CAD:'C$' };
function shMoney(v, cur){ if(v == null) return '–'; const s = SH_SIGN[cur]; const n = Math.abs(v) >= 1000 ? v.toLocaleString('en-GB',{maximumFractionDigits:0}) : v.toFixed(2);
  return cur === 'GBp' ? n + 'p' : s ? s + n : n + ' ' + cur; }
const shPctTxt = v => { const a = Math.abs(v); return (a >= 10 ? Math.round(a) : Math.round(a*10)/10) + '%'; };
// Is this alert's condition met (hit) or well clear of it again (rearm)?
function shAlertCheck(a, h, c){
  const pctKind = ['mine','day','start'].includes(a.kind), mg = a.margin == null ? 2 : a.margin;
  let x;
  if(a.kind === 'mine') x = c.fromAvgPct;
  else if(a.kind === 'level') x = c.price;
  else if(a.kind === 'day') x = c.dayPct;
  else if(a.kind === 'start') x = a.startPrice ? (c.price / a.startPrice - 1) * 100 : null;
  else if(a.kind === 'value') x = c.held > 0 ? c.valueEur : null;
  if(x == null || !isFinite(x)) return { x: null, hit: false, rearm: false };
  const v = a.value;
  if(pctKind){
    if(a.dir === 'up') return { x, hit: x >= v, rearm: x < v - mg };
    if(a.dir === 'down') return { x, hit: x <= -v, rearm: x > -v + mg };
    return { x, hit: Math.abs(x) >= v, rearm: Math.abs(x) < v - mg };
  }
  if(a.dir === 'up') return { x, hit: x >= v, rearm: x < v * (1 - mg/100) };
  return { x, hit: x <= v, rearm: x > v * (1 + mg/100) };
}
function shAlertText(a, h, c, x){
  const nm = h.name || h.symbol, cur = h.currency, P = v => shMoney(v, cur), up = a.kind === 'level' || a.kind === 'value' ? a.dir === 'up' : x >= 0;
  let title;
  if(a.kind === 'mine') title = nm + ' is ' + (up ? 'up ' : 'down ') + shPctTxt(x) + ' from your price (' + P(c.avg) + ' → ' + P(c.price) + ')';
  else if(a.kind === 'level') title = nm + ' went ' + (up ? 'above ' : 'below ') + P(a.value) + ' (now ' + P(c.price) + ')';
  else if(a.kind === 'day') title = nm + (up ? ' rose ' : ' fell ') + shPctTxt(x) + ' today (' + P(c.prev) + ' → ' + P(c.price) + ')';
  else if(a.kind === 'start') title = nm + ' is ' + (up ? 'up ' : 'down ') + shPctTxt(x) + ' since you set this alert (' + P(a.startPrice) + ' → ' + P(c.price) + ')';
  else title = 'Your ' + nm + ' shares are worth ' + shMoney(c.valueEur, 'EUR') + (up ? ' (more than ' : ' (less than ') + shMoney(a.value, 'EUR') + ')';
  const held = c.held > 0 ? 'Your ' + (+c.held).toLocaleString('en-GB',{maximumFractionDigits:6}) + ' share' + (c.held === 1 ? '' : 's') + ': ' + (c.valueEur != null ? shMoney(c.valueEur, 'EUR') : P(c.value)) + '.' : '';
  return { title, body: [held, a.name ? '“' + a.name + '”' : ''].filter(Boolean).join(' ') };
}
function shRecordBell(d, h, alertId, t){
  const evId = 'sh-' + alertId + '-' + Date.now().toString(36);
  const a = recordAlert(d, { ev:{ id:evId, _type:'task' }, key:evId, ds:getToday(), mins:0 }, t.title.slice(0,120), t.body.slice(0,300));
  a.type = 'bot'; a.kind = 'shares'; a.tab = 'shares'; a.item = h.id;
  return a;
}
async function shPush(a){
  return sendWebPush(a.title, a.body, { bot:1, kind:'shares', tab:'shares', item:a.item, date:a.date, id:a.evId, tag:'shares-'+a.item, alertId:a.id, badge: alertsCount(readData()) }, { ttl: 6*3600, urgency:'high' });
}
// Every minute: only holdings with an alert switched on; quotes come from the memory cache.
let _shChecking = false;
async function sharesCheck(){
  if(_shChecking) return { fired: 0 };
  _shChecking = true;
  try{
    const hs = ((peekData().shares || {}).holdings || []).filter(h => (h.alerts||[]).some(a => a.on));
    if(!hs.length) return { fired: 0 };
    const plan = [];
    for(const h of hs){
      let q; try{ q = await shQuote(h.symbol); }catch(e){ continue; }
      if(q.stale) continue;                                     // never alert on an old price
      const c = shCalc(h, q, await shEurPer(h.currency));
      for(const a of h.alerts){
        if(!a.on) continue;
        const r = shAlertCheck(a, h, c);
        if(a.armed === false){ if(r.rearm) plan.push({ hid: h.id, aid: a.id, rearm: true }); continue; }
        if(!r.hit) continue;
        if(a.marketOnly !== false && !q.open) continue;
        if(a.oncePerDay !== false && h.lastAlertDay === getToday()) continue;
        if(plan.some(p => p.hid === h.id && p.fire && a.oncePerDay !== false)) continue;
        plan.push({ hid: h.id, aid: a.id, fire: true, text: shAlertText(a, h, c, r.x) });
      }
    }
    if(!plan.length) return { fired: 0 };
    const d = readData(), made = [];
    for(const p of plan){
      const h = ((d.shares||{}).holdings||[]).find(x => x.id === p.hid), a = h && (h.alerts||[]).find(x => x.id === p.aid);
      if(!a) continue;
      if(p.rearm){ a.armed = true; continue; }
      a.lastFiredAt = Date.now(); h.lastAlertDay = getToday();
      if(a.mode === 'once') a.on = false; else a.armed = false;
      made.push(shRecordBell(d, h, a.id, p.text));
    }
    writeData(d, { lazy: !made.length });
    for(const a of made){ try{ await shPush(a); }catch(e){ console.log('Shares alert push failed:', e.message); } }
    return { fired: made.length };
  } finally { _shChecking = false; }
}
let _sharesCron = cron.schedule('* * * * *', async () => {
  try{ await sharesCheck(); }catch(e){ console.log('Shares check failed:', e.message); }
});
// What the page and the connector see.
async function sharesView(d){
  const hs = (d.shares && d.shares.holdings) || [];
  const out = [], tot = { valueEur: 0, gainEur: 0, dayEur: 0, realisedEur: 0, missing: 0 };
  await Promise.all(hs.map(async h => {
    let q = null, err = null; try{ q = await shQuote(h.symbol); }catch(e){ err = friendlyError(e); }
    const eurPer = await shEurPer(h.currency), c = shCalc(h, q, eurPer);
    if(c.held > 0){ if(c.valueEur != null){ tot.valueEur += c.valueEur; tot.gainEur += c.gainEur; tot.dayEur += c.dayEur || 0; } else tot.missing++; }
    if(c.realisedEur != null) tot.realisedEur += c.realisedEur;
    out.push({ id: h.id, symbol: h.symbol, name: h.name, exchange: h.exchange, currency: h.currency, type: h.type || 'share',
      lots: h.lots || [], sold: h.sold || [], alerts: (h.alerts || []).map(a => ({ ...a })), lastAlertDay: h.lastAlertDay || null, calc: c, error: err });
  }));
  out.sort((a, b) => hs.findIndex(x => x.id === a.id) - hs.findIndex(x => x.id === b.id));
  for(const k of ['valueEur','gainEur','dayEur','realisedEur']) tot[k] = shR(tot[k]);
  const fx = _fxCache && _fxCache.data ? { date: _fxCache.data.date, source: _fxCache.data.source } : null;
  return { holdings: out, totals: tot, fx, at: Date.now() };
}
app.get('/api/shares', async (req, res) => {
  try{ res.json(await sharesView(peekData())); }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});
app.get('/api/shares/search', async (req, res) => {
  try{ res.json({ results: await shSearch(req.query.q) }); }catch(e){ res.status(502).json({ error: friendlyError(e) }); }
});
app.get('/api/shares/chart', async (req, res) => {
  try{
    const h = (((peekData().shares || {}).holdings) || []).find(x => x.id === req.query.id);
    if(!h) return res.status(404).json({ error: 'That share is not in your list.' });
    const range = ['1d','1w','1m','1y','all'].includes(req.query.range) ? req.query.range : '1m';
    const first = (h.lots || []).map(x => x.date).sort()[0];
    res.json({ range, points: await shHistory(h.symbol, range, first), currency: h.currency });
  }catch(e){ res.status(502).json({ error: friendlyError(e) }); }
});
// Changes: one route per kind of change. Every change saves at once (his own edit).
const shNum = (v, min, max) => { const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : +v; return isFinite(n) && n >= min && n <= max ? n : null; };
const shId = p => p + crypto.randomBytes(5).toString('hex');
function shDate(v){ const s = String(v||''); if(!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s+'T12:00:00Z'))) return null; return s > getToday() ? null : s; }
function shLotIn(b, h, sale){
  const shares = shNum(b.shares, 0.000001, 1e7), price = shNum(b.price, 0.000001, 1e7), date = shDate(b.date);
  if(shares == null) return { error: 'How many shares? Type a number above 0, e.g. 2.5.' };
  if(price == null) return { error: 'Type the price per share' + (sale ? ' you sold at' : ' you paid') + ', e.g. 182.40.' };
  if(!date) return { error: 'Choose the date' + (sale ? ' you sold' : ' you bought') + ' (not in the future).' };
  const fees = b.fees === '' || b.fees == null ? 0 : shNum(b.fees, 0, 1e6);
  if(fees == null) return { error: 'Fees must be a number (0 if none).' };
  const feesCur = b.feesCur === 'EUR' ? 'EUR' : h.currency;
  return { lot: { id: b.id && /^[a-z0-9]{4,20}$/.test(b.id) ? b.id : shId(sale ? 's' : 'l'), shares, price, date, fees, feesCur, note: String(b.note||'').trim().slice(0,200) } };
}
function shHeldOk(h){ const bought = (h.lots||[]).reduce((s,x)=>s+x.shares,0), sold = (h.sold||[]).reduce((s,x)=>s+x.shares,0); return sold <= bought + 1e-9; }
async function shAlertIn(b, h){
  const kind = String(b.kind||''); if(!SH_KINDS[kind]) return { error: 'Choose what the alert watches.' };
  const dir = SH_KINDS[kind].includes(b.dir) ? b.dir : null; if(!dir) return { error: 'Choose up, down' + (SH_KINDS[kind].includes('either') ? ' or either way' : '') + '.' };
  const pct = ['mine','day','start'].includes(kind);
  const value = shNum(b.value, pct ? 0.1 : 0.0001, pct ? 1000 : 1e9);
  if(value == null) return { error: pct ? 'Type the % (e.g. 5).' : kind === 'value' ? 'Type the amount in € (e.g. 1000).' : 'Type the price (e.g. 200).' };
  const margin = b.margin === '' || b.margin == null ? 2 : shNum(b.margin, 0, 50);
  if(margin == null) return { error: 'The margin must be between 0 and 50.' };
  const old = (h.alerts||[]).find(x => x.id === b.id);
  const a = { id: old ? old.id : shId('a'), kind, dir, value, margin, mode: b.mode === 'once' ? 'once' : 'repeat',
    oncePerDay: b.oncePerDay !== false, marketOnly: b.marketOnly !== false, on: b.on !== false, name: String(b.name||'').trim().slice(0,40),
    armed: true, lastFiredAt: old ? old.lastFiredAt || null : null, createdAt: old ? old.createdAt || Date.now() : Date.now() };
  if(kind === 'start'){
    if(old && old.kind === 'start' && old.startPrice && !b.resetStart) a.startPrice = old.startPrice;
    else { try{ const q = await shQuote(h.symbol); if(q.stale) throw new Error(); a.startPrice = q.price; }
           catch(e){ return { error: 'The price isn’t loaded yet, so there’s no starting point. Try again in a minute.' }; } }
  }
  // An edit that keeps the same rule keeps its "fired" state, so it doesn't fire again at once.
  if(old && old.kind === a.kind && old.dir === a.dir && old.value === a.value && old.armed === false && a.on) a.armed = false;
  return { alert: a };
}
app.post('/api/shares/:op', async (req, res) => {
  try{
    const op = req.params.op, b = req.body || {};
    if(op === 'test'){
      const d = readData(), h = ((d.shares||{}).holdings||[]).find(x => x.id === b.hid) || ((d.shares||{}).holdings||[])[0];
      if(!h) return res.status(400).json({ error: 'Add a share first.' });
      let q = null; try{ q = await shQuote(h.symbol); }catch(e){}
      const c = shCalc(h, q, await shEurPer(h.currency));
      const t = { title: 'Test: ' + (h.name || h.symbol) + (c.price != null ? ' is at ' + shMoney(c.price, h.currency) : ''), body: 'This is how a My shares alert looks. Tap it to open My shares.' };
      const a = shRecordBell(d, h, 'test', t); writeData(d);
      const n = await shPush(a);
      return res.json({ ok: true, sent: n, title: t.title });
    }
    const d = readData(); d.shares = d.shares || { holdings: [] }; d.shares.holdings = d.shares.holdings || [];
    const H = d.shares.holdings;
    if(op === 'holding'){
      const symbol = shSym(b.symbol); if(!symbol) return res.status(400).json({ error: 'Choose a share from the search.' });
      let h = H.find(x => x.symbol === symbol);
      if(!h){
        let q = null; try{ q = await shQuote(symbol); }catch(e){ return res.status(400).json({ error: 'No price found for ' + symbol + '. Check the name and try again.' }); }
        if(H.length >= 40) return res.status(400).json({ error: 'That’s the most this list can hold (40).' });
        h = { id: shId('h'), symbol, name: String(b.name || q.name || symbol).slice(0,80), exchange: String(b.exchange || q.exchange || '').slice(0,40),
              currency: q.currency || 'USD', type: b.type === 'fund' ? 'fund' : 'share', lots: [], sold: [], alerts: [], createdAt: Date.now() };
        H.push(h);
      }
      writeData(d); return res.json({ ok: true, hid: h.id, ...(await sharesView(d)) });
    }
    const h = H.find(x => x.id === b.hid);
    if(!h) return res.status(404).json({ error: 'That share is not in your list any more.' });
    if(op === 'delete-holding'){ d.shares.holdings = H.filter(x => x !== h); }
    else if(op === 'lot' || op === 'sell'){
      const key = op === 'lot' ? 'lots' : 'sold', r = shLotIn(b.item || {}, h, op === 'sell'), heldBefore = shCalc(h, null).held;
      if(r.error) return res.status(400).json({ error: r.error });
      const list = h[key] = h[key] || [], i = list.findIndex(x => x.id === r.lot.id);
      if(i >= 0) list[i] = r.lot; else list.push(r.lot);
      list.sort((x, y) => x.date.localeCompare(y.date));
      if(!shHeldOk(h)) return res.status(400).json({ error: op === 'sell' ? 'You hold ' + heldBefore + ' shares, so you can’t sell more than that.' : 'You already sold more shares than that.' });
    }
    else if(op === 'delete-lot' || op === 'delete-sell'){
      const key = op === 'delete-lot' ? 'lots' : 'sold';
      h[key] = (h[key]||[]).filter(x => x.id !== b.id);
      if(!shHeldOk(h)) return res.status(400).json({ error: 'Remove the sale first: those shares were sold.' });
    }
    else if(op === 'alert'){
      const r = await shAlertIn(b.item || {}, h); if(r.error) return res.status(400).json({ error: r.error });
      h.alerts = h.alerts || []; const i = h.alerts.findIndex(x => x.id === r.alert.id);
      if(i < 0 && h.alerts.length >= 30) return res.status(400).json({ error: 'That’s enough alerts for one share (30).' });
      if(i >= 0) h.alerts[i] = r.alert; else h.alerts.push(r.alert);
    }
    else if(op === 'alert-on'){ const a = (h.alerts||[]).find(x => x.id === b.id); if(a){ a.on = !!b.on; if(a.on) a.armed = true; } }
    else if(op === 'delete-alert'){ h.alerts = (h.alerts||[]).filter(x => x.id !== b.id); }
    else return res.status(404).json({ error: 'Unknown change.' });
    writeData(d);
    res.json({ ok: true, ...(await sharesView(d)) });
  }catch(e){ res.status(500).json({ error: friendlyError(e) }); }
});

// ═══════════════════════════════════════════════════
// NOTIFICATION SETTINGS (Dec 2026): which kinds, when each may come, quiet hours, morning summary.
// settings.notify = { v:2, kinds:{ <kind>:{ off, win, from, to, days:[getDay], after:'later'|'bell' } },
//   airAt, quiet, quietFrom, quietTo, digest, digestAt }. A kind that isn't listed is on, any time.
// The bot summary's switch and time live in d.bot.summary (the Trading bot widget shows the same ones).
// Until 23 Dec 2026 it was { off:{ <old kind>:true }, … }: OLD_NOTIFY says what each old kind became.
// ═══════════════════════════════════════════════════
const NOTIFY_KINDS = ['task','match','leave','btrade','btarget','bwarn','bsummary','bsim','shares','concert','plug','air','dev'];
const OLD_NOTIFY = { reminder:['task','match','leave'], bot:['btrade','btarget','bwarn'], botinfo:['bsummary','bsim'], concert:['concert'], plug:['plug'], dev:['dev'], air:['air'], shares:['shares'] };
const BOT_EVENT_KIND = { trade:'btrade', target:'btarget', alert:'bwarn', sim:'bsim' };   // the report's own "kind" field
function notifyCfg(d){
  const n = (d && d.settings && d.settings.notify) || {}, sum = (d && d.bot && d.bot.summary) || {};
  const hm = (v, def) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v||'')) ? v : def;
  const oldOff = {}; if (n.v !== 2) for (const k in OLD_NOTIFY) if (n.off && n.off[k]) OLD_NOTIFY[k].forEach(x => { oldOff[x] = true; });
  const kinds = {};
  for (const k of NOTIFY_KINDS) {
    const x = (n.v === 2 && n.kinds && n.kinds[k]) || {};
    const days = Array.isArray(x.days) ? [0,1,2,3,4,5,6].filter(w => x.days.includes(w)) : [];
    kinds[k] = { off: !!(x.off || oldOff[k]), win: !!x.win && k !== 'air' && k !== 'bsummary', from: hm(x.from,'08:00'), to: hm(x.to,'20:00'),
                 days: days.length ? days : [0,1,2,3,4,5,6], after: x.after === 'bell' ? 'bell' : 'later' };
  }
  if (sum.on === false) kinds.bsummary.off = true;
  // The old names too, for a page that was loaded before the change.
  const off = {}; for (const k in OLD_NOTIFY) if (OLD_NOTIFY[k].every(x => kinds[x].off)) off[k] = true;
  return { kinds, off, airAt: hm(n.airAt,'08:00'), botAt: hm(sum.time,'08:00'),
           quiet: !!n.quiet, qFrom: hm(n.quietFrom,'22:00'), qTo: hm(n.quietTo,'07:00'),
           digest: !!n.digest, digestAt: hm(n.digestAt,'07:30') };
}
// Old settings (also from a restored backup) are rewritten once in the new shape.
function migrateNotify(){
  const n = (peekData().settings||{}).notify;
  if (!n || n.v === 2) return;
  const d = readData(), cfg = notifyCfg(d);
  if (cfg.kinds.bsummary.off) { d.bot = d.bot || {}; d.bot.summary = { ...(d.bot.summary||{}), on:false }; }
  saveNotifyCfg(d, cfg); writeData(d);
}
function saveNotifyCfg(d, cfg){
  const kinds = {};
  for (const k of NOTIFY_KINDS) {
    const x = cfg.kinds[k], o = {};
    if (x.off && k !== 'bsummary') o.off = true;
    if (x.win || x.from !== '08:00' || x.to !== '20:00' || x.days.length < 7 || x.after === 'bell') Object.assign(o, { win:x.win, from:x.from, to:x.to, days:x.days, after:x.after });
    if (Object.keys(o).length) kinds[k] = o;
  }
  d.settings = d.settings || {};
  d.settings.notify = { v:2, kinds, airAt:cfg.airAt, quiet:cfg.quiet, quietFrom:cfg.qFrom, quietTo:cfg.qTo, digest:cfg.digest, digestAt:cfg.digestAt };
}
// Senders pass opts.kind; this is for the ones that don't.
function pushKind(data){
  if (data.kind) return data.kind;
  if (data.dev) return 'dev';
  if (data.concert) return 'concert';
  const tag = String(data.tag||'');
  if (tag.startsWith('plug-')) return 'plug';
  if (data.bot) return data.alertId ? 'bwarn' : tag === 'bot-summary' ? 'bsummary' : 'bsim';
  if (data.alertId || data.date) return tag.endsWith('-leave') ? 'leave' : 'task';
  return 'other';
}
// Is this moment inside the kind's own hours? Hours past midnight belong to the day they started.
function inKindTime(x, t){
  if (!x || !x.win) return true;
  const n = t.getHours()*60 + t.getMinutes(), a = hmToMin(x.from), b = hmToMin(x.to), day = t.getDay();
  if (a === b) return x.days.includes(day);
  if (a < b) return x.days.includes(day) && n >= a && n < b;
  return (n >= a && x.days.includes(day)) || (n < b && x.days.includes((day+6)%7));
}
// What happens to a notification of this kind at this moment: { act:'now'|'later'|'bell'|'off', at }.
// "at" = when a waiting one goes out: the first minute that suits the kind's hours and the quiet hours.
function notifyPlan(cfg, kind, nowMs, startMs){
  const x = cfg.kinds[kind];
  if (x && x.off) return { act:'off' };
  const ok = ms => { const t = new Date(ms); return inKindTime(x, t) && !inQuiet(cfg, t); };
  if (ok(nowMs)) return { act:'now' };
  if (x && x.after === 'bell' && !inKindTime(x, new Date(nowMs))) return { act:'bell' };
  // Step through real time, so the clock change in March and October comes out right.
  let at = 0; const first = Math.floor(nowMs/60000)*60000 + 60000;
  for (let i = 0; i < 8*1440 && !at; i++) if (ok(first + i*60000)) at = first + i*60000;
  // A reminder for something that starts before then would be useless later: it comes now.
  if (['task','match','leave'].includes(kind) && startMs && (!at || startMs <= at)) return { act:'now' };
  return at ? { act:'later', at } : { act:'bell' };
}
const hmToMin = hm => { const [h, m] = String(hm).split(':').map(Number); return h*60 + (m||0); };
function inQuiet(cfg, now){
  if (!cfg.quiet) return false;
  now = now || new Date();
  const n = now.getHours()*60 + now.getMinutes(), a = hmToMin(cfg.qFrom), b = hmToMin(cfg.qTo);
  if (a === b) return false;
  return a < b ? (n >= a && n < b) : (n >= a || n < b);
}
function holdPush(title, body, data, kind){
  const tag = data && data.tag;
  const list = heldPushes().filter(x => !(tag && x.data && x.data.tag === tag));
  list.push({ title:String(title).slice(0,160), body:String(body||'').slice(0,400), data: data || {}, kind, at: Date.now() });
  setHeldPushes(list.slice(-50));
}
// Every minute: the ones whose time has come go out as one round-up.
async function releaseHeldPushes(){
  if (!heldPushes().length) return 0;
  const d = readData(), cfg = notifyCfg(d), now = Date.now(), go = [], keep = [];
  for (const h of heldPushes()) {
    const act = notifyPlan(cfg, h.kind, now).act;
    if (act === 'later') { keep.push(h); continue; }
    if (act !== 'now') continue;                                    // he turned the kind off meanwhile
    const a = h.data && h.data.alertId && (d.alerts||[]).find(x => x.id === h.data.alertId);
    if (a && alertState(d, a, now) !== 'active') continue;           // cleared, done or over meanwhile
    go.push(h);
  }
  if (keep.length !== heldPushes().length) setHeldPushes(keep);
  if (!go.length) return 0;
  if (go.length === 1) { const h = go[0]; return sendWebPush(h.title, h.body, h.data, { always:true, ttl: 6*3600 }); }
  const lines = go.slice(-5).reverse().map(h => '• ' + String(h.title).replace(/\s+/g,' ').slice(0, 70));
  return sendWebPush(go.length + ' notifications that waited for you',
    lines.join('\n') + (go.length > 5 ? '\n…and ' + (go.length-5) + ' more in the app' : ''),
    { tag:'quiet-roundup', noBadge:true }, { always:true, ttl: 6*3600 });
}
// The morning summary: today's events in one push. Tapping it opens today.
function digestText(d, ds){
  ds = ds || getToday();
  const evs = groupedEventsOnDay(d, ds).filter(e => !e.done);
  const day = new Date(ds+'T12:00:00').toLocaleDateString('en-GB', { weekday:'long', day:'numeric', month:'short' });
  const lines = evs.slice(0, 6).map(e => (e.time ? fmtTime(e.time)+' ' : '') + String(e.name||'').slice(0, 60));
  let body = evs.length ? lines.join('\n') + (evs.length > 6 ? '\n…and ' + (evs.length-6) + ' more' : '')
                        : 'Nothing in the calendar today.';
  const waiting = (typeof alertsCount === 'function') ? alertsCount(d) : 0;
  if (waiting) body += '\n' + waiting + ' reminder' + (waiting===1?'':'s') + ' waiting in the bell';
  return { title: 'Good morning · ' + day + (evs.length ? ' · ' + evs.length + ' thing' + (evs.length===1?'':'s') : ''), body };
}
async function sendDigest(force){
  const d = readData(), cfg = notifyCfg(d), today = getToday();
  if (!force){
    if (!cfg.digest) return 0;
    const now = new Date(), hm = String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
    if (hm !== cfg.digestAt || (d.notifyState && d.notifyState.digestLast === today)) return 0;
    const cur = readData(); cur.notifyState = { ...(cur.notifyState||{}), digestLast: today }; writeData(cur);
  }
  const t = digestText(d, today);
  return sendWebPush(t.title, t.body, { date: today, tag:'digest', noBadge:true, kind:'digest' }, { always:true, ttl: 4*3600 });
}
app.post('/api/notify/digest-test', async (req, res) => {
  try { const n = await sendDigest(true); res.json({ ok:true, sent:n, ...digestText(readData()) }); }
  catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});
// The settings, plus what would happen to each kind right now (the once-a-day ones: at their next time).
function notifyView(d, startMs){
  const cfg = notifyCfg(d), now = Date.now(), plan = {}, last = d.notifyState || {};
  for (const k of NOTIFY_KINDS) {
    const daily = k === 'air' ? cfg.airAt : k === 'bsummary' ? cfg.botAt : null;
    if (!daily) { plan[k] = notifyPlan(cfg, k, now, startMs); continue; }
    const t = new Date(now), m = hmToMin(daily); t.setHours(Math.floor(m/60), m%60, 0, 0);
    if (t <= now || (k === 'air' ? last.airLast : ((d.bot||{}).summary||{}).last) === getToday()) { t.setDate(t.getDate()+1); t.setHours(Math.floor(m/60), m%60, 0, 0); }
    const p = notifyPlan(cfg, k, +t);
    plan[k] = p.act === 'now' ? { act:'daily', at:+t } : p;
  }
  for (const k in plan) if (plan[k].at) {
    const t = new Date(plan[k].at), days = Math.round((new Date(t).setHours(12,0,0,0) - new Date(now).setHours(12,0,0,0))/86400000);
    plan[k].when = (days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'on ' + t.toLocaleDateString('en-GB', { weekday:'long' })) + ' at ' + String(t.getHours()).padStart(2,'0') + ':' + String(t.getMinutes()).padStart(2,'0');
  }
  return { ...cfg, plan, quietNow: inQuiet(cfg), held: heldPushes().length };
}
app.get('/api/notify', (req, res) => { res.json(notifyView(peekData(), parseInt(req.query.start) || 0)); });
// Saved on its own (not through /api/data), so an old copy of the page on another device
// can't put back settings he has since changed.
app.post('/api/notify', (req, res) => {
  try {
    const b = req.body || {}, d = readData(), cur = notifyCfg(d);
    const hm = (v, def) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v||'')) ? v : def;
    const next = { ...cur, airAt: hm(b.airAt, cur.airAt), quiet: !!b.quiet, qFrom: hm(b.quietFrom, cur.qFrom), qTo: hm(b.quietTo, cur.qTo),
                   digest: !!b.digest, digestAt: hm(b.digestAt, cur.digestAt) };
    if (b.kinds && typeof b.kinds === 'object') {
      for (const k of NOTIFY_KINDS) {
        const x = b.kinds[k], c = next.kinds[k]; if (!x || typeof x !== 'object') continue;
        if ('off' in x) c.off = !!x.off;
        if ('win' in x) c.win = !!x.win;
        c.from = hm(x.from, c.from); c.to = hm(x.to, c.to);
        if (Array.isArray(x.days)) { const days = [0,1,2,3,4,5,6].filter(w => x.days.includes(w)); if (days.length) c.days = days; }
        if (x.after === 'bell' || x.after === 'later') c.after = x.after;
      }
    } else if (b.off && typeof b.off === 'object') {
      // A page loaded before the change sends the old names: only what he changed there counts.
      for (const k in OLD_NOTIFY) if (!!b.off[k] !== !!cur.off[k]) OLD_NOTIFY[k].forEach(x => { next.kinds[x].off = !!b.off[k]; });
    }
    const sumOff = next.kinds.bsummary.off, botAt = hm(b.botAt, cur.botAt), sum = (d.bot||{}).summary || {};
    if (sumOff !== (sum.on === false) || botAt !== hm(sum.time,'08:00')) { d.bot = d.bot || {}; d.bot.summary = { ...sum, on: !sumOff, time: botAt }; }
    saveNotifyCfg(d, next);
    writeData(d);
    res.json({ ok:true, ...notifyView(d) });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});
// "Send a test" for one kind: comes at once whatever the settings, so he sees what it looks like.
const NOTIFY_SAMPLES = {
  task:['⏰ In 15 minutes: Call the car service','12:00'], match:['⏰ In 1 hour: a match you follow','20:45'], leave:['🚗 Leave now — Dentist','20 min drive · starts 15:00'],
  btrade:['Bought 0.001 BTC','An example of a buy or sell'], btarget:['Target 1 reached','An example of a target'], bwarn:['The bot needs a look','An example of a warning'],
  bsummary:['Trading bots today','An example of the daily summary'], bsim:['Test trade finished','An example of a test trade'], shares:['Your shares are up 5%','An example of a price alert'],
  concert:['🎤 New concert: an artist you follow','An example'], plug:['🔌 Lamp switched on','Your 18:00 schedule'], air:['Air quality poor today in Lugoj','An example of the air alert'], dev:['✅ Task done','An example from the Dev tracker'] };
app.post('/api/notify/test', async (req, res) => {
  try {
    const k = String((req.body||{}).kind||''), t = NOTIFY_SAMPLES[k];
    if (!t || !Object.prototype.hasOwnProperty.call(NOTIFY_SAMPLES, k)) return res.status(400).json({ error:'Unknown kind of notification.' });
    const n = await sendWebPush('Test · ' + t[0], t[1], { tag:'ntest-'+k, noBadge:true }, { always:true, ttl: 600 });
    res.json({ ok:true, sent:n, ...notifyView(peekData()) });
  } catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});
let _notifyCron = cron.schedule('* * * * *', async () => {
  try { migrateNotify(); } catch(e) { console.log('Notification settings:', e.message); }
  try { await releaseHeldPushes(); } catch(e) { console.log('Quiet round-up failed:', e.message); }
  try { await sendDigest(false); } catch(e) { console.log('Morning summary failed:', e.message); }
  try { await sendAirAlert(false); } catch(e) { console.log('Air alert failed:', e.message); }
});
// Settings → What notifies you → "Try the air alert now" (sends only if today is a bad day).
app.post('/api/notify/air-test', async (req, res) => {
  try { const st = readData().settings || {}; const a = await airFor(+st.wxLat || 45.689, +st.wxLon || 21.903);
        const t = airAlertText(a, st.wxLocName || 'Lugoj'); const n = t ? await sendAirAlert(true) : 0;
        res.json({ ok: true, sent: n, bad: !!t, air: a, ...(t || {}) }); }
  catch(e) { res.status(500).json({ error: friendlyError(e) }); }
});

let _reminderCron = cron.schedule('* * * * *', async () => {
  try {
    try { await sendSnoozedAlerts(); } catch(e) { console.log('Snooze check failed:', e.message); }
    const d = readData();
    if (!(d.pushSubs || []).length) return;     // no device to notify
    const nowMs = Date.now();
    // Cache travel times for today's and tomorrow's located events first, so
    // the (synchronous) due-check below can read them.
    try { await ensureTravelForUpcoming(d); } catch(e) { console.log('Travel prep failed:', e.message); }
    // 10-minute grace window so a brief restart/outage doesn't drop a reminder.
    const due = dueReminders(readData(), nowMs, 10*60000);
    if (!due.length) return;
    const data = readData();
    if (!data.sentReminders) data.sentReminders = {};
    for (const item of due) {
      const ev = item.ev;
      let pushCount = 0, pushErr = null;
      try {
        const when = fmtTime(ev.time) + (item.ds!==getToday() ? ' · '+item.ds : '');
        const secsToStart = Math.floor((item.startMs - Date.now())/1000);
        const pTitle = item.leave ? '🚗 Leave now — '+ev.name : '⏰ In '+reminderLabel(item.mins)+': '+ev.name;
        const pBody = item.leave
            ? reminderLabel(item.travel.mins)+' drive to '+(item.travel.toName||ev.location)+' · starts '+fmtTime(ev.time)
            : when + (ev.competitionName ? ' · '+ev.competitionName : '') + (ev.notes ? '\n'+ev.notes : '');
        // Recorded in the notification centre first, so the badge number in
        // the push already includes this one.
        var pendData = data, pendAlert = recordAlert(data, item, pTitle, pBody);
        pushCount = await sendWebPush(pTitle, pBody,
          // Same tag as the in-page fallback so the device shows one
          // notification, not two, if both happen to fire.
          { date: item.ds, id: ev.id, tag: 'rem-'+ev.id+'-'+item.ds+(item.leave?'-leave':''),
            alertId: pendAlert.id, badge: alertsCount(pendData) },
          // Expire when the event starts — never deliver a stale reminder.
          { kind: item.leave ? 'leave' : ev._type==='sport' ? 'match' : 'task', heldTitle: '⏰ '+ev.name+' · '+when, ttl: secsToStart, urgency: 'high' }
        );
      } catch(e){ pushErr = e.message; }

      const delivered = pushCount > 0;
      // Only record it as sent if something actually got through. Marking
      // it sent unconditionally (the previous behaviour) meant a failed
      // delivery was never retried AND the failure was invisible — the
      // reminder simply never arrived and the app believed it had.
      if (!delivered && data.alerts) data.alerts = data.alerts.filter(a => a.key !== item.key);
      if (delivered) {
        data.sentReminders[item.key] = nowMs;
        console.log('Sent reminder for:', ev.name, item.ds, '| pushDevices:', pushCount);
      } else {
        console.log('⚠️ Reminder NOT delivered for:', ev.name, item.ds,
                    '| push error:', pushErr, '| will retry next tick');
      }
      // Keep the last failure visible in the diagnostic endpoint.
      if (!delivered) {
        if (!data.reminderErrors) data.reminderErrors = {};
        data.reminderErrors[item.key] = { at: new Date().toISOString(), push: pushErr };
      } else if (data.reminderErrors) {
        delete data.reminderErrors[item.key];
      }
    }
    // Prune records older than 3 days so this doesn't grow forever.
    const cutoff = nowMs - 3*86400000;
    for (const k of Object.keys(data.sentReminders)) {
      if (data.sentReminders[k] < cutoff) delete data.sentReminders[k];
    }
    writeData(data);
  } catch(e) { console.log('Reminder cron error:', e.message); }
});

// ═══════════════════════════════════════════════════
// START
// ═══════════════════════════════════════════════════
// Storage must be loaded before anything reads data, so the whole startup
// path is wrapped in an async bootstrap rather than running at import time.
(async () => {
try {
  await initStorage();
} catch (e) {
  console.error('✗ Could not initialise storage — refusing to start with an empty dataset.');
  process.exit(1);
}

// One-off clean-up: Telegram settings left in older data (saved once).
{ const d0 = readData(); if (dropRetiredSettings(d0)) { writeData(d0); console.log('   Removed retired Telegram settings.'); } }

const initialData = readData();

// Last safety net: an error nothing else caught gets a plain answer, never
// Express's own page with programming details.
app.use((err, req, res, next) => {
  console.log('Unhandled error on', req.method, req.path, '-', err && err.stack || err);
  if(res.headersSent) return next(err);
  res.status(err && err.status && err.status < 500 ? err.status : 500).json({ error: friendlyError(err) });
});
const httpServer = app.listen(PORT, async ()=>{
  console.log(`✅ Personal Organizer running on port ${PORT}`);
  console.log(`   APP_URL: ${APP_URL||'NOT SET'}`);

  const followCount = (initialData.follows?.teams?.length||0) + (initialData.follows?.competitions?.length||0);
  if (followCount > 0) {
    console.log(`   Syncing ${followCount} followed teams/competitions...`);
    syncFixtures().catch(e => console.log('Startup sync error:', e.message));
  }

  console.log('   Notifications: web push');
});
attachRemoteSockets(httpServer);


})(); // end async bootstrap
