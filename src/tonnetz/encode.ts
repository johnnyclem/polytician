import { createHash } from 'node:crypto';
import { projectToTorus } from './projection.js';
import {
  shortestPLRPath,
  snapToTriad,
  toSchemaTriad,
  triadCentroid,
  type Triad,
} from './theory.js';
import type { TonnetzStep, TonnetzThoughtForm } from './schema.js';

export const DEFAULT_BPM = 90;

/** One concept (or one moment of a reasoning trace) to place on the torus. */
export interface TonnetzInput {
  conceptId: string;
  embedding: ArrayLike<number>;
  /** When the thought happened; default: the step's position in the trajectory at `bpm`. */
  timestampMs?: number;
  /** Default: 1 beat, plus half a beat for each P/L/R flip beyond the first, so a leap has time to be heard. */
  durationBeats?: number;
  /** 0..1. Default: the quantization error, i.e. how far the vector sits from its triad's centre. */
  entropy?: number;
  /** Redacted or retracted: the step is kept (so the path stays connected) but sounds hollow. */
  tombstone?: boolean;
}

export interface EncodeOptions {
  /** See defaultProjectionSeed. */
  seed: string;
  bpm?: number;
  /** Recorded in metadata.source. */
  source?: string;
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** Where a thought sits on the torus: its home triad, its coordinates, and how far from the triad's centre. */
export interface Placement {
  triad: Triad;
  torusCoord: [number, number];
  quantizationError: number;
}

/** A placement plus the per-step fields of a TonnetzInput. */
export type PlacedInput = Omit<TonnetzInput, 'embedding'> & Placement;

/** Project an embedding to the torus and snap it to its enclosing triangle. */
export function placeEmbedding(embedding: ArrayLike<number>, seed: string): Placement {
  const torusCoord = projectToTorus(embedding, seed);
  const snapped = snapToTriad(...torusCoord);
  return { triad: snapped.triad, torusCoord, quantizationError: snapped.quantizationError };
}

/** Put a triad on the torus by hand: at the centre of its triangle, so with no quantization error. */
export function placeTriad(triad: Triad): Placement {
  return { triad: { ...triad }, torusCoord: triadCentroid(triad), quantizationError: 0 };
}

/**
 * Vector -> Tonnetz. Each embedding is projected to the torus and snapped to
 * its enclosing triangle (the home triad); consecutive triads are joined by
 * the shortest PLR chain. Pure and deterministic: the same inputs and seed
 * give the same thoughtform, byte for byte.
 */
export function encodeTonnetz(
  inputs: readonly TonnetzInput[],
  options: EncodeOptions
): TonnetzThoughtForm {
  return assembleTonnetz(
    inputs.map(({ embedding, ...rest }) => ({
      ...rest,
      ...placeEmbedding(embedding, options.seed),
    })),
    options
  );
}

/**
 * Everything after the projection: join placed thoughts by shortest PLR
 * chains, derive tension, durations and timestamps, and seal the form with
 * its content hash. Feeding it the steps of an existing form (with their
 * entropy, duration and timestamp) reproduces that form.
 */
export function assembleTonnetz(
  placed: readonly PlacedInput[],
  options: EncodeOptions
): TonnetzThoughtForm {
  if (placed.length === 0) throw new RangeError('a thoughtform needs at least one step');
  const bpm = options.bpm ?? DEFAULT_BPM;
  if (!(bpm > 0) || !Number.isFinite(bpm)) throw new RangeError('bpm must be a positive number');
  const msPerBeat = 60_000 / bpm;

  const trajectory: TonnetzStep[] = [];
  let beatCursor = 0;
  let prevTriad: Triad | null = null;

  for (const input of placed) {
    const entropy = clamp01(input.entropy ?? input.quantizationError);
    const transition = prevTriad ? shortestPLRPath(prevTriad, input.triad) : undefined;
    const durationBeats =
      input.durationBeats ?? 1 + 0.5 * Math.max(0, (transition?.length ?? 0) - 1);
    if (!(durationBeats > 0) || !Number.isFinite(durationBeats)) {
      throw new RangeError('durationBeats must be a positive number');
    }

    const step: TonnetzStep = {
      timestampMs: input.timestampMs ?? Math.round(beatCursor * msPerBeat),
      conceptId: input.conceptId,
      triad: toSchemaTriad(input.triad, input.torusCoord, entropy),
      ...(transition ? { transitionFromPrev: transition } : {}),
      durationBeats,
      entropy,
      ...(input.tombstone ? { tombstone: true } : {}),
    };
    trajectory.push(step);
    prevTriad = input.triad;
    beatCursor += durationBeats;
  }

  const first = trajectory[0]!;
  const body = {
    format: 'tonnetz/v1' as const,
    conceptId: first.conceptId,
    projectionSeed: options.seed,
    homeTriad: first.triad,
    trajectory,
  };
  const metadata = {
    source: options.source ?? 'polytician',
    bpm,
    ...(trajectory.every(s => s.tombstone) ? { tombstone: true } : {}),
  };
  return {
    ...body,
    metadata: { contentHash: contentHash({ ...body, metadata }), ...metadata },
  };
}

/** The steps of a form as placements, so it can be edited and re-assembled. */
export function placementsOf(form: TonnetzThoughtForm): PlacedInput[] {
  return form.trajectory.map(step => ({
    conceptId: step.conceptId,
    triad: { root: step.triad.root, quality: step.triad.quality as 'major' | 'minor' },
    torusCoord: step.triad.torusCoord,
    quantizationError: 0,
    timestampMs: step.timestampMs,
    durationBeats: step.durationBeats,
    entropy: step.entropy,
    ...(step.tombstone ? { tombstone: true } : {}),
  }));
}

/** SHA-256 (hex) of the form's canonical JSON, with `contentHash` itself left out. */
export function contentHash(
  form: Omit<TonnetzThoughtForm, 'metadata'> & { metadata: object }
): string {
  const { contentHash: _omit, ...metadata } = form.metadata as Record<string, unknown>;
  void _omit;
  return createHash('sha256')
    .update(JSON.stringify({ ...form, metadata }))
    .digest('hex');
}
