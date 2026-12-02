// Sign-in (Dec 2026): with a Private password set, /api needs a signed-in device;
// the bots, the laptop helper and the Claude connector keep working with their own keys.
// Face ID is simulated with a software key that signs exactly like a phone does.
// Starts its own test copy, so run it on its own:   node tests/sign-in.js
const { execSync } = require('child_process'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const RUN = path.join(__dirname, '.run'), PORT = process.env.PORT || 8790, BASE = 'http://localhost:' + PORT;
const ORIGIN = BASE, RP = 'localhost';
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// A tiny HTTP client with an optional cookie (each "device" has its own).
function client(cookie) {
  const c = { cookie: cookie || '' };
  c.req = async (method, u, body, headers) => {
    const go = () => fetch(BASE + u, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(c.cookie ? { Cookie: c.cookie } : {}), ...(headers || {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const r = await go().catch(() => go());      // after a restart the first try can hit the old connection
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = sc.match(/org_sess=([^;]*)/); if (m) c.cookie = m[1] ? 'org_sess=' + m[1] : ''; c.lastSetCookie = sc; }
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, login: r.headers.get('x-login') === '1', body: json, text };
  };
  c.get = (u, h) => c.req('GET', u, undefined, h);
  c.post = (u, b, h) => c.req('POST', u, b || {}, h);
  return c;
}
// A fake platform authenticator (P-256), like Face ID.
function authenticator() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = b64u(crypto.randomBytes(16)); let count = 0;
  return {
    id,
    create: challenge => ({ id, alg: -7, publicKey: b64u(publicKey.export({ format: 'der', type: 'spki' })),
      clientDataJSON: b64u(JSON.stringify({ type: 'webauthn.create', challenge, origin: ORIGIN })) }),
    get(challenge, opts) {
      const o = opts || {};
      const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin || ORIGIN }));
      const ad = Buffer.alloc(37); crypto.createHash('sha256').update(o.rp || RP).digest().copy(ad, 0);
      ad[32] = 0x05; ad.writeUInt32BE(++count, 33);
      const sig = crypto.sign('sha256', Buffer.concat([ad, crypto.createHash('sha256').update(cd).digest()]), privateKey);
      return { id, clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(o.badSig ? Buffer.alloc(70, 1) : sig) };
    }
  };
}

