# Rubik's Cube solver

An original two-phase solver for the 3x3x3 cube, written from scratch in
TypeScript (erasable syntax, runs on Node 22 with no dependencies).

## What it does

Each instance is one scrambled cube (`cube.txt`, a 54-letter facelet string
in Kociemba order, faces U,R,F,D,L,B). The program answers every instance
in one run and writes `solution.txt` per instance: a whitespace-separated
list of moves (`U`, `U2`, `U'`, `R`, ... `B'`), half-turn metric.

The solver is Kociemba's two-phase method, implemented from scratch:

- **Coordinates**: corner orientation (2187), edge orientation (2048),
  middle-slice edge positions (495), corner permutation (40320), U/D edge
  permutation (40320), middle edge permutation (24). Move tables and
  pruning tables are computed deterministically at start-up by breadth-first
  search; pruning uses combined tables — (twist, slice) and (flip, slice)
  for phase 1, (corner perm, middle) and (edge perm, middle) for phase 2.
- **Search**: first it takes the quickest solution (smallest phase-1 depth
  with a feasible phase 2), then it improves it by listing every subgroup
  state at each phase-1 depth (up to 12) and running phase 2 on the ones
  whose lower bound can still beat the best length found. The result is the
  shortest two-phase solution it can find within its node budget — usually
  19–21 moves on 16–18-move scrambles, often 16–19.
- **Determinism**: the search is cut off by a fixed node budget, never by
  the wall clock, and it reads no clock, no environment value that could
  vary, and no file outside `/input` and its own directory. Two runs on the
  same set produce byte-identical answers.

## How to run

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`–`i010` and writes
`/output/<id>/solution.txt` (creating each directory). For a local run the
input and output directories can be overridden with the environment
variables `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`, as in:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Files

- `main.ts` — the whole solver (tables, search, driver).
- `README.md` — this file.
- `LICENSE` — MIT licence.

## Licence

MIT. See `LICENSE`.
