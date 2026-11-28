# diff-speed-01 — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/adelbudi88-crypto/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/adelbudi88-crypto/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's own `makefun-diff` 1.0.0: `solve.js` returns
exactly the same patch for every `{ old, new }` — same lines, same Myers
edit script with make.fun's own deletion-wins tie-break, same hunks, same
bytes — in clearly less CPU time. `main.ts` is the house baseline's driver,
unchanged; only `solve.js` is replaced.

## How it is faster

- **Lines interned to integers.** Each distinct line gets one small id, so
  the Myers search and its snake compare integers instead of strings.
- **Dense diagonal array.** The search keeps its diagonals in one `Int32Array`
  and stores one compact snapshot of it per edit depth for the backtrack,
  instead of the reference's linked list of path objects allocated on every
  diagonal of every depth.
- **Exact backtrack.** Each step's predecessor is re-derived from the
  snapshots with the very same validity checks and the very same
  deletion-wins tie-break as the forward search, so the emitted script is
  the search's own path — including on the generator's deliberately
  ambiguous cases (repeated runs, moved blocks, swapped lines), where many
  equally short scripts exist.
- **Cheap edges.** Lines are cut with `indexOf`/`slice`, the patch is built
  in one array joined once, and identical texts and one-side-empty texts
  short-circuit before any search. Nothing is cached between cases.

## Local verification (this machine, Node 24)

Bit-identical to `makefun-diff` 1.0.0 on:

- the kit's practice set (4 cases, 21.584–31.524 lines each) — 4/4;
- 12 extra cases drawn from the competition's own generator
  (`program/generator/subject/diff-pairs.mjs`, three seeds) — 12/12;
- 8.000 small randomized fuzz cases plus 600 longer ones (small line
  alphabet, to force ties) and the empty / bare-newline / CRLF / repeated-line
  edges — 0 mismatches.

Benchmark, practice set (4 cases, `run()` only, median of repeated runs):

| | reference `makefun-diff` 1.0.0 | this entry | speedup |
|---|---:|---:|---:|
| 4 cases | ~1.350 ms | ~0.395 ms | ~3,4x |
| per case | ~335 ms | ~100 ms | ~3,4x |

Extra generator sets: 1.475 ms → 0.524 ms, 1.211 ms → 0.408 ms,
0.968 ms → 0.433 ms (2,3–3,0x). Local numbers, not the official heat —
the final set is drawn after entries close — but the margin is consistent
across every set measured.
