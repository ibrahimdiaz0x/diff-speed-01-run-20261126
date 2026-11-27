// A faster drop-in for makefun-diff 1.0.0: the same patch, from the same rule,
// with the search run on interned line ids in flat typed arrays.
//
// The rule (makefun-diff 1.0.0, derived from jsdiff 9.0.0) is: a text is cut
// after every "\n" (the only separator; a "\r" is part of its line) and a last
// line with no "\n" is a line too; two lines are equal only when they are the
// same code units, newline or its absence included. The edit script keeps the
// common prefix of lines, then the common suffix of the lines left, and
// between them runs Myers's greedy search from the first lines, which keeps
// on each diagonal the path reaching furthest into the old text and, when a
// deletion and an insertion reach the same point, takes the deletion's
// (jsdiff takes the insertion's), never moves past either text's end, prunes
// no edge diagonal, and follows every run of lines equal in both as far as it
// goes; the first path to reach both ends is the script. The patch then
// writes a header line, one hunk line and one line per covered line, with up
// to 3 kept lines around each change run, runs at most 6 kept lines apart
// sharing a hunk, deletions before insertions in a run, and a "%" line after
// a line that ends its text with no newline. Identical texts are the header
// alone.
//
// This module changes nothing about that rule. It only runs the search
// faster: lines are interned to small integers once, the search keeps its
// furthest point per diagonal in typed arrays (one snapshot per depth, so the
// script is rebuilt from the search's own trace), and the patch is rendered
// from the rebuilt runs. The answer is makefun-diff's answer, byte for byte.
// It keeps no state between calls: each run(input) is answered alone, from
// its two texts only, so the result never depends on an earlier case.

/** The run kinds, in the order the patch groups them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The patch's first word, and the kept lines a hunk shows around a change. */
const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

/**
 * A text's lines, each with its "\n" (the last one without, when the text
 * does not end in one), interned to ids: the same line gets the same id in
 * both texts, so the search compares integers.
 */
function internLines(oldText, newText) {
  const ids = new Map();
  let nextId = 1;
  const intern = (line) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    return id;
  };
  const split = (text) => {
    const parts = text.split('\n');
    const lines = [];
    const last = parts.length - 1;
    for (let i = 0; i < last; i++) lines.push(`${parts[i]}\n`);
    if (parts[last] !== '') lines.push(parts[last]);
    return lines;
  };
  const oldLines = split(oldText);
  const newLines = split(newText);
  const a = new Int32Array(oldLines.length);
  const b = new Int32Array(newLines.length);
  for (let i = 0; i < oldLines.length; i++) a[i] = intern(oldLines[i]);
  for (let i = 0; i < newLines.length; i++) b[i] = intern(newLines[i]);
  return { oldLines, newLines, a, b };
}

/**
 * The runs of the edit script of the middle slices a[ao..ae) into b[bo..be):
 * [kind, count] pairs in order, rebuilt from the search's own trace. The
 * search keeps, for each diagonal, its furthest old-line count in one flat
 * array, updated in place (a diagonal's two predecessors sit at slots no
 * later diagonal of the same depth reads, so the in-place write is safe),
 * and records one byte per visited diagonal, deletion or insertion, in a
 * second flat array: depth d's diagonals sit at triangular offset
 * d * (d + 1) / 2, diagonal k at index (k + d) / 2 within it. The backtrack
 * reads those bytes to recover the diagonal the path took at each depth,
 * then a forward walk along that diagonal sequence, re-snaking as the search
 * did, rebuilds the runs. No snapshot of the search's frontier is kept.
 */
