import { ValidationError } from '../errors/index.js';
import { conceptService } from './concept.service.js';
import { embeddingService } from './embedding.service.js';
import {
  DEFAULT_BPM,
  defaultProjectionSeed,
  encodeTonnetz,
  projectToTorus,
  renderMidiBase64,
  snapToTriad,
  triadName,
  triadsWithin,
  type RenderOptions,
  type TonnetzInput,
  type TonnetzThoughtForm,
  type Triad,
} from '../tonnetz/index.js';

/** Concepts examined by one query_by_harmony call, unless the caller sets a lower cap. */
export const HARMONY_SCAN_LIMIT = 5000;
const SCAN_PAGE = 200;

export interface TranslateParams {
  conceptIds: string[];
  namespace: string;
  bpm?: number;
  projectionSeed?: string;
  includeMidi?: boolean;
  render?: RenderOptions;
}

export interface TranslateResult {
  thoughtform: TonnetzThoughtForm;
  /** The triad of each step, by name (C, Am, F#m ...), for readers who do not parse the form. */
  chords: string[];
  midiBase64?: string;
}

export interface HarmonyMatch {
  id: string;
  flips: number;
  triad: { root: number; quality: 'major' | 'minor'; name: string };
  tags: string[];
}

export interface HarmonyResult {
  center: { root: number; quality: 'major' | 'minor'; name: string };
  projectionSeed: string;
  maxFlips: number;
  matches: HarmonyMatch[];
  /** Concepts with a vector that were examined. */
  scanned: number;
  /** True when the scan stopped at its cap, so matches may be incomplete. */
  truncated: boolean;
}

/** "C", "Am", "F#", "Ebm", "Bbmaj": a major or minor triad by name. */
export function parseChord(name: string): Triad {
  const m = /^([A-G])([#b]?)(m|min|minor|maj|major)?$/.exec(name.trim());
  if (!m) {
    throw new ValidationError(
      `chord "${name}" is not a major or minor triad name (examples: C, Am, F#, Ebm)`
    );
  }
  const natural = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1] as 'C'];
  const shift = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  const quality = m[3] === 'm' || m[3] === 'min' || m[3] === 'minor' ? 'minor' : 'major';
  return { root: (natural + shift + 12) % 12, quality };
}

export class TonnetzService {
  /** The seed used when a call does not give one: pinned to the configured embedding model. */
  defaultSeed(): string {
    return defaultProjectionSeed(embeddingService.getModel());
  }

  /**
   * Concepts -> a Tonnetz thoughtform, one step per id in the order given
   * (an id may repeat: a recall is a return to that concept's triad). A
   * retracted concept is kept in the path but sounds hollow.
   */
  async translate(params: TranslateParams): Promise<TranslateResult> {
    const inputs: TonnetzInput[] = [];
    for (const id of params.conceptIds) {
      const concept = await conceptService.read(id, ['vector'], { namespace: params.namespace });
      if (!concept.embedding) {
        throw new ValidationError(
          `concept ${id} has no vector; save it with autoEmbed or an embedding first`
        );
      }
      inputs.push({
        conceptId: id,
        embedding: concept.embedding,
        ...(concept.assertionStatus === 'retracted' ? { tombstone: true } : {}),
      });
    }
    const thoughtform = encodeTonnetz(inputs, {
      seed: params.projectionSeed ?? this.defaultSeed(),
      bpm: params.bpm ?? DEFAULT_BPM,
      source: `polytician:${params.namespace}`,
    });
    return {
      thoughtform,
      chords: thoughtform.trajectory.map(s => triadName(s.triad as Triad)),
      ...(params.includeMidi ? { midiBase64: renderMidiBase64(thoughtform, params.render) } : {}),
    };
  }

  /**
   * Concepts whose home triad is within `maxFlips` PLR flips of `center`.
   * The home triad is computed from each stored vector on the fly, so this
   * is a linear scan of the namespace (capped by `scanLimit`), not an index
   * lookup.
   */
  async queryByHarmony(params: {
    center: Triad;
    maxFlips: number;
    namespace: string;
    limit: number;
    scanLimit?: number;
    projectionSeed?: string;
  }): Promise<HarmonyResult> {
    const seed = params.projectionSeed ?? this.defaultSeed();
    const reach = new Map(
      triadsWithin(params.center, params.maxFlips).map(t => [
        `${t.triad.root}${t.triad.quality}`,
        t.flips,
      ])
    );
    const cap = Math.min(params.scanLimit ?? HARMONY_SCAN_LIMIT, HARMONY_SCAN_LIMIT);

    const matches: HarmonyMatch[] = [];
    let scanned = 0;
    let truncated = false;
    for (let offset = 0; !truncated; offset += SCAN_PAGE) {
      const page = await conceptService.list({
        namespace: params.namespace,
        limit: SCAN_PAGE,
        offset,
      });
      for (const row of page.concepts) {
        if (!row.representations.vector) continue;
        if (scanned >= cap) {
          truncated = true;
          break;
        }
        scanned++;
        const concept = await conceptService.read(row.id, ['vector'], {
          namespace: params.namespace,
        });
        if (!concept.embedding) continue;
        const { triad } = snapToTriad(...projectToTorus(concept.embedding, seed));
        const flips = reach.get(`${triad.root}${triad.quality}`);
        if (flips === undefined) continue;
        matches.push({
          id: row.id,
          flips,
          triad: { ...triad, name: triadName(triad) },
          tags: row.tags,
        });
      }
      if (offset + SCAN_PAGE >= page.total) break;
    }
    matches.sort((a, b) => a.flips - b.flips || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
      center: { ...params.center, name: triadName(params.center) },
      projectionSeed: seed,
      maxFlips: params.maxFlips,
      matches: matches.slice(0, params.limit),
      scanned,
      truncated,
    };
  }
}

export const tonnetzService = new TonnetzService();
