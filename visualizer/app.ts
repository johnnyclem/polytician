import {
  assembleTonnetz,
  placeEmbedding,
  placementsOf,
  placeTriad,
  type PlacedInput,
} from '../src/tonnetz/encode.js';
import { renderMidi, voiceTrajectory, type VoicedChord } from '../src/tonnetz/midi.js';
import { defaultProjectionSeed } from '../src/tonnetz/projection.js';
import { TonnetzThoughtFormSchema, type TonnetzThoughtForm } from '../src/tonnetz/schema.js';
import { applyPLR, pitchAt, triadName, type Triad } from '../src/tonnetz/theory.js';

// ---------------------------------------------------------------- state ----

const MAX_STEPS = 128;
const DEFAULT_SEED = defaultProjectionSeed('Xenova/all-MiniLM-L6-v2');
const SOURCE = 'polytician-visualizer';

interface Tri {
  triad: Triad;
  pts: Array<{ x: number; y: number; pc: number; i: number; j: number }>;
  cx: number;
  cy: number;
}

const state = {
  placed: [] as PlacedInput[],
  anchors: [] as Array<Tri | null>,
  seed: DEFAULT_SEED,
  source: SOURCE,
  bpm: 90,
  entropy: 0,
  passing: true,
  loop: false,
  selected: 0,
  form: null as TonnetzThoughtForm | null,
  chords: [] as VoicedChord[],
  triangles: [] as Tri[],
  vertices: [] as Tri['pts'],
  hover: null as Tri | null,
  playing: false,
  walking: false,
};

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const mod12 = (n: number): number => ((n % 12) + 12) % 12;
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const midiOf = (n: { pitchClass: number; octave: number }): number =>
  12 * (n.octave + 1) + n.pitchClass;
const noteName = (m: number): string => `${NAMES[mod12(m)]}${Math.floor(m / 12) - 1}`;
const triadOf = (t: { root: number; quality: string }): Triad => ({
  root: t.root,
  quality: t.quality as 'major' | 'minor',
});

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ---------------------------------------------------------------- synth ----

class Synth {
  ctx: AudioContext | null = null;
  master!: GainNode;
  filter!: BiquadFilterNode;
  voices = new Map<number, { stop: (t: number) => void }>();
  enabled = false;
  volume = 0.55;

  cutoff = (e: number): number => 650 + Math.pow(e, 1.35) * 3600;

  private init(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = this.cutoff(0);
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const dry = ctx.createGain();
    dry.gain.value = 0.85;
    const wet = ctx.createGain();
    wet.gain.value = 0.3;
    const dl = ctx.createDelay(1);
    const dr = ctx.createDelay(1);
    dl.delayTime.value = 0.28;
    dr.delayTime.value = 0.37;
    const fb = ctx.createGain();
    fb.gain.value = 0.32;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2200;
    this.filter.connect(dry).connect(this.master);
    this.filter.connect(dl);
    dl.connect(tone).connect(dr);
    dr.connect(fb).connect(dl);
    dl.connect(wet);
    dr.connect(wet);
    wet.connect(this.master);
    this.master.connect(ctx.destination);
  }

