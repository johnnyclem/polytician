import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { resolveNamespace } from '../../services/namespace-policy.js';
import { HARMONY_SCAN_LIMIT, parseChord, tonnetzService } from '../../services/tonnetz.service.js';
import { NamespaceSchema } from '../../types/concept.js';
import { LIMITS } from '../../types/limits.js';
import { jsonResult, runTool } from '../tool-result.js';
import { QueryByHarmonyOut, TranslateToTonnetzOut } from '../output-schemas.js';

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const namespaceArg = NamespaceSchema.optional().describe(
  'Namespace (default: "default"). Must be in POLYTICIAN_NAMESPACES when the operator set one.'
);

const seedArg = z
  .string()
  .min(1)
  .max(LIMITS.provenanceChars)
  .optional()
  .describe(
    'Projection seed. Default: one pinned to the configured embedding model, so coordinates stay stable until the model changes. Use the same seed for both tools to compare their results.'
  );

/** Registers translate_to_tonnetz and query_by_harmony (both read-only). */
export function registerTonnetzTools(server: McpServer): void {
  server.registerTool(
    'translate_to_tonnetz',
    {
      description:
        "Project concepts onto a Tonnetz (the harmonic torus of major and minor triads) and return a `tonnetz/v1` harmonic ThoughtForm: each concept's vector lands on a home triad, and consecutive concepts are joined by the shortest chain of Neo-Riemannian P/L/R moves (P: flip major/minor on the same root, R: relative, L: leading-tone). Entropy (how far the vector sits from its triad's centre) adds 7th/9th/#11 tension notes; a retracted concept sounds hollow (no root). The ids are read in order and may repeat. A lossy, deterministic projection for listening and diffing, not a semantic encoding: it cannot be turned back into the concept. Optionally returns a base64 Standard MIDI File with parsimonious voice-leading.",
      inputSchema: z
        .object({
          conceptIds: z
            .array(z.string().uuid())
            .min(1)
            .max(LIMITS.batchEntries)
            .describe('Concept UUIDs, in the order the trajectory should visit them'),
          namespace: namespaceArg,
          bpm: z
            .number()
            .min(20)
            .max(300)
            .optional()
            .describe('Tempo recorded in the form and the MIDI file (default 90)'),
          projectionSeed: seedArg,
          includeMidi: z
            .boolean()
            .optional()
            .describe('Also return `midiBase64`, a format-0 Standard MIDI File (default false)'),
          octave: z
            .number()
            .int()
            .min(0)
            .max(6)
            .optional()
            .describe('Octave of the first chord root in the MIDI file (default 4; C4 = MIDI 60)'),
          passingChords: z
            .boolean()
            .optional()
            .describe(
              'Sound the chords between the ends of a multi-flip transition, squeezed into its step (default true)'
            ),
        })
        .strict(),
      outputSchema: TranslateToTonnetzOut,
      annotations: READ_ONLY,
    },
    async ({ conceptIds, namespace, bpm, projectionSeed, includeMidi, octave, passingChords }) =>
      runTool('translate_to_tonnetz', async () => {
        const result = await tonnetzService.translate({
          conceptIds,
          namespace: resolveNamespace(namespace),
          bpm,
          projectionSeed,
          includeMidi,
          render: { octave, passingChords },
        });
        return jsonResult(result);
      })
  );

  server.registerTool(
    'query_by_harmony',
    {
      description: `Find concepts by harmonic region: those whose home triad on the Tonnetz is within \`maxFlips\` Neo-Riemannian (P/L/R) moves of a chord. Nearby triads are a coarse, locality-sensitive grouping of the vectors (24 regions), so treat matches as candidates, not as nearest neighbours; use search_concepts for similarity. Each call reads the vectors of up to ${HARMONY_SCAN_LIMIT} concepts in the namespace and reports whether it stopped early.`,
      inputSchema: z
        .object({
          chord: z
            .string()
            .min(1)
            .max(8)
            .describe('A major or minor triad by name: C, Am, F#, Ebm, Bbmaj'),
          maxFlips: z
            .number()
            .int()
            .min(0)
            .max(2)
            .optional()
            .describe('How many P/L/R moves away still count (0 to 2, default 1)'),
          namespace: namespaceArg,
          limit: z
            .number()
            .int()
            .positive()
            .max(200)
            .optional()
            .describe('Most matches to return, nearest triads first (default 50)'),
          projectionSeed: seedArg,
        })
        .strict(),
      outputSchema: QueryByHarmonyOut,
      annotations: READ_ONLY,
    },
    async ({ chord, maxFlips, namespace, limit, projectionSeed }) =>
      runTool('query_by_harmony', async () => {
        const result = await tonnetzService.queryByHarmony({
          center: parseChord(chord),
          maxFlips: maxFlips ?? 1,
          namespace: resolveNamespace(namespace),
          limit: limit ?? 50,
          projectionSeed,
        });
        return jsonResult(result);
      })
  );
}
