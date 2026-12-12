// Icons sit in the middle of their box (Dec 2026: the small icon font had lost each icon's left
// spacing, so every icon was pushed left — very visible on the round Blocks arrow buttons).
// Needs the test copy running (bash tests/run-local.sh).   node tests/icon-centre.js
const { chromium } = require('playwright');
const PORT = process.env.PORT || 8790;
(async () => { const b = await chromium.launch(); const p = await b.newPage();
  await p.goto('http://localhost:' + PORT + '/'); await p.waitForTimeout(2500);
  const out = await p.evaluate(async () => { await document.fonts.ready; const res = [];
    for (const n of ['ti-chevron-left', 'ti-chevron-right', 'ti-chevron-down', 'ti-rotate-clockwise', 'ti-player-pause', 'ti-x', 'ti-plus', 'ti-circles']) {
      const i = document.createElement('i'); i.className = 'ti ' + n; document.body.appendChild(i); const ch = getComputedStyle(i, '::before').content.replace(/"/g, ''); i.remove();
      const c = document.createElement('canvas'); c.width = c.height = 192; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 192, 192); x.fillStyle = '#000'; x.font = '96px tabler-icons'; x.textBaseline = 'top'; x.fillText(ch, 48, 48);
      const d = x.getImageData(0, 0, 192, 192).data; let a = 999, z = -1; for (let yy = 0; yy < 192; yy++) for (let xx = 0; xx < 192; xx++) if (d[(yy * 192 + xx) * 4] < 128) { a = Math.min(a, xx); z = Math.max(z, xx); }
      res.push([n, (a + z) / 2 - 96]); } return res; });
  let bad = 0; for (const [n, off] of out) { const ok = Math.abs(off) <= 3; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + n + ' is ' + off.toFixed(1) + ' px from the middle (of 96)'); }
  await b.close(); console.log(bad ? 'FAIL: icons off centre' : 'PASS: icons centred'); process.exit(bad ? 1 : 0); })();