function middleRuns(a, b, ao, ae, bo, be) {
  const n = ae - ao;
  const m = be - bo;
  const maxEdit = n + m;
  const off = maxEdit + 1;
  const V = new Int32Array(2 * maxEdit + 3).fill(-1);
  let decCap = 1 << 16;
  let dec = new Uint8Array(decCap);
  const ensureDec = (d) => {
    const need = ((d + 1) * (d + 2)) >> 1;
    if (need <= decCap) return;
    let next = decCap;
    while (next < need) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(dec);
    dec = grown;
    decCap = next;
  };

  // Depth 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[ao + x] === b[bo + y]) {
    x++;
    y++;
  }
  V[off] = x;
  // The whole middle kept by the first snake (or empty): the runs are that
  // snake alone, none when there is nothing to keep.
  if (x >= n && y >= m) return x > 0 ? [[KEEP, x]] : [];
  let foundD = -1;
  let foundK = 0;

  for (let d = 1; d <= maxEdit; d++) {
    ensureDec(d);
    const decBase = (d * (d + 1)) >> 1;
    let done = false;
    // The deletion's predecessor of diagonal k + 2 is the insertion's
    // predecessor of diagonal k, so carry it forward instead of rereading.
    let rm = V[off - d - 1];
    for (let k = -d, j = 0; k <= d; k += 2, j++) {
      // The two candidate predecessors: the deletion's diagonal k - 1 (rm,
      // carried) and the insertion's diagonal k + 1 (ad). A move past the
      // end of either text is no candidate.
      const ad = V[off + k + 1];
      const canRemove = rm >= 0 && rm < n;
      const canAdd = ad >= 0 && ad - k <= m;
      if (!canRemove && !canAdd) {
        dec[decBase + j] = 0;
        rm = ad;
        continue;
      }
      // The candidate further into the old text, and the deletion when
      // both reach one point: byDeletion is the deletion's old count, and
      // byInsertion the insertion's old count less one, so the deletion
      // wins exactly when its count reaches at least the insertion's.
      const byDeletion = canRemove ? rm + 1 : -2;
      const byInsertion = canAdd ? ad : -2;
      let xx;
      let kind;
      if (byDeletion >= byInsertion) {
        xx = rm + 1;
        kind = DELETE;
      } else {
        xx = ad;
        kind = INSERT;
      }
      dec[decBase + j] = kind;
      // Follow every run of lines equal in both as far as it goes.
      let yy = xx - k;
      while (xx < n && yy < m && a[ao + xx] === b[bo + yy]) {
        xx++;
        yy++;
      }
      V[off + k] = xx;
      rm = ad;
      if (xx >= n && yy >= m) {
        foundD = d;
        foundK = k;
        done = true;
        break;
      }
    }
    if (done) break;
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // The diagonal the path took at each depth, read back through the bytes.
  const ks = new Int32Array(foundD + 1);
  ks[foundD] = foundK;
  for (let d = foundD; d >= 1; d--) {
    const k = ks[d];
    const j = (k + d) >> 1;
    const decBase = (d * (d + 1)) >> 1;
    ks[d - 1] = dec[decBase + j] === DELETE ? k - 1 : k + 1;
  }

  // Walk forward along that diagonal sequence, re-snaking as the search
  // did, and collect the runs, merging runs of one kind.
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  x = 0;
  y = 0;
  while (x < n && y < m && a[ao + x] === b[bo + y]) {
    x++;
    y++;
  }
  push(KEEP, x);
  for (let d = 1; d <= foundD; d++) {
    if (ks[d] === ks[d - 1] + 1) {
      x++;
      push(DELETE, 1);
    } else {
      y++;
      push(INSERT, 1);
    }
    const sx = x;
    while (x < n && y < m && a[ao + x] === b[bo + y]) {
      x++;
      y++;
    }
    push(KEEP, x - sx);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/**
 * The patch of the two texts from the runs: the header, then each hunk's
 * line and one line per line it covers. A hunk holds every change run with
 * up to 3 kept lines before and after it, and two runs with at most 6 kept
 * lines between them share a hunk.
 */
function renderPatch(oldLines, newLines, runs) {
  const n = oldLines.length;
  const m = newLines.length;
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const run of runs) {
    const kind = run[0];
    const count = run[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldLines[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const { oldLines, newLines, a, b } = internLines(input.old, input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...middleRuns(a, b, prefix, n - suffix, prefix, m - suffix));
  if (suffix > 0) runs.push([KEEP, suffix]);
  return renderPatch(oldLines, newLines, runs);
}
