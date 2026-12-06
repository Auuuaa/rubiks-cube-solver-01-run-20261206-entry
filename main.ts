// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Herbert Kociemba's two-phase method, implemented here from the ground up:
// a cubie model with coordinates (corner twist, edge flip, slice-edge
// positions, corner permutation, UD-edge permutation, slice-edge
// permutation), move tables and exact BFS pruning tables built at startup,
// and an iterative-deepening search that enumerates many phase-1 routes to
// the subgroup and finishes each with an IDA* phase 2, keeping the shortest
// total solution found.
//
// Determinism is structural: every cutoff is a count of search nodes, never
// a clock reading. There is no clock access, no randomness, no I/O outside
// the input/output directories. Two runs on the same set therefore produce
// byte-identical answers.
//
// I/O contract: reads <input>/<id>/cube.txt (54 facelet letters, Kociemba
// order U R F D L B), writes <output>/<id>/solution.txt (moves separated by
// spaces, half-turn metric). One wall budget covers the whole 10-cube set,
// so the work is budgeted in nodes, shared deterministically across cubes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// ------------------------------------------------------------------ cubies
// A cube state is four arrays: corner permutation/orientation (8 each) and
// edge permutation/orientation (12 each). A move number is face * 3 + power,
// power 0 = clockwise quarter turn, 1 = half turn, 2 = counter-clockwise.
// Applying a move: newCp[to] = oldCp[perm[to]],
// newCo[to] = (oldCo[perm[to]] + ori[to]) mod 3 (edges mod 2 the same way).

// The six quarter turns, in Kociemba's cubie convention (corners URF UFL
// ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR).
const TURN_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const TURN_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const TURN_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const TURN_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 moves, each composed from repeated quarter turns of its face.
const MV_CP: number[][] = [];
const MV_CO: number[][] = [];
const MV_EP: number[][] = [];
const MV_EO: number[][] = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    for (let to = 0; to < 8; to++) {
      ncp[to] = cp[TURN_CP[f][to]];
      nco[to] = (co[TURN_CP[f][to]] + TURN_CO[f][to]) % 3;
    }
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let to = 0; to < 12; to++) {
      nep[to] = ep[TURN_EP[f][to]];
      neo[to] = (eo[TURN_EP[f][to]] + TURN_EO[f][to]) % 2;
    }
    cp = ncp; co = nco; ep = nep; eo = neo;
    MV_CP.push(cp.slice());
    MV_CO.push(co.slice());
    MV_EP.push(ep.slice());
    MV_EO.push(eo.slice());
  }
}

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[] }

