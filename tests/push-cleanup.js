// Push clean-up: a registration that can never work again is removed, others are kept.
// Run after: bash tests/run-local.sh
//   vapid-mismatch = Apple 400 "VapidPkHashMismatch" (old key)  -> must be removed
//   gone-410       = the device removed it                       -> must be removed
//   other-400      = any other 400                               -> must be kept
const BASE = 'http://localhost:' + (process.env.PORT || 8790);
const j = (u, o) => fetch(BASE + u, o).then(r => r.json());
const post = (u, b) => j(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
const sub = (name, label) => post('/api/push/subscribe', { label, subscription: { endpoint: 'https://web.push.apple.com/' + name, keys: { p256dh: 'x', auth: 'y' } } });
(async () => {
  await sub('vapid-mismatch', 'Old iPhone'); await sub('other-400', 'Odd device'); await sub('gone-410', 'Old laptop');
  const before = (await j('/api/push/status')).devices.map(d => d.label);
  const test = await post('/api/push/test');
  const shown = test.devices.find(d => d.label === 'Old iPhone');
  await post('/api/reminders/test-delivery');            // a real send: this is where clean-up happens
  const after = (await j('/api/push/status')).devices.map(d => d.label);
  const ok = !after.includes('Old iPhone') && !after.includes('Old laptop') && after.includes('Odd device') && after.length === before.length - 2;   // the test copy's own device stays too
  console.log('before:', before.join(', '));
  console.log('Test button says for Old iPhone:', shown && shown.meaning);
  console.log('after: ', after.join(', '));
  console.log(ok ? 'PASS: dead registrations removed, the rest kept' : 'FAIL');
  process.exit(ok ? 0 : 1);
})();
