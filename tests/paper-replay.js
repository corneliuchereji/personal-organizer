// Checks a Paper football game that Corneliu copied with "Copy game": node tests/paper-replay.js game.txt
// Plays the moves again with the rules in public/index.html and says for each line why the player went on or stopped.
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), a = src.indexOf('// ════════ PAPER FOOTBALL');
const F = new Function(src.slice(a, src.indexOf('// ── end of the rules', a)) + ';return {pfNew,pfTo,pfStep,pfAgain,pfWall,pfN};')();
function replay(text) {
  const turns = text.split('\n').map(l => l.trim().match(/^(You|Computer|Blue|Red): (\d+,-?\d+.*)$/)).filter(Boolean).map(m => ({ who: /You|Blue/.test(m[1]) ? 0 : 1, p: m[2].split('>').map(q => { const r = q.match(/(-?\d+),(-?\d+)/); return [+r[1], +r[2]]; }) }));
  const out = [], bad = []; if (!turns.length) return { out, bad, turns };
  const s = F.pfNew(turns[0].who, /earlier turns: can be used again/i.test(text), /crosses another line: go again/i.test(text));
  turns.forEach((t, n) => {
    const nm = `turn ${n + 1} ${t.who ? 'red' : 'blue'}`;
    if (s.turn !== t.who) bad.push(nm + ': not their turn'); if (String(s.ball) !== String(t.p[0])) bad.push(`${nm}: starts at ${t.p[0]}, the ball is at ${s.ball}`);
    for (const q of t.p.slice(1)) {
      const used = !!s.v[F.pfN(...q)], can = F.pfTo(s).some(x => String(x) === String(q)); if (!can) { bad.push(`${nm}: ${s.ball} to ${q} is not allowed`); return; }
      if (s.turn !== t.who) bad.push(`${nm}: went on to ${q} after the turn had ended`);
      const again = F.pfAgain(s, q), from = s.ball; F.pfStep(s, q);
      out.push(`${nm}: ${from} > ${q}  ${s.won != null ? s.how : F.pfWall(...q) ? 'wall, goes again' : used ? 'used dot, goes again' : again ? 'EMPTY dot, crossed a line, goes again' : 'empty dot, turn ends'}`);
    }
  });
  return { out, bad, turns, s };
}
module.exports = { replay };
if (require.main === module) { const r = replay(fs.readFileSync(process.argv[2] || 0, 'utf8')); console.log(r.out.join('\n')); console.log(r.bad.length ? 'NOT RIGHT:\n' + r.bad.join('\n') : `${r.turns.length} turns, every line follows the rules`); }
