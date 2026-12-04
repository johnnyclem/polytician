import { describe, it, expect } from 'vitest';
import {
  allTriads,
  applyPLR,
  defaultProjectionSeed,
  encodeTonnetz,
  encodeOscMessage,
  assembleTonnetz,
  placementsOf,
  placeTriad,
  placeEmbedding,
  triadCentroid,
  osc,
  oscEvents,
  playOsc,
  extensionsFor,
  pitchAt,
  plrDistance,
  projectToTorus,
  renderMidi,
  shortestPLRPath,
  snapToTriad,
  triadIndex,
  triadPitches,
  triadsWithin,
  voiceTrajectory,
  walkPLR,
  TonnetzThoughtFormSchema,
  type PLROperation,
  type Triad,
} from '../src/tonnetz/index.js';

const C: Triad = { root: 0, quality: 'major' };
const Cm: Triad = { root: 0, quality: 'minor' };
const Am: Triad = { root: 9, quality: 'minor' };
const Em: Triad = { root: 4, quality: 'minor' };

/** Deterministic pseudo-random unit-ish vector, independent of the code under test. */
function vec(seed: number, dim = 384): number[] {
  let s = seed >>> 0 || 1;
  return Array.from({ length: dim }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  });
}

describe('Tonnetz theory', () => {
  it('has 24 distinct triads built from the lattice', () => {
    const all = allTriads();
    expect(new Set(all.map(triadIndex)).size).toBe(24);
    // Lattice: 12 vertices, each pitch class once.
    const verts = new Set<number>();
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) verts.add(pitchAt(i, j));
    expect(verts.size).toBe(12);
  });

  it('applies P, R and L as the spec defines them', () => {
    expect(applyPLR(C, 'P')).toEqual(Cm);
    expect(applyPLR(C, 'R')).toEqual(Am);
    expect(applyPLR(C, 'L')).toEqual(Em);
    expect(applyPLR(Am, 'R')).toEqual(C);
    expect(applyPLR(Em, 'L')).toEqual(C);
  });

  it('makes each operation an involution that keeps exactly two common tones', () => {
    for (const t of allTriads()) {
      for (const op of ['P', 'L', 'R'] as const) {
        const n = applyPLR(t, op);
        expect(applyPLR(n, op)).toEqual(t);
        const a = new Set(triadPitches(t));
        const common = triadPitches(n).filter(p => a.has(p));
        expect(common).toHaveLength(2);
        expect(n.quality).not.toBe(t.quality);
      }
    }
  });

  it('finds shortest paths that actually arrive, and are symmetric in length', () => {
    let longest = 0;
    for (const a of allTriads()) {
      for (const b of allTriads()) {
        const path = shortestPLRPath(a, b);
        const end = path.length === 0 ? a : walkPLR(a, path).at(-1)!;
        expect(end).toEqual(b);
        expect(plrDistance(b, a)).toBe(path.length);
        longest = Math.max(longest, path.length);
      }
    }
    // The dual graph is connected; this is its diameter.
    expect(longest).toBeLessThanOrEqual(6);
    expect(shortestPLRPath(C, C)).toEqual([]);
    expect(shortestPLRPath(C, Cm)).toEqual(['P']);
  });

  it('lists triads within n flips, nearest first', () => {
    expect(triadsWithin(C, 0)).toEqual([{ triad: C, flips: 0 }]);
    const one = triadsWithin(C, 1);
    expect(one).toHaveLength(4);
    expect(
      one
        .slice(1)
        .map(x => x.triad)
        .sort((a, b) => triadIndex(a) - triadIndex(b))
    ).toEqual([Cm, Em, Am]);
    expect(triadsWithin(C, 2)).toHaveLength(10);
    expect(triadsWithin(C, 99)).toHaveLength(24);
  });

  it('snaps every torus point to the triangle that contains it, evenly', () => {
    const counts = new Map<number, number>();
    const n = 120;
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const { triad, quantizationError } = snapToTriad(
          ((a + 0.5) / n) * 2 * Math.PI,
          ((b + 0.5) / n) * 2 * Math.PI
        );
        counts.set(triadIndex(triad), (counts.get(triadIndex(triad)) ?? 0) + 1);
        expect(quantizationError).toBeGreaterThanOrEqual(0);
        expect(quantizationError).toBeLessThanOrEqual(1);
      }
    }
    expect(counts.size).toBe(24);
    const expected = (n * n) / 24;
    for (const c of counts.values()) expect(Math.abs(c - expected) / expected).toBeLessThan(0.1);
  });

  it('puts the origin cell in C major and its upper triangle in E minor', () => {
    const turn = 2 * Math.PI;
    // x = 4*theta/2π, y = 3*phi/2π: (0.2, 0.2) is the lower triangle of cell (0, 0).
    expect(snapToTriad((0.2 / 4) * turn, (0.2 / 3) * turn).triad).toEqual(C);
    expect(snapToTriad((0.8 / 4) * turn, (0.8 / 3) * turn).triad).toEqual(Em);
  });

  it('has zero quantization error at a triangle centroid', () => {
    const turn = 2 * Math.PI;
    expect(snapToTriad((1 / 3 / 4) * turn, (1 / 3 / 3) * turn).quantizationError).toBeCloseTo(0, 9);
  });

  it('adds extensions in thirds as entropy rises', () => {
    expect(extensionsFor(C, 0.1)).toEqual([]);
    expect(extensionsFor(C, 0.3)).toEqual([10]); // Bb: C7
    expect(extensionsFor(C, 0.6)).toEqual([10, 2]);
    expect(extensionsFor(C, 0.9)).toEqual([10, 2, 6]);
    expect(extensionsFor(Am, 0.3)).toEqual([7]); // G: Am7
  });
});