function solvedState(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneState(c: CubeState): CubeState {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Scratch cubies reused by table building and leaf replays (never shared
// across recursion levels: every use finishes before the next begins).
const W_CP = new Array<number>(8);
const W_CO = new Array<number>(8);
const W_EP = new Array<number>(12);
const W_EO = new Array<number>(12);
const T_CP = new Array<number>(8);
const T_CO = new Array<number>(8);
const T_EP = new Array<number>(12);
const T_EO = new Array<number>(12);

function applyMoveScratch(m: number): void {
  const p = MV_CP[m];
  const o = MV_CO[m];
  for (let i = 0; i < 8; i++) { T_CP[i] = W_CP[i]; T_CO[i] = W_CO[i]; }
  for (let i = 0; i < 8; i++) { W_CP[i] = T_CP[p[i]]; W_CO[i] = (T_CO[p[i]] + o[i]) % 3; }
  const q = MV_EP[m];
  const r = MV_EO[m];
  for (let i = 0; i < 12; i++) { T_EP[i] = W_EP[i]; T_EO[i] = W_EO[i]; }
  for (let i = 0; i < 12; i++) { W_EP[i] = T_EP[q[i]]; W_EO[i] = (T_EO[q[i]] + r[i]) % 2; }
}

function loadScratch(c: CubeState): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = c.cp[i]; W_CO[i] = c.co[i]; }
  for (let i = 0; i < 12; i++) { W_EP[i] = c.ep[i]; W_EO[i] = c.eo[i]; }
}

function scratchSolved(): boolean {
  for (let i = 0; i < 8; i++) if (W_CP[i] !== i || W_CO[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (W_EP[i] !== i || W_EO[i] !== 0) return false;
  return true;
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ----------------------------------------------------------------- facelets
// Facelet string: 54 letters, faces U R F D L B, nine facelets each, read
// row by row as the face is seen from outside. Centres never move.
const at = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_AT = [
  [at('U', 9), at('R', 1), at('F', 3)], [at('U', 7), at('F', 1), at('L', 3)],
  [at('U', 1), at('L', 1), at('B', 3)], [at('U', 3), at('B', 1), at('R', 3)],
  [at('D', 3), at('F', 9), at('R', 7)], [at('D', 1), at('L', 9), at('F', 7)],
  [at('D', 7), at('B', 9), at('L', 7)], [at('D', 9), at('R', 9), at('B', 7)],
];
const EDGE_AT = [
  [at('U', 6), at('R', 2)], [at('U', 8), at('F', 2)], [at('U', 4), at('L', 2)], [at('U', 2), at('B', 2)],
  [at('D', 6), at('R', 8)], [at('D', 2), at('F', 8)], [at('D', 4), at('L', 8)], [at('D', 8), at('B', 8)],
  [at('F', 6), at('R', 4)], [at('F', 4), at('L', 6)], [at('B', 6), at('L', 4)], [at('B', 4), at('R', 6)],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_AT[i][ori]];
    const b = s[CORNER_AT[i][(ori + 1) % 3]];
    const d = s[CORNER_AT[i][(ori + 2) % 3]];
    const j = CORNER_COL.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_AT[i][0]];
    const b = s[EDGE_AT[i][1]];
    let j = EDGE_COL.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COL.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// -------------------------------------------------------------- coordinates
// twist: corner orientation as a base-3 number over co[0..6] (co[7] follows
// from the orientation sum), 0..2186. flip: edge orientation as a base-2
// number over eo[0..10], 0..2047. slice: which 4 of the 12 edge slots hold
// the slice edges FR FL BL BR, as a combinatorial index, 0..494, with the
// solved arrangement at 0. cornerPerm: Lehmer code of cp, 0..40319.
// edgePerm8: Lehmer code of the UD edges (values 0..7) in slots 0..7 —
// meaningful inside the phase-2 subgroup, where UD edges stay in UD slots.
// slicePerm: Lehmer code of the slice edges (values 8..11) in slots 8..11.

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}

function sliceOf(ep: number[]): number {
  let p0 = -1;
  let p1 = -1;
  let p2 = -1;
  let p3 = -1;
  for (let i = 0; i < 12; i++) {
    if (ep[i] < 8) continue;
    if (p0 < 0) p0 = i;
    else if (p1 < 0) p1 = i;
    else if (p2 < 0) p2 = i;
    else p3 = i;
  }
  return binom(11 - p3, 1) + binom(11 - p2, 2) + binom(11 - p1, 3) + binom(11 - p0, 4);
}

// Lehmer code of a[off..off+n): values are a permutation of base..base+n-1.
function lehmerSlice(a: number[], off: number, n: number, base: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[off + j] < a[off + i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

function cornerPermOf(cp: number[]): number {
  return lehmerSlice(cp, 0, 8, 0);
}

// Inverse Lehmer: write the permutation of 0..n-1 with the given code.
function unlehmerInto(idx: number, n: number, out: number[]): void {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
}

// Set the scratch cubies to solved, then impose one coordinate value.
function scratchTwist(t: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    W_CO[i] = t % 3;
    t = (t / 3) | 0;
    sum += W_CO[i];
  }
  W_CO[7] = (3 - (sum % 3)) % 3;
}

function scratchFlip(v: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    W_EO[i] = v % 2;
    v = (v / 2) | 0;
    sum += W_EO[i];
  }
  W_EO[11] = (2 - (sum % 2)) % 2;
}

function scratchSlice(s: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  // Find q0<q1<q2<q3 with s = C(q0,1)+C(q1,2)+C(q2,3)+C(q3,4); the slice
  // edges then sit at slots 11-q3, 11-q2, 11-q1, 11-q0.
  let rest = s;
  let q3 = 0;
  while (binom(q3 + 1, 4) <= rest) q3++;
  rest -= binom(q3, 4);
  let q2 = 0;
  while (q2 + 1 < q3 && binom(q2 + 1, 3) <= rest) q2++;
  rest -= binom(q2, 3);
  let q1 = 0;
  while (q1 + 1 < q2 && binom(q1 + 1, 2) <= rest) q1++;
  rest -= binom(q1, 2);
  const q0 = rest;
  const pos = [11 - q3, 11 - q2, 11 - q1, 11 - q0];
  const used = new Set<number>(pos);
  let nextUd = 0;
  for (let i = 0; i < 12; i++) {
    if (used.has(i)) W_EP[i] = 8 + pos.indexOf(i);
    else W_EP[i] = nextUd++;
  }
}

function scratchCornerPerm(p: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  unlehmerInto(p, 8, W_CP);
}

function scratchEdgePerm8(p: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  unlehmerInto(p, 8, W_EP);
}

function scratchSlicePerm(p: number): void {
  for (let i = 0; i < 8; i++) { W_CP[i] = i; W_CO[i] = 0; }
  for (let i = 0; i < 12; i++) { W_EP[i] = i; W_EO[i] = 0; }
  const seq = new Array<number>(4);
  unlehmerInto(p, 4, seq);
  for (let i = 0; i < 4; i++) W_EP[8 + i] = 8 + seq[i];
}

// ------------------------------------------------------------------- tables
// Move tables: for each coordinate value and each move, the value after the
// move. Built once by decoding a coordinate, applying the move to scratch
// cubies, and encoding again.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_SP = 24;

let TW: Uint16Array = new Uint16Array(0);
let FL: Uint16Array = new Uint16Array(0);
let SL: Uint16Array = new Uint16Array(0);
let CPM: Uint16Array = new Uint16Array(0);
let E8M: Uint16Array = new Uint16Array(0);
let SPM: Uint8Array = new Uint8Array(0);

// Pruning tables: exact BFS distances in a pair of coordinates.
let P_TWFL: Uint8Array = new Uint8Array(0);
let P_SLTW: Uint8Array = new Uint8Array(0);
let P_SLFL: Uint8Array = new Uint8Array(0);
let P_SPCP: Uint8Array = new Uint8Array(0);
let P_SPE8: Uint8Array = new Uint8Array(0);

// Phase-2 moves (the subgroup generators): U U2 U' D D2 D' R2 F2 L2 B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2SLOT = new Int8Array(18).fill(-1);
for (let k = 0; k < P2MOVES.length; k++) P2SLOT[P2MOVES[k]] = k;
const IN_P2 = new Uint8Array(18);
for (const m of P2MOVES) IN_P2[m] = 1;

function buildMoveTables(): void {
  TW = new Uint16Array(N_TWIST * 18);
  for (let v = 0; v < N_TWIST; v++) {
    scratchTwist(v);
    for (let m = 0; m < 18; m++) {
      loadScratchIntoWork(v, 'twist');
      applyMoveScratch(m);
      TW[v * 18 + m] = twistOf(W_CO);
    }
  }
  FL = new Uint16Array(N_FLIP * 18);
  for (let v = 0; v < N_FLIP; v++) {
    scratchFlip(v);
    for (let m = 0; m < 18; m++) {
      loadScratchIntoWork(v, 'flip');
      applyMoveScratch(m);
      FL[v * 18 + m] = flipOf(W_EO);
    }
  }
  SL = new Uint16Array(N_SLICE * 18);
  for (let v = 0; v < N_SLICE; v++) {
    scratchSlice(v);
    for (let m = 0; m < 18; m++) {
      loadScratchIntoWork(v, 'slice');
      applyMoveScratch(m);
      SL[v * 18 + m] = sliceOf(W_EP);
    }
  }
  CPM = new Uint16Array(N_CP * 18);
  for (let v = 0; v < N_CP; v++) {
    scratchCornerPerm(v);
    for (let m = 0; m < 18; m++) {
      loadScratchIntoWork(v, 'corner');
      applyMoveScratch(m);
      CPM[v * 18 + m] = cornerPermOf(W_CP);
    }
  }
  E8M = new Uint16Array(N_CP * 10);
  for (let v = 0; v < N_CP; v++) {
    scratchEdgePerm8(v);
    for (let k = 0; k < 10; k++) {
      loadScratchIntoWork(v, 'edge8');
      applyMoveScratch(P2MOVES[k]);
      E8M[v * 10 + k] = lehmerSlice(W_EP, 0, 8, 0);
    }
  }
  SPM = new Uint8Array(N_SP * 10);
  for (let v = 0; v < N_SP; v++) {
    scratchSlicePerm(v);
    for (let k = 0; k < 10; k++) {
      loadScratchIntoWork(v, 'sliceperm');
      applyMoveScratch(P2MOVES[k]);
      SPM[v * 10 + k] = lehmerSlice(W_EP, 8, 4, 8);
    }
  }
}

// The scratch decoders above write W_*; this helper re-decodes the same
// value into W_* again (the apply step overwrote it) before each move.
function loadScratchIntoWork(v: number, kind: string): void {
  if (kind === 'twist') scratchTwist(v);
  else if (kind === 'flip') scratchFlip(v);
  else if (kind === 'slice') scratchSlice(v);
  else if (kind === 'corner') scratchCornerPerm(v);
  else if (kind === 'edge8') scratchEdgePerm8(v);
  else scratchSlicePerm(v);
}

// Breadth-first distances over a pair of coordinates, both moved by the
// same 18 moves. Index: a * nB + b.
function bfs18(nA: number, nB: number, tabA: Uint16Array, tabB: Uint16Array): Uint8Array {
  const size = nA * nB;
  const tab = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  tab[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0;
    const b = cur % nB;
    const d = tab[cur] + 1;
    const baseA = a * 18;
    const baseB = b * 18;
    for (let k = 0; k < 18; k++) {
      const nxt = tabA[baseA + k] * nB + tabB[baseB + k];
      if (tab[nxt] === 255) {
        tab[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return tab;
}

// Breadth-first distances over (slicePerm, X) moved by the 10 phase-2
// moves, where X's table is indexed by move number (tabB) or by phase-2
// slot (tabBSlot). Index: a * nB + b, with a in 0..23.
function bfsP2(nB: number, tabB: Uint16Array, bySlot: boolean): Uint8Array {
  const nA = N_SP;
  const size = nA * nB;
  const tab = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  tab[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0;
    const b = cur % nB;
    const d = tab[cur] + 1;
    const baseA = a * 10;
    for (let k = 0; k < 10; k++) {
      const nb = bySlot ? tabB[b * 10 + k] : tabB[b * 18 + P2MOVES[k]];
      const nxt = SPM[baseA + k] * nB + nb;
      if (tab[nxt] === 255) {
        tab[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return tab;
}

function buildPruningTables(): void {
  P_TWFL = bfs18(N_TWIST, N_FLIP, TW, FL);
  P_SLTW = bfs18(N_SLICE, N_TWIST, SL, TW);
  P_SLFL = bfs18(N_SLICE, N_FLIP, SL, FL);
  P_SPCP = bfsP2(N_CP, CPM, false);
  P_SPE8 = bfsP2(N_CP, E8M, true);
}

function buildTables(): void {
  buildMoveTables();
  buildPruningTables();
}

// ------------------------------------------------------------------ search
// Lower bounds: the most moves still needed, from the exact BFS distances
// in a pair of coordinates (an admissible heuristic: a projection of the
// true distance).
function hPhase1(tw: number, fl: number, sl: number): number {
  const a = P_TWFL[tw * N_FLIP + fl];
  const b = P_SLTW[sl * N_TWIST + tw];
  const c = P_SLFL[sl * N_FLIP + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

function hPhase2(cp: number, e8: number, sp: number): number {
  const a = P_SPCP[sp * N_CP + cp];
  const b = P_SPE8[sp * N_CP + e8];
  return a > b ? a : b;
}

interface SearchCtx {
  nodes: number;
  limit: number;
  attemptStart: number;
  attemptCap: number;
  globalStop: boolean;
  attemptStop: boolean;
  leaves: number;
  attempts: number;
  attemptAborts: number;
}

interface Best {
  moves: number[] | null;
  len: number;
  firstOnly: boolean;
}

// Allowed move lists after a move of face `last` (-1: any face). Same face
// never repeats, and opposite faces appear in one fixed order only (U
// before D, R before L, F before B), since opposite turns commute. The
// lists follow a given face order, so a second pass with a different order
// enumerates phase-1 routes in a different sequence.
function buildNextLists(faceOrder: number[]): { next1: number[][]; next2: number[][] } {
  const next1: number[][] = [];
  const next2: number[][] = [];
  for (let last = -1; last < 6; last++) {
    const l1: number[] = [];
    const l2: number[] = [];
    for (const f of faceOrder) {
      if (f === last) continue;
      if (last >= 3 && f === last - 3) continue;
      for (let p = 0; p < 3; p++) {
        const m = f * 3 + p;
        l1.push(m);
        if (IN_P2[m] === 1) l2.push(m);
      }
    }
    next1[last + 1] = l1;
    next2[last + 1] = l2;
  }
  return { next1, next2 };
}

// Phase 2: depth-first IDA* inside the subgroup on (cornerPerm, edgePerm8,
// slicePerm). path collects the moves; true when solved within `togo`.
function dfs2(
  cp: number, e8: number, sp: number, togo: number, last: number,
  path: number[], ctx: SearchCtx, next2: number[][],
): boolean {
  ctx.nodes++;
  if (ctx.nodes > ctx.limit) {
    ctx.globalStop = true;
    return false;
  }
  if (ctx.nodes - ctx.attemptStart > ctx.attemptCap) {
    ctx.attemptStop = true;
    return false;
  }
  if (togo === 0) return cp === 0 && e8 === 0 && sp === 0;
  if (hPhase2(cp, e8, sp) > togo) return false;
  const moves = next2[last + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path.push(m);
    const k = P2SLOT[m];
    if (dfs2(CPM[cp * 18 + m], E8M[e8 * 10 + k], SPM[sp * 10 + k], togo - 1, (m / 3) | 0, path, ctx, next2)) return true;
    path.pop();
    if (ctx.globalStop || ctx.attemptStop) return false;
  }
  return false;
}

// Try to finish one phase-1 route (path1, length d1) inside the subgroup.
// Phase-2 depth grows from its lower bound; only a strictly shorter total
// replaces the incumbent. One attempt (all depths for this route) is capped
// in nodes, so a single stubborn route cannot eat the whole budget —
// diversity of phase-1 routes is what finds short totals.
function tryPhase2(
  d1: number, path1: number[], cp: number, e8: number, sp: number,
  ctx: SearchCtx, best: Best, next2: number[][],
): void {
  const last = d1 === 0 ? -1 : (path1[d1 - 1] / 3) | 0;
  const d2min = hPhase2(cp, e8, sp);
  ctx.attempts++;
  ctx.attemptStart = ctx.nodes;
  ctx.attemptStop = false;
  for (let d2 = d2min; d1 + d2 < best.len; d2++) {
    const path2: number[] = [];
    if (dfs2(cp, e8, sp, d2, last, path2, ctx, next2)) {
      best.moves = path1.concat(path2);
      best.len = d1 + d2;
      if (best.firstOnly) ctx.globalStop = true;
      return;
    }
    if (ctx.globalStop) return;
    if (ctx.attemptStop) {
      ctx.attemptAborts++;
      return;
    }
  }
}

// Coordinates of the subgroup state reached by replaying `path` on `root`.
// Returns null if the replay does not land in the subgroup (cannot happen
// when the caller checked twist/flip/slice are all zero; guarded anyway).
function leafCoords(path: number[], root: CubeState): { cp: number; e8: number; sp: number } | null {
  loadScratch(root);
  for (const m of path) applyMoveScratch(m);
  for (let i = 0; i < 8; i++) if (W_EP[i] >= 8) return null;
  for (let i = 8; i < 12; i++) if (W_EP[i] < 8) return null;
  return {
    cp: cornerPermOf(W_CP),
    e8: lehmerSlice(W_EP, 0, 8, 0),
    sp: lehmerSlice(W_EP, 8, 4, 8),
  };
}

// Phase 1: depth-first search to exact depth `togo` on (twist, flip,
// slice). On reaching the subgroup exactly at depth, try phase 2 — except
// when the last phase-1 move is itself a subgroup move, because that state
// was already finished from the shorter prefix (phase 2 there can open
// with the same move).
function dfs1(
  tw: number, fl: number, sl: number, togo: number, last: number,
  path: number[], ctx: SearchCtx, best: Best,
  next1: number[][], next2: number[][], root: CubeState,
): void {
  ctx.nodes++;
  if (ctx.nodes > ctx.limit) {
    ctx.globalStop = true;
    return;
  }
  if (togo === 0) {
    if (tw === 0 && fl === 0 && sl === 0) {
      if (best.len <= 16) {
        ctx.globalStop = true;
        return;
      }
      if (path.length === 0 || IN_P2[path[path.length - 1]] === 0) {
        ctx.leaves++;
        const leaf = leafCoords(path, root);
        if (leaf !== null) tryPhase2(path.length, path, leaf.cp, leaf.e8, leaf.sp, ctx, best, next2);
        if (best.len <= 16) ctx.globalStop = true;
      }
    }
    return;
  }
  if (hPhase1(tw, fl, sl) > togo) return;
  const moves = next1[last + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path.push(m);
    dfs1(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], togo - 1, (m / 3) | 0, path, ctx, best, next1, next2, root);
    path.pop();
    if (ctx.globalStop) return;
  }
}

// One full pass: phase-1 depth from its lower bound up to 12 (every cube
// reaches the subgroup within 12) and below the incumbent length. Stops
// early once the incumbent is 16 or shorter — shorter totals are rare
// enough that the nodes are worth more on the remaining cubes.
function solvePass(
  root: CubeState, tw0: number, fl0: number, sl0: number,
  limit: number, best: Best, ctx: SearchCtx,
  next1: number[][], next2: number[][],
): void {
  ctx.limit = limit;
  ctx.globalStop = false;
  const d1min = hPhase1(tw0, fl0, sl0);
  for (let d1 = d1min; d1 <= 12 && d1 < best.len && best.len > 16 && !ctx.globalStop; d1++) {
    dfs1(tw0, fl0, sl0, d1, -1, [], ctx, best, next1, next2, root);
  }
}

// Replay a candidate solution on the scrambled cube; true only if solved.
function verifySolution(root: CubeState, moves: number[]): boolean {
  loadScratch(root);
  for (const m of moves) applyMoveScratch(m);
  return scratchSolved();
}

// -------------------------------------------------------------------- main
// Deterministic node budget for the whole set, split across cubes: each
// cube gets an equal share of what is left, so an easy cube's unused nodes
// roll to the harder ones. Each cube is searched on three axes in turn —
// the identity orientation, then the cube rotated so the old B face is up,
// then so the old R face is up — because the two-phase optimum depends on
// the axis, and the best of the three is usually a move shorter. One
// phase-2 attempt is capped separately (see tryPhase2) so no single route
// can swallow a pass.
const TOTAL_NODES = 250_000_000;
const ATTEMPT_CAP = 60_000;
const FALLBACK_NODES = 5_000_000;

function freshCtx(): SearchCtx {
  return {
    nodes: 0,
    limit: 0,
    attemptStart: 0,
    attemptCap: ATTEMPT_CAP,
    globalStop: false,
    attemptStop: false,
    leaves: 0,
    attempts: 0,
    attemptAborts: 0,
  };
}

// One axis pass: rotate the cube (null perm = the identity orientation),
// search it with the global incumbent as its length cap, translate any
// improvement back to the original frame through the inverse face map, and
// adopt it only after it verifies on the unrotated cube.
function solveOrientation(
  root: CubeState, perm: Int8Array | null, sigma: number[] | null, invSigma: number[] | null,
  limit: number, best: Best, ctx: SearchCtx,
  next1: number[][], next2: number[][],
): void {
  const oriented = perm === null || sigma === null ? root : rotateState(root, perm, sigma);
  if (oriented === null) return;
  const local: Best = { moves: null, len: best.len, firstOnly: false };
  solvePass(
    oriented, twistOf(oriented.co), flipOf(oriented.eo), sliceOf(oriented.ep),
    limit, local, ctx, next1, next2,
  );
  if (local.moves !== null && local.len < best.len) {
    const mapped = invSigma === null
      ? local.moves
      : local.moves.map((m) => invSigma[(m / 3) | 0] * 3 + (m % 3));
    if (verifySolution(root, mapped)) {
      best.moves = mapped;
      best.len = local.len;
    }
  }
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  const ids = readdirSync(inputDir).sort();
  const forward = buildNextLists([0, 1, 2, 3, 4, 5]);
  const permA = rotationPerm(ROT_AX);
  const permB = rotationPerm(ROT_BX);
  const sigmaA = rotationFaceMap(ROT_AX);
  const sigmaB = rotationFaceMap(ROT_BX);
  const invA = invertFaceMap(sigmaA);
  const invB = invertFaceMap(sigmaB);
  let remaining = TOTAL_NODES;
  const lengths: number[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const root = cubeFromFacelets(text);
    if (root === null) throw new Error(`${id}/cube.txt names no cube`);
    const cubesLeft = ids.length - i;
    const share = Math.max(1_000_000, Math.floor(remaining / cubesLeft));
    const best: Best = { moves: null, len: 23, firstOnly: false };
    const ctx = freshCtx();
    solveOrientation(root, null, null, null, Math.floor(share * 0.34), best, ctx, forward.next1, forward.next2);
    if (best.len > 16) solveOrientation(root, permA, sigmaA, invA, Math.floor(share * 0.67), best, ctx, forward.next1, forward.next2);
    if (best.len > 16) solveOrientation(root, permB, sigmaB, invB, share, best, ctx, forward.next1, forward.next2);
    remaining -= ctx.nodes;
    let moves = best.moves;
    if (moves === null || !verifySolution(root, moves)) {
      // Should not happen: one first-solution-only pass with a fresh budget.
      const fb: Best = { moves: null, len: 23, firstOnly: true };
      const fctx = freshCtx();
      solvePass(root, twistOf(root.co), flipOf(root.eo), sliceOf(root.ep), FALLBACK_NODES, fb, fctx, forward.next1, forward.next2);
      moves = fb.moves;
      if (moves !== null && !verifySolution(root, moves)) moves = null;
    }
    const sol = moves ?? [];
    lengths.push(sol.length);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
    console.error(
      `${id}: len=${sol.length} nodes=${ctx.nodes} leaves=${ctx.leaves} ` +
      `attempts=${ctx.attempts} attemptAborts=${ctx.attemptAborts}`,
    );
  }
  console.error(`lengths ${lengths.join(',')}`);
}

// ------------------------------------------------------- whole-cube rotations
// Trying the two-phase search on several axes finds shorter totals: the
// subgroup (and therefore the search) depends on which face pair is up.
// A whole-cube rotation is applied at the facelet level: each facelet is a
// point of the 3x3x3 net with a 3D position and an outward normal, and a
// rotation matrix moves both. The permutation is computed from that
// geometry at startup, so no hand-written table can be mistyped.
//
// Face geometry (faces U R F D L B): outward normal N, picture "down" D
// and picture "right" R, matching the kit's net (U up for the side faces,
// F at the bottom of U's picture and at the top of D's).
const FACE_N: number[][] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
const FACE_D: number[][] = [
  [0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0],
];
const FACE_R: number[][] = [
  [1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0],
];

function matVec(m: number[][], v: number[]): number[] {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

function faceletPos(f: number, r: number, c: number): number[] {
  const n = FACE_N[f];
  const d = FACE_D[f];
  const rr = FACE_R[f];
  return [
    n[0] + (r - 1) * d[0] + (c - 1) * rr[0],
    n[1] + (r - 1) * d[1] + (c - 1) * rr[1],
    n[2] + (r - 1) * d[2] + (c - 1) * rr[2],
  ];
}

// Facelet permutation of a rotation: perm[i] = the position the facelet at
// position i moves to. Applying it to a facelet string rotates the cube.
function rotationPerm(m: number[][]): Int8Array {
  const keyToIdx = new Map<string, number>();
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const p = faceletPos(f, r, c);
        keyToIdx.set(p.join(',') + '|' + FACE_N[f].join(','), f * 9 + r * 3 + c);
      }
    }
  }
  const perm = new Int8Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const p = matVec(m, faceletPos(f, r, c));
        const n = matVec(m, FACE_N[f]);
        const j = keyToIdx.get(p.join(',') + '|' + n.join(','));
        if (j === undefined) throw new Error('rotation lookup failed');
        perm[f * 9 + r * 3 + c] = j;
      }
    }
  }
  return perm;
}

// Which face a face moves to under a rotation: sigma[f] = the face whose
// outward normal is the rotated normal of f.
function rotationFaceMap(m: number[][]): number[] {
  const out: number[] = [];
  for (let f = 0; f < 6; f++) {
    const n = matVec(m, FACE_N[f]);
    const g = FACE_N.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
    if (g < 0) throw new Error('rotation face lookup failed');
    out.push(g);
  }
  return out;
}

function invertFaceMap(sigma: number[]): number[] {
  const inv = new Array<number>(6);
  for (let f = 0; f < 6; f++) inv[sigma[f]] = f;
  return inv;
}

// +90 degrees about the R axis (U -> F) and about the F axis (R -> U).
const ROT_AX = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
const ROT_BX = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];

function cubeToFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_AT[i][(n + c.co[i]) % 3]] = CORNER_COL[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_AT[i][(n + c.eo[i]) % 2]] = EDGE_COL[c.ep[i]][n];
    }
  }
  return out.join('');
}

function rotateFacelets(s: string, perm: Int8Array, sigma: number[]): string {
  // The facelet at old position i moves to perm[i], and its colour letter
  // is renamed by sigma: a sticker of the face that moved to position
  // sigma[f] now counts as a sticker of that face, so the centres line up
  // with the faces again.
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = FACES[sigma[FACES.indexOf(s[i])]];
  return out.join('');
}

// The cube state of the cube rotated by perm (null when the rotation does
// not name a cube, which cannot happen for a true rotation).
function rotateState(c: CubeState, perm: Int8Array, sigma: number[]): CubeState | null {
  return cubeFromFacelets(rotateFacelets(cubeToFacelets(c), perm, sigma));
}

main();
