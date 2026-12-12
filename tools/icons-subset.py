#!/usr/bin/env python3
"""Make the small icon font: only the Tabler icons this app uses.

The full Tabler font is ~865 KB plus a 238 KB style sheet (about 5,900 icons);
the app uses a few hundred. This writes
  public/vendor/tabler-icons-subset.woff2   (the font, only those icons)
  public/vendor/tabler-icons-subset.css     (their class names)
Run it after adding a new icon to the page (tests/icons.js tells you when):
  npm i --prefix tests @tabler/icons-webfont@3.19.0
  pip install fonttools brotli
  python3 tools/icons-subset.py
Icons included: every `ti-…` name in index.html, sw.js and server.js, every one
index.html has EVER used (git history: widgets saved long ago keep their icon),
and the smart-plug icons (stored without the `ti-` prefix).
"""
import os, re, subprocess, sys
from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'tests/node_modules/@tabler/icons-webfont/dist')
OUT = os.path.join(ROOT, 'public/vendor')
NAME = re.compile(r'\bti-[a-z0-9]+(?:-[a-z0-9]+)*')

def names_in(text): return set(NAME.findall(text))

used = set()
for f in ['public/index.html', 'public/sw.js', 'server.js']:
    used |= names_in(open(os.path.join(ROOT, f), encoding='utf8').read())
try:
    hist = subprocess.run(['git', 'log', '-p', '--all', '--', 'public/index.html'], cwd=ROOT, capture_output=True, text=True, errors='replace').stdout
    used |= names_in(hist)
except Exception as e:
    print('No git history:', e)
page = open(os.path.join(ROOT, 'public/index.html'), encoding='utf8').read()
m = re.search(r'const PL_ICONS=\[(.*?)\];', page)
if m: used |= {'ti-' + n for n in re.findall(r"\['([a-z0-9-]+)'", m.group(1))}

css = open(os.path.join(DIST, 'tabler-icons.min.css'), encoding='utf8').read()
codes = dict(re.findall(r'\.(ti-[a-z0-9-]+):before\{content:"\\([0-9a-f]+)"\}', css))
keep = sorted(n for n in used if n in codes)
print(f'{len(keep)} icons kept of {len(codes)}; names that are not icons (ignored): {sorted(used - set(keep))}')

font = TTFont(os.path.join(DIST, 'fonts/tabler-icons.ttf'))
# Its ligature table (type an icon's name to get it) is damaged and unused here: icons are drawn by code point.
for t in ('GSUB', 'GPOS', 'GDEF'):
    if t in font: del font[t]
opts = subset.Options(); opts.flavor = 'woff2'; opts.layout_features = []; opts.drop_tables += ['GSUB', 'GPOS', 'GDEF']; opts.name_IDs = ['*']; opts.notdef_outline = True
sub = subset.Subsetter(opts); sub.populate(unicodes=[int(codes[n], 16) for n in keep]); sub.subset(font)
# Tabler's font says every icon's left side bearing is 0, but the drawing starts further right
# (e.g. chevron-left starts at 339 of 1000). Browsers trust the bearing and slide every icon to the
# left edge of its box, so icons looked off-centre (Dec 2026). Make each bearing match its drawing.
glyf, hmtx = font['glyf'], font['hmtx']
for gn in font.getGlyphOrder():
    g = glyf[gn]
    if g.numberOfContours == 0: continue
    g.recalcBounds(glyf)
    hmtx[gn] = (hmtx[gn][0], g.xMin)
os.makedirs(OUT, exist_ok=True)
subset.save_font(font, os.path.join(OUT, 'tabler-icons-subset.woff2'), opts)

base = re.search(r'\.ti\{[^}]*\}', css).group(0)
with open(os.path.join(OUT, 'tabler-icons-subset.css'), 'w', encoding='utf8') as f:
    f.write('/* Tabler Icons 3.19.0 (MIT, https://tabler.io): only the icons this app uses.\n'
            '   Made by tools/icons-subset.py; do not edit by hand. */\n')
    f.write('@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;font-display:block;'
            'src:url("tabler-icons-subset.woff2") format("woff2")}\n')
    f.write(base + '\n')
    f.write(''.join('.%s:before{content:"\\%s"}' % (n, codes[n]) for n in keep) + '\n')
for f in ['tabler-icons-subset.woff2', 'tabler-icons-subset.css']:
    print(f, os.path.getsize(os.path.join(OUT, f)), 'bytes')