  set(on: boolean): void {
    this.enabled = on;
    if (on) this.init();
    else this.releaseAll();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  setEntropy(e: number): void {
    if (!this.ctx) return;
    this.filter.frequency.setTargetAtTime(this.cutoff(e), this.ctx.currentTime, 0.06);
    this.filter.Q.setTargetAtTime(0.9 + e * 4.2, this.ctx.currentTime, 0.06);
  }

  /** Sound `notes`. Notes already sounding are left alone, so common tones sustain through a change. */
  play(notes: VoicedChord['notes']): void {
    if (!this.enabled || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const next = new Map(notes.map(n => [midiOf(n), n.velocity]));
    for (const [m, v] of this.voices) {
      if (!next.has(m)) {
        v.stop(now);
        this.voices.delete(m);
      }
    }
    const share = 0.26 / Math.max(1, Math.sqrt(next.size / 3));
    for (const [m, velocity] of next) {
      if (this.voices.has(m)) continue;
      const f = 440 * Math.pow(2, (m - 69) / 12);
      const a = ctx.createOscillator();
      const b = ctx.createOscillator();
      a.type = 'triangle';
      b.type = 'sawtooth';
      a.frequency.value = f;
      b.frequency.value = f;
      a.detune.value = -5;
      b.detune.value = 6;
      const saw = ctx.createGain();
      saw.gain.value = 0.28;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, share * velocity), now + 0.085);
      a.connect(env);
      b.connect(saw).connect(env);
      env.connect(this.filter);
      a.start(now);
      b.start(now);
      this.voices.set(m, {
        stop: t => {
          env.gain.cancelScheduledValues(t);
          env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
          env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
          a.stop(t + 0.45);
          b.stop(t + 0.45);
        },
      });
    }
  }

  releaseAll(): void {
    if (!this.ctx) return;
    for (const v of this.voices.values()) v.stop(this.ctx.currentTime);
    this.voices.clear();
  }
}
const synth = new Synth();

// -------------------------------------------------------------- engine -----

/** Rebuild the thoughtform and its voicing from the placed steps. */
function rebuild(): void {
  const form = assembleTonnetz(state.placed, {
    seed: state.seed,
    bpm: state.bpm,
    source: state.source,
  });
  state.form = form;
  state.chords = voiceTrajectory(form, { passingChords: state.passing });
  state.selected = Math.min(state.selected, form.trajectory.length - 1);
}

function append(p: PlacedInput, anchor: Tri | null = null): void {
  state.placed.push(p);
  state.anchors.push(anchor);
  if (state.placed.length > MAX_STEPS) {
    state.placed.shift();
    state.anchors.shift();
  }
  state.selected = state.placed.length - 1;
  rebuild();
  layoutAnchors();
  render();
}

const handPlaced = (t: Triad, label: string): PlacedInput => ({
  conceptId: label,
  ...placeTriad(t),
  entropy: state.entropy,
});

function stepFrom(op: 'P' | 'L' | 'R'): void {
  const cur = state.form?.trajectory[state.selected];
  if (!cur) return;
  const next = applyPLR(triadOf(cur.triad), op);
  append(handPlaced(next, `plr:${op}`));
  audition(state.selected);
}

// ------------------------------------------------------------ playback -----

let timer: ReturnType<typeof setTimeout> | undefined;

const msPerBeat = (): number => 60_000 / state.bpm;

/** The chords belonging to a step, as [first, last] indices into state.chords. */
function chordsOfStep(step: number): [number, number] | null {
  let first = -1;
  let last = -1;
  state.chords.forEach((c, k) => {
    if (c.stepIndex !== step) return;
    if (first < 0) first = k;
    last = k;
  });
  return first < 0 ? null : [first, last];
}

function playChord(k: number, end: number, thenLoop: boolean): void {
  clearTimeout(timer);
  const c = state.chords[k];
  if (!c) return stopTransport();
  state.selected = c.stepIndex;
  synth.play(c.notes);
  synth.setEntropy(c.entropy);
  render();
  timer = setTimeout(() => {
    if (k < end) return playChord(k + 1, end, thenLoop);
    if (thenLoop && state.loop) return playChord(0, end, thenLoop);
    stopTransport();
  }, c.durationBeats * msPerBeat());
}

/** Play one step's chords once. */
function audition(step: number): void {
  const range = chordsOfStep(step);
  if (!range || state.playing) return;
  playChord(range[0], range[1], false);
}

function stopTransport(): void {
  clearTimeout(timer);
  clearInterval(walkTimer);
  state.playing = false;
  state.walking = false;
  synth.releaseAll();
  renderTransport();
}

let walkTimer: ReturnType<typeof setInterval> | undefined;

