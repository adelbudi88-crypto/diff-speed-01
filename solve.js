// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// { old, new }: make.fun's own patch of the two texts, as one string. The
// rule, restated from the competition's description:
//
// - A text is cut after every "\n" (the only separator; "\r" is part of its
//   line); a last line with no "\n" is a line too. Two lines are equal only
//   when they are the same code units, newline or its absence included.
// - The edit script keeps the common prefix of lines, then the common suffix
//   of the lines left. Between them runs Myers's greedy search from the first
//   lines: on each diagonal the path reaching furthest into the old text, and
//   when a deletion and an insertion reach the same point, the deletion's;
//   never past either text's end, no edge diagonal pruned; every run of lines
//   equal in both is followed as far as it goes. The first path to reach both
//   ends is the script.
// - The patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
//   then per hunk "@ os ol ns nl" and one line per line it covers ("=" kept,
//   "-" deleted, "+" inserted); each run of changes lists deletions before
//   insertions, shows up to 3 kept lines before and after it, and two runs at
//   most 6 kept lines apart share a hunk. A line that ends its text with no
//   newline is written with one and followed by a line "%". Identical texts
//   are the first line alone.
//
// How this file is faster than the reference, without changing one bit of
// output:
//
// - Lines are interned to small integers (one Map lookup per line), so the
//   Myers search and the snake compare integers, not strings.
// - The search keeps its diagonals in one dense Int32Array (V), indexed by
//   diagonal, and stores one compact snapshot of V per edit depth for the
//   backtrack, instead of the reference's linked list of path objects
//   allocated on every diagonal of every depth.
// - The backtrack re-derives each step's predecessor from the snapshots with
//   the very same validity checks and the very same deletion-wins tie-break
//   as the forward search, so it walks the exact path the search found.
// - Lines are cut with indexOf/slice (no split + re-glue), the patch is
//   built in one array joined once, and the identical-texts and one-side-empty
//   cases short-circuit before any search.
//
// Nothing is cached from one case to the next: every run() call tokenizes,
// interns, searches and renders from its own input alone. No dependencies,
// no I/O, no randomness, no clock reads; the same input always gives the
// same output bytes.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function splitLines(text) {
  const out = [];
  let start = 0;
  const len = text.length;
  for (;;) {
    const i = text.indexOf('\n', start);
    if (i === -1) {
      if (start < len) out.push(text.slice(start));
      break;
    }
    out.push(text.slice(start, i + 1));
    start = i + 1;
    if (start === len) break;
  }
  return out;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  if (oldText === newText) {
    let n = 0;
    if (oldText.length > 0) {
      let c = 0;
      let i = -1;
      while ((i = oldText.indexOf('\n', i + 1)) !== -1) c++;
      n = c + (oldText.endsWith('\n') ? 0 : 1);
    }
    return `makefun-diff/1 old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  const aS = splitLines(oldText);
  const bS = splitLines(newText);
  const n = aS.length;
  const m = bS.length;

  // Intern every line to an integer id; equal lines share one id.
  const map = new Map();
  let nextId = 0;
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    const s = aS[i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < m; i++) {
    const s = bS[i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    b[i] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const A = a.subarray(prefix, n - suffix);
  const B = b.subarray(prefix, m - suffix);

  // The middle's edit runs: [{ kind, count }] with kind KEEP/DEL/INS.
  const mid = [];
  if (N === 0) {
    if (M > 0) mid.push([INS, M]);
  } else if (M === 0) {
    mid.push([DEL, N]);
  } else {
    myers(A, B, N, M, mid);
  }

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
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
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const ln = aS[at];
        out.push(ln.endsWith('\n') ? '=' + ln : '=' + ln + '\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const ln = aS[c.o + i];
        out.push(ln.endsWith('\n') ? '-' + ln : '-' + ln + '\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const ln = bS[c.p + i];
        out.push(ln.endsWith('\n') ? '+' + ln : '+' + ln + '\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const ln = aS[at];
      out.push(ln.endsWith('\n') ? '=' + ln : '=' + ln + '\n%\n');
    }
  }
  return out.join('');
}

// Myers's greedy search over the middle (N old lines, M new lines), in the
// reference's exact form: for d = 0, 1, 2, ... edits and each diagonal
// k = x - y from -d to d in steps of 2, the furthest point a path of d edits
// reaches on k is either one old line past the furthest (d-1)-point on
// diagonal k - 1 (a deletion) or one new line past the furthest (d-1)-point
// on diagonal k + 1 (an insertion), whichever lies further into the old
// text, and the deletion when both reach the same point; a move past the end
// of either text is no candidate, and no edge diagonal is pruned. From that
// point the path keeps every line equal in both texts as far as it can. The
// first path to reach the ends of both texts is the edit script.
//
// V[k] holds the furthest old-lines-consumed count on diagonal k at the
// current depth (indexed by k + OFF, -1 for no path); hist[d] is V's
// snapshot after depth d, over k in [-d, d]. The backtrack re-derives each
// step's predecessor from hist with the same checks and tie-break, so the
// runs it emits are the search's own path, in order.
function myers(A, B, N, M, mid) {
  const maxD = N + M;
  const OFF = maxD + 1;
  const V = new Int32Array(2 * maxD + 3);
  V.fill(-1);
  const hist = [];

  // Depth 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[x] === B[y]) {
    x++;
    y++;
  }
  V[OFF] = x;
  hist.push(new Int32Array([x]));
  if (x >= N && y >= M) {
    mid.push([KEEP, N]);
    return 0;
  }

  let D = -1;
  let kF = 0;
  outer:
  for (let d = 1; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      const idx = OFF + k;
      const xp = V[idx - 1]; // furthest (d-1)-point on diagonal k - 1
      const xq = V[idx + 1]; // furthest (d-1)-point on diagonal k + 1
      const canDel = xp >= 0 && xp < N;
      const canIns = xq >= 0 && (xq - k) <= M;
      if (!canDel && !canIns) {
        V[idx] = -1;
        continue;
      }
      let xx;
      if (canDel && (!canIns || xp + 1 >= xq)) xx = xp + 1; // deletion wins ties
      else xx = xq;
      let yy = xx - k;
      while (xx < N && yy < M && A[xx] === B[yy]) {
        xx++;
        yy++;
      }
      V[idx] = xx;
      if (xx >= N && yy >= M) {
        D = d;
        kF = k;
        break outer;
      }
    }
    hist.push(V.slice(OFF - d, OFF + d + 1));
  }
  if (D === -1) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (N, M) on diagonal kF, depth D down to 1.
  const rev = [];
  let cx = N;
  let cy = M;
  let ck = kF;
  for (let d = D; d >= 1; d--) {
    const Vp = hist[d - 1];
    const xp = Vp[(ck - 1) + (d - 1)];
    const xq = Vp[(ck + 1) + (d - 1)];
    const canDel = xp >= 0 && xp < N;
    const canIns = xq >= 0 && (xq - ck) <= M;
    let isIns;
    if (canDel && (!canIns || xp + 1 >= xq)) isIns = false;
    else if (canIns) isIns = true;
    else throw new Error('makefun-diff: the backtrack found no predecessor');
    const xs = isIns ? xq : xp + 1; // old lines consumed just after the edit step
    const s = cx - xs; // the snake that followed it (cy - (xs - ck) is the same)
    if (s > 0) rev.push([KEEP, s]);
    rev.push([isIns ? INS : DEL, 1]);
    if (isIns) {
      cx = xq;
      cy = xq - (ck + 1);
      ck = ck + 1;
    } else {
      cx = xp;
      cy = xp - (ck - 1);
      ck = ck - 1;
    }
  }
  if (cx > 0) rev.push([KEEP, cx]); // the depth-0 snake
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = mid[mid.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else mid.push([r[0], r[1]]);
  }
  return D;
}
