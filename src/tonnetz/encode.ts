import { createHash } from 'node:crypto';
import { projectToTorus } from './projection.js';
import { shortestPLRPath, snapToTriad, toSchemaTriad } from './theory.js';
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
  if (inputs.length === 0) throw new RangeError('encodeTonnetz needs at least one input');
  const bpm = options.bpm ?? DEFAULT_BPM;
  if (!(bpm > 0) || !Number.isFinite(bpm)) throw new RangeError('bpm must be a positive number');
  const msPerBeat = 60_000 / bpm;

  const trajectory: TonnetzStep[] = [];
  let beatCursor = 0;
  let prevTriad: { root: number; quality: 'major' | 'minor' } | null = null;

  for (const input of inputs) {
    const [theta, phi] = projectToTorus(input.embedding, options.seed);
    const snapped = snapToTriad(theta, phi);
    const entropy = clamp01(input.entropy ?? snapped.quantizationError);
    const transition = prevTriad ? shortestPLRPath(prevTriad, snapped.triad) : undefined;
    const durationBeats =
      input.durationBeats ?? 1 + 0.5 * Math.max(0, (transition?.length ?? 0) - 1);
    if (!(durationBeats > 0) || !Number.isFinite(durationBeats)) {
      throw new RangeError('durationBeats must be a positive number');
    }

    const step: TonnetzStep = {
      timestampMs: input.timestampMs ?? Math.round(beatCursor * msPerBeat),
      conceptId: input.conceptId,
      triad: toSchemaTriad(snapped.triad, [theta, phi], entropy),
      ...(transition ? { transitionFromPrev: transition } : {}),
      durationBeats,
      entropy,
      ...(input.tombstone ? { tombstone: true } : {}),
    };
    trajectory.push(step);
    prevTriad = snapped.triad;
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
