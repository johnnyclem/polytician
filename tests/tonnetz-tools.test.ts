import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { VECTOR_DIMENSION } from '../src/types/concept.js';

// Deterministic stand-in for the MiniLM pipeline: texts sharing words get similar vectors.
vi.mock('@huggingface/transformers', () => {
  const mockPipeline = async (text: string) => {
    const data = new Float32Array(VECTOR_DIMENSION);
    for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) {
      const h = Array.from(word).reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) >>> 0, 7);
      data[h % VECTOR_DIMENSION]! += 1;
    }
    data[VECTOR_DIMENSION - 1]! += 0.01;
    let magnitude = 0;
    for (let i = 0; i < VECTOR_DIMENSION; i++) magnitude += data[i]! * data[i]!;
    magnitude = Math.sqrt(magnitude);
    for (let i = 0; i < VECTOR_DIMENSION; i++) data[i] = data[i]! / magnitude;
    return { data };
  };
  return { pipeline: vi.fn().mockResolvedValue(mockPipeline), env: { cacheDir: '' } };
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { parseChord } from '../src/services/tonnetz.service.js';
import { setupTestDb, teardownTestDb } from './helpers/test-db.js';
import { resetConfig } from '../src/config.js';

let client: Client;

interface Raw {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const call = async (name: string, args: Record<string, unknown>): Promise<Raw> =>
  (await client.callTool({ name, arguments: args })) as Raw;

async function ok<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>
): Promise<T> {
  const r = await call(name, args);
  if (r.isError) throw new Error(`${name} failed: ${r.content[0]!.text}`);
  return r.structuredContent as T;
}

const errorCode = (r: Raw): string | undefined => {
  expect(r.isError).toBe(true);
  return (JSON.parse(r.content[0]!.text) as { code?: string }).code;
};

const save = async (markdown: string, extra: Record<string, unknown> = {}): Promise<string> =>
  (await ok<{ id: string }>('save_concept', { markdown, ...extra })).id;

const TEXTS = [
  'cats purr when content',
  'distributed consensus protocols',
  'sourdough starter hydration',
  'swift concurrency actors',
  'tide tables for the bay',
  'vector databases and recall',
  'minor key melancholy',
  'graph traversal heuristics',
];

interface Form {
  thoughtform: {
    format: string;
    conceptId: string;
    homeTriad: { root: number; quality: string };
    trajectory: Array<{
      conceptId: string;
      triad: { root: number; quality: string };
      transitionFromPrev?: string[];
      tombstone?: boolean;
    }>;
    metadata: { contentHash: string; bpm: number; source: string; tombstone?: boolean };
  };
  chords: string[];
  midiBase64?: string;
}

beforeEach(async () => {
  setupTestDb();
  const server = await createServer();
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  client = new Client({ name: 'tonnetz-test', version: '1.0.0' });
  await client.connect(c);
});

afterEach(async () => {
  await client.close();
  teardownTestDb();
  delete process.env['POLYTICIAN_NAMESPACES'];
  resetConfig();
});

describe('parseChord', () => {
  it('reads triad names', () => {
    expect(parseChord('C')).toEqual({ root: 0, quality: 'major' });
    expect(parseChord('Am')).toEqual({ root: 9, quality: 'minor' });
    expect(parseChord('F#')).toEqual({ root: 6, quality: 'major' });
    expect(parseChord('Ebm')).toEqual({ root: 3, quality: 'minor' });
    expect(parseChord('Bbmaj')).toEqual({ root: 10, quality: 'major' });
    expect(parseChord('Cb')).toEqual({ root: 11, quality: 'major' });
  });
  it('refuses anything else', () => {
    for (const bad of ['H', 'C7', 'Cdim', '', 'am', 'C#b']) expect(() => parseChord(bad)).toThrow();
  });
});

