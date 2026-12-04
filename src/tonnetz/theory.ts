import type { PLROperation, TonnetzTriad } from './schema.js';

/**
 * The 12-note Tonnetz as a torus.
 *
 * Vertices are pitch classes on a lattice with a perfect-fifth axis (+7, x)
 * and a major-third axis (+4, y); the diagonal (1, -1) is a minor third (+3).
 * Three major thirds make an octave and four fifths land back on the same
 * note after the third-axis shift, so the lattice closes into a torus whose
 * fundamental domain is x in [0, 4), y in [0, 3): 12 vertices, and each unit
 * square splits along the minor-third diagonal into a major triad (lower
 * left) and a minor triad (upper right), 24 triangles in all.
 */

export const TORUS_WIDTH = 4;
export const TORUS_HEIGHT = 3;

export type TriadQuality = 'major' | 'minor';

/** A triangle of the Tonnetz: a major or minor triad. */
export interface Triad {
  root: number;
  quality: TriadQuality;
}

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

export const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

/** "C", "Am", "F#": the triad's conventional name. */
export function triadName(t: Triad): string {
  return `${NOTE_NAMES[t.root]}${t.quality === 'minor' ? 'm' : ''}`;
}

/** The pitch class at lattice point (i, j): 7i + 4j (mod 12). */
export function pitchAt(i: number, j: number): number {
  return mod12(7 * i + 4 * j);
}

/** Pitch classes of a triad, root first: root, third, fifth. */
export function triadPitches(t: Triad): [number, number, number] {
  const third = t.quality === 'major' ? 4 : 3;
  return [t.root, mod12(t.root + third), mod12(t.root + 7)];
}

/** Dense index 0..23: majors 0..11 by root, minors 12..23 by root. */
export function triadIndex(t: Triad): number {
  return (t.quality === 'major' ? 0 : 12) + t.root;
}

export function triadFromIndex(index: number): Triad {
  return index < 12 ? { root: index, quality: 'major' } : { root: index - 12, quality: 'minor' };
}

export function allTriads(): Triad[] {
  return Array.from({ length: 24 }, (_, i) => triadFromIndex(i));
}

export function sameTriad(a: Triad, b: Triad): boolean {
  return a.root === b.root && a.quality === b.quality;
}

// --- Neo-Riemannian operations ---

/**
 * P (parallel): across the fifth edge, C <-> Cm.
 * R (relative): across the major-third edge, C <-> Am.
 * L (leading-tone exchange): across the minor-third edge, C <-> Em.
 * Each keeps two common tones and moves the third voice by a semitone (P, L)
 * or a whole tone (R). All three are involutions.
 */
export function applyPLR(t: Triad, op: PLROperation): Triad {
  if (t.quality === 'major') {
    switch (op) {
      case 'P':
        return { root: t.root, quality: 'minor' };
      case 'R':
        return { root: mod12(t.root + 9), quality: 'minor' };
      case 'L':
        return { root: mod12(t.root + 4), quality: 'minor' };
    }
  }
  switch (op) {
    case 'P':
      return { root: t.root, quality: 'major' };
    case 'R':
      return { root: mod12(t.root + 3), quality: 'major' };
    case 'L':
      return { root: mod12(t.root + 8), quality: 'major' };
  }
}

const OPS: readonly PLROperation[] = ['P', 'L', 'R'];

/**
 * Shortest PLR chain from `from` to `to`, by breadth-first search over the
 * 24-triangle dual graph. Ties resolve in a fixed order (P, then L, then R),
 * so the same pair always yields the same chain. [] when they are equal.
 */
export function shortestPLRPath(from: Triad, to: Triad): PLROperation[] {
  const target = triadIndex(to);
  const start = triadIndex(from);
  if (start === target) return [];

  const via: Array<{ prev: number; op: PLROperation } | undefined> = new Array(24).fill(undefined);
  const seen = new Array<boolean>(24).fill(false);
  seen[start] = true;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    for (const op of OPS) {
      const next = triadIndex(applyPLR(triadFromIndex(cur), op));
      if (seen[next]) continue;
      seen[next] = true;
      via[next] = { prev: cur, op };
      if (next === target) {
        const path: PLROperation[] = [];
        for (let at = target; at !== start; ) {
          const step = via[at]!;
          path.push(step.op);
          at = step.prev;
        }
        return path.reverse();
      }
      queue.push(next);
    }
  }
  /* c8 ignore next */
  throw new Error('PLR graph is disconnected'); // unreachable: the 24 triads form one orbit
}

/** Number of PLR flips between two triads. */
export function plrDistance(a: Triad, b: Triad): number {
  return shortestPLRPath(a, b).length;
}

