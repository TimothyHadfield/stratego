// Challenge games + game log, headless: node tests/challenge-ui.mjs <url> [shotDir]
import { check } from '../../_profile/tools/challenge-check.mjs';
await check({
  game: 'stratego', url: process.argv[2], out: process.argv[3],
  init: () => { try { if (!localStorage.getItem('stratego:v1')) localStorage.setItem('stratego:v1', JSON.stringify({ settings: { botSpeed: 'fast' }, newGame: { level: 'easy' } })); } catch (e) {} },
  ready: async (p) => { await p.waitForTimeout(700); const no = p.getByText('No thanks', { exact: true }); if (await no.isVisible().catch(() => false)) await no.click(); },
  setup: (p) => p.click('[data-seg="variant"] [data-val="barrage"]'),
  start: async (p) => { await p.click('[data-a="start"]'); await p.waitForTimeout(650); await p.locator('[data-a="ready"]').first().click(); await p.waitForTimeout(300); },
  off: (p) => p.evaluate(() => !document.querySelector('#game [data-a="hint"], #game [data-a="undo"], #game [data-a="odds"]')),
  move: async (p) => { await p.waitForFunction(() => __strat.snap().myTurn); await p.evaluate(() => { const m = __strat.legal()[0]; __strat.act({ type: 'move', from: m[0], to: m[1] }); }); await p.waitForFunction(() => __strat.snap().myTurn); await p.waitForTimeout(600); }, resume: () => {},
  leave: (p) => p.locator('[data-a="resign"]').first().click(),
  home: async (p) => { const n = p.locator('[data-a="newgame"]').first(); if (await n.isVisible().catch(() => false)) { await p.waitForTimeout(600); await n.click(); } },
  lost: () => { const s = JSON.parse(localStorage['stratego:v1']); s.local = null; localStorage['stratego:v1'] = JSON.stringify(s); },
  finish: async (p) => { for (let i = 0; i < 3000; i++) { if (await p.evaluate(() => { const s = __strat.snap(); if (!s || s.pub.phase === 'over') return 1; if (s.myTurn) { const l = __strat.legal(), hit = l.filter((m) => s.pub.cells[m[1]]), fwd = l.filter((m) => m[1] < m[0] - 5 || m[1] > m[0] + 5); const a = Math.random() < 0.7 && hit.length ? hit : Math.random() < 0.6 && fwd.length ? fwd : l; const m = a[Math.floor(Math.random() * a.length)]; __strat.act({ type: 'move', from: m[0], to: m[1] }); } return 0; })) return; await p.waitForTimeout(50); } },
  finishMs: 5000, need: ['n', 'f', 'k', 'l', 'v', 'o'], x: ['taken', 'lost'],
});
