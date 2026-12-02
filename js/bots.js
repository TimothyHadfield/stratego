/* Computer players. They only use what a real player at the table could know: their own pieces plus the
   public view (what moved, what fights showed). Levels:
   - easy:   random setup with the Flag on the back row; moves mostly at random, takes sure wins
   - medium: a real human setup; picks the move with the best expected result using the flat odds
   - hard:   a real human setup; reads the enemy's recent moves (a piece stepping up to one of mine it knows
             is likelier one that beats it), samples several guesses of the enemy army from those odds, and in
             each guess searches several moves deep (alpha-beta, by a fixed count of positions, skipping
             attacks a player who can't see the target would not make), plus a hunting plan.
             docs/ai-strength.md has the method, sources and measurements. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'), require('./odds.js'), require('./data.js'));
  else root.StrBots = factory(root.StrEngine, root.StrOdds, root.StrData);
})(typeof self !== 'undefined' ? self : this, function (E, Odds, D) {
  'use strict';
  const { FLAG, SPY, SCOUT, MINER, MARSHAL, BOMB } = E;
  const CODE = 'FS23456789MB';
  const FLAG_VALUE = 150; // about the whole enemy army: taking the Flag wins

  // ------------------------------------------------------------------ setups (own view: k = depth*10 + col)
  function shuffle(a, rng) { for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function armyList(variant) { const out = []; E.ARMIES[variant].forEach((n, r) => { for (let k = 0; k < n; k++) out.push(r); }); return out; }

  function randomSetup(variant, rng) {
    if (variant === 'barrage') return barrageSetup(rng, false);
    const own = new Array(40).fill(-1);
    const flagK = 30 + ((rng() * 10) | 0);
    own[flagK] = FLAG;
    const rest = shuffle(armyList('classic').filter(r => r !== FLAG), rng);
    let j = 0;
    for (let k = 0; k < 40; k++) if (own[k] < 0) own[k] = rest[j++];
    return own;
  }
  /** Own view: can an enemy Scout reach the Flag in one run straight down its column? (lake columns are shielded) */
  function flagLaneOpen(own) {
    const f = own.indexOf(FLAG);
    if (f < 0) return false;
    const col = f % 10;
    if (col === 2 || col === 3 || col === 6 || col === 7) return false;
    for (let k = f - 10; k >= 0; k -= 10) if (own[k] >= 0) return false;
    return true;
  }
  function barrageSetup(rng, careful) {
    const own = new Array(40).fill(-1);
    const free = k => own[k] < 0;
    const pick = ks => { const c = ks.filter(free); return c[(rng() * c.length) | 0]; };
    const range = (d0, d1) => { const o = []; for (let d = d0; d <= d1; d++) for (let c = 0; c < 10; c++) o.push(d * 10 + c); return o; };
    const f = pick(careful ? range(3, 3) : range(2, 3));
    own[f] = FLAG;
    const nb = [f - 10, f % 10 > 0 ? f - 1 : -1, f % 10 < 9 ? f + 1 : -1].filter(k => k >= 0 && free(k));
    own[careful && nb.length && rng() < 0.6 ? nb[(rng() * nb.length) | 0] : pick(range(1, 3))] = BOMB;
    own[pick(range(1, 2))] = MARSHAL;
    own[pick(range(1, 2))] = E.GENERAL;
    own[pick(range(1, 3))] = SPY;
    own[pick(range(1, 3))] = MINER;
    own[pick(range(0, 1))] = SCOUT;
    own[pick(range(0, 1))] = SCOUT;
    // never leave the Flag open to one Scout run down its column: put a piece (usually the Bomb) in front
    if (flagLaneOpen(own)) {
      const movers = [];
      for (let k = 0; k < 40; k++) if (own[k] >= 0 && k !== f) movers.push(k);
      const bomb = movers.find(k => own[k] === BOMB);
      const from = bomb !== undefined && rng() < 0.7 ? bomb : movers[(rng() * movers.length) | 0];
      own[f - 10] = own[from];
      own[from] = -1;
    }
    return own;
  }
  function realSetup(rng) {
    if (!D || !D.setups || !D.setups.length) return null;
    const s = D.setups[(rng() * D.setups.length) | 0];
    const own = s.split('').map(ch => CODE.indexOf(ch));
    if (rng() < 0.5) { // mirror left-right for variety
      const m = own.slice();
      for (let k = 0; k < 40; k++) m[Math.floor(k / 10) * 10 + (9 - (k % 10))] = own[k];
      return m;
    }
    return own;
  }
  /** Own view: Flag on the back row and every square next to it (inside the setup) a Bomb. */
  function flagWalled(own) {
    const f = own.indexOf(FLAG);
    if (f < 30) return false;
    const nb = [f - 10];
    if (f % 10 > 0) nb.push(f - 1);
    if (f % 10 < 9) nb.push(f + 1);
    return nb.every(k => own[k] === BOMB);
  }
  /** Own view: the squares next to back-row square c that lie inside the setup (front, left, right). */
  function backNb(c) { const nb = [c - 10]; if (c % 10 > 0) nb.push(c - 1); if (c % 10 < 9) nb.push(c + 1); return nb; }
  /** Own view: wall a second back-row piece in with spare Bombs, so the real Flag has a twin (a decoy).
      Bombs next to the Flag stay put; returns null when no decoy square fits. */
  function addDecoyWall(own, rng) {
    const f = own.indexOf(FLAG);
    const keep = new Set([f].concat(backNb(f)));
    const spare = [];
    for (let k = 0; k < 40; k++) if (own[k] === BOMB && !keep.has(k)) spare.push(k);
    const spots = [];
    for (let c = 30; c < 40; c++) {
      if (Math.abs((c % 10) - (f % 10)) < 3 || own[c] === BOMB) continue;
      const need = backNb(c).filter(k => own[k] !== BOMB);
      if (backNb(c).some(k => keep.has(k)) || need.length > spare.filter(k => !backNb(c).includes(k) && k !== c).length) continue;
      spots.push(c);
    }
    if (!spots.length) return null;
    const c = spots[(rng() * spots.length) | 0];
    const out = own.slice();
    const pool = shuffle(spare.filter(k => !backNb(c).includes(k) && k !== c), rng);
    for (const k of backNb(c)) if (out[k] !== BOMB) { const b = pool.pop(); out[b] = out[k]; out[k] = BOMB; }
    return out;
  }
  /** Hard's Classic setup: a real setup with the Flag walled in by Bombs on the back row, picked among
      several shapes so a repeat player can't learn one spot: plain, or with a second (decoy) wall of
      Bombs around another back-row piece, so cracking one wall finds the Flag only half the time. */
  function hardClassicSetup(rng) {
    let s = null;
    for (let t = 0; t < 400 && !s; t++) { const r = realSetup(rng); if (r && flagWalled(r)) s = r; }
    if (!s) return null;
    const mix = T.flagMix || [1, 0];
    const roll = rng() * (mix[0] + mix[1]);
    if (roll < mix[0]) return s;
    return addDecoyWall(s, rng) || s;
  }
  /** Hard's Barrage setup: the Flag on the back row behind the Bomb, in a corner (one open side) most
      of the time, otherwise on another back-row square, so its spot isn't always the same. Off the
      corner it stands alone (sideEmpty 2: nothing beside it; measured 70.7% vs Medium alone, while
      pieces beside it gave the Flag away: 60-64%). */
  function hardBarrageSetup(rng) {
    const mix = T.barrage.flagMix || [1, 0];
    const corner = rng() * (mix[0] + mix[1]) < mix[0];
    for (let t = 0; t < 400; t++) {
      const s = barrageSetup(rng, true), f = s.indexOf(FLAG);
      if (s[f - 10] !== BOMB) continue;
      if (corner ? (f === 30 || f === 39) && (T.barrage.cornerFlag < 2 || s[f === 30 ? 31 : 38] >= 0)
        : f !== 30 && f !== 39 && (!T.barrage.sideEmpty || (s[f - 1] < 0) + (s[f + 1] < 0) >= T.barrage.sideEmpty)) return s;
    }
    return null;
  }
  /** A setup in own view for this level. */
  function chooseSetup(variant, level, rng) {
    if (variant === 'barrage') {
      if (level === 'hard' && T.barrage.cornerFlag) { const s = hardBarrageSetup(rng); if (s) return s; }
      return barrageSetup(rng, level !== 'easy');
    }
    if (level === 'easy') return randomSetup('classic', rng);
    if (level === 'hard' && T.safeSetup) { const s = hardClassicSetup(rng); if (s) return s; }
    return realSetup(rng) || randomSetup('classic', rng);
  }

  // ------------------------------------------------------------------ values
  function values(myRanks, theirLeft) {
    // what each rank is worth to its owner; the Spy matters while the enemy Marshal lives,
    // Miners matter more when few are left
    const v = [FLAG_VALUE, 2, 1.6, 3.5, 2.2, 2.8, 4, 5.5, 7.5, 11, 16, 2.5];
    if (theirLeft && !theirLeft[MARSHAL]) v[SPY] = 0.8;
    if (myRanks && myRanks[MINER] !== undefined && myRanks[MINER] <= 2) v[MINER] = 6;
    return v;
  }

  // ------------------------------------------------------------------ a light board for look-ahead
  // own[sq]: -1 empty, 0/1 owner; rk[sq]: rank (exact in a guessed world)
  function worldFrom(g, seat, guess) {
    const own = new Int8Array(100).fill(-1), rk = new Int8Array(100).fill(-1);
    for (let sq = 0; sq < 100; sq++) {
      const id = g.board[sq];
      if (id < 0) continue;
      const p = g.pieces[id];
      own[sq] = p.o;
      rk[sq] = p.r >= 0 ? p.r : (guess && guess[id] !== undefined ? guess[id] : 4);
    }
    return { own, rk };
  }
  function genMoves(w, side, strike, out) {
    out.length = 0;
    for (let sq = 0; sq < 100; sq++) {
      if (w.own[sq] !== side) continue;
      const r = w.rk[sq];
      if (r === FLAG || r === BOMB) continue;
      for (const d of E.DIRS) {
        let t = sq, dist = 0;
        while (true) {
          const col = t % 10;
          if ((d === -1 && col === 0) || (d === 1 && col === 9)) break;
          t += d;
          if (t < 0 || t > 99 || E.IS_LAKE[t]) break;
          dist++;
          if (w.own[t] >= 0) { if (w.own[t] !== side && (dist === 1 || strike)) out.push(sq * 100 + t); break; }
          out.push(sq * 100 + t);
          if (r !== SCOUT) break;
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ move choice
  function dist(a, b) { return Math.abs(Math.floor(a / 10) - Math.floor(b / 10)) + Math.abs((a % 10) - (b % 10)); }

  function context(pub, mine, seat, prior) {
    const g = E.fromView(pub, mine);
    const legal = E.legalMoves(g, seat);
    const odds = Odds.analyze(pub, seat, { prior: pub.opts.variant === 'barrage' ? 'flat' : prior, steps: prior === 'real' ? 12000 : 8000 });
    const myCount = new Array(12).fill(0);
    for (const [id, r] of mine.own) if (g.pieces[id] && g.pieces[id].pos >= 0) myCount[r]++;
    return { g, legal, odds, val: values(myCount, odds.left), myCount };
  }

  /** Probability an enemy piece is each rank (known pieces are certain). */
  function dist12(ctx, id) {
    const p = ctx.g.pieces[id];
    if (p.r >= 0) { const a = new Float64Array(12); a[p.r] = 1; return a; }
    return ctx.odds.byId[id] || new Float64Array(12).fill(1 / 12);
  }

  /** Expected gain of attacking `def` with my piece of rank r (in my piece-value units). */
  function attackEV(ctx, r, defId, myRevealed) {
    const p = dist12(ctx, defId);
    const { val } = ctx;
    const o = ctx.g.opts;
    let ev = 0;
    for (let x = 0; x < 12; x++) {
      if (!p[x]) continue;
      const out = E.resolve(r, x, o);
      const theirs = val[x];
      if (out === 'att') ev += p[x] * theirs;
      else if (out === 'def') ev -= p[x] * val[r];
      else ev += p[x] * (theirs - val[r]);
    }
    if (!ctx.g.pieces[defId].rv) ev += 0.5;          // learning what it is is worth something
    if (!myRevealed) ev -= 0.06 * val[r];           // showing my own rank costs a little
    return ev;
  }

  /** How threatened my piece of rank r would be on square sq (expected loss), from enemy pieces next to it. */
  function danger(ctx, seat, r, sq, revealed, ignoreId) {
    const g = ctx.g;
    let worst = 0;
    for (const d of E.DIRS) {
      const t = sq + d;
      if (t < 0 || t > 99 || (d === -1 && sq % 10 === 0) || (d === 1 && sq % 10 === 9)) continue;
      const id = g.board[t];
      if (id < 0 || id === ignoreId) continue;
      const e = g.pieces[id];
      if (e.o === seat || !E.movable(e.r < 0 ? 4 : e.r)) continue;
      const p = dist12(ctx, id);
      let lose = 0;
      for (let x = 0; x < 12; x++) if (p[x] && x !== FLAG && x !== BOMB) {
        const out = E.resolve(x, r, g.opts);
        if (out === 'att') lose += p[x]; else if (out === 'both') lose += p[x] * 0.5;
      }
      // an enemy that can't see my rank attacks less often
      const willing = revealed ? 0.9 : 0.45;
      worst = Math.max(worst, lose * willing * ctx.val[r]);
    }
    return worst;
  }

  /** Pull toward good targets: best (attack value / distance) from square sq for my rank r. */
  function pull(ctx, seat, r, sq) {
    const g = ctx.g;
    let best = 0;
    for (let t = 0; t < 100; t++) {
      const id = g.board[t];
      if (id < 0) continue;
      const e = g.pieces[id];
      if (e.o === seat) continue;
      const ev = attackEV(ctx, r, id, true) - 0.5;
      if (ev <= 0) continue;
      const s = ev / (1 + dist(sq, t));
      if (s > best) best = s;
    }
    return best;
  }

  function myRank(mine, id) {
    for (const [i, r] of mine.own) if (i === id) return r;
    return -1;
  }

  function scoreMove(ctx, seat, mine, from, to, level) {
    const g = ctx.g;
    const id = g.board[from];
    const me = g.pieces[id];
    const r = me.r;
    const tid = g.board[to];
    let s = 0;
    if (tid >= 0) {
      s += attackEV(ctx, r, tid, me.rv);
      // if I win, my piece stands revealed on the target square
      const p = dist12(ctx, tid);
      let winP = 0;
      for (let x = 0; x < 12; x++) if (p[x] && E.resolve(r, x, g.opts) === 'att') winP += p[x];
      if (p[FLAG] > 0.999) return 1e6;
      s -= winP * danger(ctx, seat, r, to, true, tid) * 0.8;
    } else {
      const dNow = danger(ctx, seat, r, from, me.rv, -1);
      const dNew = danger(ctx, seat, r, to, me.rv || Math.abs(to - from) > 10 || (Math.abs(to - from) > 1 && Math.abs(to - from) < 10), -1);
      s += dNow - dNew;
      if (level !== 'easy') s += 1.2 * (pull(ctx, seat, r, to) - pull(ctx, seat, r, from));
      const fwd = seat === 0 ? Math.floor(from / 10) - Math.floor(to / 10) : Math.floor(to / 10) - Math.floor(from / 10);
      s += 0.04 * fwd * (r === SCOUT || r === MINER ? 0.5 : 1);
      if (r === SCOUT && dist(from, to) > 1) s -= 0.15; // moving far shows it's a Scout
      // a piece that leaves a square next to my own Flag opens it up
      for (const [fid, fr] of mine.own) if (fr === FLAG && g.pieces[fid] && g.pieces[fid].pos >= 0 && E.adjacent(from, g.pieces[fid].pos) && r !== SCOUT) s -= 0.3;
    }
    return s;
  }

  // Hard's search settings (node tools may override them to measure)
  // flagMix: Hard's setup shapes, as weights [plain walled Flag, + decoy wall] (Classic) and
  // [back corner, other back-row square] (Barrage)
  // nodes: positions the deep look may visit per move (0 = the old quick two-move look); maxD: deepest look;
  // qd: capture moves played out past the end of a line; fv: what a Flag is worth in the deep look;
  // sDef / sOff: weight of the Flag race inside the deep look; maxMs: stop deepening on a very slow device
  // topN: only this many best moves (by the quick look) get the deep look; gate / gateT: skip attacks on hidden
  // pieces worth less than -gateT to the attacker from what it knows; flagNb: how much an unmoved piece among
  // unmoved pieces / known Bombs looks like the Flag; bel*: how much stepping up to / away from a known piece
  // shifts the odds (Up / UpLose: ranks that beat / lose to it after a step up; Away / AwayLose after a step away)
  const T = { K: 6, lookW: 0.7, baseW: 0.6, replyW: 0.85, blind: 0, ply3: 0, defW: 4, offW: 1.5, safeSetup: 1, guard: 3, gR: 4, still: 0,
    nodes: 40000, maxD: 8, qd: 4, fv: 600, sDef: 2, sOff: 1, maxMs: 700,
    topN: 5, gate: 1, gateT: 0.3, flagNb: 0, bel: 1, belBase: 1, belUp: 2, belUpLose: 0.5, belAway: 0.6, belAwayLose: 1.6,
    flagMix: [0.5, 0.5], barrage: { baseW: 0.2, defW: 10, still: 8, cornerFlag: 1, flagMix: [0.6, 0.4], sideEmpty: 2, sDef: 5, flagNb: 2.5 } };
  const stats = { nodes: 0, depth: 0 }; // the last Hard move: positions visited and depth reached

  // ------------------------------------------------------------------ the race for the Flag
  const RACE = [1.6, 1, 0.55, 0.3, 0.16, 0.08, 0.03];
  /** Moves-to-reach costs from every square to `target` (a Flag of `owner`) for the other side's pieces:
      an empty square or one of their own costs 1, a defender costs 3 (a fight), a Bomb only a Miner can
      pass (cost 2). Two maps: for Miners (cm) and for everyone else (cn). */
  function raceMaps(w, target, owner, cm, cn) {
    for (const [map, miner] of [[cm, true], [cn, false]]) {
      map.fill(99);
      map[target] = 0;
      const q = [target];
      while (q.length) {
        const y = q.shift();
        const r = w.own[y] === owner ? w.rk[y] : -1;
        const enter = y === target ? 1 : r === BOMB ? (miner ? 2 : 0) : r >= 0 ? 3 : 1;
        if (!enter) continue;
        const dy = map[y] + enter;
        for (const d of E.DIRS) {
          const x = y + d;
          if (x < 0 || x > 99 || (d === -1 && y % 10 === 0) || (d === 1 && y % 10 === 9) || E.IS_LAKE[x]) continue;
          if (dy < map[x]) { map[x] = dy; q.push(x); }
        }
      }
    }
  }
  /** How close the attackers (not `owner`) stand to `target`, summed over their movable pieces. */
  function flagRace(w, target, owner, cm, cn) {
    raceMaps(w, target, owner, cm, cn);
    let s = 0;
    for (let sq = 0; sq < 100; sq++) {
      if (w.own[sq] < 0 || w.own[sq] === owner) continue;
      const r = w.rk[sq];
      if (r === FLAG || r === BOMB) continue;
      const d = Math.ceil((r === MINER ? cm : cn)[sq]) - 1;
      if (d < RACE.length) s += RACE[d < 0 ? 0 : d] * (T.rw ? (r >= 8 ? 1.6 : r === MINER ? 1.2 : r >= 6 ? 1 : 0.6) : 1);
    }
    return s;
  }
  function findFlag(w, side) {
    for (let sq = 0; sq < 100; sq++) if (w.own[sq] === side && w.rk[sq] === FLAG) return sq;
    return -1;
  }
  function me0(g, f) { return g.board[f] >= 0 ? g.pieces[g.board[f]] : null; }
  /** In the look-ahead: does the enemy know the rank of my piece now on square b (after my move f->t)? */
  function shown(g, b, f, t, mover) {
    if (b === t) return !!(mover && (mover.rv || g.board[t] >= 0 || dist(f, t) > 1));
    const id = g.board[b];
    return id >= 0 && !!g.pieces[id].rv;
  }

  // ------------------------------------------------------------------ Hard's deep look-ahead
  // In one guessed world (every rank filled in) this is ordinary game-tree search: my move, their best
  // answer, my best answer to that ... with alpha-beta cut-offs, and at the end of the line any captures
  // still hanging are played out (quiescence), so a line never stops in the middle of an exchange.
  // The score is material (piece values) plus how close each side stands to the other's Flag.
  // It thinks by node count, not by the clock, so the same position always gives the same move.
  const NBR = [], RAY = [];
  for (let sq = 0; sq < 100; sq++) {
    const nb = [], rays = [];
    for (const d of E.DIRS) {
      const ray = [];
      let t = sq;
      while (true) {
        const col = t % 10;
        if ((d === -1 && col === 0) || (d === 1 && col === 9)) break;
        t += d;
        if (t < 0 || t > 99 || E.IS_LAKE[t]) break;
        ray.push(t);
      }
      if (ray.length) { nb.push(ray[0]); rays.push(Int8Array.from(ray)); }
    }
    NBR.push(Int8Array.from(nb)); RAY.push(rays);
  }
  const MAXPLY = 40, MAXMV = 360, INF = 1e9;
  const SR = {
    own: null, rk: null, me: 0, sc: 0, nodes: 0, limit: 0, stop: false, strike: true,
    res: new Int8Array(144), val: new Float64Array(12),
    pm: new Float32Array(1200), pe: new Float32Array(1200), // score of my / their piece of rank r on sq (r*100+sq), from my side
    mv: new Int32Array(MAXPLY * MAXMV), ms: new Float32Array(MAXPLY * MAXMV),
    hist: new Float32Array(20000), killer: new Int32Array(MAXPLY * 2), fv: 300, qd: 4,
    // kn[sq]: the piece there is known to the other side; pid[sq]: its id; ev[side*1200 + r*100 + id]: what attacking
    // hidden piece id with rank r looks worth to side, from what that side knows (gate: skip attacks it would not make)
    kn: new Int8Array(100), pid: new Int16Array(100), ev: new Float32Array(2400), gate: 0, gateT: 0,
  };
  /** Moves of `side` into the ply's buffer with an ordering score; returns how many. Captures the mover
      loses are left out (in a fully known world they only throw a piece away). capsOnly: captures only. */
  function dGen(side, ply, capsOnly) {
    const own = SR.own, rk = SR.rk, mv = SR.mv, ms = SR.ms, base = ply * MAXMV, res = SR.res, val = SR.val;
    const hb = side * 10000, k1 = SR.killer[ply * 2], k2 = SR.killer[ply * 2 + 1], hist = SR.hist;
    const gate = SR.gate, kn = SR.kn, pid = SR.pid, ev = SR.ev, eb = side * 1200, gT = -SR.gateT;
    let n = 0;
    for (let sq = 0; sq < 100; sq++) {
      if (own[sq] !== side) continue;
      const r = rk[sq];
      if (r === FLAG || r === BOMB) continue;
      if (r === SCOUT) {
        const rays = RAY[sq];
        for (let i = 0; i < rays.length; i++) {
          const ray = rays[i];
          for (let j = 0; j < ray.length; j++) {
            const t = ray[j], o = own[t];
            if (o >= 0) {
              if (o !== side && (j === 0 || SR.strike) && !(gate && !kn[t] && ev[eb + r * 100 + pid[t]] < gT)) {
                const out = res[r * 12 + rk[t]];
                if (out === 0) { mv[base + n] = sq * 100 + t; ms[base + n++] = 1e6 + val[rk[t]] * 10 - val[r]; }
                else if (out === 2 && val[rk[t]] >= val[r]) { mv[base + n] = sq * 100 + t; ms[base + n++] = 5e5 + val[rk[t]] - val[r]; }
              }
              break;
            }
            if (!capsOnly) { const m = sq * 100 + t; mv[base + n] = m; ms[base + n++] = m === k1 ? 4e5 : m === k2 ? 3e5 : hist[hb + m]; }
          }
        }
        continue;
      }
      const nb = NBR[sq];
      for (let i = 0; i < nb.length; i++) {
        const t = nb[i], o = own[t];
        if (o === side) continue;
        if (o >= 0) {
          if (gate && !kn[t] && ev[eb + r * 100 + pid[t]] < gT) continue;
          const out = res[r * 12 + rk[t]];
          if (out === 0) { mv[base + n] = sq * 100 + t; ms[base + n++] = 1e6 + val[rk[t]] * 10 - val[r]; }
          else if (out === 2 && (!capsOnly || val[rk[t]] >= val[r])) { mv[base + n] = sq * 100 + t; ms[base + n++] = 5e5 + val[rk[t]] - val[r]; }
        } else if (!capsOnly) { const m = sq * 100 + t; mv[base + n] = m; ms[base + n++] = m === k1 ? 4e5 : m === k2 ? 3e5 : hist[hb + m]; }
      }
    }
    return n;
  }
  /** Search one side's best result (from that side's view) to `depth` more moves. */
  function dSearch(side, depth, alpha, beta, ply) {
    if (++SR.nodes > SR.limit) { SR.stop = true; return 0; }
    const own = SR.own, rk = SR.rk, me = SR.me, quiet = depth <= 0;
    let best = -INF;
    if (quiet) {
      // stand pat: the side to move may leave things as they are
      best = side === me ? SR.sc : -SR.sc;
      if (best >= beta || depth <= -SR.qd || ply >= MAXPLY - 1) return best;
      if (best > alpha) alpha = best;
    }
    const n = dGen(side, ply, quiet);
    if (!n) return quiet ? best : -SR.fv + ply; // nothing to move: that side has lost
    const mv = SR.mv, ms = SR.ms, base = ply * MAXMV;
    const mine = side === me, pm = mine ? SR.pm : SR.pe, po = mine ? SR.pe : SR.pm;
    for (let i = 0; i < n; i++) {
      // next best by ordering score
      let bi = i, bs = ms[base + i];
      for (let j = i + 1; j < n; j++) if (ms[base + j] > bs) { bs = ms[base + j]; bi = j; }
      const m = mv[base + bi];
      mv[base + bi] = mv[base + i]; ms[base + bi] = ms[base + i]; mv[base + i] = m;
      const f = (m / 100) | 0, t = m - f * 100;
      const a = rk[f], o = own[t], d = rk[t], sc0 = SR.sc;
      const kn = SR.kn, pid = SR.pid, kf = kn[f], kt = kn[t], pf = pid[f], pt = pid[t];
      let v;
      if (o >= 0) {
        if (d === FLAG) v = SR.fv - ply;
        else {
          const out = SR.res[a * 12 + d];
          SR.sc -= pm[a * 100 + f] + po[d * 100 + t];
          own[f] = -1;
          if (out === 0) { own[t] = side; rk[t] = a; kn[t] = 1; pid[t] = pf; SR.sc += pm[a * 100 + t]; } else own[t] = -1;
          v = -dSearch(1 - side, depth - 1, -beta, -alpha, ply + 1);
          own[f] = side; rk[f] = a; own[t] = o; rk[t] = d; SR.sc = sc0;
          kn[f] = kf; kn[t] = kt; pid[f] = pf; pid[t] = pt;
        }
      } else {
        SR.sc += pm[a * 100 + t] - pm[a * 100 + f];
        own[f] = -1; own[t] = side; rk[t] = a;
        kn[t] = kf || (a === SCOUT && t - f !== 10 && f - t !== 10 && t - f !== 1 && f - t !== 1) ? 1 : 0; pid[t] = pf;
        v = -dSearch(1 - side, depth - 1, -beta, -alpha, ply + 1);
        own[f] = side; rk[f] = a; own[t] = -1; SR.sc = sc0;
        kn[f] = kf; pid[f] = pf; kn[t] = kt; pid[t] = pt;
      }
      if (SR.stop) return 0;
      if (v > best) {
        best = v;
        if (v > alpha) {
          alpha = v;
          if (v >= beta) {
            if (o < 0) { // a quiet move that refutes: try it early next time
              if (SR.hist[side * 10000 + m] < 2e5) SR.hist[side * 10000 + m] += depth * depth;
              if (SR.killer[ply * 2] !== m) { SR.killer[ply * 2 + 1] = SR.killer[ply * 2]; SR.killer[ply * 2] = m; }
            }
            break;
          }
        }
      }
    }
    return best;
  }
  /** Value (for me) of making root move f->t in the current world and then searching depth-1 more moves. */
  function dRoot(f, t, depth) {
    const own = SR.own, rk = SR.rk, me = SR.me, a = rk[f], o = own[t], d = rk[t], sc0 = SR.sc;
    const kn = SR.kn, pid = SR.pid, kf = kn[f], kt = kn[t], pf = pid[f], pt = pid[t];
    let v;
    if (o >= 0) {
      if (d === FLAG) return SR.fv;
      const out = SR.res[a * 12 + d];
      SR.sc -= SR.pm[a * 100 + f];
      own[f] = -1;
      if (out !== 1) SR.sc -= SR.pe[d * 100 + t]; // the defender falls too
      if (out === 0) { own[t] = me; rk[t] = a; kn[t] = 1; pid[t] = pf; SR.sc += SR.pm[a * 100 + t]; } else if (out === 2) own[t] = -1; else kn[t] = 1;
      v = -dSearch(1 - me, depth - 1, -INF, INF, 1);
      own[f] = me; rk[f] = a; own[t] = o; rk[t] = d; SR.sc = sc0;
    } else {
      SR.sc += SR.pm[a * 100 + t] - SR.pm[a * 100 + f];
      own[f] = -1; own[t] = me; rk[t] = a;
      kn[t] = kf || (a === SCOUT && t - f !== 10 && f - t !== 10 && t - f !== 1 && f - t !== 1) ? 1 : 0; pid[t] = pf;
      v = -dSearch(1 - me, depth - 1, -INF, INF, 1);
      own[f] = me; rk[f] = a; own[t] = -1; SR.sc = sc0;
    }
    kn[f] = kf; kn[t] = kt; pid[f] = pf; pid[t] = pt;
    return v;
  }
  /** Point the search at one guessed world: piece-square scores (material + the race for each Flag). */
  function dSetup(w, seat, val, opts, P, myFlag, cm, cn) {
    SR.own = w.own; SR.rk = w.rk; SR.me = seat; SR.strike = opts.scoutStrike;
    for (let r = 0; r < 12; r++) {
      SR.val[r] = val[r];
      for (let sq = 0; sq < 100; sq++) { SR.pm[r * 100 + sq] = val[r]; SR.pe[r * 100 + sq] = -val[r]; }
    }
    // how near their pieces stand to my Flag (bad), and mine to theirs (good), as fixed maps for this world
    if (P.sDef && myFlag >= 0) {
      raceMaps(w, myFlag, seat, cm, cn);
      for (let r = 1; r < 11; r++) for (let sq = 0; sq < 100; sq++) {
        const dd = Math.ceil((r === MINER ? cm : cn)[sq]) - 1;
        if (dd < RACE.length) SR.pe[r * 100 + sq] -= P.sDef * RACE[dd < 0 ? 0 : dd];
      }
    }
    const ef = P.sOff ? findFlag(w, 1 - seat) : -1;
    if (ef >= 0) {
      raceMaps(w, ef, 1 - seat, cm, cn);
      for (let r = 1; r < 11; r++) for (let sq = 0; sq < 100; sq++) {
        const dd = Math.ceil((r === MINER ? cm : cn)[sq]) - 1;
        if (dd < RACE.length) SR.pm[r * 100 + sq] += P.sOff * RACE[dd < 0 ? 0 : dd];
      }
    }
    let sc = 0;
    for (let sq = 0; sq < 100; sq++) { SR.pid[sq] = w.pid ? w.pid[sq] : -1; SR.kn[sq] = w.kn ? w.kn[sq] : 1; }
    for (let sq = 0; sq < 100; sq++) if (w.own[sq] >= 0) sc += (w.own[sq] === seat ? SR.pm : SR.pe)[w.rk[sq] * 100 + sq];
    SR.sc = sc;
    return sc;
  }
  /** Deep values for every legal move, averaged over the guessed worlds. Deepens one move at a time while
      the node budget lasts and keeps the last depth that finished in every world. Returns null if even the
      first depth did not fit (the caller then uses the quick two-move look). */
  function deepLook(ws, legal, seat, val, opts, P, myFlag, cm, cn, stats) {
    for (let a = 0; a < 12; a++) for (let d = 0; d < 12; d++) { const o = E.resolve(a, d, opts); SR.res[a * 12 + d] = o === 'att' ? 0 : o === 'def' ? 1 : 2; }
    SR.hist.fill(0); SR.killer.fill(0);
    SR.nodes = 0; SR.stop = false; SR.fv = P.fv; SR.qd = P.qd; SR.gate = P.gate && ws.length && ws[0].kn ? 1 : 0; SR.gateT = P.gateT || 0;
    // maxMs is only a guard for a very slow device (a phone at a third of this laptop's speed stays inside it)
    const t0 = P.maxMs && typeof performance !== 'undefined' ? performance.now() : 0;
    let done = null, doneDepth = 0, lastCost = 0, prevCost = 0;
    for (let depth = 2; depth <= P.maxD; depth++) {
      const start = SR.nodes;
      if (lastCost) {
        const grow = prevCost ? Math.max(2.5, lastCost / prevCost) : 6;
        if (SR.nodes + lastCost * grow > P.nodes) break;
      }
      SR.limit = done ? P.nodes * 2 : INF; // the first depth always finishes
      const cur = new Float64Array(legal.length);
      for (const w of ws) {
        const sc0 = dSetup(w, seat, val, opts, P, myFlag, cm, cn);
        for (let i = 0; i < legal.length && !SR.stop; i++) cur[i] += dRoot(legal[i][0], legal[i][1], depth) - sc0;
        if (done && t0 && performance.now() - t0 > P.maxMs) SR.stop = true;
        if (SR.stop) break;
      }
      if (SR.stop) break;
      done = cur; doneDepth = depth;
      prevCost = lastCost; lastCost = SR.nodes - start;
      if (t0 && performance.now() - t0 > P.maxMs * 0.4) break;
    }
    if (stats) { stats.nodes = SR.nodes; stats.depth = doneDepth; }
    return done;
  }

  /** For the deep look: which pieces each side knows, and what attacking a hidden piece looks worth to the
      attacker from what it knows (me: my odds for their piece; them: my hidden ranks still unshown, mixed
      evenly, Bombs and Flag only for pieces that never moved). Lets the search skip attacks a player who
      can't see the rank would not make, instead of picking only the lucky ones. */
  function prepKnown(ctx, seat, val) {
    const g = ctx.g, ev = SR.ev, kn = new Int8Array(100), pid = new Int16Array(100).fill(-1);
    const cntAll = new Float64Array(12), cntMov = new Float64Array(12);
    for (let sq = 0; sq < 100; sq++) {
      const id = g.board[sq];
      if (id < 0) continue;
      const p = g.pieces[id];
      pid[sq] = id; kn[sq] = p.rv ? 1 : 0;
      if (p.o === seat && !p.rv) { cntAll[p.r]++; if (p.r !== FLAG && p.r !== BOMB) cntMov[p.r]++; }
    }
    const sAll = cntAll.reduce((a, b) => a + b, 0) || 1, sMov = cntMov.reduce((a, b) => a + b, 0) || 1;
    for (let sq = 0; sq < 100; sq++) {
      const id = pid[sq];
      if (id < 0 || kn[sq]) continue;
      const p = g.pieces[id];
      const mineP = p.o === seat;
      const side = mineP ? 1 - seat : seat; // the attacker
      const dist = mineP ? null : dist12(ctx, id);
      for (let a = 1; a < 11; a++) {
        let e = 0;
        for (let x = 0; x < 12; x++) {
          const px = mineP ? (p.mv ? cntMov[x] / sMov : cntAll[x] / sAll) : dist[x];
          if (!px) continue;
          const out = E.resolve(a, x, g.opts);
          e += px * (out === 'att' ? val[x] : out === 'def' ? -val[a] : val[x] - val[a]);
        }
        ev[side * 1200 + a * 100 + id] = Math.max(-1e4, Math.min(1e4, e));
      }
    }
    return { kn, pid };
  }

  // ------------------------------------------------------------------ reading how their pieces move
  /** Soft evidence about enemy pieces I can't see, from the recent moves in the public view only:
      an unknown piece that steps up next to one of my pieces they know tends to be one that beats it,
      and one that steps away tends to be one that loses to it (players bluff, so these are only nudges).
      Returns id -> 12 multipliers (or null when there is nothing to say). */
  function readMoves(pub, mine, seat, P) {
    const hist = pub.hist || [];
    if (!P.bel && !P.flagNb) return null;
    const myR = {};
    for (const [id, r] of mine.own) myR[id] = r;
    // rebuild the board as it stood before the oldest recorded move
    const bd = new Array(100).fill(-1);
    pub.cells.forEach((c, sq) => { if (c) bd[sq] = c[1]; });
    for (let i = hist.length - 1; i >= 0; i--) {
      const h = hist[i];
      if (h.rs && bd[h.rs.to] === h.rs.id) bd[h.rs.to] = -1;
      bd[h.f] = h.id;
      if (!h.b) { if (bd[h.t] === h.id) bd[h.t] = -1; } else bd[h.t] = h.b.d;
    }
    // which of my pieces they knew at that point: revealed now, minus those first shown inside the window
    const known = {};
    for (const id in myR) known[id] = 0;
    pub.cells.forEach(c => { if (c && c[0] === seat && c[2] !== null) known[c[1]] = 1; });
    for (const [o, id, r] of pub.dead) if (o === seat && r !== null) known[id] = 1;
    // a piece shown inside the window counts as known only from that move on (it may have been known
    // before too; then this undercounts a little, which is the safe side)
    const runs = h => !h.b && Math.abs(h.t - h.f) > 1 && Math.abs(h.t - h.f) !== 10;
    for (const h of hist) {
      if (h.b) { if (h.s === seat) known[h.id] = 0; else known[h.b.d] = 0; }
      if (h.s === seat && runs(h)) known[h.id] = 0;
    }
    const unknownNow = {};
    pub.cells.forEach(c => { if (c && c[0] !== seat && c[2] === null) unknownNow[c[1]] = 1; });
    const like = {};
    const near = sq => {
      const out = [];
      for (const d of E.DIRS) {
        const t = sq + d;
        if (t < 0 || t > 99 || (d === -1 && sq % 10 === 0) || (d === 1 && sq % 10 === 9)) continue;
        const id = bd[t];
        if (id >= 0 && myR[id] !== undefined && known[id]) out.push(id);
      }
      return out;
    };
    const nudge = (id, R, up) => {
      const l = like[id] || (like[id] = new Float64Array(12).fill(1));
      for (let x = 0; x < 12; x++) {
        if (x === FLAG || x === BOMB) continue;
        const out = E.resolve(x, R, pub.opts);
        const beats = out === 'att', ties = out === 'both';
        if (up) l[x] *= beats ? P.belUp : ties ? 1 : P.belUpLose;
        else l[x] *= beats ? P.belAway : ties ? 1 : P.belAwayLose;
      }
    };
    for (const h of hist) {
      if (P.bel && h.s !== seat && !h.b && unknownNow[h.id]) {
        const before = near(h.f);
        bd[h.f] = -1; bd[h.t] = h.id;
        const after = near(h.t);
        for (const id of after) if (!before.includes(id)) nudge(h.id, myR[id], true);
        for (const id of before) if (!after.includes(id)) nudge(h.id, myR[id], false);
      } else {
        bd[h.f] = -1;
        if (!h.b) bd[h.t] = h.id;
        else if (h.b.out === 'att') bd[h.t] = h.id;
        else if (h.b.out === 'both') bd[h.t] = -1;
      }
      if (h.rs) bd[h.rs.to] = h.rs.id;
      if (h.b) { if (h.s === seat) known[h.id] = 1; else known[h.b.d] = 1; }
      if (h.s === seat && runs(h)) known[h.id] = 1;
    }
    for (const id in like) { const l = like[id]; for (let x = 0; x < 12; x++) l[x] = Math.min(20, Math.max(0.05, l[x])); }
    // where the Flag hides: most players wall it in, so an unmoved piece whose neighbours are unmoved too (or
    // known Bombs) is likelier the Flag than one standing among pieces that have moved
    if (P.flagNb) {
      const enemy = 1 - seat;
      pub.cells.forEach((c, sq) => {
        if (!c || c[0] !== enemy || c[2] !== null || (c[3] & 1)) return;
        let still = 0, bombs = 0, open = 0;
        for (const d of E.DIRS) {
          const t = sq + d;
          if (t < 0 || t > 99 || (d === -1 && sq % 10 === 0) || (d === 1 && sq % 10 === 9) || E.IS_LAKE[t]) continue;
          const n = pub.cells[t];
          if (n && n[0] === enemy) { if (n[2] === BOMB) bombs++; else if (n[2] === null && !(n[3] & 1)) still++; else open++; }
          else open++;
        }
        const f = Math.pow(P.flagNb, still + 2 * bombs) / Math.pow(P.flagNb, open * 0.5);
        const l = like[c[1]] || (like[c[1]] = new Float64Array(12).fill(1));
        l[FLAG] *= Math.min(50, Math.max(0.02, f));
      });
    }
    return Object.keys(like).length ? like : null;
  }

  function chooseMove(pub, mine, seat, level, rng) {
    level = level || 'medium';
    const ctx = context(pub, mine, seat, level === 'hard' ? 'real' : 'flat');
    const legal = ctx.legal;
    if (!legal.length) return null;
    if (level === 'random') { const m = legal[(rng() * legal.length) | 0]; return { from: m[0], to: m[1] }; }
    if (level === 'easy') {
      // take a sure capture, avoid a sure loss, otherwise random
      const scored = legal.map(([f, t]) => {
        const tid = ctx.g.board[t];
        let s = rng();
        if (tid >= 0) {
          const o = Odds.fightOdds(ctx.g.pieces[ctx.g.board[f]].r, dist12(ctx, tid), ctx.g.opts);
          s += o.win > 0.99 ? 3 : o.lose > 0.99 ? -3 : 0.3;
        }
        return [s, f, t];
      });
      scored.sort((a, b) => b[0] - a[0]);
      return { from: scored[0][1], to: scored[0][2] };
    }
    const P0 = pub.opts.variant === 'barrage' ? Object.assign({}, T, T.barrage) : T;
    const like = level === 'hard' ? readMoves(pub, mine, seat, P0) : null;
    if (like && P0.belBase) {
      // Hard's one-move scores use the same evidence as its guessed worlds
      ctx.odds = Odds.analyze(pub, seat, { prior: pub.opts.variant === 'barrage' ? 'flat' : 'real', steps: 12000, like });
    }
    const base = legal.map(([f, t]) => scoreMove(ctx, seat, mine, f, t, level));
    if (level === 'medium') {
      let best = -Infinity, pick = 0;
      base.forEach((s, i) => { const v = s + rng() * 0.25; if (v > best) { best = v; pick = i; } });
      return { from: legal[pick][0], to: legal[pick][1] };
    }
    // hard: two-move look-ahead in sampled worlds, blended with the one-move score
    // Barrage plays differently (8 pieces, short games): its own weights
    const P = P0;
    const K = P.K;
    const worlds = Odds.guesses(pub, seat, K, { prior: pub.opts.variant === 'barrage' ? 'flat' : 'real', rng, burn: 800, gap: 200, like });
    const look = new Float64Array(legal.length), planS = new Float64Array(legal.length);
    const ws = [];
    const val = ctx.val;
    const strike = ctx.g.opts.scoutStrike;
    const buf = [];
    const cm = new Float32Array(100), cn = new Float32Array(100);
    let myFlag = -1;
    for (const [fid, fr] of mine.own) if (fr === FLAG && ctx.g.pieces[fid] && ctx.g.pieces[fid].pos >= 0) myFlag = ctx.g.pieces[fid].pos;
    for (const guess of worlds) {
      const w = worldFrom(ctx.g, seat, guess);
      ws.push(w);
      legal.forEach(([f, t], i) => {
        // my move
        const sv = [w.own[f], w.rk[f], w.own[t], w.rk[t]];
        let gain = 0;
        if (w.own[t] >= 0) {
          const out = E.resolve(w.rk[f], w.rk[t], ctx.g.opts);
          if (w.rk[t] === FLAG) { look[i] += FLAG_VALUE * 4; return; }
          if (out === 'att') { gain += val[w.rk[t]]; w.own[t] = seat; w.rk[t] = w.rk[f]; w.own[f] = -1; }
          else if (out === 'def') { gain -= val[w.rk[f]]; w.own[f] = -1; }
          else { gain += val[w.rk[t]] - val[w.rk[f]]; w.own[f] = -1; w.own[t] = -1; }
        } else { w.own[t] = seat; w.rk[t] = w.rk[f]; w.own[f] = -1; }
        // their best answer (they are assumed to know my ranks: careful play)
        genMoves(w, 1 - seat, strike, buf);
        let worst = 0;
        for (const m of buf) {
          const a = (m / 100) | 0, b = m % 100;
          if (w.own[b] !== seat) continue;
          const ar = w.rk[a], dr = w.rk[b];
          if (dr === FLAG) { worst = -FLAG_VALUE * 4; break; }
          const out = E.resolve(ar, dr, ctx.g.opts);
          let delta = out === 'att' ? -val[dr] : out === 'def' ? val[ar] : val[ar] - val[dr];
          if (P.blind && delta < 0 && !shown(ctx.g, b, f, t, me0(ctx.g, f))) delta *= P.blind;
          if (delta < worst) worst = delta;
        }
        let again = 0;
        if (P.ply3 && w.own[t] === seat) {
          // my follow-up: the best capture my moved piece could then make (a threat they must answer)
          genMoves(w, seat, strike, buf);
          for (const m of buf) {
            const a = (m / 100) | 0, b = m % 100;
            if (a !== t || w.own[b] !== 1 - seat) continue;
            const out = E.resolve(w.rk[a], w.rk[b], ctx.g.opts);
            const d = out === 'att' ? val[w.rk[b]] : out === 'def' ? -val[w.rk[a]] : val[w.rk[b]] - val[w.rk[a]];
            if (d > again) again = d;
          }
        }
        let plan = 0;
        if (P.defW || P.offW) {
          // the race for the Flags: how close enemy pieces stand to my Flag, and mine to theirs (in this guess)
          if (P.defW && myFlag >= 0) plan -= P.defW * flagRace(w, myFlag, seat, cm, cn);
          if (P.offW) { const ef = findFlag(w, 1 - seat); if (ef >= 0) plan += P.offW * flagRace(w, ef, 1 - seat, cm, cn); }
        }
        look[i] += gain + P.replyW * worst + P.ply3 * again;
        planS[i] += plan;
        w.own[f] = sv[0]; w.rk[f] = sv[1]; w.own[t] = sv[2]; w.rk[t] = sv[3];
      });
    }
    // the deep look replaces the quick two-move material count (the Flag-race plan after my move stays)
    stats.nodes = 0; stats.depth = 0;
    let cut = null; // moves left out of the deep look
    if (P.nodes && ws.length) {
      if (P.gate) { const k = prepKnown(ctx, seat, val); for (const w of ws) { w.kn = k.kn; w.pid = k.pid; } }
      // only the most promising moves (by the quick look) get the deep look, so it reaches deeper
      let idx = legal.map((m, i) => i);
      if (P.topN && legal.length > P.topN) {
        const pre = idx.map(i => look[i] / worlds.length * P.lookW + base[i] * P.baseW + planS[i] / worlds.length);
        idx.sort((a, b) => pre[b] - pre[a]);
        idx = idx.slice(0, P.topN);
      }
      const deep = deepLook(ws, idx.map(i => legal[i]), seat, val, ctx.g.opts, P, myFlag, cm, cn, stats);
      if (deep) {
        if (idx.length < legal.length) { cut = new Uint8Array(legal.length).fill(1); idx.forEach(i => { cut[i] = 0; }); }
        idx.forEach((i, j) => { look[i] = deep[j]; });
      }
    }
    for (let i = 0; i < legal.length; i++) look[i] += planS[i];
    // guard the Flag: enemy pieces near it pull my pieces that can beat them toward them
    const guard = new Float64Array(legal.length);
    if (P.guard && myFlag >= 0) {
      const g = ctx.g, threats = [];
      for (let sq = 0; sq < 100; sq++) {
        const id = g.board[sq];
        if (id < 0 || g.pieces[id].o === seat) continue;
        const p = dist12(ctx, id);
        const mob = 1 - p[FLAG] - p[BOMB];
        const d = dist(sq, myFlag);
        if (mob > 0.05 && d <= P.gR) threats.push([sq, p, mob * (1 + (p[MINER] || 0) * 2) / d]);
      }
      if (threats.length) legal.forEach(([f, t], i) => {
        const r = g.pieces[g.board[f]].r;
        let s = 0;
        for (const [sq, p, wt] of threats) {
          let win = 0;
          for (let x = 0; x < 12; x++) if (p[x]) { const o = E.resolve(r, x, g.opts); if (o === 'att') win += p[x]; else if (o === 'both') win += p[x] * 0.4; }
          if (win < 0.35) continue;
          s += wt * win * (1 / (1 + dist(t, sq)) - 1 / (1 + dist(f, sq)));
        }
        guard[i] = s;
      });
    }
    // keep decoys: every piece that has never moved could still be the Flag to the enemy
    const still = P.still ? (() => {
      let n = 0;
      for (const p of ctx.g.pieces) if (p && p.o === seat && p.pos >= 0 && !p.mv) n++;
      return P.still / Math.max(1, n - 1);
    })() : 0;
    let best = -Infinity, pick = 0;
    legal.forEach((m, i) => {
      if (cut && cut[i]) return;
      const v = (worlds.length ? look[i] / worlds.length : 0) * P.lookW + base[i] * P.baseW + P.guard * guard[i] + rng() * 0.1 -
        (still && !ctx.g.pieces[ctx.g.board[m[0]]].mv ? still : 0);
      if (v > best) { best = v; pick = i; }
    });
    return { from: legal[pick][0], to: legal[pick][1] };
  }

  /** Rescue variation: a piece of mine stands on the enemy back row and may bring back a lost piece.
      Easy takes any lost piece to any free square; Medium and Hard take the most valuable one to a square no
      enemy piece touches (Hard: next to the enemy piece deepest in my half, to deal with it; else near my Flag). */
  function chooseRescue(pub, mine, seat, level, rng) {
    const g = E.fromView(pub, mine);
    const own = {};
    for (const [id, r] of mine.own) own[id] = r;
    const ranks = [];
    for (const [o, id] of pub.dead) { const r = own[id]; if (o === seat && r !== undefined && r !== BOMB && r !== FLAG && !ranks.includes(r)) ranks.push(r); }
    const squares = [];
    for (let sq = 0; sq < 100; sq++) if ((seat === 0 ? sq >= 50 : sq < 50) && !E.IS_LAKE[sq] && !pub.cells[sq]) squares.push(sq);
    if (!ranks.length || !squares.length) return { type: 'rescue', skip: true };
    if (level === 'easy' || level === 'random') {
      return { type: 'rescue', r: ranks[(rng() * ranks.length) | 0], to: squares[(rng() * squares.length) | 0] };
    }
    const myCount = new Array(12).fill(0);
    for (const [id, r] of mine.own) if (g.pieces[id] && g.pieces[id].pos >= 0) myCount[r]++;
    const theirLeft = new Array(12).fill(1);
    if (pub.dead.some(d => d[0] !== seat && d[2] === MARSHAL)) theirLeft[MARSHAL] = 0;
    const val = values(myCount, theirLeft);
    let r = ranks[0];
    for (const x of ranks) if (val[x] > val[r]) r = x;
    const touched = sq => E.DIRS.some(d => {
      const t = sq + d;
      if (t < 0 || t > 99 || (d === -1 && sq % 10 === 0) || (d === 1 && sq % 10 === 9)) return false;
      const c = pub.cells[t];
      return c && c[0] !== seat;
    });
    const safe = squares.filter(sq => !touched(sq));
    const pool = safe.length ? safe : squares;
    if (level === 'medium') return { type: 'rescue', r, to: pool[(rng() * pool.length) | 0] };
    // hard: the deepest intruder in my half, otherwise my Flag
    const depth = sq => (seat === 0 ? Math.floor(sq / 10) : 9 - Math.floor(sq / 10)); // 5..9 = my half
    let aim = -1, deep = -1;
    pub.cells.forEach((c, sq) => { if (c && c[0] !== seat && depth(sq) >= 5 && depth(sq) > deep) { deep = depth(sq); aim = sq; } });
    if (aim < 0) for (const [id, x] of mine.own) if (x === FLAG && g.pieces[id] && g.pieces[id].pos >= 0) aim = g.pieces[id].pos;
    let best = pool[0], bs = Infinity;
    for (const sq of pool) { const s = (aim >= 0 ? dist(sq, aim) : 0) + rng() * 0.5; if (s < bs) { bs = s; best = sq; } }
    return { type: 'rescue', r, to: best };
  }

  /** Best move for a hint (hard-level choice) plus its one-move score for each legal move. */
  function hint(pub, mine, seat, rng) {
    return chooseMove(pub, mine, seat, 'hard', rng || Math.random);
  }

  /** One-move scores (piece-value units) for every legal move: used by Study to show "points lost". */
  function rate(pub, mine, seat) {
    const ctx = context(pub, mine, seat, pub.opts.variant === 'barrage' ? 'flat' : 'real');
    return { legal: ctx.legal, scores: ctx.legal.map(([f, t]) => scoreMove(ctx, seat, mine, f, t, 'medium')) };
  }

  return { T, stats, _readMoves: readMoves, chooseSetup, chooseMove, chooseRescue, hint, rate, randomSetup, realSetup, barrageSetup, flagLaneOpen, values, myRank };
});
