// The stronger Hard computer: fair play, reading moves, repeatable thinking.
// Run: node tests/ai-strength.test.js
'use strict';
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const Odds = require('../js/odds.js');
const Bots = require('../js/bots.js');
const { BOMB, CAPTAIN, SERGEANT, SCOUT, GENERAL } = E;

let pass = 0;
const ok = label => { pass++; console.log('  PASS  ' + label); };
Bots.T.maxMs = 0; // think by node count only, so the same position gives the same move on any machine

/** Play `plies` moves of Medium self-play from a seed and return the game. */
function midGame(seed, plies, variant) {
  const rng = Odds.mulberry(seed);
  const g = E.newGame({ variant: variant || 'classic' });
  for (const s of [0, 1]) E.apply(g, s, { type: 'setup', layout: E.layoutFromOwn(Bots.chooseSetup(variant || 'classic', 'medium', rng), s) });
  while (g.phase === 'play' && g.ply < plies) {
    const s = g.turn;
    if (g.pend) { E.apply(g, s, { type: 'rescue', skip: true }); continue; }
    const m = Bots.chooseMove(E.publicView(g), E.privateView(g, s), s, 'medium', rng);
    if (!m) break;
    E.doMove(g, s, m.from, m.to);
  }
  return g;
}

// 1. Fair play: changing what the computer can't see (the ranks of hidden enemy pieces) never changes its move
{
  let checked = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const g = midGame(seed * 31, 40 + seed * 7);
    if (g.phase !== 'play') continue;
    const me = g.turn, them = 1 - me;
    const hidden = g.pieces.filter(p => p && p.o === them && p.pos >= 0 && !p.rv && !p.sc);
    // two hidden pieces with different ranks and the same "has moved" mark (so the public view is identical)
    let a = null, b = null;
    for (const p of hidden) for (const q of hidden) if (!a && p !== q && p.r !== q.r && p.mv === q.mv) { a = p; b = q; }
    if (!a) continue;
    for (const level of ['hard', 'medium']) {
      const before = Bots.chooseMove(E.publicView(g), E.privateView(g, me), me, level, Odds.mulberry(99));
      const pubBefore = JSON.stringify(E.publicView(g));
      [a.r, b.r] = [b.r, a.r];
      assert.equal(JSON.stringify(E.publicView(g)), pubBefore, 'the swap is invisible in the public view');
      const after = Bots.chooseMove(E.publicView(g), E.privateView(g, me), me, level, Odds.mulberry(99));
      [a.r, b.r] = [b.r, a.r];
      assert.deepEqual(after, before, level + ' move changed when hidden ranks changed (seed ' + seed + ')');
      checked++;
    }
  }
  assert.ok(checked >= 8, 'enough positions checked: ' + checked);
  ok('fair play: ' + checked + ' decisions unchanged when hidden enemy ranks are swapped');
}

// 2. Reading moves: an unknown piece that steps up next to my revealed Captain is more likely one that beats it;
//    one that steps away from it is more likely one that loses to it
{
  // a tiny hand-made public view: my (seat 0) Captain at 55 is revealed; enemy piece 12 steps 35 -> 45 (next to
  // it), enemy piece 18 steps 54 -> 44 (away from it)
  const cells = new Array(100).fill(null);
  cells[55] = [0, 95, CAPTAIN, 1];
  cells[45] = [1, 12, null, 1];
  cells[44] = [1, 18, null, 1];
  for (let k = 0; k < 6; k++) cells[k] = [1, k, null, 0]; // the rest of a Barrage army, never moved
  const pub = { opts: E.newGame({ variant: 'barrage' }).opts, cells, dead: [], ply: 30, turn: 0,
    hist: [{ s: 1, f: 35, t: 45, id: 12 }, { s: 0, f: 85, t: 75, id: 80 }, { s: 1, f: 54, t: 44, id: 18 }] };
  cells[75] = [0, 80, null, 1];
  const mine = { own: [[95, CAPTAIN], [80, SERGEANT]] };
  const like = Bots._readMoves(pub, mine, 0, Bots.T);
  assert.ok(like && like[12] && like[18], 'evidence for both pieces');
  assert.ok(like[12][GENERAL] > like[12][SCOUT], 'stepping up to a Captain: General more likely than Scout');
  assert.ok(like[18][SCOUT] > like[18][GENERAL], 'stepping away from a Captain: Scout more likely than General');
  assert.equal(like[12][BOMB], 1, 'Bomb / Flag untouched (moved pieces are ruled out elsewhere)');
  // and the evidence reaches the odds the computer plays with
  const o = Odds.analyze(pub, 0, { prior: 'flat', like, forceSample: true, steps: 40000, seed: 3 });
  const plain = Odds.analyze(pub, 0, { prior: 'flat', forceSample: true, steps: 40000, seed: 3 });
  assert.ok(o.byId[12][GENERAL] > plain.byId[12][GENERAL] + 0.05, 'odds of a General go up for the piece that stepped up: ' +
    plain.byId[12][GENERAL].toFixed(2) + ' -> ' + o.byId[12][GENERAL].toFixed(2));
  ok('reading moves: step-up / step-away nudges the odds the right way');
}

// 3. Repeatable: same position and seed, same move (the deep look counts positions, not milliseconds)
{
  const g = midGame(7, 60);
  const me = g.turn;
  const a = Bots.chooseMove(E.publicView(g), E.privateView(g, me), me, 'hard', Odds.mulberry(5));
  const b = Bots.chooseMove(E.publicView(g), E.privateView(g, me), me, 'hard', Odds.mulberry(5));
  assert.deepEqual(a, b);
  assert.ok(Bots.stats.depth >= 3, 'deep look reached at least 3 moves, got ' + Bots.stats.depth);
  ok('repeatable, deep look depth ' + Bots.stats.depth + ' (' + Bots.stats.nodes + ' positions)');
}
console.log(`ai-strength: ${pass} passed`);
