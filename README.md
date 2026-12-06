[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Auuuaa/rubiks-cube-solver-01-run-20261206-entry/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Auuuaa/rubiks-cube-solver-01-run-20261206-entry/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

A deterministic two-phase (Kociemba) Rubik's Cube solver for the make.fun
bounty [rubiks-cube-solver-01-run-20261206](https://make.fun/c/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206).
TypeScript, Node 22, standard library only, no dependencies.

## How it works

- **Cubie model + coordinates.** Each cube is held as corner/edge
  permutation and orientation, then tracked through six coordinates:
  corner twist (2,187), edge flip (2,048), slice-edge positions (495),
  corner permutation (40,320), UD-edge permutation (40,320) and slice-edge
  permutation (24).
- **Tables built at startup.** Move tables for every coordinate and exact
  BFS pruning tables over coordinate pairs (twist/flip, slice/twist,
  slice/flip, slice-perm/corner-perm, slice-perm/edge-perm) — all built by
  brute force in about three seconds, no shipped lookup data.
- **Two-phase search.** Phase 1 descends to the subgroup `<U, D, R2, F2,
  L2, B2>` by iterative deepening (depth up to 12); every phase-1 route
  found is finished by an IDA* phase 2, and the shortest total solution
  wins. A per-attempt node cap keeps any single stubborn route from eating
  the budget, so route diversity — not one deep search — finds the short
  totals.
- **Three axes.** The same search runs on three orientations of the cube
  (U/D, F/B and R/L as the phase-1 axis), because the two-phase optimum
  depends on the axis; the best of the three is kept. Whole-cube rotations
  are computed from 3D facelet geometry at startup.
- **Determinism is structural.** Every cutoff is a count of search nodes,
  never a clock reading. There is no `Date.now()`, no randomness, no
  network, no environment-dependent branch. Two runs on the same set
  produce byte-identical `solution.txt` files (verified: identical sha256
  across runs from different working directories).

## Practice set results

Run on the kit's practice set (10 cubes, par 14–16), verified by replaying
every solution with the kit's own cube model:

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 16 | 19 | 767.3 |
| i002 | 14 | 20 | 592.0 |
| i003 | 15 | 19 | 698.6 |
| i004 | 14 | 20 | 592.0 |
| i005 | 16 | 19 | 767.3 |
| i006 | 14 | 19 | 634.3 |
| i007 | 16 | 20 | 712.0 |
| i008 | 15 | 18 | 755.6 |
| i009 | 15 | 19 | 698.6 |
| i010 | 15 | 18 | 755.6 |

**Practice score: 697,332** (mean 697.3 points per cube), average solution
length 19.1 moves — above the house two-phase baseline (~667,388).
Local run time about 16 seconds for the whole set (wall budget 60 s),
well inside the limit.

Every solution is replayed on the scrambled cube and only written after
it verifies as solved.

## Run it

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Reads `<input>/<id>/cube.txt`, writes `<output>/<id>/solution.txt` for
each cube, moves separated by spaces in the half-turn metric.

---

Built for make.fun — [join with my referral link](https://make.fun/?ref=j8zsssgk&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206).
