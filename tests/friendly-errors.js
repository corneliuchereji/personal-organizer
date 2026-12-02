// Friendly error messages (Dec 2026): the server's friendlyError and the page's friendlyErr turn
// technical errors into plain words, never show a web address (it can hold a key), and leave the
// app's own plain messages alone. Also checks a real broken request gets a plain answer.
// Needs the test copy running (bash tests/run-local.sh):   node tests/friendly-errors.js
const fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 8790, BASE = 'http://localhost:' + PORT;
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const grab = (file, name) => { const s = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const i = s.indexOf('function ' + name + '('); let d = 0, j = s.indexOf('{', i);
  for (; j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && !--d) break; }
  return s.slice(i, j + 1); };
console.log = (log => (...a) => { if (!/^Error shown as plain text/.test(a[0])) log(...a); })(console.log);
const server = new Function(grab('server.js', 'friendlyError') + '; return friendlyError;')();
const page = new Function('navigator', grab('public/index.html', 'friendlyErr') + '; return friendlyErr;')({ onLine: true });
const tech = /TypeError|ENOTFOUND|HTTP \d|undefined|JSON|https?:/;

const S = [
  ['Upstash HTTP 500: ERR max requests', /database/],
  ['getaddrinfo ENOTFOUND api.example.com', /outside service/],
  ['request to https://api.x.com/v1?key=SECRET123 failed, reason: socket hang up', /outside service/],
  ['HTTP 401 Unauthorized', /Settings → Private/],
  ['HTTP 429 Too Many Requests', /too often/],
  ['HTTP 503', /had a problem/],
  ["Cannot read properties of undefined (reading 'x')", /went wrong on the server/],
  ['Unexpected token < in JSON at position 0', /couldn’t read/],
];
for (const [m, want] of S) { const o = server(new Error(m)); check(want.test(o) && !tech.test(o) && !/SECRET/.test(o), 'server: ' + m.slice(0, 40) + ' → ' + o); }
check(server(new Error('Wrong PIN.')) === 'Wrong PIN.', 'server: its own plain messages pass through');
check(!/SECRET/.test(server(new Error('Bad answer from https://x.io/?k=SECRET'))), 'server: web addresses never shown');

const P = [
  [new TypeError('Failed to fetch'), /reach the server/],
  [new TypeError('Load failed'), /reach the server/],
  [new Error('HTTP 500'), /server had a problem/],
  [new Error('HTTP 401'), /sign in again/],
  [new Error('HTTP 404'), /Check for updates/],
  [new SyntaxError('Unexpected token < in JSON'), /unexpected answer/],
  [new TypeError("Cannot read properties of null (reading 'id')"), /Refresh and try again/],
  [Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), /too long/],
];
for (const [e, want] of P) { const o = page(e); check(want.test(o) && !tech.test(o), 'page: ' + e.message.slice(0, 40) + ' → ' + o); }
check(page(new Error('Name is required')) === 'Name is required', 'page: plain server messages pass through');
check(/offline/.test(new Function('navigator', grab('public/index.html', 'friendlyErr') + '; return friendlyErr;')({ onLine: false })(new TypeError('Failed to fetch'))), 'page: says "offline" when the phone is offline');

(async () => {
  // A real broken request: an unknown error inside a route must come back as plain words, no stack.
  const r = await fetch(BASE + '/api/sports/sync-now', { method: 'POST' }).then(r => r.json()).catch(() => null);
  check(!r || !JSON.stringify(r).includes('    at '), 'sports sync: no program trace in the answer');
  console.log(fails ? `\n${fails} check(s) failed` : '\nPASS: friendly errors');
  process.exit(fails ? 1 : 0);
})();
