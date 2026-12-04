import { z } from 'zod';

/**
 * Shapes of the `tonnetz/v1` harmonic ThoughtForm. Zod schemas are the source
 * of truth; the types are inferred from them so tool output schemas and the
 * encoder cannot drift apart.
 */

export const PLROperationSchema = z.enum(['P', 'L', 'R']);
export type PLROperation = z.infer<typeof PLROperationSchema>;

export const TriadQualitySchema = z.enum(['major', 'minor', 'diminished', 'augmented']);

/** A sounding pitch: 0 = C … 11 = B, with an octave and a 0..1 velocity. */
export const TonnetzNodeSchema = z
  .object({
    pitchClass: z.number().int().min(0).max(11),
    octave: z.number().int(),
    velocity: z.number().min(0).max(1),
  })
  .strict();
export type TonnetzNode = z.infer<typeof TonnetzNodeSchema>;

export const TonnetzTriadSchema = z
  .object({
    root: z.number().int().min(0).max(11),
    quality: TriadQualitySchema,
    /** "Dangling" pitch classes stacked in thirds above the triad (7th, 9th, #11). */
    extensions: z.array(z.number().int().min(0).max(11)).optional(),
    /** (theta, phi), each in [0, 2π): where the concept's vector lands on the torus. */
    torusCoord: z.tuple([z.number(), z.number()]),
  })
  .strict();
export type TonnetzTriad = z.infer<typeof TonnetzTriadSchema>;

export const TonnetzStepSchema = z
  .object({
    timestampMs: z.number(),
    conceptId: z.string(),
    triad: TonnetzTriadSchema,
    /** Shortest Neo-Riemannian chain from the previous step's triad (empty: same triad; absent: first step). */
    transitionFromPrev: z.array(PLROperationSchema).optional(),
    durationBeats: z.number().positive(),
    /** 0 (resolved) to 1 (dissonant / uncertain). */
    entropy: z.number().min(0).max(1),
    /** The concept is redacted or retracted: rendered without its root. */
    tombstone: z.boolean().optional(),
  })
  .strict();
export type TonnetzStep = z.infer<typeof TonnetzStepSchema>;

export const TonnetzThoughtFormSchema = z
  .object({
    format: z.literal('tonnetz/v1'),
    /** The anchor concept: the first step's. */
    conceptId: z.string(),
    /** Locks the 384d -> torus projection so coordinates are reproducible. */
    projectionSeed: z.string(),
    /** The first step's triad. */
    homeTriad: TonnetzTriadSchema,
    trajectory: z.array(TonnetzStepSchema).min(1),
    metadata: z
      .object({
        /** SHA-256 (hex) of the canonical JSON of everything else in this form. */
        contentHash: z.string(),
        /** True when every step is tombstoned. */
        tombstone: z.boolean().optional(),
        source: z.string(),
        bpm: z.number().positive(),
      })
      .strict(),
  })
  .strict();
export type TonnetzThoughtForm = z.infer<typeof TonnetzThoughtFormSchema>;
