import { triadPitches, walkPLR, type Triad } from './theory.js';
import type { TonnetzNode, TonnetzStep, TonnetzThoughtForm } from './schema.js';

/**
 * Tonnetz -> Standard MIDI File, with no audio dependencies.
 *
 * Voice-leading is parsimonious: each chord keeps the common tones of the one
 * before and moves the remaining voice(s) by the smallest interval. A PLR
 * step therefore holds two notes and moves the third by a semitone or a whole
 * tone. A multi-flip transition sounds its intermediate chords (squeezed into
 * the step's duration) so the leap is heard as a smooth path.
 */

export interface RenderOptions {
  /** Octave of the first chord's root, 0..6 (default 4: middle C is C4 = MIDI 60). */
  octave?: number;
  /** Sound the chords between a multi-flip transition's endpoints (default true). */
  passingChords?: boolean;
  /** MIDI channel 0..15 (default 0). */
  channel?: number;
}

/** A chord as sounded: voices in ascending order of the notes the lead produced. */
export interface VoicedChord {
  /** Index into the trajectory of the step this chord belongs to. */
  stepIndex: number;
  /** The triad sounded (a passing chord's own, not the step's). */
  triad: Triad;
  entropy: number;
  startBeat: number;
  durationBeats: number;
  notes: TonnetzNode[];
}

const TICKS_PER_BEAT = 480;

const midiOf = (n: TonnetzNode): number => 12 * (n.octave + 1) + n.pitchClass;
const node = (midi: number, velocity: number): TonnetzNode => ({
  pitchClass: midi % 12,
  octave: Math.floor(midi / 12) - 1,
  velocity,
});
const mod12 = (n: number): number => ((n % 12) + 12) % 12;

const PERMUTATIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

/** Signed semitone move from midi `from` to the nearest note of pitch class `pc`, in [-6, 5]. */
const nearestDelta = (from: number, pc: number): number => mod12(pc - from + 6) - 6;

/** Root position, root at `octave`: root, third, fifth ascending. */
function firstVoices(t: Triad, octave: number): [number, number, number] {
  const [r, th, fi] = triadPitches(t);
  const root = 12 * (octave + 1) + r;
  const third = root + mod12(th - r);
  const fifth = third + mod12(fi - th);
  return [root, third, fifth];
}

/** The next voicing: the assignment of the chord's three pitches to the three voices with the least total motion. */
function leadVoices(prev: readonly number[], t: Triad): [number, number, number] {
  const pcs = triadPitches(t);
  let best: [number, number, number] | null = null;
  let bestCost = Infinity;
  for (const perm of PERMUTATIONS) {
    const moved = prev.map((p, v) => p + nearestDelta(p, pcs[perm[v]!]!)) as [
      number,
      number,
      number,
    ];
    const cost = moved.reduce((sum, m, v) => sum + Math.abs(m - prev[v]!), 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = moved;
    }
  }
  return best!;
}

/** Keep the register from drifting away over a long trajectory: octave shifts are inaudible as pitch-class motion. */
function recentre(voices: [number, number, number], octave: number): [number, number, number] {
  const centre = 12 * (octave + 1) + 6;
  const mean = (voices[0] + voices[1] + voices[2]) / 3;
  const shift = mean > centre + 12 ? -12 : mean < centre - 12 ? 12 : 0;
  return shift === 0 ? voices : (voices.map(v => v + shift) as [number, number, number]);
}

/** Pitch classes stacked above the top voice, each the next higher note of its class. */
function stackAbove(top: number, pitchClasses: readonly number[]): number[] {
  const out: number[] = [];
  let at = top;
  for (const pc of pitchClasses) {
    at += mod12(pc - at) || 12;
    out.push(at);
  }
  return out;
}

/** Louder when resolved, softer as entropy rises; extension tails sound at half that level. */
const coreVelocity = (entropy: number): number => 0.8 - 0.3 * entropy;

