import { createHash } from 'node:crypto';

/**
 * Seeded projection of an embedding onto the Tonnetz torus.
 *
 * The 384 x 2 matrix is Gaussian (a Johnson-Lindenstrauss random projection)
 * and is generated from SHA-256 of the seed, so it is the same on every
 * machine and every run. The seed is stored with each thoughtform; change it
 * (say, with the embedding model) and coordinates change with it.
 *
 * Two dimensions keep very little of a 384-dimensional vector. Treat the
 * result as a coarse locality-sensitive hash into 24 buckets: nearby vectors
 * tend to share a triangle, and distinct concepts often will too.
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

const matrices = new Map<string, Float64Array>();

function matrixFor(seed: string, dimension: number): Float64Array {
  const key = `${dimension}:${seed}`;
  let m = matrices.get(key);
  if (!m) {
    m = gaussians(seed, dimension * 2);
    matrices.set(key, m);
  }
  return m;
}

/** Standard normal CDF (Abramowitz & Stegun 26.2.17-style erf, error < 1.5e-7). */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly =
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.exp((-z * z) / 2) * 0.3989422804014327 * poly;
  return z >= 0 ? 1 - tail : tail;
}

/**
 * (theta, phi) in [0, 2π) for `embedding`. The vector is normalised, projected
 * to two Gaussian coordinates, and each is pushed through the normal CDF, so
 * the points are spread evenly over the torus and a small change in the
 * vector moves the point a small distance (no angle wrap-around).
 */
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
  const scale = 1 / Math.sqrt(norm);

  const m = matrixFor(seed, n);
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    const x = embedding[i]! * scale;
    a += x * m[2 * i]!;
    b += x * m[2 * i + 1]!;
  }
  // For a unit vector each of a, b is N(0, 1); the CDF makes it uniform on (0, 1).
  const turn = 2 * Math.PI;
  return [
    Math.min(normalCdf(a), 1 - Number.EPSILON) * turn,
    Math.min(normalCdf(b), 1 - Number.EPSILON) * turn,
  ];
}

/** The default seed: pinned to the embedding model, since vectors from another model mean something else. */
export function defaultProjectionSeed(embeddingModel: string): string {
  return `polytician/tonnetz/v1:${embeddingModel}`;
}