(async () => {
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore' });
  const anon = client(), phone = client();

  // 1. No Private password yet: open, as before.
  let st = (await anon.get('/api/auth/status')).body;
  check(st && st.on === false, 'no password: sign-in is off');
  check((await anon.get('/api/data')).status === 200, 'no password: the calendar opens without signing in');

  // 2. Setting the password signs in that device straight away; others must sign in.
  const setup = await phone.post('/api/private/setup', { password: 'correct horse' });
  const privTok = setup.body && setup.body.token;
  check(setup.status === 200 && /HttpOnly/.test(phone.lastSetCookie || '') && /Max-Age=31536000/.test(phone.lastSetCookie || '') && /SameSite=Lax/.test(phone.lastSetCookie || ''), 'setting the password signs this device in (HttpOnly cookie, one year)');
  check((await phone.get('/api/data')).status === 200, 'that device still opens the calendar');
  const blocked = await anon.get('/api/data');
  check(blocked.status === 401 && blocked.login && !/tasks/.test(blocked.text), 'another device gets "please sign in" and no data');
  for (const u of ['/API/data', '/api//data', '/api/data/', '/%61pi/data', '/api/bot/control/state', '/api/push/key', '/api/private/status', '/api/backup', '/api/snapshots', '/api/notes/status', '/api/entries'])
    check((await anon.get(u)).status !== 200, 'signed out, ' + u + ' is refused');
  check((await anon.post('/api/data', { tasks: [] })).status === 401, 'signed out, a save is refused');
  check((await anon.post('/api/chat', { text: 'today' })).status === 401, 'signed out, the chat box is refused');
  check((await anon.get('/')).status === 200 && (await anon.get('/sw.js')).status === 200, 'the page files themselves still load (they hold no data)');
  check((await anon.get('/api/version')).status === 200, '/api/version stays open (update check)');

  // 3. Callers with their own keys keep working.
  const rep = await anon.post('/api/bot/report', { status: { mode: 'paper' }, trades: [], equity: [], events: [] }, { 'X-Bot-Key': 'testbotkey123' });
  check(rep.status === 200, 'bot report with its key works without signing in');
  check((await anon.post('/api/bot/report', {}, { 'X-Bot-Key': 'wrong' })).status === 401, 'bot report with a wrong key is still refused');
  check((await anon.get('/api/bot/control', { 'X-Bot-Key': 'testbotkey123' })).status === 200, 'bot reads the emergency stop with its key');
  check((await anon.get('/api/bot/entries', { 'X-Bot-Key': 'testbotkey123' })).status === 200, 'bot reads entries with its key');
  check((await anon.post('/api/bot/control', { pause: true })).status === 401, 'but pausing the bots needs signing in');
  const mcp = await anon.req('POST', '/mcp/mcptest', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Accept: 'application/json, text/event-stream' });
  check(mcp.status === 200 && /list_day/.test(mcp.text), 'Claude connector (/mcp/<secret>) works without signing in');
  const poll = await anon.get('/api/remote/poll');
  check(poll.status === 401 && !poll.login, 'laptop helper checks its own key (not the sign-in)');

  // 4. Password sign-in, wrong then right.
  const pc = client();
  let r = await pc.post('/api/auth/login', { password: 'nope' });
  check(r.status === 401 && r.body.triesLeft === 4 && !pc.cookie, 'wrong password: refused, 4 tries left, no cookie');
  r = await pc.post('/api/auth/login', { password: 'correct horse' }, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0' });
  check(r.status === 200 && pc.cookie, 'right password: signed in');
  check((await pc.get('/api/data')).status === 200, 'signed in: the calendar opens');
  check((await client('org_sess=' + 'a'.repeat(64)).get('/api/data')).status === 401, 'a made-up cookie is refused');

  // 5. The sign-in list never reaches the page, backups or saves.
  const pub = (await pc.get('/api/data')).body;
  check(!('auth' in pub) && !JSON.stringify(pub).includes('"hash"'), '/api/data has no sign-in data');
  check(!(await pc.get('/api/backup')).text.includes('sessions'), 'backup file has no sign-in data');
  await pc.post('/api/data', { _rev: pub._rev, tasks: pub.tasks, groups: pub.groups, auth: { sessions: [] } });
  check((await phone.get('/api/data')).status === 200, 'a save that sends "auth" can’t sign anyone out');

  // 6. Devices list.
  let dv = (await pc.get('/api/auth/devices')).body;
  check(dv.sessions.length === 2 && dv.sessions.some(s => s.current && s.label === 'Windows PC · Chrome'), 'devices list: 2 devices, this one marked and named');

  // 7. Face ID: set up on the PC, sign out, sign in with it.
  const fid = authenticator();
  let beg = (await pc.post('/api/auth/passkey/register-begin')).body;
  r = await pc.post('/api/auth/passkey/register-finish', fid.create(beg.challenge));
  check(r.status === 200 && r.body.ok, 'Face ID set up for signing in');
  check((await anon.post('/api/auth/passkey/register-begin')).status === 401, 'setting up Face ID needs signing in');
  await pc.post('/api/auth/logout');
  check(!pc.cookie && (await pc.get('/api/data')).status === 401, 'signed out on that device');
  st = (await pc.get('/api/auth/status')).body;
  check(st.on && !st.signedIn && st.passkeys === 1, 'status: sign-in on, not signed in, 1 Face ID');
  let ch = (await pc.post('/api/auth/passkey/begin')).body;
  r = await pc.post('/api/auth/passkey/finish', fid.get(ch.challenge));
  check(r.status === 200 && (await pc.get('/api/data')).status === 200, 'signed in again with Face ID');
  ch = (await anon.post('/api/auth/passkey/begin')).body;
  check((await anon.post('/api/auth/passkey/finish', fid.get(ch.challenge, { badSig: true }))).status === 401, 'a wrong signature is refused');
  ch = (await anon.post('/api/auth/passkey/begin')).body;
  check((await anon.post('/api/auth/passkey/finish', fid.get(ch.challenge, { origin: 'https://evil.example', rp: 'evil.example' }))).status === 401, 'Face ID from another website is refused');
  const old = fid.get('reused-challenge');
  check((await anon.post('/api/auth/passkey/finish', old)).status === 401, 'an old or made-up challenge is refused');
  check(!anon.cookie, '…and none of those got a cookie');

  // 8. Notes Face ID still works (shared code), and can also sign in.
  const pinTok = (await phone.post('/api/notes/pin', { pin: '2468' }, { 'X-Private-Token': privTok })).body.token;
  const nfid = authenticator();
  beg = (await phone.post('/api/notes/bio/register-begin', {}, { 'X-Notes-Token': pinTok })).body;
  check((await phone.post('/api/notes/bio/register-finish', { ...nfid.create(beg.challenge), label: 'iPhone' }, { 'X-Notes-Token': pinTok })).status === 200, 'Notes: Face ID set up');
  ch = (await phone.post('/api/notes/bio/begin')).body;
  r = await phone.post('/api/notes/bio/finish', nfid.get(ch.challenge));
  check(r.status === 200 && r.body.token, 'Notes: unlocked with Face ID (unchanged)');
  const tablet = client();
  ch = (await tablet.post('/api/auth/passkey/begin')).body;
  check(ch.allow.length === 2, 'sign-in offers both Face IDs (sign-in and Notes)');
  r = await tablet.post('/api/auth/passkey/finish', nfid.get(ch.challenge));
  check(r.status === 200 && (await tablet.get('/api/data')).status === 200, 'the Notes Face ID signs in too');
  dv = (await tablet.get('/api/auth/devices')).body;
  check(dv.passkeys.length === 2 && dv.passkeys.some(p => p.notes), 'devices list shows both Face IDs, the Notes one tagged');

  // 9. Signed in across a restart (saved, not only in memory).
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore', env: { ...process.env, KEEP: '1' } });
  check((await tablet.get('/api/data')).status === 200 && (await phone.get('/api/data')).status === 200, 'still signed in after a server restart');
  const saved = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'));
  check(saved.auth.sessions.every(s => /^[0-9a-f]{64}$/.test(s.hash) && !('token' in s)) && !fs.readFileSync(path.join(RUN, 'data.json'), 'utf8').includes(tablet.cookie.slice(8)), 'only hashes are stored, never the cookie itself');

  // 9b. Renewed with use: a device last seen 2 days ago gets a fresh year (and cookie) on its next visit.
  const aged = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'));
  const twoDays = new Date(Date.now() - 2*86400000).toISOString();
  aged.auth.sessions.forEach(s => { s.seen = twoDays; s.exp = Date.now() + 5*86400000; });
  fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(aged));
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore', env: { ...process.env, KEEP: '1' } });
  tablet.lastSetCookie = '';
  await tablet.get('/api/data');
  const renewed = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8')).auth.sessions.filter(s => s.exp > Date.now() + 360*86400000);
  check(renewed.length === 1 && /Max-Age=31536000/.test(tablet.lastSetCookie), 'used after 2 days: renewed for another year, cookie refreshed');
  tablet.lastSetCookie = '';
  await tablet.get('/api/data');
  check(!tablet.lastSetCookie, '…and not again on the next request (saved at most once a day)');

  // 10. Sign out others; remove a Face ID.
  dv = (await phone.post('/api/auth/devices/remove', { others: true })).body;
  check(dv.sessions.length === 1 && dv.sessions[0].current, 'sign out all other devices: only this one left');
  check((await tablet.get('/api/data')).status === 401 && (await pc.get('/api/data')).status === 401, 'the others are signed out');
  dv = (await phone.post('/api/auth/passkey/remove', { id: fid.id })).body;
  check(dv.passkeys.length === 1, 'Face ID removed');
  ch = (await pc.post('/api/auth/passkey/begin')).body;
  check((await pc.post('/api/auth/passkey/finish', fid.get(ch.challenge))).status === 401, 'a removed Face ID can’t sign in');

  // 10b. Sign-ins made while bot reports are being saved are not lost (a report saves its own copy).
  const many = Array.from({ length: 8 }, () => client());
  await Promise.all(many.flatMap((m, i) => [
    m.post('/api/auth/login', { password: 'correct horse' }),
    anon.post('/api/bot/report', { status: { mode: 'paper' }, trades: [], items: [], equity: [{ t: Date.now() + i, v: 100 + i }], events: [{ id: 'race' + i + Date.now(), kind: 'info', title: 'x' }] }, { 'X-Bot-Key': 'testbotkey123' })]));
  const alive = await Promise.all(many.map(m => m.get('/api/data').then(r => r.status)));
  check(alive.every(x => x === 200), 'sign-ins during bot reports all survive (' + alive.filter(x => x === 200).length + '/8)');

  // 11. Too many wrong passwords: locked for a while; Face ID still works.
  const bad = client();
  for (let i = 0; i < 5; i++) await bad.post('/api/auth/login', { password: 'guess' + i });
  r = await bad.post('/api/auth/login', { password: 'correct horse' });
  check(r.status === 429, 'after 5 wrong tries even the right password waits');
  ch = (await bad.post('/api/auth/passkey/begin')).body;
  check((await bad.post('/api/auth/passkey/finish', nfid.get(ch.challenge))).status === 200, '…but Face ID still signs in');

  // 12. Reminders still go out (cron isn't an HTTP request).
  const log = fs.readFileSync(path.join(RUN, 'server.log'), 'utf8');
  check(!/Error|TypeError/.test(log), 'server log has no errors');

  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: sign-in works, keyed callers unaffected');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
