// Rubik's Cube solver: an original two-phase solver, written from scratch.
//
// Idea: Kociemba's two-phase method. Phase 1 drives the cube into the subgroup
// G1 (every corner and edge oriented, the four middle-slice edges back in the
// middle slice) using any of the 18 face turns; phase 2 finishes inside G1
// using only U/D quarter turns and half turns of the other faces. The search
// works in two stages per axis: first it takes the quickest solution (the
// smallest phase-1 depth with a feasible phase 2), then it improves it by
// listing every G1 state at each phase-1 depth and running phase 2 on the
// ones whose lower bound can still beat the best length found. Search is
// cut off by a fixed node budget, never by the clock, so two runs always
// agree byte for byte.
//
// Coordinates (all computed at run time from the cube, tables built by BFS):
//   twist  corner orientation, 3^7 = 2187
//   flip   edge orientation,   2^11 = 2048
//   slice  where the 4 middle edges sit, C(12,4) = 495 (solved = 494)
//   cp     corner permutation, 8! = 40320
//   ep     the 8 U/D edges' permutation, 8! = 40320
//   mid    the 4 middle edges' permutation, 4! = 24
// Pruning uses combined tables: (twist,slice), (flip,slice) for phase 1 and
// (cp,mid), (ep,mid) for phase 2. Everything is deterministic.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------- the moves
// The six clockwise quarter turns, as cubie permutations and orientation
// changes. (Derived from the cube's geometry: a face turn rotates the 3D
// positions of the facelets in that face's layer by -90 degrees about the
// face normal; verified against the kit's cube definition.)
// cp[i] = the corner that moves to position i; co[i] = orientation added.
// ep[i] = the edge that moves to position i; eo[i] = orientation added.
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions: 0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                 8 FR, 9 FL, 10 BL, 11 BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply a, then b. (a then b).cp[to] = a.cp[b.cp[to]] and
// (a then b).co[to] = a.co[b.cp[to]] + b.co[to], same pattern for edges.
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = a.cp[b.cp[t]]; co[t] = (a.co[b.cp[t]] + b.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = a.ep[b.ep[t]]; eo[t] = (a.eo[b.ep[t]] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face (m/3|0), power m%3 (0 quarter, 1 half, 2 counter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let acc = BASIC[f];
  MOVES.push(acc);
  acc = compose(acc, BASIC[f]);
  MOVES.push(acc);
  acc = compose(acc, BASIC[f]);
  MOVES.push(acc);
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const G1MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// Moves allowed after a move of face `last` (6 = no previous move): never the
// same face twice running, and opposite faces only in the order U D, R L,
// F B (U D and D U are the same permutation, so one order suffices).
function allowedMoves(moves) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const arr = [];
    for (const m of moves) {
      const f = (m / 3) | 0;
      if (last !== 6 && (f === last || f === last - 3)) continue;
      arr.push(m);
    }
    out.push(arr);
  }
  return out;
}
const NEXT1 = allowedMoves([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
const NEXT2 = allowedMoves(G1MOVES);

// ---------------------------------------------------------------- combinatorics
function cnk(n, k) {
  if (n < k || k < 0) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Lehmer code: permutation of 0..n-1 <-> index 0..n!-1.
function encodePerm(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function decodePerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}

// Twist: co[0..6] as base-3 digits, co[7] fixed by the orientation sum.
function encodeTwist(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function decodeTwist(v) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// Flip: eo[0..10] as bits, eo[11] fixed by the parity sum.
function encodeFlip(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function decodeFlip(v) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; v = (v / 2) | 0; sum += eo[i]; }
  eo[11] = (2 - (sum % 2)) % 2;
  return eo;
}
// Slice: sorted positions p0<p1<p2<p3 of the four middle edges (8..11) among
// the 12 slots; index = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4). Solved = (8,9,10,11).
const SLICE_SOLVED = cnk(8, 1) + cnk(9, 2) + cnk(10, 3) + cnk(11, 4); // 494
function encodeSlicePos(p) {
  return cnk(p[0], 1) + cnk(p[1], 2) + cnk(p[2], 3) + cnk(p[3], 4);
}
function decodeSlice(v) {
  const p = new Array(4);
  for (let k = 3; k >= 0; k--) {
    let q = k;
    while (cnk(q + 1, k + 1) <= v) q++;
    p[k] = q;
    v -= cnk(q, k + 1);
  }
  return p;
}
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return encodeSlicePos(p);
}

// ---------------------------------------------------------------- move tables
// Each table maps (coordinate, move) -> new coordinate, built by decoding the
// coordinate, applying the move to the cubie arrays and re-encoding. A
// coordinate's transition depends only on that coordinate, never on the rest
// of the cube, because orientations and permutations are indexed by position.
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EP = 40320, N_MID = 24;

function buildMoveTables() {
  const twistMove = new Uint16Array(N_TWIST * 18);
  const flipMove = new Uint16Array(N_FLIP * 18);
  const sliceMove = new Uint16Array(N_SLICE * 18);
  const cpMove = new Uint16Array(N_CP * 18);
  const epMove = new Uint16Array(N_EP * 18);
  const midMove = new Uint8Array(N_MID * 18);
  const identC = [0, 1, 2, 3, 4, 5, 6, 7];
  const identE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

  for (let i = 0; i < N_TWIST; i++) {
    const co = decodeTwist(i);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array(8);
      for (let t = 0; t < 8; t++) nc[t] = (co[mv.cp[t]] + mv.co[t]) % 3;
      twistMove[i * 18 + m] = encodeTwist(nc);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    const eo = decodeFlip(i);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = (eo[mv.ep[t]] + mv.eo[t]) % 2;
      flipMove[i * 18 + m] = encodeFlip(ne);
    }
  }
  for (let i = 0; i < N_SLICE; i++) {
    const p = decodeSlice(i);
    const isMid = new Array(12).fill(false);
    for (const q of p) isMid[q] = true;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const np = [];
      for (let t = 0; t < 12; t++) if (isMid[mv.ep[t]]) np.push(t);
      sliceMove[i * 18 + m] = encodeSlicePos(np);
    }
  }
  for (let i = 0; i < N_CP; i++) {
    const cp = decodePerm(i, 8);
    for (const m of G1MOVES) {
      const mv = MOVES[m];
      const nc = new Array(8);
      for (let t = 0; t < 8; t++) nc[t] = cp[mv.cp[t]];
      cpMove[i * 18 + m] = encodePerm(nc);
    }
  }
  for (let i = 0; i < N_EP; i++) {
    const ep = decodePerm(i, 8).concat([8, 9, 10, 11]);
    for (const m of G1MOVES) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
      epMove[i * 18 + m] = encodePerm(ne.slice(0, 8));
    }
  }
  for (let i = 0; i < N_MID; i++) {
    const ep = identE.slice();
    const ranks = decodePerm(i, 4);
    for (let t = 0; t < 4; t++) ep[8 + t] = 8 + ranks[t];
    for (const m of G1MOVES) {
      const mv = MOVES[m];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
      midMove[i * 18 + m] = encodePerm(ne.slice(8).map((x) => x - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, midMove };
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances from solved in a pair of coordinates at once
// (exact in that pair, hence a lower bound on the true distance). -1 means
// unreachable, which never happens for a coordinate pair of a real cube.
function bfs(size, start, moves, next) {
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s];
    for (let k = 0; k < moves.length; k++) {
      const t = next(s, moves[k]);
      if (table[t] === -1) {
        table[t] = d + 1;
        queue[tail++] = t;
      }
    }
  }
  return table;
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

function buildPruningTables(T) {
  // Phase 1: (twist, slice) and (flip, slice), index = coord * 495 + slice.
  const sliceTwist = bfs(N_TWIST * N_SLICE, 0 * N_SLICE + SLICE_SOLVED, ALL18, (s, m) => {
    const tw = (s / N_SLICE) | 0, sl = s % N_SLICE;
    return T.twistMove[tw * 18 + m] * N_SLICE + T.sliceMove[sl * 18 + m];
  });
  const sliceFlip = bfs(N_FLIP * N_SLICE, 0 * N_SLICE + SLICE_SOLVED, ALL18, (s, m) => {
    const fl = (s / N_SLICE) | 0, sl = s % N_SLICE;
    return T.flipMove[fl * 18 + m] * N_SLICE + T.sliceMove[sl * 18 + m];
  });
  // Phase 2: (cp, mid) and (ep, mid), index = coord * 24 + mid, G1 moves only.
  const cpMid = bfs(N_CP * N_MID, 0, G1MOVES, (s, m) => {
    const cp = (s / N_MID) | 0, mid = s % N_MID;
    return T.cpMove[cp * 18 + m] * N_MID + T.midMove[mid * 18 + m];
  });
  const epMid = bfs(N_EP * N_MID, 0, G1MOVES, (s, m) => {
    const ep = (s / N_MID) | 0, mid = s % N_MID;
    return T.epMove[ep * 18 + m] * N_MID + T.midMove[mid * 18 + m];
  });
  return { sliceTwist, sliceFlip, cpMid, epMid };
}

// ---------------------------------------------------------------- the search
// Phase-2 coordinates of the cube reached by applying `path[0..d1)` to the
// cube this solver started from (cp0, ep0): orientations do not matter for
// phase 2, only the permutations. The path is the phase-1 path from the
// scrambled cube, so it must be replayed on that cube, not on the solved
// one.
function g1Coords(cp0, ep0, path, d1) {
  const cp = cp0.slice();
  const ep = ep0.slice();
  for (let i = 0; i < d1; i++) {
    const mv = MOVES[path[i]];
    const nc = new Array(8), ne = new Array(12);
    for (let t = 0; t < 8; t++) nc[t] = cp[mv.cp[t]];
    for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
    for (let t = 0; t < 8; t++) cp[t] = nc[t];
    for (let t = 0; t < 12; t++) ep[t] = ne[t];
  }
  return {
    cp: encodePerm(cp),
    ep: encodePerm(ep.slice(0, 8)),
    mid: encodePerm(ep.slice(8).map((x) => x - 8)),
  };
}

class Solver {
  constructor(T, P, budget, cp0, ep0) {
    this.T = T;
    this.P = P;
    this.budget = budget;
    this.cp0 = cp0;
    this.ep0 = ep0;
    this.nodes = 0;
    this.aborted = false;
    this.path = new Int8Array(40);
    this.foundLen = -1;
  }

  dist1(tw, fl, sl) {
    const a = this.P.sliceTwist[tw * N_SLICE + sl];
    const b = this.P.sliceFlip[fl * N_SLICE + sl];
    const x = a < 0 ? 99 : a, y = b < 0 ? 99 : b;
    return x > y ? x : y;
  }
  dist2(cp, ep, mid) {
    const a = this.P.cpMid[cp * N_MID + mid];
    const b = this.P.epMid[ep * N_MID + mid];
    const x = a < 0 ? 99 : a, y = b < 0 ? 99 : b;
    return x > y ? x : y;
  }

  // Phase 2: iterative deepening from (cp, ep, mid); phase-2 moves go into
  // path[depth .. depth+d2). True when a solution of length depth+d2 is in
  // path, with foundLen set.
  phase2(depth, rem, cp, ep, mid, last) {
    const d2min = this.dist2(cp, ep, mid);
    for (let d2 = d2min; d2 <= rem; d2++) {
      if (this.phase2lim(depth, d2, 0, cp, ep, mid, last)) {
        this.foundLen = depth + d2;
        return true;
      }
      if (this.aborted) return false;
    }
    return false;
  }
  phase2lim(depth, d2, d, cp, ep, mid, last) {
    if (++this.nodes > this.budget) {
      this.aborted = true;
      return false;
    }
    if (d === d2) return cp === 0 && ep === 0 && mid === 0;
    if (d + this.dist2(cp, ep, mid) > d2) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      this.path[depth + d] = m;
      if (this.phase2lim(depth, d2, d + 1, this.T.cpMove[cp * 18 + m], this.T.epMove[ep * 18 + m], this.T.midMove[mid * 18 + m], (m / 3) | 0)) return true;
      if (this.aborted) return false;
    }
    return false;
  }

  // Collect every G1 state reachable in exactly d1 phase-1 moves, with its
  // phase-2 coordinates and lower bound. Returns null when the node budget
  // runs out mid-way (the caller keeps what it already has).
  collectG1(d1, tw, fl, sl) {
    const states = [];
    const rec = (depth, tw, fl, sl, last) => {
      if (++this.nodes > this.budget) {
        this.aborted = true;
        return;
      }
      if (depth === d1) {
        if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
          const g = g1Coords(this.cp0, this.ep0, this.path, d1);
          states.push({ moves: Array.from(this.path.subarray(0, d1)), cp: g.cp, ep: g.ep, mid: g.mid, d2: this.dist2(g.cp, g.ep, g.mid) });
        }
        return;
      }
      if (depth + this.dist1(tw, fl, sl) > d1) return;
      const next = NEXT1[last];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        this.path[depth] = m;
        rec(depth + 1, this.T.twistMove[tw * 18 + m], this.T.flipMove[fl * 18 + m], this.T.sliceMove[sl * 18 + m], (m / 3) | 0);
        if (this.aborted) return;
      }
    };
    rec(0, tw, fl, sl, 6);
    return this.aborted ? null : states;
  }

  // Shortest two-phase solution of this axis, total length at most maxLen.
  // Stage 1 finds any solution fast (smallest phase-1 depth first). Stage 2
  // improves it: for each phase-1 depth d1 it lists every G1 state at that
  // depth and runs phase 2 on the ones that could still beat the best
  // (d1 + dist2 < bestLen, most promising first). A state whose lower bound
  // already reaches the best length cannot improve it, so it is skipped.
  solveAxis(tw, fl, sl, maxLen) {
    let best = this.solveFirst(tw, fl, sl, maxLen);
    // Even when the quick stage finds nothing (its smallest-phase-1-depth
    // solution is longer than maxLen), the improvement stage below can still
    // find one: it tries every G1 state at each phase-1 depth, not just the
    // first. So run it with bestLen one past maxLen when there is no best.
    let bestLen = best === null ? maxLen + 1 : best.length;
    const lb1 = this.dist1(tw, fl, sl);
    // Phase-1 depth is capped at 12: past that the enumeration alone costs
    // more than the improvement it could still find is worth.
    for (let d1 = lb1; d1 < bestLen && d1 <= 12; d1++) {
      const states = this.collectG1(d1, tw, fl, sl);
      if (states === null) break;
      states.sort((a, b) => a.d2 - b.d2);
      for (const st of states) {
        if (d1 + st.d2 >= bestLen) break;
        for (let i = 0; i < d1; i++) this.path[i] = st.moves[i];
        if (this.phase2(d1, bestLen - 1 - d1, st.cp, st.ep, st.mid, (st.moves[d1 - 1] / 3) | 0)) {
          best = Array.from(this.path.subarray(0, this.foundLen));
          bestLen = this.foundLen;
        }
        if (this.aborted) return best;
      }
      if (this.aborted) break;
    }
    return best;
  }

  // Fallback: smallest phase-1 depth first, phase 2 up to maxLen - d1, stop
  // at the first solution. Cheap and almost always succeeds quickly. The
  // phase-1 depth is capped: past 12 the enumeration costs more than any
  // solution it could still find is worth.
  solveFirst(tw, fl, sl, maxLen) {
    this.maxLenFirst = maxLen;
    const cap = Math.min(maxLen, 12);
    for (let d1 = 0; d1 <= cap; d1++) {
      if (this.phase1exact(0, d1, tw, fl, sl, 6)) return Array.from(this.path.subarray(0, this.foundLen));
      if (this.aborted) return null;
    }
    return null;
  }
  phase1exact(depth, d1, tw, fl, sl, last) {
    if (++this.nodes > this.budget) {
      this.aborted = true;
      return false;
    }
    if (depth === d1) {
      if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
        const g = g1Coords(this.cp0, this.ep0, this.path, d1);
        if (this.phase2(d1, this.maxLenFirst - d1, g.cp, g.ep, g.mid, last)) return true;
      }
      return false;
    }
    if (depth + this.dist1(tw, fl, sl) > d1) return false;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      this.path[depth] = m;
      if (this.phase1exact(depth + 1, d1, this.T.twistMove[tw * 18 + m], this.T.flipMove[fl * 18 + m], this.T.sliceMove[sl * 18 + m], (m / 3) | 0)) return true;
      if (this.aborted) return false;
    }
    return false;
  }
}