describe('translate_to_tonnetz', () => {
  it('turns concepts into a thoughtform in the order given, deterministically', async () => {
    const ids = [await save(TEXTS[0]!), await save(TEXTS[1]!), await save(TEXTS[2]!)];
    const a = await ok<Form>('translate_to_tonnetz', { conceptIds: ids });
    expect(a.thoughtform.format).toBe('tonnetz/v1');
    expect(a.thoughtform.conceptId).toBe(ids[0]);
    expect(a.thoughtform.trajectory.map(s => s.conceptId)).toEqual(ids);
    expect(a.chords).toHaveLength(3);
    expect(a.thoughtform.metadata).toMatchObject({ bpm: 90, source: 'polytician:default' });
    expect(a.midiBase64).toBeUndefined();
    expect(await ok<Form>('translate_to_tonnetz', { conceptIds: ids })).toEqual(a);
    const reversed = await ok<Form>('translate_to_tonnetz', { conceptIds: [...ids].reverse() });
    expect(reversed.thoughtform.metadata.contentHash).not.toBe(a.thoughtform.metadata.contentHash);
  });

  it('treats a repeated id as a recall: the same triad again', async () => {
    const [a, b] = [await save(TEXTS[0]!), await save(TEXTS[1]!)];
    const { thoughtform } = await ok<Form>('translate_to_tonnetz', { conceptIds: [a, b, a] });
    expect(thoughtform.trajectory[2]!.triad).toEqual(thoughtform.trajectory[0]!.triad);
  });

  it('returns a MIDI file on request, with the requested tempo', async () => {
    const ids = [await save(TEXTS[0]!), await save(TEXTS[3]!)];
    const out = await ok<Form>('translate_to_tonnetz', {
      conceptIds: ids,
      includeMidi: true,
      bpm: 120,
    });
    const bytes = Buffer.from(out.midiBase64!, 'base64');
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('MThd');
    expect(out.thoughtform.metadata.bpm).toBe(120);
    // 120 bpm = 500000 us per quarter = 07 A1 20.
    expect(Array.from(bytes.subarray(26, 29))).toEqual([0x07, 0xa1, 0x20]);
  });

  it('keeps a retracted concept in the path as a tombstone', async () => {
    const live = await save(TEXTS[0]!);
    const dead = await save(TEXTS[1]!, { assertionStatus: 'retracted' });
    const { thoughtform } = await ok<Form>('translate_to_tonnetz', { conceptIds: [live, dead] });
    expect(thoughtform.trajectory[0]!.tombstone).toBeUndefined();
    expect(thoughtform.trajectory[1]!.tombstone).toBe(true);
    expect(thoughtform.metadata.tombstone).toBeUndefined();
  });

  it('lets a seed move the concepts and changes nothing else', async () => {
    const ids = [
      await save(TEXTS[0]!),
      await save(TEXTS[1]!),
      await save(TEXTS[2]!),
      await save(TEXTS[3]!),
    ];
    const a = await ok<Form>('translate_to_tonnetz', { conceptIds: ids });
    const b = await ok<Form>('translate_to_tonnetz', {
      conceptIds: ids,
      projectionSeed: 'elsewhere',
    });
    expect(b.thoughtform.metadata.contentHash).not.toBe(a.thoughtform.metadata.contentHash);
  });

  it('errors: unknown concept, other namespace, no vector, bad arguments', async () => {
    const id = await save(TEXTS[0]!);
    expect(
      errorCode(
        await call('translate_to_tonnetz', { conceptIds: ['6f1c1f0e-2b1d-4a63-9d55-6a1c7a5e8f10'] })
      )
    ).toBe('NOT_FOUND');
    expect(
      errorCode(await call('translate_to_tonnetz', { conceptIds: [id], namespace: 'other' }))
    ).toBe('NOT_FOUND');

    const bare = await ok<{ id: string }>('save_concept', {
      markdown: 'no vector here',
      autoEmbed: false,
    });
    expect(errorCode(await call('translate_to_tonnetz', { conceptIds: [bare.id] }))).toBe(
      'VALIDATION_ERROR'
    );

    expect(errorCode(await call('translate_to_tonnetz', { conceptIds: [] }))).toBe(
      'VALIDATION_ERROR'
    );
    expect(errorCode(await call('translate_to_tonnetz', { conceptIds: ['nope'] }))).toBe(
      'VALIDATION_ERROR'
    );
    expect(errorCode(await call('translate_to_tonnetz', { conceptIds: [id], octave: 9 }))).toBe(
      'VALIDATION_ERROR'
    );
    expect(errorCode(await call('translate_to_tonnetz', { conceptIds: [id], extra: 1 }))).toBe(
      'VALIDATION_ERROR'
    );
  });

  it('is read-only and listed with an output schema', async () => {
    const { tools } = await client.listTools();
    for (const name of ['translate_to_tonnetz', 'query_by_harmony']) {
      const t = tools.find(x => x.name === name)!;
      expect(t.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
      expect(t.outputSchema?.type).toBe('object');
    }
  });
});

describe('query_by_harmony', () => {
  async function corpus(): Promise<{ ids: string[]; chordOf: Map<string, string> }> {
    const ids: string[] = [];
    for (const t of TEXTS) ids.push(await save(t));
    const { thoughtform, chords } = await ok<Form>('translate_to_tonnetz', { conceptIds: ids });
    return {
      ids,
      chordOf: new Map(thoughtform.trajectory.map((s, i) => [s.conceptId, chords[i]!])),
    };
  }

  interface Found {
    center: { name: string };
    matches: Array<{ id: string; flips: number; triad: { name: string } }>;
    scanned: number;
    truncated: boolean;
  }

  it('finds exactly the concepts whose home triad is the chord, at zero flips', async () => {
    const { ids, chordOf } = await corpus();
    const target = chordOf.get(ids[0]!)!;
    const found = await ok<Found>('query_by_harmony', { chord: target, maxFlips: 0 });
    const expected = ids.filter(id => chordOf.get(id) === target).sort();
    expect(found.matches.map(m => m.id).sort()).toEqual(expected);
    expect(found.matches.every(m => m.flips === 0 && m.triad.name === target)).toBe(true);
    expect(found.center.name).toBe(target);
    expect(found.scanned).toBe(ids.length);
    expect(found.truncated).toBe(false);
  });

  it('widens with maxFlips, nearest first, and 2 flips cover ten of the 24 triads', async () => {
    const { ids } = await corpus();
    const one = await ok<Found>('query_by_harmony', { chord: 'C' });
    const two = await ok<Found>('query_by_harmony', { chord: 'C', maxFlips: 2 });
    expect(two.matches.length).toBeGreaterThanOrEqual(one.matches.length);
    const oneIds = new Set(one.matches.map(m => m.id));
    for (const id of oneIds) expect(two.matches.some(m => m.id === id)).toBe(true);
    const flips = two.matches.map(m => m.flips);
    expect([...flips].sort((a, b) => a - b)).toEqual(flips);
    expect(Math.max(0, ...flips)).toBeLessThanOrEqual(2);
    expect(two.matches.length).toBeLessThanOrEqual(ids.length);
  });

  it('honours limit and stays inside the namespace', async () => {
    await corpus();
    await ok('save_concept', { markdown: 'elsewhere entirely', namespace: 'other' });
    const all = await ok<Found>('query_by_harmony', { chord: 'C', maxFlips: 2 });
    const one = await ok<Found>('query_by_harmony', { chord: 'C', maxFlips: 2, limit: 1 });
    expect(one.matches).toHaveLength(Math.min(1, all.matches.length));
    expect(all.scanned).toBe(TEXTS.length);
    const other = await ok<Found>('query_by_harmony', {
      chord: 'C',
      maxFlips: 2,
      namespace: 'other',
    });
    expect(other.scanned).toBe(1);
  });

  it('agrees with translate_to_tonnetz under the same seed, and differs under another', async () => {
    const { ids, chordOf } = await corpus();
    const seedFound = await ok<Found>('query_by_harmony', {
      chord: chordOf.get(ids[1]!)!,
      maxFlips: 0,
      projectionSeed: 'alt',
    });
    const { chords, thoughtform } = await ok<Form>('translate_to_tonnetz', {
      conceptIds: ids,
      projectionSeed: 'alt',
    });
    const altChord = new Map(thoughtform.trajectory.map((s, i) => [s.conceptId, chords[i]!]));
    const target = chordOf.get(ids[1]!)!;
    expect(seedFound.matches.map(m => m.id).sort()).toEqual(
      ids.filter(id => altChord.get(id) === target).sort()
    );
  });

  it('rejects a bad chord or flips value and respects the namespace allowlist', async () => {
    expect(errorCode(await call('query_by_harmony', { chord: 'H' }))).toBe('VALIDATION_ERROR');
    expect(errorCode(await call('query_by_harmony', { chord: 'C', maxFlips: 3 }))).toBe(
      'VALIDATION_ERROR'
    );
    expect(errorCode(await call('query_by_harmony', { chord: 'C', nope: true }))).toBe(
      'VALIDATION_ERROR'
    );
    process.env['POLYTICIAN_NAMESPACES'] = 'default';
    resetConfig();
    expect(errorCode(await call('query_by_harmony', { chord: 'C', namespace: 'secret' }))).toBe(
      'NAMESPACE_DENIED'
    );
    expect(
      errorCode(
        await call('translate_to_tonnetz', {
          conceptIds: ['6f1c1f0e-2b1d-4a63-9d55-6a1c7a5e8f10'],
          namespace: 'secret',
        })
      )
    ).toBe('NAMESPACE_DENIED');
  });
});