describe('projection', () => {
  const seed = defaultProjectionSeed('test-model');

  it('is deterministic and seed-dependent', () => {
    const v = vec(1);
    expect(projectToTorus(v, seed)).toEqual(projectToTorus(v, seed));
    expect(projectToTorus(v, seed)).not.toEqual(projectToTorus(v, 'another-seed'));
  });

  it('is scale-invariant and stays on the torus', () => {
    const v = vec(2);
    const scaled = v.map(x => x * 37);
    const a = projectToTorus(v, seed);
    const b = projectToTorus(scaled, seed);
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(b[1]).toBeCloseTo(a[1], 9);
    for (let s = 1; s < 50; s++) {
      for (const angle of projectToTorus(vec(s), seed)) {
        expect(angle).toBeGreaterThanOrEqual(0);
        expect(angle).toBeLessThan(2 * Math.PI);
      }
    }
  });

  it('is locality-preserving: a small perturbation moves the point a little', () => {
    const v = vec(3);
    const w = v.map((x, i) => x + (i % 7) * 1e-4);
    const [a0, a1] = projectToTorus(v, seed);
    const [b0, b1] = projectToTorus(w, seed);
    expect(Math.abs(a0 - b0)).toBeLessThan(0.01);
    expect(Math.abs(a1 - b1)).toBeLessThan(0.01);
  });

  it('spreads random vectors across all 24 triads', () => {
    const seen = new Set<number>();
    for (let s = 1; s <= 600; s++)
      seen.add(triadIndex(snapToTriad(...projectToTorus(vec(s), seed)).triad));
    expect(seen.size).toBe(24);
  });

  it('rejects empty, zero and non-finite vectors', () => {
    expect(() => projectToTorus([], seed)).toThrow(RangeError);
    expect(() => projectToTorus(new Array(384).fill(0), seed)).toThrow(RangeError);
    expect(() => projectToTorus([1, NaN], seed)).toThrow(RangeError);
  });
});

