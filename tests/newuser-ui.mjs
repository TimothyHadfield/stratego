// New-user bugs, 2026-12-30. WebKit at 393 x 659 (Safari's engine); this folder is served on a random port.
//   node tests/newuser-ui.mjs [--shots dir] [--wide]
// Back closes Rules and the Resign box instead of leaving the site; the Online form never reaches the tab bar;
// Undo still works after a reload.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pw = createRequire(join(homedir(), '.claude/tools/') + 'x.js')('playwright');
const args = process.argv.slice(2);
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const wide = args.includes('--wide');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/start.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>before</title>'); return; }
  if (p.endsWith('/')) p += 'index.html';
  try { const b = await readFile(join(ROOT, p)); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(b); } catch (e) { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port + '/';
const br = await pw[wide ? 'chromium' : 'webkit'].launch();
let bad = 0;
const check = async (name, f) => { try { await f(); console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n')[0]); } };
const ctx = await br.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 393, height: 659 }, hasTouch: !wide, isMobile: !wide, serviceWorkers: 'block' });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message));
const enter = async () => { await p.goto(BASE + 'start.html'); await p.goto(BASE); await p.waitForSelector('.setup, #game'); await p.waitForTimeout(400); const no = await p.$(".coach-offer button:has-text('No thanks')"); if (no) await no.click(); };
const back = async () => { await p.waitForTimeout(150); await p.evaluate(() => history.back()).catch(() => {}); await p.waitForTimeout(500); };
const here = () => new URL(p.url()).pathname === '/';
const shot = async n => { if (shots) await p.screenshot({ path: `${shots}/st-${wide ? 'wide-' : ''}${n}.png` }); };
const acts = wide ? '#acts-side' : '#acts-phone';

await enter();
await check('Back with Rules open closes them and stays', async () => {
  await p.click('.extras [data-a=rules]'); await back();
  assert.ok(here(), 'left the site: ' + p.url()); assert.equal(await p.evaluate(() => COACH.rulesOpen()), false);
});
if (!here()) await enter();
await p.click('[data-seg=mode] [data-val=online]');
for (const [w, h] of wide ? [[1440, 900]] : [[393, 659], [393, 745], [393, 700], [375, 667], [320, 568], [393, 852]]) await check(`Online form clear of the tab bar at ${w} x ${h}`, async () => {
  await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(200); await shot('online-' + w + 'x' + h);
  const r = await p.evaluate(() => {
    const seen = [...document.querySelectorAll('.setup > *')].filter(e => e.getClientRects().length), bar = document.querySelector('nav.tabs').getBoundingClientRect();
    const box = document.querySelector('.setup'), low = Math.max(...seen.map(e => e.getBoundingClientRect().bottom)), scrolls = getComputedStyle(box).overflowY === 'auto';
    return { low: Math.round(scrolls ? Math.min(low, box.getBoundingClientRect().bottom) : low), hidden: scrolls ? box.scrollHeight - box.clientHeight : 0, top: Math.round(bar.top > 100 ? bar.top : innerHeight), note: !!document.querySelector('.ngnote').getClientRects().length };
  });
  if (h > 600) assert.equal(r.hidden, 0, 'needs scrolling: ' + r.hidden + ' px');
  console.log('     ' + JSON.stringify(r)); assert.ok(r.low <= r.top, `content ends at ${r.low}, the bar starts at ${r.top}`);
});
if (!wide) await p.setViewportSize({ width: 393, height: 659 });
await p.click('[data-seg=mode] [data-val=computer]');
await p.click('[data-a=start]');
await p.click(`${acts} [data-a=ready]`);
await p.waitForFunction(() => window.__strat.snap().pub.phase === 'play');
const S = () => p.evaluate(() => JSON.stringify(window.__strat.store().local.state));
const mine = () => p.waitForFunction(() => { const s = window.__strat.snap(); return s && s.pub.phase === 'play' && s.myTurn; }, null, { timeout: 20000 });
const move = () => p.evaluate(() => { const s = window.__strat.snap(), m = StrBots.hint(s.pub, s.mine, s.mySeat, Math.random); window.__strat.act({ type: 'move', from: m.from, to: m.to }); });
const before = [];
for (let i = 0; i < 4; i++) { await mine(); before.push(await S()); await move(); }
await mine();
await check('Undo works after a reload, back to exactly the same games', async () => {
  await p.reload(); await p.waitForSelector('#game'); await mine(); await shot('undo-after-reload');
  assert.equal(await p.evaluate(a => document.querySelector(a + ' [data-a=undo]').disabled, acts), false, 'Undo is greyed out');
  for (let i = 3; i >= 0; i--) { await p.evaluate(() => window.__strat.undo()); assert.deepEqual(JSON.parse(await S()), JSON.parse(before[i]), 'undo ' + i + ' is another game'); }
});
await check('Back with the Resign box open closes it, keeps the game and stays', async () => {
  await p.click(`${acts} [data-a=resign]`); await p.waitForTimeout(200); await shot('resign'); await back();
  assert.ok(here(), 'left the site: ' + p.url()); assert.equal(await p.$('.confirm-back'), null);
  assert.equal(await p.evaluate(() => window.__strat.snap().pub.phase), 'play');
});
if (!here()) await enter();
await check('after Cancel, one Back leaves (no dead step)', async () => {
  await p.click(`${acts} [data-a=resign]`); await p.click('.confirm-back [data-a=no]'); await back();
  assert.ok(p.url().endsWith('start.html'), p.url());
});
await check('no page errors', async () => assert.deepEqual(errs, []));
await br.close(); server.close();
console.log(bad ? bad + ' FAILED' : 'all passed');
process.exit(bad ? 1 : 0);