function startPlay(): void {
  if (!state.chords.length) return;
  ensureAudio();
  stopTransport();
  state.playing = true;
  renderTransport();
  playChord(0, state.chords.length - 1, true);
}

function startWalk(): void {
  ensureAudio();
  stopTransport();
  state.walking = true;
  renderTransport();
  const ops = ['P', 'L', 'R'] as const;
  walkTimer = setInterval(() => {
    const last = state.form?.trajectory.at(-1);
    if (!last) return;
    state.selected = state.placed.length - 1;
    stepFrom(ops[Math.floor(Math.random() * 3)]!);
  }, msPerBeat());
}

function ensureAudio(): void {
  if (synth.enabled) return;
  synth.set(true);
  renderTransport();
}

// ------------------------------------------------------------- lattice -----

function buildLattice(w: number, h: number): void {
  const s = Math.max(54, Math.min(86, Math.min(w / 7.2, h / 4.8)));
  const rowH = s * (Math.sqrt(3) / 2);
  const cx = w / 2;
  const cy = h / 2;
  const verts = new Map<string, Tri['pts'][number]>();
  const vertex = (i: number, j: number): Tri['pts'][number] => {
    const key = `${i},${j}`;
    let v = verts.get(key);
    if (!v) {
      v = { i, j, x: cx + (i + j * 0.5) * s, y: cy - j * rowH, pc: mod12(7 * i + 4 * j) };
      verts.set(key, v);
    }
    return v;
  };
  const inside = (x: number, y: number): boolean =>
    x > -s && x < w + s && y > -rowH && y < h + rowH;

  state.triangles = [];
  const J = Math.ceil(h / (2 * rowH)) + 1;
  for (let j = -J; j <= J; j++) {
    const lo = Math.floor(-(w / 2) / s - j * 0.5) - 1;
    const hi = Math.ceil(w / 2 / s - j * 0.5) + 1;
    for (let i = lo; i <= hi; i++) {
      const a = vertex(i, j);
      const b = vertex(i + 1, j);
      const up = vertex(i, j + 1);
      const down = vertex(i + 1, j - 1);
      // Major triad (i,j) (i+1,j) (i,j+1), minor triad (i,j) (i+1,j) (i+1,j-1): the pitch classes
      // are the engine's own pitchAt, so the drawing and the PLR graph cannot disagree.
      const tris: Array<[Triad, Tri['pts']]> = [
        [{ root: pitchAt(i, j), quality: 'major' }, [a, b, up]],
        [{ root: pitchAt(i, j), quality: 'minor' }, [a, b, down]],
      ];
      for (const [triad, pts] of tris) {
        const tx = (pts[0]!.x + pts[1]!.x + pts[2]!.x) / 3;
        const ty = (pts[0]!.y + pts[1]!.y + pts[2]!.y) / 3;
        if (inside(tx, ty)) state.triangles.push({ triad, pts, cx: tx, cy: ty });
      }
    }
  }
  state.vertices = [...verts.values()].filter(v => inside(v.x, v.y));
}