describe('encodeTonnetz', () => {
  const seed = defaultProjectionSeed('test-model');
  const inputs = [1, 2, 3, 4].map(n => ({ conceptId: `c${n}`, embedding: vec(n) }));

  it('produces a valid, reproducible thoughtform', () => {
    const a = encodeTonnetz(inputs, { seed });
    expect(TonnetzThoughtFormSchema.parse(a)).toEqual(a);
    expect(encodeTonnetz(inputs, { seed })).toEqual(a);
    expect(a.format).toBe('tonnetz/v1');
    expect(a.conceptId).toBe('c1');
    expect(a.homeTriad).toEqual(a.trajectory[0]!.triad);
    expect(a.trajectory[0]!.transitionFromPrev).toBeUndefined();
    expect(a.metadata.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.metadata.bpm).toBe(90);
  });

  it('chains each step to the previous triad by the shortest path', () => {
    const f = encodeTonnetz(inputs, { seed });
    for (let k = 1; k < f.trajectory.length; k++) {
      const { root: pr, quality: pq } = f.trajectory[k - 1]!.triad;
      const { root: cr, quality: cq } = f.trajectory[k]!.triad;
      const prev = { root: pr, quality: pq } as Triad;
      const cur = { root: cr, quality: cq } as Triad;
      const chain = f.trajectory[k]!.transitionFromPrev as PLROperation[];
      expect(chain).toEqual(shortestPLRPath(prev, cur));
      expect(walkPLR(prev, chain).at(-1) ?? prev).toEqual(cur);
    }
  });

  it('changes its hash with the seed, the content or the tempo', () => {
    const base = encodeTonnetz(inputs, { seed }).metadata.contentHash;
    expect(encodeTonnetz(inputs, { seed: 'other' }).metadata.contentHash).not.toBe(base);
    expect(encodeTonnetz(inputs.slice(0, 3), { seed }).metadata.contentHash).not.toBe(base);
    expect(encodeTonnetz(inputs, { seed, bpm: 120 }).metadata.contentHash).not.toBe(base);
  });

  it('lets a caller set entropy, and ties extensions to it', () => {
    const f = encodeTonnetz([{ conceptId: 'x', embedding: vec(9), entropy: 0.9 }], { seed });
    expect(f.trajectory[0]!.entropy).toBe(0.9);
    expect(f.trajectory[0]!.triad.extensions).toHaveLength(3);
    const calm = encodeTonnetz([{ conceptId: 'x', embedding: vec(9), entropy: 0 }], { seed });
    expect(calm.trajectory[0]!.triad.extensions).toBeUndefined();
  });

  it('marks the form tombstoned only when every step is', () => {
    const one = encodeTonnetz(
      [
        { conceptId: 'a', embedding: vec(1), tombstone: true },
        { conceptId: 'b', embedding: vec(2) },
      ],
      { seed }
    );
    expect(one.metadata.tombstone).toBeUndefined();
    const all = encodeTonnetz([{ conceptId: 'a', embedding: vec(1), tombstone: true }], { seed });
    expect(all.metadata.tombstone).toBe(true);
  });

  it('rejects bad input', () => {
    expect(() => encodeTonnetz([], { seed })).toThrow(RangeError);
    expect(() => encodeTonnetz(inputs, { seed, bpm: 0 })).toThrow(RangeError);
    expect(() => encodeTonnetz([{ ...inputs[0]!, durationBeats: -1 }], { seed })).toThrow(
      RangeError
    );
  });
});

