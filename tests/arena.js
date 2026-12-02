/* Arena: plays whole games between any two computers on the real engine and prints who is stronger.
   Run:  node tests/arena.js <games> [classic|barrage] [A] [B]
         A and B are "<code>:<level>": code = new (js/bots.js as it is now) or base (tests/baseline-ai.js,
         the frozen computer from before the stronger Hard); level = easy | medium | hard | random.
         Defaults: 100 classic new:hard base:hard.
   Examples:
         node tests/arena.js 200 classic new:hard base:hard     the headline number
         node tests/arena.js 200 classic base:hard base:hard    fairness check: must come out even
         node tests/arena.js 200 barrage new:hard new:medium    is Hard above Medium?
   Fair by construction: A takes Red in even games and Blue in odd games; every game has its own seed, and
   each seat has its own random stream (so one computer's dice never shift the other's). Same arguments =
   same games = same numbers (the computers think by node count, not by the clock).
   A game with no capture for 600 moves, or 3000 moves in all, is a draw (half a point each).
   Env: THREADS (default 2: other work runs on this laptop), SEED (default 1), OPTS='{"rescue":true}' for a
   rule variant, TUNE_A / TUNE_B='{"K":8}' to override that side's Bots.T knobs (barrage knobs under "barrage"). */
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const path = require('path');
const E = require('../js/engine.js');
const Odds = require('../js/odds.js');

function loadBots(code, tune) {
  const file = code === 'base' ? path.join(__dirname, 'baseline-ai.js') : path.join(__dirname, '..', 'js', 'bots.js');
  const B = require(file);
  // the page keeps a wall-clock safety cap; here thinking is by node count only, so runs repeat exactly
  if (B.T.maxMs !== undefined) B.T.maxMs = 0;
  if (tune) {
    const t = JSON.parse(tune);
    for (const k of Object.keys(t)) {
      if (t[k] && typeof t[k] === 'object' && !Array.isArray(t[k]) && B.T[k]) Object.assign(B.T[k], t[k]);
      else B.T[k] = t[k];
    }
  }
  return B;
}

function playOne(sides, variant, seed, opts) {
  // sides[seat] = {B, level}
  const rngs = [Odds.mulberry(seed * 2 + 11), Odds.mulberry(seed * 2 + 1000003)];
  const g = E.newGame(Object.assign({ variant }, opts));
  for (const s of [0, 1]) E.apply(g, s, { type: 'setup', layout: E.layoutFromOwn(sides[s].B.chooseSetup(variant, sides[s].level, rngs[s]), s) });
  let quiet = 0;
  const ms = [0, 0], n = [0, 0], mx = [0, 0];
  while (g.phase === 'play') {
    const s = g.turn;
    const pub = E.publicView(g);
    if (g.pend) { E.apply(g, s, sides[s].B.chooseRescue(pub, E.privateView(g, s), s, sides[s].level, rngs[s])); continue; }
    const t0 = performance.now();
    const m = sides[s].B.chooseMove(pub, E.privateView(g, s), s, sides[s].level, rngs[s]);
    const dt = performance.now() - t0;
    ms[s] += dt; n[s]++; if (dt > mx[s]) mx[s] = dt;
    if (!m) { E.apply(g, s, { type: 'resign' }); break; }
    if (!E.isLegal(g, s, m.from, m.to)) throw new Error('illegal move from ' + sides[s].level + ' seat ' + s + ': ' + m.from + '->' + m.to);
    const rec = E.doMove(g, s, m.from, m.to);
    quiet = rec.b ? 0 : quiet + 1;
    if (quiet >= 600 || g.ply >= 3000) return { winner: -1, plies: g.ply, why: 'cap', ms, n, mx };
  }
  return { winner: g.result.winner, plies: g.ply, why: g.result.why, ms, n, mx };
}