/** The chord reached by walking `path` from `from`; each intermediate chord too. */
export function walkPLR(from: Triad, path: readonly PLROperation[]): Triad[] {
  const chords: Triad[] = [];
  let cur = from;
  for (const op of path) {
    cur = applyPLR(cur, op);
    chords.push(cur);
  }
  return chords;
}

/** Every triad within `maxFlips` PLR flips of `center` (itself included), with its distance. */
export function triadsWithin(
  center: Triad,
  maxFlips: number
): Array<{ triad: Triad; flips: number }> {
  const dist = new Map<number, number>([[triadIndex(center), 0]]);
  let frontier = [center];
  for (let d = 1; d <= maxFlips; d++) {
    const next: Triad[] = [];
    for (const t of frontier) {
      for (const op of OPS) {
        const n = applyPLR(t, op);
        if (!dist.has(triadIndex(n))) {
          dist.set(triadIndex(n), d);
          next.push(n);
        }
      }
    }
    frontier = next;
  }
  return [...dist.entries()]
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .map(([i, flips]) => ({ triad: triadFromIndex(i), flips }));
}

// --- Torus geometry ---

const TWO_PI = 2 * Math.PI;
/** Largest distance (lattice units) from a triangle's centroid to one of its vertices: √5 / 3. */
const MAX_CENTROID_DISTANCE = Math.sqrt(5) / 3;

export interface Snapped {
  triad: Triad;
  /** Distance from the point to its triangle's centroid, 0 (at it) to 1 (at the farthest vertex). */
  quantizationError: number;
}

/**
 * The Tonnetz triangle enclosing the torus point (theta, phi), each in
 * [0, 2π). theta runs along the fifth axis (one turn = four lattice units),
 * phi along the major-third axis (one turn = three), so equal angles cover
 * equal areas and every triangle covers the same share of the torus.
 */
export function snapToTriad(theta: number, phi: number): Snapped {
  const x = (wrap(theta) / TWO_PI) * TORUS_WIDTH;
  const y = (wrap(phi) / TWO_PI) * TORUS_HEIGHT;
  const i = Math.min(TORUS_WIDTH - 1, Math.floor(x));
  const j = Math.min(TORUS_HEIGHT - 1, Math.floor(y));
  const u = x - i;
  const v = y - j;
  const lower = u + v < 1;
  const root = lower ? pitchAt(i, j) : mod12(pitchAt(i, j) + 4);
  const cu = lower ? 1 / 3 : 2 / 3;
  const err = Math.hypot(u - cu, v - cu) / MAX_CENTROID_DISTANCE;
  return {
    triad: { root, quality: lower ? 'major' : 'minor' },
    quantizationError: Math.min(1, err),
  };
}

/**
 * The torus point at the centre of a triad's triangle (the inverse of
 * snapToTriad for the triangle's centroid): where to put a chord that was
 * chosen rather than projected.
 */
export function triadCentroid(t: Triad): [number, number] {
  const offset = t.quality === 'major' ? 0 : 4;
  for (let i = 0; i < TORUS_WIDTH; i++) {
    for (let j = 0; j < TORUS_HEIGHT; j++) {
      if (mod12(pitchAt(i, j) + offset) !== t.root) continue;
      const c = t.quality === 'major' ? 1 / 3 : 2 / 3;
      return [((i + c) / TORUS_WIDTH) * TWO_PI, ((j + c) / TORUS_HEIGHT) * TWO_PI];
    }
  }
  /* c8 ignore next */
  throw new Error('unreachable: every triad has a triangle');
}

function wrap(angle: number): number {
  const w = angle % TWO_PI;
  return w < 0 ? w + TWO_PI : w;
}

// --- Tension: extensions stacked in thirds ---

/**
 * Pitch classes added above a triad as `entropy` rises, each a third above
 * the last (so each is one edge further along the minor- or major-third axis):
 * the 7th (+10, a minor third above the fifth), then the 9th (+2) and the
 * #11 (+6). Below 0.2 the triad is left pure.
 */
export function extensionsFor(t: Triad, entropy: number): number[] {
  const offsets: number[] = [];
  if (entropy >= 0.2) offsets.push(10);
  if (entropy >= 0.5) offsets.push(2);
  if (entropy >= 0.8) offsets.push(6);
  return offsets.map(o => mod12(t.root + o));
}

/** The schema-shaped triad for a snapped point. */
export function toSchemaTriad(
  t: Triad,
  torusCoord: [number, number],
  entropy: number
): TonnetzTriad {
  const extensions = extensionsFor(t, entropy);
  return {
    root: t.root,
    quality: t.quality,
    ...(extensions.length > 0 ? { extensions } : {}),
    torusCoord,
  };
}