describe('voice-leading and MIDI', () => {
  const seed = defaultProjectionSeed('test-model');

  /** A thoughtform over chosen triads, bypassing the projection. */
  function formOf(
    triads: Triad[],
    extra: Partial<Parameters<typeof encodeTonnetz>[0][number]> = {}
  ) {
    const f = encodeTonnetz([{ conceptId: 'seed', embedding: vec(1), ...extra }], { seed });
    f.trajectory = triads.map((t, k) => ({
      ...f.trajectory[0]!,
      conceptId: `t${k}`,
      triad: { root: t.root, quality: t.quality, torusCoord: [0, 0] as [number, number] },
      entropy: 0,
      ...(k > 0
        ? { transitionFromPrev: shortestPLRPath(triads[k - 1]!, t) }
        : { transitionFromPrev: undefined }),
    }));
    return f;
  }

  const midis = (chord: { notes: { pitchClass: number; octave: number }[] }): number[] =>
    chord.notes.map(n => 12 * (n.octave + 1) + n.pitchClass).sort((a, b) => a - b);

  it('voices the first chord in root position at the requested octave', () => {
    const [first] = voiceTrajectory(formOf([C]), { octave: 4 });
    expect(midis(first!)).toEqual([60, 64, 67]);
  });

  it('holds two common tones and moves one voice by a semitone or whole tone per flip', () => {
    for (const start of allTriads()) {
      for (const op of ['P', 'L', 'R'] as const) {
        const [a, b] = voiceTrajectory(formOf([start, applyPLR(start, op)]));
        const x = midis(a!);
        const y = midis(b!);
        const held = y.filter(m => x.includes(m));
        expect(held, `${start.root}${start.quality} ${op}`).toHaveLength(2);
        const moved = y.find(m => !x.includes(m))!;
        const from = x.find(m => !y.includes(m))!;
        expect(Math.abs(moved - from)).toBeLessThanOrEqual(2);
        expect(Math.abs(moved - from)).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('sounds the intermediate chords of a multi-flip transition, within the step duration', () => {
    const far: Triad = { root: 6, quality: 'major' }; // C -> F#: several flips
    const form = formOf([C, far]);
    const chain = form.trajectory[1]!.transitionFromPrev!;
    expect(chain.length).toBeGreaterThan(1);
    const withPassing = voiceTrajectory(form);
    expect(withPassing).toHaveLength(1 + chain.length);
    const last = withPassing.at(-1)!;
    expect(last.startBeat + last.durationBeats).toBeCloseTo(2, 9);
    expect(voiceTrajectory(form, { passingChords: false })).toHaveLength(2);
  });

  it('adds extension tails above the triad and drops the root of a tombstone', () => {
    const f = formOf([C]);
    f.trajectory[0]!.triad.extensions = [10, 2];
    f.trajectory[0]!.entropy = 0.6;
    const [chord] = voiceTrajectory(f);
    expect(chord!.notes.map(n => n.pitchClass).sort((a, b) => a - b)).toEqual([0, 2, 4, 7, 10]);

    const hollow = formOf([C]);
    hollow.trajectory[0]!.tombstone = true;
    const [h] = voiceTrajectory(hollow);
    expect(h!.notes.map(n => n.pitchClass).sort((a, b) => a - b)).toEqual([4, 7]);
  });

  it('keeps every note inside the MIDI range over a long wandering trajectory', () => {
    const triads = Array.from({ length: 200 }, (_, k) => allTriads()[(k * 7) % 24]!);
    for (const chord of voiceTrajectory(formOf(triads))) {
      for (const n of chord.notes) {
        const m = 12 * (n.octave + 1) + n.pitchClass;
        expect(m).toBeGreaterThanOrEqual(24);
        expect(m).toBeLessThanOrEqual(120);
      }
    }
  });

  it('writes a well-formed format-0 Standard MIDI File with balanced notes', () => {
    const bytes = renderMidi(formOf([C, Am, Em]), {});
    expect(Buffer.from(bytes.subarray(0, 4)).toString('latin1')).toBe('MThd');
    expect(Array.from(bytes.subarray(8, 14))).toEqual([0, 0, 0, 1, 0x01, 0xe0]); // format 0, 1 track, 480 tpq
    const trk = 14;
    expect(Buffer.from(bytes.subarray(trk, trk + 4)).toString('latin1')).toBe('MTrk');
    const len = new DataView(bytes.buffer, bytes.byteOffset + trk + 4, 4).getUint32(0);
    expect(bytes.length).toBe(trk + 8 + len);
    expect(Array.from(bytes.subarray(-3))).toEqual([0xff, 0x2f, 0x00]);
    // Tempo: 90 bpm = 666667 us per quarter.
    expect(Array.from(bytes.subarray(trk + 8, trk + 8 + 7))).toEqual([
      0, 0xff, 0x51, 3, 0x0a, 0x2c, 0x2b,
    ]);

    // Walk the events: every note-on is matched by a note-off.
    let p = trk + 8 + 7;
    const open = new Set<number>();
    let ons = 0;
    while (p < bytes.length - 4) {
      while (bytes[p]! & 0x80) p++; // delta VLQ (continuation bytes)
      p++;
      const status = bytes[p++]!;
      const note = bytes[p++]!;
      p++;
      if ((status & 0xf0) === 0x90) {
        expect(open.has(note)).toBe(false);
        open.add(note);
        ons++;
      } else {
        expect(open.delete(note)).toBe(true);
      }
    }
    expect(open.size).toBe(0);
    // C -> Am -> Em shares tones, so far fewer than 3 x 3 strikes.
    expect(ons).toBeLessThan(9);
  });

  it('rejects an octave or channel out of range', () => {
    const f = formOf([C]);
    expect(() => renderMidi(f, { octave: 9 })).toThrow(RangeError);
    expect(() => renderMidi(f, { channel: 16 })).toThrow(RangeError);
  });
});

describe('OSC', () => {
  const seed = defaultProjectionSeed('test-model');

  /** A minimal OSC 1.0 decoder, written separately from the encoder. */
  function decode(packet: Uint8Array): {
    address: string;
    args: Array<number | string>;
    tags: string;
  } {
    const b = Buffer.from(packet);
    let p = 0;
    const str = (): string => {
      const end = b.indexOf(0, p);
      const s = b.toString('utf8', p, end);
      p = (end + 4) & ~3;
      return s;
    };
    const address = str();
    const tags = str();
    expect(tags.startsWith(',')).toBe(true);
    const args = [...tags.slice(1)].map(t => {
      if (t === 's') return str();
      const v = t === 'i' ? b.readInt32BE(p) : b.readFloatBE(p);
      p += 4;
      return v;
    });
    expect(p).toBe(b.length);
    expect(b.length % 4).toBe(0);
    return { address, args, tags };
  }

  it('encodes strings, ints and floats big-endian, padded to four bytes', () => {
    expect(Array.from(encodeOscMessage('/a', [osc.int(1)]))).toEqual([
      0x2f, 0x61, 0, 0, 0x2c, 0x69, 0, 0, 0, 0, 0, 1,
    ]);
    const m = decode(encodeOscMessage('/x/y', [osc.string('hi'), osc.int(-3), osc.float(0.5)]));
    expect(m).toEqual({ address: '/x/y', args: ['hi', -3, 0.5], tags: ',sif' });
    expect(decode(encodeOscMessage('/empty')).tags).toBe(',');
    // A string whose length is a multiple of four still gets a full null word.
    expect(decode(encodeOscMessage('/abc', [osc.string('abcd')])).args).toEqual(['abcd']);
  });

  it('keeps a float a float even when its value is a whole number', () => {
    expect(decode(encodeOscMessage('/e', [osc.float(0)])).tags).toBe(',f');
    expect(decode(encodeOscMessage('/e', [osc.float(1)])).tags).toBe(',f');
  });

  it('rejects bad addresses and out-of-range values', () => {
    expect(() => encodeOscMessage('no-slash')).toThrow(RangeError);
    expect(() => encodeOscMessage('/a b')).toThrow(RangeError);
    expect(() => encodeOscMessage('/a', [osc.int(2 ** 31)])).toThrow(RangeError);
    expect(() => encodeOscMessage('/a', [osc.int(1.5)])).toThrow(RangeError);
    expect(() => encodeOscMessage('/a', [osc.float(NaN)])).toThrow(RangeError);
    expect(() => encodeOscMessage('/a', [osc.string('a\0b')])).toThrow(RangeError);
  });

  const form = encodeTonnetz(
    [1, 2, 3].map(n => ({ conceptId: `c${n}`, embedding: vec(n), entropy: n === 1 ? 0 : 0.4 })),
    { seed, bpm: 120 }
  );

  it('turns a thoughtform into timed chord and note messages', () => {
    const events = oscEvents(form);
    const chords = events.filter(e => decode(e.packet).address === '/polytician/tonnetz/chord');
    const notes = events.filter(e => decode(e.packet).address === '/polytician/tonnetz/note');
    expect(chords.length).toBeGreaterThanOrEqual(3);
    expect(notes.length).toBeGreaterThanOrEqual(chords.length * 2);
    const first = decode(chords[0]!.packet);
    expect(first.tags).toBe(',isiiff'); // entropy 0 stays a float
    expect(first.args[0]).toBe(0);
    expect(chords[0]!.atMs).toBe(0);
    // 120 bpm: a beat is 500 ms, so a one-beat step lasts 500 ms.
    expect(first.args[5]).toBeCloseTo(500 * form.trajectory[0]!.durationBeats, 3);
    const times = events.map(e => e.atMs);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    for (const n of notes) {
      const [midi, vel] = decode(n.packet).args as number[];
      expect(midi).toBeGreaterThanOrEqual(0);
      expect(midi).toBeLessThanOrEqual(127);
      expect(vel).toBeGreaterThanOrEqual(1);
      expect(vel).toBeLessThanOrEqual(127);
    }
  });

  it('delivers the packets over UDP in order, to loopback by default', async () => {
    const { createSocket } = await import('node:dgram');
    const rx = createSocket('udp4');
    const got: Uint8Array[] = [];
    rx.on('message', m => got.push(new Uint8Array(m)));
    await new Promise<void>(r => rx.bind(0, '127.0.0.1', r));
    const port = rx.address().port;
    const fast = oscEvents({ ...form, metadata: { ...form.metadata, bpm: 300 } }).slice(0, 6);
    await playOsc(fast, { port });
    await new Promise(r => setTimeout(r, 50));
    rx.close();
    expect(got.map(g => Buffer.from(g).toString('hex'))).toEqual(
      fast.map(e => Buffer.from(e.packet).toString('hex'))
    );
  });

  it('stops sending when aborted', async () => {
    const ac = new AbortController();
    const events = [
      { atMs: 0, packet: encodeOscMessage('/a') },
      { atMs: 60_000, packet: encodeOscMessage('/b') },
    ];
    setTimeout(() => ac.abort(), 20);
    const t0 = Date.now();
    await playOsc(events, { port: 9, signal: ac.signal });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('step duration', () => {
  const seed = defaultProjectionSeed('test-model');
  it('gives a longer step to a longer leap, unless the caller sets it', () => {
    const f = encodeTonnetz(
      [1, 2, 3, 4, 5, 6].map(n => ({ conceptId: `c${n}`, embedding: vec(n * 7) })),
      { seed }
    );
    expect(f.trajectory[0]!.durationBeats).toBe(1);
    for (const s of f.trajectory.slice(1)) {
      expect(s.durationBeats).toBe(1 + 0.5 * Math.max(0, s.transitionFromPrev!.length - 1));
    }
    expect(f.trajectory.some(s => s.durationBeats > 1)).toBe(true);
    const set = encodeTonnetz(
      [
        { conceptId: 'a', embedding: vec(1) },
        { conceptId: 'b', embedding: vec(2), durationBeats: 4 },
      ],
      { seed }
    );
    expect(set.trajectory[1]!.durationBeats).toBe(4);
  });
});

describe('hand-placed and re-assembled forms', () => {
  const seed = defaultProjectionSeed('test-model');

  it('puts every triad at its triangle centre, which snaps back to it with no error', () => {
    for (const t of allTriads()) {
      const [theta, phi] = triadCentroid(t);
      const snapped = snapToTriad(theta, phi);
      expect(snapped.triad).toEqual(t);
      expect(snapped.quantizationError).toBeCloseTo(0, 9);
    }
  });

  it('reproduces an encoded form, hash included, from its own placements', () => {
    const f = encodeTonnetz(
      [1, 2, 3, 4, 5].map(n => ({ conceptId: `c${n}`, embedding: vec(n), tombstone: n === 3 })),
      { seed, bpm: 110, source: 'x' }
    );
    expect(assembleTonnetz(placementsOf(f), { seed, bpm: 110, source: 'x' })).toEqual(f);
  });

  it('builds a valid form from chosen triads, with the PLR chain between them', () => {
    const f = assembleTonnetz(
      [
        { root: 0, quality: 'major' },
        { root: 9, quality: 'minor' },
        { root: 6, quality: 'major' },
      ].map((t, i) => ({
        conceptId: `hand:${i}`,
        ...placeTriad(t as Triad),
      })),
      { seed }
    );
    expect(TonnetzThoughtFormSchema.parse(f)).toEqual(f);
    expect(f.trajectory[1]!.transitionFromPrev).toEqual(['R']);
    expect(f.trajectory.every(s => s.entropy === 0)).toBe(true);
  });

  it('matches encodeTonnetz when assembled from embedding placements', () => {
    const inputs = [1, 2].map(n => ({ conceptId: `c${n}`, embedding: vec(n) }));
    const placed = inputs.map(i => ({
      conceptId: i.conceptId,
      ...placeEmbedding(i.embedding, seed),
    }));
    expect(assembleTonnetz(placed, { seed })).toEqual(encodeTonnetz(inputs, { seed }));
  });
});

describe('projection precision', () => {
  const seed = defaultProjectionSeed('test-model');
  it('rounds angles to 1e-9, inside [0, 2π), so engines that differ in the last bit agree', () => {
    for (let s = 1; s <= 200; s++) {
      for (const a of projectToTorus(vec(s), seed)) {
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(2 * Math.PI);
        expect(Math.abs(a * 1e9 - Math.round(a * 1e9))).toBeLessThan(1e-4);
      }
    }
  });
});