// ---------------------------------------------------------------- reading a cube
// Facelet indices (0-based) of each corner and edge, from the net: faces in
// U,R,F,D,L,B order, nine facelets each, row by row as seen from outside.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseCube(s, m) {
  // m maps the standard face letters to the letters this string uses for
  // them (identity for the cube as written; a colour renaming for another
  // axis). Parsing s under m is the same as parsing the recoloured string
  // under the identity map: the orientation test and the colour triples are
  // both read through m.
  m = m ?? { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' };
  // Centres: six distinct letters.
  const centres = new Set();
  for (let i = 0; i < 6; i++) centres.add(s[9 * i + 4]);
  if (centres.size !== 6) throw new Error('centre facelets are not six distinct letters');
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && m[s[f[ori]]] !== 'U' && m[s[f[ori]]] !== 'D') ori++;
    if (ori === 3) throw new Error('corner without a U/D facelet');
    const triple = m[s[f[ori]]] + m[s[f[(ori + 1) % 3]]] + m[s[f[(ori + 2) % 3]]];
    const j = CORNER_COLOR.indexOf(triple);
    if (j < 0) throw new Error('unknown corner ' + triple);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const f = EDGE_FACELET[i];
    const a = m[s[f[0]]], b = m[s[f[1]]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0) throw new Error('unknown edge ' + a + b);
    ep[i] = j;
    eo[i] = o;
  }
  return { tw: encodeTwist(co), fl: encodeFlip(eo), sl: sliceOf(ep), cp, ep };
}

// ---------------------------------------------------------------- per-cube driver
// Node budgets (counts, never the clock): the main search gets the most; the
// fallback gets its own smaller budget.
const MAIN_BUDGET = 30000000;
const SAFE_BUDGET = 5000000;

function solveCube(T, P, s) {
  const c = parseCube(s);
  let best = new Solver(T, P, MAIN_BUDGET, c.cp, c.ep).solveAxis(c.tw, c.fl, c.sl, 22);
  if (best === null) best = new Solver(T, P, SAFE_BUDGET, c.cp, c.ep).solveFirst(c.tw, c.fl, c.sl, 22);
  if (best === null) return [];
  return best;
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const T = buildMoveTables();
const P = buildPruningTables(T);

for (const id of readdirSync(I).sort()) {
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(T, P, s);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