/** The copy of `triad` on screen nearest to (x, y), preferring one well inside the view. */
function nearest(triad: Triad, x: number, y: number): Tri | null {
  const w = $('wrap').clientWidth;
  const h = $('wrap').clientHeight;
  let best: Tri | null = null;
  let bestD = Infinity;
  for (const t of state.triangles) {
    if (t.triad.root !== triad.root || t.triad.quality !== triad.quality) continue;
    const inView = t.cx > 24 && t.cx < w - 24 && t.cy > 24 && t.cy < h - 24;
    const d = Math.hypot(t.cx - x, t.cy - y) + (inView ? 0 : 1000);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return best;
}

/** Give every step a triangle: a clicked one where there is one, else the nearest copy to the step before. */
function layoutAnchors(): void {
  const steps = state.form?.trajectory ?? [];
  let ref = { x: $('wrap').clientWidth / 2, y: $('wrap').clientHeight / 2 };
  steps.forEach((step, k) => {
    const clicked = state.anchors[k];
    const live = clicked && state.triangles.includes(clicked) ? clicked : null;
    const tri = live ?? nearest(triadOf(step.triad), ref.x, ref.y);
    state.anchors[k] = tri;
    if (tri) ref = { x: tri.cx, y: tri.cy };
  });
}

function pointIn(px: number, py: number, pts: Tri['pts']): boolean {
  const [a, b, c] = [pts[0]!, pts[1]!, pts[2]!];
  const side = (p: typeof a, q: typeof a): number =>
    (px - q.x) * (p.y - q.y) - (p.x - q.x) * (py - q.y);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

// -------------------------------------------------------------- render -----

const cv = $<HTMLCanvasElement>('cv');
const g = cv.getContext('2d')!;

function drawCanvas(): void {
  const w = $('wrap').clientWidth;
  const h = $('wrap').clientHeight;
  g.clearRect(0, 0, w, h);
  const active = state.anchors[state.selected] ?? null;
  const last = chordsOfStep(state.selected);
  const chord = last ? state.chords[last[1]!] : undefined;
  const prev = last && last[1]! > 0 ? state.chords[last[1]! - 1] : undefined;
  const prevSet = new Set((prev?.notes ?? []).map(midiOf));
  const heldPcs = new Set(
    (chord?.notes ?? []).filter(n => prevSet.has(midiOf(n))).map(n => n.pitchClass)
  );

  for (const t of state.triangles) {
    g.beginPath();
    g.moveTo(t.pts[0]!.x, t.pts[0]!.y);
    g.lineTo(t.pts[1]!.x, t.pts[1]!.y);
    g.lineTo(t.pts[2]!.x, t.pts[2]!.y);
    g.closePath();
    const major = t.triad.quality === 'major';
    if (t === active) {
      g.fillStyle = major ? 'rgba(255,107,53,.32)' : 'rgba(50,159,155,.34)';
      g.fill();
      g.lineWidth = 2.2;
      g.strokeStyle = major ? '#ff6b35' : '#329f9b';
    } else if (t === state.hover) {
      g.fillStyle = 'rgba(232,230,225,.06)';
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(232,230,225,.25)';
    } else {
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(255,255,255,.065)';
    }
    g.stroke();
    if (t === active || t === state.hover) {
      g.font = `${t === active ? 700 : 500} 12px ui-monospace, monospace`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = t === active ? '#e8e6e1' : 'rgba(232,230,225,.55)';
      g.fillText(triadName(t.triad), t.cx, t.cy);
    }
  }

  const trail = state.anchors.slice(Math.max(0, state.selected - 13), state.selected + 1);
  for (let k = 1; k < trail.length; k++) {
    const a = trail[k - 1];
    const b = trail[k];
    if (!a || !b) continue;
    const alpha = (k / trail.length) * 0.85;
    g.beginPath();
    g.moveTo(a.cx, a.cy);
    g.lineTo(b.cx, b.cy);
    g.strokeStyle =
      b.triad.quality === 'major' ? `rgba(255,107,53,${alpha})` : `rgba(50,159,155,${alpha})`;
    g.lineWidth = 1.5 + (k / trail.length) * 2.2;
    g.lineCap = 'round';
    g.stroke();
  }

  for (const v of state.vertices) {
    const on = active?.pts.some(p => p.i === v.i && p.j === v.j) ?? false;
    const held = on && heldPcs.has(v.pc);
    const r = on ? 15 : 12;
    if (on) {
      g.beginPath();
      g.arc(v.x, v.y, r + 5, 0, Math.PI * 2);
      g.fillStyle = held ? 'rgba(95,168,138,.28)' : 'rgba(255,107,53,.24)';
      g.fill();
    }
    g.beginPath();
    g.arc(v.x, v.y, r, 0, Math.PI * 2);
    g.fillStyle = held ? '#1b2b25' : on ? '#291e1a' : '#16161a';
    g.strokeStyle = held
      ? '#5fa88a'
      : on
        ? active!.triad.quality === 'major'
          ? '#ff6b35'
          : '#329f9b'
        : '#2c2c35';
    g.lineWidth = on ? 2 : 1;
    g.fill();
    g.stroke();
    g.font = `${on ? 700 : 500} ${on ? 11 : 10}px ui-monospace, monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = held ? '#8be0bc' : on ? '#e8e6e1' : '#8e8c86';
    g.fillText(NAMES[v.pc]!, v.x, v.y + 0.5);
  }
}

function badges(el: HTMLElement, notes: number[], cls: string): void {
  el.replaceChildren(
    ...(notes.length ? notes : [NaN]).map(m => {
      const s = document.createElement('span');
      s.className = Number.isNaN(m) ? 'badge' : `badge ${cls}`;
      s.textContent = Number.isNaN(m) ? '—' : noteName(m);
      return s;
    })
  );
}

function render(): void {
  const form = state.form;
  if (!form) return;
  const step = form.trajectory[state.selected]!;
  const triad = triadOf(step.triad);

  $('hudChord').textContent = triadName(triad);
  $('hudChord').className = `hud-chord ${triad.quality === 'minor' ? 'minor' : ''}`;
  $('hudQuality').textContent =
    triad.quality.toUpperCase() + (step.tombstone ? ' · TOMBSTONE' : '');
  $('hudPlr').textContent = step.transitionFromPrev?.length
    ? step.transitionFromPrev.join(' → ')
    : 'HOME';
  for (const op of ['P', 'L', 'R'] as const)
    $(`t${op}`).textContent = triadName(applyPLR(triad, op));
  $('coords').textContent =
    `θ ${step.triad.torusCoord[0].toFixed(2)} φ ${step.triad.torusCoord[1].toFixed(2)}`;
  $('lpf').textContent = `LPF ${Math.round(synth.cutoff(step.entropy))} Hz`;
  const slider = $<HTMLInputElement>('entropy');
  slider.value = String(step.entropy);
  $('entVal').textContent = step.entropy.toFixed(2);

  const range = chordsOfStep(state.selected);
  const chord = range ? state.chords[range[1]] : undefined;
  const prev = range && range[1] > 0 ? state.chords[range[1] - 1] : undefined;
  const before = new Set((prev?.notes ?? []).map(midiOf));
  const now = (chord?.notes ?? []).map(midiOf);
  badges(
    $('held'),
    now.filter(m => before.has(m)),
    'held'
  );
  badges(
    $('moved'),
    now.filter(m => !before.has(m)),
    'moved'
  );

  const strip = $('timeline');
  strip.replaceChildren(
    ...form.trajectory.map((s, k) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `card${k === state.selected ? ' active' : ''}`;
      const top = document.createElement('span');
      top.className = 'top';
      const name = document.createElement('span');
      name.className = `chord${s.triad.quality === 'minor' ? ' minor' : ''}`;
      name.textContent = triadName(triadOf(s.triad)) + (s.tombstone ? '†' : '');
      const tag = document.createElement('span');
      tag.className = 'plrtag';
      tag.textContent = s.transitionFromPrev?.length ? s.transitionFromPrev.join('-') : 'HOME';
      top.append(name, tag);
      const cid = document.createElement('span');
      cid.className = 'cid';
      cid.textContent = s.conceptId;
      cid.title = s.conceptId;
      card.append(top, cid);
      card.addEventListener('click', () => {
        ensureAudio();
        state.selected = k;
        render();
        audition(k);
      });
      return card;
    })
  );
  const shown = strip.children[state.selected] as HTMLElement | undefined;
  if (shown) {
    // Scroll the strip only; scrollIntoView would also scroll the page.
    const left = shown.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 14;
    else if (left + shown.offsetWidth > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = left + shown.offsetWidth - strip.clientWidth + 14;
  }

  $('json').textContent = JSON.stringify(form, null, 2);
  const ok = TonnetzThoughtFormSchema.safeParse(form).success;
  const badge = $('valid');
  badge.textContent = ok ? `VALID · ${form.metadata.contentHash.slice(0, 12)}` : 'INVALID';
  badge.className = `valid ${ok ? 'ok' : 'no'}`;
  drawCanvas();
}

function renderTransport(): void {
  $('playBtn').textContent = state.playing ? '■ STOP' : '▶ PLAY';
  $('playBtn').classList.toggle('primary', !state.playing);
  $('walkBtn').classList.toggle('sage', state.walking);
  $('loopBtn').classList.toggle('on', state.loop);
  $('passBtn').classList.toggle('on', state.passing);
  $('audioBtn').textContent = synth.enabled ? 'AUDIO: ON' : 'AUDIO: OFF';
  $('audioBtn').classList.toggle('on', synth.enabled);
  $('led').classList.toggle('on', synth.enabled);
}

// ------------------------------------------------------------- inputs ------

function demoVector(label: string): number[] {
  let a = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) a = Math.imul(a ^ label.charCodeAt(i), 0x01000193) >>> 0;
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: 384 }, () => rnd() + rnd() + rnd() + rnd() - 2);
}

function projectVector(vector: number[], label: string): void {
  try {
    append({ conceptId: label, ...placeEmbedding(vector, state.seed) });
    audition(state.selected);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

function parseEmbedding(text: string): number[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('not valid JSON: paste an array of numbers');
  }
  const arr = Array.isArray(value) ? value : (value as { embedding?: unknown })?.embedding;
  if (!Array.isArray(arr) || arr.some(x => typeof x !== 'number')) {
    throw new Error('expected an array of numbers, or an object with an "embedding" array');
  }
  return arr as number[];
}

function loadForm(text: string): void {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return toast('not valid JSON');
  }
  const candidate = (value as { thoughtform?: unknown })?.thoughtform ?? value;
  const parsed = TonnetzThoughtFormSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return toast(
      `not a tonnetz/v1 thoughtform: ${issue.path.join('.') || 'root'}: ${issue.message}`
    );
  }
  const form = parsed.data;
  stopTransport();
  state.placed = placementsOf(form);
  state.anchors = state.placed.map(() => null);
  state.seed = form.projectionSeed;
  state.source = form.metadata.source;
  state.bpm = form.metadata.bpm;
  state.selected = 0;
  $<HTMLInputElement>('seed').value = state.seed;
  $<HTMLInputElement>('bpm').value = String(state.bpm);
  $('bpmVal').textContent = String(state.bpm);
  rebuild();
  layoutAnchors();
  render();
  toast(
    state.form!.metadata.contentHash === form.metadata.contentHash
      ? `Loaded ${form.trajectory.length} steps; the content hash matches`
      : `Loaded ${form.trajectory.length} steps; the hash differs, so this build derives it differently`
  );
}

function reset(): void {
  stopTransport();
  state.placed = [];
  state.anchors = [];
  state.selected = 0;
  state.seed = DEFAULT_SEED;
  state.source = SOURCE;
  state.entropy = 0;
  $<HTMLInputElement>('seed').value = DEFAULT_SEED;
  append(handPlaced({ root: 0, quality: 'major' }, 'origin'));
}

function init(): void {
  $<HTMLInputElement>('seed').value = state.seed;
  $('chips').replaceChildren(
    ...['memory recall', 'recursion', 'sunset', 'entropy', 'lucid dream'].map(label => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = label;
      b.addEventListener('click', () => {
        ensureAudio();
        projectVector(demoVector(label), `demo:${label}`);
      });
      return b;
    })
  );

  const resize = (): void => {
    const dpr = window.devicePixelRatio || 1;
    const w = $('wrap').clientWidth;
    const h = $('wrap').clientHeight;
    cv.width = Math.floor(w * dpr);
    cv.height = Math.floor(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildLattice(w, h);
    layoutAnchors();
    drawCanvas();
  };
  window.addEventListener('resize', resize);

  const at = (e: MouseEvent): Tri | null => {
    const r = cv.getBoundingClientRect();
    return state.triangles.find(t => pointIn(e.clientX - r.left, e.clientY - r.top, t.pts)) ?? null;
  };
  cv.addEventListener('mousemove', e => {
    const t = at(e);
    if (t !== state.hover) {
      state.hover = t;
      drawCanvas();
    }
  });
  cv.addEventListener('mouseleave', () => {
    state.hover = null;
    drawCanvas();
  });
  cv.addEventListener('click', e => {
    const t = at(e);
    if (!t) return;
    ensureAudio();
    append(handPlaced(t.triad, `lattice:${triadName(t.triad)}`), t);
    audition(state.selected);
  });

  for (const op of ['P', 'L', 'R'] as const) {
    $(`b${op}`).addEventListener('click', () => {
      ensureAudio();
      stepFrom(op);
    });
  }
  window.addEventListener('keydown', e => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'p' || k === 'l' || k === 'r') {
      ensureAudio();
      stepFrom(k.toUpperCase() as 'P' | 'L' | 'R');
    } else if (e.key === ' ' && tag !== 'BUTTON') {
      e.preventDefault();
      if (state.playing || state.walking) stopTransport();
      else startPlay();
    }
  });

  $('projectBtn').addEventListener('click', () => {
    try {
      ensureAudio();
      state.seed = $<HTMLInputElement>('seed').value.trim() || DEFAULT_SEED;
      projectVector(parseEmbedding($<HTMLTextAreaElement>('embIn').value), 'embedding');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });
  $('seed').addEventListener('change', () => {
    state.seed = $<HTMLInputElement>('seed').value.trim() || DEFAULT_SEED;
  });

  $('audioBtn').addEventListener('click', () => {
    synth.set(!synth.enabled);
    renderTransport();
  });
  $('volume').addEventListener('input', e =>
    synth.setVolume(Number((e.target as HTMLInputElement).value))
  );
  $('entropy').addEventListener('input', e => {
    const v = Number((e.target as HTMLInputElement).value);
    state.entropy = v;
    const p = state.placed[state.selected];
    if (p) p.entropy = v;
    rebuild();
    synth.setEntropy(v);
    render();
  });

  $('playBtn').addEventListener('click', () => (state.playing ? stopTransport() : startPlay()));
  $('walkBtn').addEventListener('click', () => (state.walking ? stopTransport() : startWalk()));
  $('loopBtn').addEventListener('click', () => {
    state.loop = !state.loop;
    renderTransport();
  });
  $('passBtn').addEventListener('click', () => {
    state.passing = !state.passing;
    rebuild();
    renderTransport();
    render();
  });
  $('bpm').addEventListener('input', e => {
    state.bpm = Number((e.target as HTMLInputElement).value);
    $('bpmVal').textContent = String(state.bpm);
    rebuild();
    render();
  });
  $('clearBtn').addEventListener('click', () => {
    reset();
    toast('Trajectory reset to C major');
  });

  $('midiBtn').addEventListener('click', () => {
    if (!state.form) return;
    const bytes = renderMidi(state.form, { passingChords: state.passing });
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'audio/midi' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `tonnetz-${state.form.metadata.contentHash.slice(0, 8)}.mid`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('Exported a Standard MIDI File');
  });

  $('drawerBtn').addEventListener('click', () => {
    const open = $('drawer').classList.toggle('open');
    $('drawerBtn').textContent = `${open ? '▾' : '▸'} tonnetz/v1 JSON`;
  });
  $('copyBtn').addEventListener('click', () => {
    navigator.clipboard
      .writeText(JSON.stringify(state.form, null, 2))
      .then(() => toast('Copied the thoughtform JSON'))
      .catch(() => toast('Copy blocked here: open the JSON panel and copy it by hand'));
  });
  $('loadBtn').addEventListener('click', () => loadForm($<HTMLTextAreaElement>('loadIn').value));

  resize();
  reset();
  renderTransport();
}

init();