/** The chords of a thoughtform with their voicing, in time order. */
export function voiceTrajectory(
  form: TonnetzThoughtForm,
  options: RenderOptions = {}
): VoicedChord[] {
  const octave = options.octave ?? 4;
  if (!Number.isInteger(octave) || octave < 0 || octave > 6) {
    throw new RangeError('octave must be an integer from 0 to 6');
  }
  const passing = options.passingChords ?? true;

  const chords: VoicedChord[] = [];
  let voices: [number, number, number] | null = null;
  let beat = 0;

  const sound = (
    triad: Triad,
    step: TonnetzStep,
    extensions: readonly number[],
    stepIndex: number,
    startBeat: number,
    durationBeats: number,
    final: boolean
  ): void => {
    const next = voices ? recentre(leadVoices(voices, triad), octave) : firstVoices(triad, octave);
    voices = next;
    const velocity = coreVelocity(step.entropy);
    const hollow = final && step.tombstone === true;
    const rootVoice = next.findIndex(m => mod12(m) === triad.root);
    const core = hollow ? next.filter((_, v) => v !== rootVoice) : next;
    const tails = final && !hollow ? stackAbove(Math.max(...next), extensions) : [];
    chords.push({
      stepIndex,
      triad,
      entropy: step.entropy,
      startBeat,
      durationBeats,
      notes: [...core.map(m => node(m, velocity)), ...tails.map(m => node(m, velocity / 2))],
    });
  };

  for (const [index, step] of form.trajectory.entries()) {
    const triad: Triad = {
      root: step.triad.root,
      quality: step.triad.quality as 'major' | 'minor',
    };
    const chain = step.transitionFromPrev ?? [];
    if (passing && chain.length > 1) {
      // Rebuild the path from the destination so the intermediate chords are the ones the chain visits.
      const prev = chordBefore(triad, chain);
      const stops = walkPLR(prev, chain);
      const each = step.durationBeats / stops.length;
      stops.forEach((stop, k) => {
        sound(
          stop,
          step,
          step.triad.extensions ?? [],
          index,
          beat + k * each,
          each,
          k === stops.length - 1
        );
      });
    } else {
      sound(triad, step, step.triad.extensions ?? [], index, beat, step.durationBeats, true);
    }
    beat += step.durationBeats;
  }
  return chords;
}

/** The chord a chain starts from, given where it ends: every PLR operation is its own inverse. */
function chordBefore(end: Triad, chain: readonly ('P' | 'L' | 'R')[]): Triad {
  const back = walkPLR(end, [...chain].reverse());
  return back[back.length - 1]!;
}

// --- Standard MIDI File ---

function vlq(value: number): number[] {
  const bytes = [value & 0x7f];
  for (let v = value >>> 7; v > 0; v >>>= 7) bytes.unshift((v & 0x7f) | 0x80);
  return bytes;
}

const u32 = (n: number): number[] => [
  (n >>> 24) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
];

/** A format-0 Standard MIDI File of the thoughtform: one track, 480 ticks per beat, tempo from metadata.bpm. */
export function renderMidi(form: TonnetzThoughtForm, options: RenderOptions = {}): Uint8Array {
  const channel = options.channel ?? 0;
  if (!Number.isInteger(channel) || channel < 0 || channel > 15) {
    throw new RangeError('channel must be an integer from 0 to 15');
  }
  const chords = voiceTrajectory(form, options);

  // A note shared by consecutive chords is held, not re-struck.
  interface Ev {
    tick: number;
    on: boolean;
    note: number;
    velocity: number;
  }
  const events: Ev[] = [];
  const active = new Map<number, number>();
  const tick = (beats: number): number => Math.round(beats * TICKS_PER_BEAT);
  const end =
    chords.length > 0
      ? chords[chords.length - 1]!.startBeat + chords[chords.length - 1]!.durationBeats
      : 0;

  const boundaries = [...chords.map(c => c.startBeat), end];
  chords.forEach((chord, k) => {
    const at = tick(boundaries[k]!);
    const wanted = new Map(chord.notes.map(n => [midiOf(n), n.velocity]));
    for (const m of [...active.keys()]) {
      if (!wanted.has(m)) {
        events.push({ tick: at, on: false, note: m, velocity: 0 });
        active.delete(m);
      }
    }
    for (const [m, vel] of wanted) {
      if (!active.has(m)) {
        events.push({
          tick: at,
          on: true,
          note: m,
          velocity: Math.max(1, Math.min(127, Math.round(vel * 127))),
        });
        active.set(m, vel);
      }
    }
  });
  for (const m of active.keys()) events.push({ tick: tick(end), on: false, note: m, velocity: 0 });

  // Note-offs sort before note-ons at the same tick; the sort is stable.
  events.sort((a, b) => a.tick - b.tick || Number(a.on) - Number(b.on));

  const body: number[] = [];
  const tempo = Math.round(60_000_000 / form.metadata.bpm);
  body.push(0x00, 0xff, 0x51, 0x03, (tempo >>> 16) & 0xff, (tempo >>> 8) & 0xff, tempo & 0xff);
  let last = 0;
  for (const e of events) {
    body.push(...vlq(e.tick - last), (e.on ? 0x90 : 0x80) | channel, e.note, e.velocity);
    last = e.tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);

  return Uint8Array.from([
    0x4d,
    0x54,
    0x68,
    0x64,
    ...u32(6),
    0x00,
    0x00,
    0x00,
    0x01,
    (TICKS_PER_BEAT >> 8) & 0xff,
    TICKS_PER_BEAT & 0xff,
    0x4d,
    0x54,
    0x72,
    0x6b,
    ...u32(body.length),
    ...body,
  ]);
}

export function renderMidiBase64(form: TonnetzThoughtForm, options: RenderOptions = {}): string {
  return Buffer.from(renderMidi(form, options)).toString('base64');
}
