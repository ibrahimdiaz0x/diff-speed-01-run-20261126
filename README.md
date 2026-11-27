# Swift makefun-diff — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/ibrahimdiaz0x/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/ibrahimdiaz0x/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

An exact, faster drop-in for make.fun's own `makefun-diff` 1.0.0: for every
case's input `{ old, new }`, `solve.js` returns makefun-diff's own patch of
the two texts, as one JSON string — the same answer on every case, in less
CPU time.

## The rule, unchanged

Lines are cut after every `\n` (the only separator; a `\r` is part of its
line), and a last line with no `\n` is a line too. The edit script keeps the
common prefix of lines, then the common suffix of the lines left, and between
them runs Myers's greedy search, which keeps on each diagonal the path
reaching furthest into the old text and, when a deletion and an insertion
reach the same point, takes the deletion's. The patch writes the header
`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, then each hunk's
`@ os ol ns nl` line and one line per covered line (`=` kept, `-` deleted,
`+` inserted), with up to 3 kept lines around each change run, runs at most
6 kept lines apart sharing a hunk, and a `%` line after a line that ends its
text with no newline.

## How it is faster

The reference spends its time building a linked list of path components for
every diagonal it visits. This module runs the very same search, but on
lines interned once to small integers, with the furthest point per diagonal
kept in flat typed arrays — one snapshot per depth, so the script is rebuilt
from the search's own trace instead of from a chain of heap objects. The
search, its tie-break and the patch are the reference's; only the machinery
is lighter. No state is kept between cases, so each answer depends only on
its own two texts.

## Verification

On the kit's practice set (4 cases, ~1 MB of text each), `solve.js`
matches `makefun-diff` 1.0.0 byte for byte on every case, and runs about
2.9× faster than the house baseline in a local best-of-5 bench
(`analysis/bench-min.mjs` in the build workspace).

## Layout

- `solve.js` — the drop-in: `run(input)` returns makefun-diff's answer.
- `main.ts` — the harness driver: reads `/input/cases.json`, answers each
  case with `run`, writes `/output/answers.json`.

## License

MIT — see `LICENSE`.
