// Every icon the page names must be in the small icon font (public/vendor/tabler-icons-subset.css).
// If this fails, a new icon was added: run tools/icons-subset.py (see the top of that file).
//   node tests/icons.js
const fs = require('fs'), path = require('path'), R = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(R, f), 'utf8');
const css = read('public/vendor/tabler-icons-subset.css');
const have = new Set([...css.matchAll(/\.(ti-[a-z0-9-]+):before/g)].map(m => m[1]));
const page = read('public/index.html');
const used = new Set();
for (const f of ['public/index.html', 'public/sw.js', 'server.js']) for (const m of read(f).matchAll(/\bti-[a-z0-9]+(?:-[a-z0-9]+)*/g)) used.add(m[0]);
const pl = page.match(/const PL_ICONS=\[(.*?)\];/);
if (pl) for (const m of pl[1].matchAll(/\['([a-z0-9-]+)'/g)) used.add('ti-' + m[1]);
const missing = [...used].filter(n => !have.has(n)).sort();
const dynamic = (page.match(/['"]ti-['"]\s*\+/g) || []).length;
console.log(`${used.size} icon names used, ${have.size} in the small font.`);
if (dynamic !== 1) console.log(`NOTE: ${dynamic} places build an icon name in code ('ti-'+…); only the smart-plug one is known. Make sure its names are covered.`);
if (missing.length) { console.log('FAIL missing from the small font:', missing.join(' '), '\nRun: python3 tools/icons-subset.py'); process.exit(1); }
console.log(/tabler-icons\.min\.css|cdn\.jsdelivr\.net\/npm\/@tabler/.test(page) ? 'FAIL the page still loads the full font from the CDN' : 'PASS: every icon is in the small font');
process.exit(/cdn\.jsdelivr\.net\/npm\/@tabler/.test(page) ? 1 : 0);
