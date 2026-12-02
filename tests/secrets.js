// Tidy-ups (Dec 2026): diagnostic pages never show a saved key (TheSportsDB puts its key in the
// web address), and a new Claude connector secret is strong random (32 hex characters).
// Starts its own test copy with a fake sports key, so run it on its own:   node tests/secrets.js
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
const RUN = path.join(__dirname, '.run'), PORT = process.env.PORT || 8790, BASE = 'http://localhost:' + PORT;
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const KEY = 'FAKESPORTSKEY98765', HL = 'FAKEHIGHLIGHTLY4321';
(async () => {
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore' });
  const d = JSON.parse(fs.readFileSync(path.join(RUN, 'data.json'), 'utf8'));
  Object.assign(d.settings, { tsdbKey: KEY, highlightlyKey: HL });
  d.follows = { competitions: [{ id: 'c1', name: 'Test league', providerId: '4332', sport: 'football', provider: 'tsdb' }], teams: [] };
  fs.writeFileSync(path.join(RUN, 'data.json'), JSON.stringify(d));
  execSync('bash ' + path.join(__dirname, 'run-local.sh'), { stdio: 'ignore', env: { ...process.env, KEEP: '1' } });

  for (const u of ['/api/sports/debug-tsdb?teamId=133604', '/api/sports/debug-tsdb-competition?followId=c1', '/api/sports/debug-football']) {
    const t = await fetch(BASE + u).then(r => r.text());
    check(!t.includes(KEY) && !t.includes(HL) && !t.includes(KEY.slice(0, 6)) && !t.includes(HL.slice(0, 6)), u.split('?')[0] + ': no key in the answer');
    if (/tsdb/.test(u)) check(t.includes('…8765'), u.split('?')[0] + ': key shown only as its last 4 characters');
  }
  const pub = await fetch(BASE + '/api/data').then(r => r.text());
  check(!pub.includes(KEY) && !pub.includes(HL), '/api/data: no keys (unchanged)');

  // Rotating needs the Private password (and then sign-in): set one up, as he would.
  const su = await fetch(BASE + '/api/private/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'correct horse' }) });
  const tok = (await su.json()).token, cookie = (su.headers.get('set-cookie') || '').split(';')[0];
  const rot = () => fetch(BASE + '/api/mcp/rotate', { method: 'POST', headers: { 'X-Private-Token': tok, Cookie: cookie } }).then(r => r.json());
  const r1 = await rot(), r2 = await rot();
  const s1 = String(r1.url).split('/mcp/')[1], s2 = String(r2.url).split('/mcp/')[1];
  check(/^[0-9a-f]{32}$/.test(s1) && s1 !== s2, 'new connector secret: 32 random hex characters, different each time');

  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: secrets stay hidden');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
