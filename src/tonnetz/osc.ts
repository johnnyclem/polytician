import { createSocket } from 'node:dgram';
import { triadName } from './theory.js';
import { voiceTrajectory, type RenderOptions } from './midi.js';
import type { TonnetzThoughtForm } from './schema.js';

/**
 * Tonnetz -> OSC 1.0 packets, for hardware synths, Eurorack interfaces and
 * DAWs. Encoding is pure; `playOsc` is the only part that touches the network.
 */

/** An OSC argument with its type spelled out: the encoder never guesses int vs float from a value. */
export type OscArg =
  | { type: 'i'; value: number }
  | { type: 'f'; value: number }
  | { type: 's'; value: string };

export const osc = {
  int: (value: number): OscArg => ({ type: 'i', value }),
  float: (value: number): OscArg => ({ type: 'f', value }),
  string: (value: string): OscArg => ({ type: 's', value }),
};

/** A null-terminated string padded with nulls to a multiple of four bytes. */
function oscString(text: string): Buffer {
  if (text.includes('\0')) throw new RangeError('OSC strings cannot contain NUL');
  const raw = Buffer.from(text, 'utf8');
  return Buffer.concat([raw, Buffer.alloc(4 - (raw.length % 4))]);
}

/** One OSC message: address pattern, type-tag string, then the arguments, big-endian. */
export function encodeOscMessage(address: string, args: readonly OscArg[] = []): Uint8Array {
  if (!address.startsWith('/') || /[\s\0]/.test(address)) {
    throw new RangeError('OSC address must start with "/" and contain no whitespace');
  }
  const parts: Buffer[] = [oscString(address), oscString(`,${args.map(a => a.type).join('')}`)];
  for (const arg of args) {
    if (arg.type === 's') {
      parts.push(oscString(arg.value));
      continue;
    }
    const b = Buffer.alloc(4);
    if (arg.type === 'i') {
      if (!Number.isInteger(arg.value) || arg.value < -(2 ** 31) || arg.value >= 2 ** 31) {
        throw new RangeError(`OSC int out of range: ${arg.value}`);
      }
      b.writeInt32BE(arg.value);
    } else {
      if (!Number.isFinite(arg.value)) throw new RangeError('OSC float must be finite');
      b.writeFloatBE(arg.value);
    }
    parts.push(b);
  }
  return Uint8Array.from(Buffer.concat(parts));
}

export interface OscEvent {
  /** Milliseconds from the start of playback. */
  atMs: number;
  packet: Uint8Array;
}

export const OSC_CHORD = '/polytician/tonnetz/chord';
export const OSC_NOTE = '/polytician/tonnetz/note';

/**
 * The thoughtform as a timed list of packets. Each sounded chord sends
 *   /polytician/tonnetz/chord  i step, s name, i root, i isMajor, f entropy, f durationMs
 * followed, at the same instant, by one
 *   /polytician/tonnetz/note   i midiNote, i velocity (1-127), f durationMs
 * per note. Every note is sent afresh with each chord (a receiver that wants
 * held common tones tied should compare consecutive chords, or use the MIDI file).
 */
export function oscEvents(form: TonnetzThoughtForm, options: RenderOptions = {}): OscEvent[] {
  const msPerBeat = 60_000 / form.metadata.bpm;
  const events: OscEvent[] = [];
  for (const chord of voiceTrajectory(form, options)) {
    const atMs = chord.startBeat * msPerBeat;
    const durationMs = chord.durationBeats * msPerBeat;
    events.push({
      atMs,
      packet: encodeOscMessage(OSC_CHORD, [
        osc.int(chord.stepIndex),
        osc.string(triadName(chord.triad)),
        osc.int(chord.triad.root),
        osc.int(chord.triad.quality === 'major' ? 1 : 0),
        osc.float(chord.entropy),
        osc.float(durationMs),
      ]),
    });
    for (const n of chord.notes) {
      events.push({
        atMs,
        packet: encodeOscMessage(OSC_NOTE, [
          osc.int(12 * (n.octave + 1) + n.pitchClass),
          osc.int(Math.max(1, Math.min(127, Math.round(n.velocity * 127)))),
          osc.float(durationMs),
        ]),
      });
    }
  }
  return events;
}

export interface PlayOptions {
  /** Default 127.0.0.1: nothing leaves the machine unless you say so. */
  host?: string;
  /** Default 9000. */
  port?: number;
  signal?: AbortSignal;
}

/**
 * Send the events over UDP at their scheduled times and resolve after the
 * last one. Aborting stops further sends. Not wired into any tool or write
 * path: a caller opts in by calling it.
 */
export async function playOsc(
  events: readonly OscEvent[],
  options: PlayOptions = {}
): Promise<void> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 9000;
  const socket = createSocket('udp4');
  const start = Date.now();
  try {
    for (const event of [...events].sort((a, b) => a.atMs - b.atMs)) {
      const wait = start + event.atMs - Date.now();
      if (wait > 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, wait);
          options.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }
      if (options.signal?.aborted) return;
      await new Promise<void>((resolve, reject) => {
        socket.send(event.packet, port, host, err => (err ? reject(err) : resolve()));
      });
    }
  } finally {
    socket.close();
  }
}