if (!isMainThread) {
  const { jobs, a, b, variant, opts, tuneA, tuneB } = workerData;
  const [ac, al] = a.split(':'), [bc, bl] = b.split(':');
  // two separate copies of the module when both sides use the same code but different knobs
  const BA = loadBots(ac, tuneA);
  let BB;
  if (bc === ac && (tuneA || tuneB)) {
    const file = require.resolve(ac === 'base' ? './baseline-ai.js' : '../js/bots.js');
    delete require.cache[file];
    BB = loadBots(bc, tuneB);
  } else BB = loadBots(bc, tuneB);
  const A = { B: BA, level: al }, Bs = { B: BB, level: bl };
  for (const j of jobs) {
    const r = playOne(j.aSeat === 0 ? [A, Bs] : [Bs, A], variant, j.seed, opts);
    parentPort.postMessage(Object.assign({ aSeat: j.aSeat, i: j.i }, r));
  }
  parentPort.postMessage({ done: true });
} else if (process.argv[2] === 'sum') {
  // node tests/arena.js sum <log files...>: add up games written with LOG=<file> (survives a run cut short)
  let w = 0, d = 0, l = 0;
  for (const f of process.argv.slice(3)) for (const line of require('fs').readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.winner === -1) d++; else if (m.winner === m.aSeat) w++; else l++;
  }
  const n = w + d + l, score = (w + 0.5 * d) / n;
  const ci = 1.96 * Math.sqrt((w * (1 - score) ** 2 + d * (0.5 - score) ** 2 + l * score ** 2) / n / n);
  console.log('A scores ' + (score * 100).toFixed(1) + '% +/- ' + (ci * 100).toFixed(1) + '  (' + w + ' wins, ' + d + ' draws, ' + l + ' losses in ' + n + ' games)');
} else {
  const games = +process.argv[2] || 100;
  const variant = process.argv[3] === 'barrage' ? 'barrage' : 'classic';
  const a = process.argv[4] || 'new:hard', b = process.argv[5] || 'base:hard';
  const opts = process.env.OPTS ? JSON.parse(process.env.OPTS) : {};
  const seed0 = +process.env.SEED || 1;
  const threads = Math.max(1, Math.min(+process.env.THREADS || 2, games));
  const jobs = [];
  for (let i = 0; i < games; i++) jobs.push({ i, aSeat: i % 2, seed: (seed0 * 1000003 + (i >> 1) * 7919 + (i % 2) * 104729) >>> 0 });
  const per = Array.from({ length: threads }, () => []);
  jobs.forEach((j, i) => per[i % threads].push(j));
  const T = { games: 0, w: 0, l: 0, d: 0, plies: 0, ends: {}, red: 0, ms: [0, 0], n: [0, 0], mx: [0, 0] };
  let left = threads;
  const t0 = Date.now();
  for (const js of per) {
    const w = new Worker(__filename, { workerData: { jobs: js, a, b, variant, opts, tuneA: process.env.TUNE_A || '', tuneB: process.env.TUNE_B || '' } });
    w.on('message', m => {
      if (m.done) { if (--left === 0) report(); return; }
      if (process.env.LOG) require('fs').appendFileSync(process.env.LOG, JSON.stringify({ i: m.i, aSeat: m.aSeat, winner: m.winner, plies: m.plies, why: m.why }) + '\n');
      T.games++; T.plies += m.plies; T.ends[m.why] = (T.ends[m.why] || 0) + 1;
      if (m.winner === -1) T.d++; else if (m.winner === m.aSeat) T.w++; else T.l++;
      if (m.winner === 0) T.red++;
      const bs = 1 - m.aSeat;
      T.ms[0] += m.ms[m.aSeat]; T.n[0] += m.n[m.aSeat]; T.mx[0] = Math.max(T.mx[0], m.mx[m.aSeat]);
      T.ms[1] += m.ms[bs]; T.n[1] += m.n[bs]; T.mx[1] = Math.max(T.mx[1], m.mx[bs]);
      if (process.env.PROGRESS && T.games % 20 === 0) console.error(T.games + '/' + games + '  ' + T.w + '-' + T.d + '-' + T.l);
    });
    w.on('error', e => { console.error(e); process.exit(1); });
  }
  function report() {
    const n = T.games;
    const score = (T.w + 0.5 * T.d) / n;
    // spread of the per-game points (1, 0.5, 0), so draws narrow the interval as they should
    const varr = (T.w * (1 - score) ** 2 + T.d * (0.5 - score) ** 2 + T.l * score ** 2) / n;
    const ci = 1.96 * Math.sqrt(varr / n);
    const out = {
      variant, opts, A: a, B: b, games: n, aWins: T.w, draws: T.d, bWins: T.l,
      aScore: +(score * 100).toFixed(1), ci95: +(ci * 100).toFixed(1),
      redWins: T.red, avgMoves: Math.round(T.plies / n), ends: T.ends,
      msPerMove: { A: +(T.ms[0] / Math.max(1, T.n[0])).toFixed(1), B: +(T.ms[1] / Math.max(1, T.n[1])).toFixed(1), maxA: Math.round(T.mx[0]), maxB: Math.round(T.mx[1]) },
      seconds: Math.round((Date.now() - t0) / 1000), threads, seed: seed0,
    };
    console.log(a + ' vs ' + b + ' (' + variant + '): ' + out.aScore + '% +/- ' + out.ci95 + '  (' + T.w + ' wins, ' + T.d + ' draws, ' + T.l + ' losses in ' + n + ' games)');
    console.log(JSON.stringify(out));
  }
}
