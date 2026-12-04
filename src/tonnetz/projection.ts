import { createHash } from 'node:crypto';

/**
 * Seeded projection of an embedding onto the Tonnetz torus.
 *
 * Four orthonormal directions (Gram-Schmidt over seeded Gaussian vectors)
 * form two planes. The angle of the vector within each plane, atan2 of its
 * two components, is one torus coordinate. atan2 ignores scale, so no
 * normalisation constant or squashing function is involved, and a vector's
 * length never matters. The Gaussian vectors come from SHA-256 of the seed in
 * counter mode, so the planes are the same on every machine and every run.
 * The seed is stored with each thoughtform; change it (say, with the
 * embedding model) and coordinates change with it.
 *
 * Two angles keep very little of a 384-dimensional vector. Treat the result
 * as a coarse locality-sensitive hash into 24 buckets: nearby vectors tend to
 * share a triangle, and distinct concepts often will too.
 */

/** 53 uniform random bits in (0, 1), from SHA-256 in counter mode. */
function* uniformStream(seed: string): Generator<number, never, void> {
  for (let counter = 0; ; counter++) {
    const digest = createHash('sha256').update(`${seed}\u0000${counter}`).digest();
    // Four 53-bit draws would need 27 bytes; use 8 bytes per draw, 4 draws per digest.
    for (let k = 0; k < 4; k++) {
      const hi = digest.readUInt32BE(k * 8) >>> 5; // 27 bits
      const lo = digest.readUInt32BE(k * 8 + 4) >>> 6; // 26 bits
      yield (hi * 67108864 + lo + 0.5) / 9007199254740992;
    }
  }
}

/** `n` standard-normal samples (Box-Muller) from the seed. */
function gaussians(seed: string, n: number): Float64Array {
  const u = uniformStream(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 2) {
    const r = Math.sqrt(-2 * Math.log(u.next().value));
    const a = 2 * Math.PI * u.next().value;
    out[i] = r * Math.cos(a);
    if (i + 1 < n) out[i + 1] = r * Math.sin(a);
  }
  return out;
}

const bases = new Map<string, Float64Array[]>();

/** Four orthonormal vectors of length `dimension`, fixed by the seed. */
function basisFor(seed: string, dimension: number): Float64Array[] {
  if (dimension < 4) throw new RangeError('embedding needs at least 4 dimensions');
  const key = `${dimension}:${seed}`;
  let basis = bases.get(key);
  if (!basis) {
    const noise = gaussians(seed, dimension * 4);
    basis = [];
    for (let k = 0; k < 4; k++) {
      const v = noise.slice(k * dimension, (k + 1) * dimension);
      for (const prev of basis) {
        let proj = 0;
        for (let i = 0; i < dimension; i++) proj += v[i]! * prev[i]!;
        for (let i = 0; i < dimension; i++) v[i] = v[i]! - proj * prev[i]!;
      }
      let norm = 0;
      for (let i = 0; i < dimension; i++) norm += v[i]! * v[i]!;
      norm = Math.sqrt(norm);
      for (let i = 0; i < dimension; i++) v[i] = v[i]! / norm;
      basis.push(v);
    }
    bases.set(key, basis);
  }
  return basis;
}

const TURN = 2 * Math.PI;
const ANGLE_STEPS = 1e9;

/** (theta, phi) in [0, 2π) for `embedding`: its angle in each of the two seeded planes. */
export function projectToTorus(embedding: ArrayLike<number>, seed: string): [number, number] {
  const n = embedding.length;
  if (n === 0) throw new RangeError('embedding is empty');
  let norm = 0;
  for (let i = 0; i < n; i++) {
    const x = embedding[i]!;
    if (!Number.isFinite(x)) throw new RangeError('embedding has a non-finite component');
    norm += x * x;
  }
  if (norm === 0) throw new RangeError('embedding is all zero');

  const [u1, u2, w1, w2] = basisFor(seed, n) as [
    Float64Array,
    Float64Array,
    Float64Array,
    Float64Array,
  ];
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (let i = 0; i < n; i++) {
    const x = embedding[i]!;
    a += x * u1[i]!;
    b += x * u2[i]!;
    c += x * w1[i]!;
    d += x * w2[i]!;
  }
  // JS engines may differ in the last bit of Math.sin/cos/log, which would give two machines
  // different coordinates (and so a different content hash) for the same vector. Rounding to
  // 1e-9 rad, far above that noise and far below anything audible, makes them agree.
  const angle = (y: number, x: number): number => {
    const t = Math.atan2(y, x);
    return Math.round((t < 0 ? t + TURN : t) * ANGLE_STEPS) / ANGLE_STEPS;
  };
  return [angle(b, a), angle(d, c)];
}

/** The default seed: pinned to the embedding model, since vectors from another model mean something else. */
export function defaultProjectionSeed(embeddingModel: string): string {
  return `polytician/tonnetz/v1:${embeddingModel}`;
}
