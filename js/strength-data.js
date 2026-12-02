/* Measured computer strength. Hard rows: 2026-12-01 after the stronger Hard (move reading + deep look-ahead),
   `node tests/arena.js N classic new:hard new:medium` etc. (colours alternate, own seed per game; fewer games than
   before because the deeper Hard costs ~15 s of CPU per Classic game). Other rows: `node tools/measure.js 1000
   classic` / `500 barrage` (2026-10-27; easy-random 2026-10-20), Easy and Medium unchanged since.
   firstScore = wins + half draws, %. New Hard vs the old Hard: Classic 61.5% (170 games), Barrage 72.5% (200). */
(function (root) {
  root.StrStrength = {
    measured: '2026-12-01',
    classic: { results: {
      'hard-medium': { games: 60, firstScore: 81.7, ci95: 9.8 },
      'hard-easy': { games: 40, firstScore: 100, ci95: 0 },
      'medium-easy': { games: 1000, firstScore: 89.3, ci95: 1.9 },
      'easy-random': { games: 1000, firstScore: 85.4, ci95: 2.2 },
    } },
    barrage: { results: {
      'hard-medium': { games: 200, firstScore: 83, ci95: 5.2 },
      'hard-easy': { games: 500, firstScore: 95.5, ci95: 1.8 },
      'medium-easy': { games: 500, firstScore: 85.7, ci95: 3.1 },
      'easy-random': { games: 500, firstScore: 68.2, ci95: 4.1 },
    } },
  };
})(typeof self !== 'undefined' ? self : this);
