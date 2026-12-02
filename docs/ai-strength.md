# Stronger computer (Hard) — notes

Started 2026-12-01 for Tim's ask: "make the computers a lot better at the board and card games ... eventually basically perfect, but let's just start with very very good for now".

## 1. What "perfect" means here, and can a phone get there?
Stratego is a two-player zero-sum game with hidden pieces. "Perfect" = a Nash-equilibrium strategy: one no opponent can beat on average, which has to mix (bluff) because the setup and every hidden rank are secrets. The game is far too big to solve: about 10^535 states, against 10^164 for Go (DeepMind's estimate). Nobody has solved it, not even Barrage (8 pieces each).
- The best programs are neural networks trained by self-play on many GPUs: **DeepNash** (DeepMind, 2022: top-3 on Gravon, beat earlier bots 97%+) and **Ataraxos** (Nature, 2026: beat four-time world champion Pim Niemeijer 15-1-4, also beat Barrage world champions). Ataraxos = policy/value network + a **belief network** for the hidden pieces + a search over sampled positions at move time.
- The earlier best bots (Computer Stratego World Championship winners Probe, Master of the Flag, Invincible, Celsius) were hand-made: rules of thumb, piece values, plans, and shallow search. Research on search in Stratego (Schadd & Winands, Maastricht) found quiescence search (playing out captures) and expectimax with forward pruning useful.
- **On a phone:** near-perfect play needs a trained network (tens of MB, weeks of GPU training): not reachable at $0 / in this repo now. What is reachable is the Ataraxos *shape* in miniature: belief over hidden ranks + search over sampled worlds, which is what Hard now does.

## 2. Method chosen
Hard keeps its setup (walled Flag, decoys), its Flag-race plan and its one-move scores, and gains:
1. **Belief from moves** (`readMoves` in `js/bots.js`): from the recent public moves only (the last 40 the public view carries), an unknown enemy piece that steps up next to one of my pieces it knows becomes likelier to be one that beats it; one that steps away, likelier one that loses to it. Soft nudges (players bluff), multiplied into the odds model's prior, so the sampled worlds and the one-move scores both use them. Moved / Scout-run / fight facts were already used.
2. **Deep look-ahead in each sampled world** (alpha-beta, iterative deepening, killer/history ordering, quiescence on captures, Flag-race terms inside the score), by a fixed **node budget** (40,000 per move) so results repeat; a wall-clock cap (`maxMs`) only guards a slow phone.
3. **Hidden-attack gate** inside the search: an attack on a piece the attacker can't see is only tried if it looks worth it *from what the attacker knows* (my odds for their pieces; for theirs on mine, my unshown ranks mixed evenly). Without it each sampled world lets both sides "see" everything, so the search picks only the lucky attacks (strategy fusion).
Fair play: the computer reads only the public view plus its own ranks (`tests/ai-strength.test.js` swaps hidden enemy ranks and checks the move doesn't change).

## 3. Sources
- DeepMind, "Mastering Stratego, the classic game of imperfect information" (2022): https://deepmind.google/discover/blog/mastering-stratego-the-classic-game-of-imperfect-information/
- Perolat et al., "Mastering the Game of Stratego with Model-Free Multiagent Reinforcement Learning" (Science 2022): https://arxiv.org/abs/2206.15378
- MIT News on Ataraxos (2026-09-30): https://news.mit.edu/2026/game-playing-ai-stratego-new-champ-0930
- Ataraxos summary (Nature, "Scalable decision-making for games of imperfect information"): https://aiweekly.co/alerts/scalable-decision-making-for-games-of-imperfect-information-nature-17294
- ChanceProbCut, forward pruning in chance nodes, tested on Stratego (2009): https://cris.maastrichtuniversity.nl/en/publications/chanceprobcut-forward-pruning-in-chance-nodes/

Settings that won (`Bots.T`): 40,000 positions per move, deep look only for the 5 best moves by the quick look (`topN 5`: reaches depth 4-5 instead of 2-3 in Classic), gate on, move-reading on, Flag-shape belief (`flagNb`) 2.5 in Barrage, off in Classic.

## 4. Measured (2026-12-01, `node tests/arena.js`, colours alternate, own seed per game, thinking by node count)
| Match | Games | New Hard scores | 95% |
|---|---|---|---|
| Fairness: old Hard vs old Hard, Classic | 100 | 49.5% | ±9.8 |
| Fairness: old Hard vs old Hard, Barrage | 300 | 51.8% (61.5 on 100, 47.0 on 200) | ±5.7 |
| **New Hard vs old Hard, Classic** | 170 | **61.5%** (103-3-64) | ±7.2 |
| **New Hard vs old Hard, Barrage** | 200 | **72.5%** (145-55) | ±6.2 |
| New Hard vs Medium, Classic | 60 | 81.7% (was 73.6) | ±9.8 |
| New Hard vs Medium, Barrage | 200 | 83.0% (was 73.6) | ±5.2 |
Move time: one Hard decision, fastest of 3, this (saturated) laptop: Classic 67-330 ms, Barrage ~60 ms; in the page (WebKit, 393 px) 40-183 ms. Old Hard: 17-150 ms. A phone (~3x slower) lands around 0.2-1 s; `maxMs 700` stops deepening on a slower device.

Tried and dropped (Classic, 40-80 games each, all inside the noise or worse): 150,000 positions (62.5% on 40, but 600+ ms a move); Flag-shape belief in Classic (51-62% vs 57-65% without); swapping the sampled fight result for its exact expectation (45% on 80: it overvalued attacking possible Flags); deep look over all moves instead of the best 5-8 (55-63%).
Each Classic game costs ~15 s of CPU, so 50 games take ~12 min on one thread: small changes (±5%) can't be told apart at this budget.

## 5. Next step toward perfect
1. **A learned evaluation** (the DeepNash / Ataraxos route, scaled down): self-play games from this arena -> a small value network (or a linear model over piece/position features) trained offline, shipped as a <1 MB weights file, replacing the hand-set material + Flag-race score at the leaves. This is the largest expected gain in Classic, where the search is only 4-5 moves deep.
2. **A belief model trained on real games**: the Gravon archive (`tools/gravon.js`) has ~42,000 games; fitting "how does a piece of rank r move" from it would replace the hand-set step-up/step-away nudges with measured ones, and cover bluffing.
3. **Run Hard in a Web Worker** with the existing "thinking" pause, so it can use ~3x the positions without freezing the page.
4. Barrage is small enough that a deeper information-set search (more worlds, deeper, by node budget in a worker) should keep paying off; Classic needs (1) first.
