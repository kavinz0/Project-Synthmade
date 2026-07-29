import * as Tone from "tone";
import { buildScaleNotes, quantizeHeightToNote, midiToFreq, KEYS } from "./mapping.js";
import { HIGH_ENSEMBLE, LOW_ENSEMBLE, createSampleEnsembleVoice } from "./orchestral.js";

// Audio engine: two INDEPENDENT hand voices (Left = A, Right = B), each with
// its own synth + filter + panner, sharing one scale/key and a shared reverb
// so they glue together. Instruments are swappable presets from a registry.
//
// update(hands) receives the length-2 channel array [LeftState, RightState]
// (main.js assigns channels by MediaPipe handedness), so voice[i] <-> hands[i].

export const AUDIO_CONFIG = {
  rootKey: "C",
  rootOctave: 3,
  octaves: 2,
  scale: "pentatonic",
  reverb: { decay: 2.6, wet: 0.24 },
  masterGain: 0.7,
  ACTIVE_THRESHOLD: 0.15,
};

const keyToMidi = (key, octave) => 12 * (octave + 1) + KEYS.indexOf(key);
const expoMap = (t, min, max) => min * Math.pow(max / min, t);

// ---- Instrument registry ----------------------------------------------------
// Each preset builds its own node graph (synth -> filter, `out` is the tail)
// and interprets the normalized gesture params to suit its character.
//   params = { pinch, openness, height, velocity, x }  (all 0..1)
export const INSTRUMENTS = [
  {
    id: "lead",
    name: "Lead",
    color: "#7cf5d0",
    mode: "sustain",
    octaveShift: 0,
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 1400, Q: 1.6 });
      const synth = new Tone.Synth({
        oscillator: { type: "fatsawtooth", count: 3, spread: 24 },
        envelope: { attack: 0.02, decay: 0.15, sustain: 0.72, release: 0.4 },
        portamento: 0.04,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      // pinch -> cutoff (bright when open); openness -> detune spread (texture)
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 220, 9000), 0.03);
      n.synth.oscillator.spread = 8 + p.openness * 46;
    },
  },
  {
    id: "pad",
    name: "Pad",
    color: "#8ab4ff",
    mode: "sustain",
    octaveShift: 0,
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 900, Q: 0.8 });
      const synth = new Tone.Synth({
        oscillator: { type: "fattriangle", count: 3, spread: 30 },
        envelope: { attack: 0.6, decay: 0.4, sustain: 0.95, release: 1.8 },
        portamento: 0.12,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      // warmer, darker range; openness widens the pad
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 150, 4800), 0.06);
      n.synth.oscillator.spread = 12 + p.openness * 58;
    },
  },

  // ===================================================================
  // ORCHESTRAL — Right hand: High/Mid register (melody, texture, color)
  // ===================================================================
  {
    id: "strings", name: "Strings", color: "#ffd27c",
    mode: "sustain", octaveShift: 0, register: "high",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 2600, Q: 0.6 });
      const synth = new Tone.Synth({
        oscillator: { type: "fatsawtooth", count: 2, spread: 14 },
        envelope: { attack: 0.35, decay: 0.2, sustain: 0.9, release: 0.9 },
        portamento: 0.06,
      }).connect(filter);
      const vib = new Tone.LFO({ frequency: 5, min: -18, max: 18, amplitude: 0.4 }).start();
      vib.connect(synth.detune);
      return { synth, filter, out: filter, vib, extra: [vib] };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 600, 6000), 0.05);
      // openness -> vibrato depth + rate (idiomatic for bowed strings)
      n.vib.amplitude.rampTo(0.15 + p.openness * 0.85, 0.1);
      n.vib.frequency.rampTo(4.5 + p.openness * 2.5, 0.1);
    },
  },
  {
    id: "flute", name: "Flute", color: "#bff7e0",
    mode: "sustain", octaveShift: 1, register: "high",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 3200, Q: 0.4 });
      const synth = new Tone.Synth({
        oscillator: { type: "triangle" },
        envelope: { attack: 0.04, decay: 0.1, sustain: 0.85, release: 0.3 },
        portamento: 0.03,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 900, 8000), 0.03);
      n.filter.Q.rampTo(0.2 + p.openness * 1.4, 0.1); // airy resonance
    },
  },
  {
    id: "trumpet", name: "Trumpet", color: "#ff9d5c",
    mode: "sustain", octaveShift: 0, register: "high",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 2800, Q: 1.0 });
      const synth = new Tone.FMSynth({
        harmonicity: 2, modulationIndex: 6,
        oscillator: { type: "sawtooth" }, modulation: { type: "square" },
        envelope: { attack: 0.05, decay: 0.2, sustain: 0.8, release: 0.3 },
        portamento: 0.03,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 700, 7000), 0.03);
      // openness + velocity add edge/growl
      n.synth.modulationIndex.rampTo(3 + p.openness * 10 + p.velocity * 8, 0.05);
    },
  },
  {
    id: "harp", name: "Harp", color: "#e6c8ff",
    mode: "retrigger", octaveShift: 1, register: "high",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 5000, Q: 0.3 });
      const synth = new Tone.PluckSynth({ attackNoise: 1, dampening: 4000, resonance: 0.9 }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 1200, 9000), 0.04);
      n.synth.resonance = 0.7 + p.openness * 0.28; // longer ring when open
    },
  },
  {
    id: "choir", name: "Choir", color: "#c8d4ff",
    mode: "sustain", octaveShift: 0, register: "high",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 2200, Q: 0.7 });
      const synth = new Tone.Synth({
        oscillator: { type: "fatsine", count: 3, spread: 22 },
        envelope: { attack: 0.5, decay: 0.3, sustain: 0.95, release: 1.4 },
        portamento: 0.1,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 500, 4500), 0.06);
      n.synth.oscillator.spread = 14 + p.openness * 40;
    },
  },

  // ===================================================================
  // ORCHESTRAL — Left hand: Low register (foundation, rhythm, harmony)
  // ===================================================================
  {
    id: "cello", name: "Cello", color: "#ffb27c",
    mode: "sustain", octaveShift: -1, register: "low",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 1600, Q: 0.6 });
      const synth = new Tone.Synth({
        oscillator: { type: "fatsawtooth", count: 2, spread: 12 },
        envelope: { attack: 0.3, decay: 0.2, sustain: 0.9, release: 0.8 },
        portamento: 0.07,
      }).connect(filter);
      const vib = new Tone.LFO({ frequency: 4.5, min: -14, max: 14, amplitude: 0.35 }).start();
      vib.connect(synth.detune);
      return { synth, filter, out: filter, vib, extra: [vib] };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 350, 3200), 0.05);
      n.vib.amplitude.rampTo(0.12 + p.openness * 0.8, 0.1);
      n.vib.frequency.rampTo(4 + p.openness * 2, 0.1);
    },
  },
  {
    id: "doublebass", name: "Double Bass", color: "#c98a5c",
    mode: "sustain", octaveShift: -2, register: "low",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 600, Q: 0.9 });
      const synth = new Tone.Synth({
        oscillator: { type: "sine" },
        envelope: { attack: 0.04, decay: 0.25, sustain: 0.7, release: 0.5 },
        portamento: 0.05,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 120, 1400), 0.05);
    },
  },
  {
    id: "timpani", name: "Timpani", color: "#d98f6c",
    mode: "retrigger", octaveShift: -2, register: "low",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 800, Q: 0.8 });
      const synth = new Tone.MembraneSynth({
        pitchDecay: 0.08, octaves: 4,
        envelope: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.4 },
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 300, 2000), 0.05);
    },
  },
  {
    id: "bassoon", name: "Bassoon", color: "#b0895c",
    mode: "sustain", octaveShift: -1, register: "low",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 1400, Q: 1.1 });
      const synth = new Tone.FMSynth({
        harmonicity: 1, modulationIndex: 4,
        oscillator: { type: "sine" }, modulation: { type: "sawtooth" },
        envelope: { attack: 0.12, decay: 0.2, sustain: 0.85, release: 0.4 },
        portamento: 0.05,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 300, 3000), 0.05);
      n.synth.modulationIndex.rampTo(2 + p.openness * 6, 0.06);
    },
  },
  {
    id: "lowbrass", name: "Low Brass", color: "#cc7a4c",
    mode: "sustain", octaveShift: -1, register: "low",
    make() {
      const filter = new Tone.Filter({ type: "lowpass", frequency: 1500, Q: 0.9 });
      const synth = new Tone.FMSynth({
        harmonicity: 2, modulationIndex: 5,
        oscillator: { type: "sawtooth" }, modulation: { type: "square" },
        envelope: { attack: 0.14, decay: 0.2, sustain: 0.85, release: 0.45 },
        portamento: 0.05,
      }).connect(filter);
      return { synth, filter, out: filter };
    },
    update(n, p) {
      n.filter.frequency.rampTo(expoMap(1 - p.pinch, 250, 3500), 0.05);
      n.synth.modulationIndex.rampTo(2 + p.openness * 8 + p.velocity * 4, 0.06);
    },
  },
];

const instById = (id) => INSTRUMENTS.find((i) => i.id === id) || INSTRUMENTS[0];

// ---- Per-hand voice ---------------------------------------------------------
function createHandVoice(bus) {
  const panner = new Tone.Panner(0).connect(bus);
  let preset = null;
  let nodes = null;
  let voiceOn = false;
  let lastMidi = null;
  let lastTrigT = 0; // guards retrigger synths from double-firing at one time

  function setInstrument(id) {
    const next = instById(id);
    if (nodes) {
      try { nodes.synth.triggerRelease?.(); } catch {}
      nodes.synth.dispose();
      if (nodes.filter && nodes.filter !== nodes.synth) nodes.filter.dispose();
      nodes.extra?.forEach((n) => n.dispose());
    }
    preset = next;
    nodes = preset.make();
    nodes.out.connect(panner);
    voiceOn = false;
    lastMidi = null;
  }

  return {
    get instrumentId() { return preset?.id; },
    get active() { return voiceOn; },
    setInstrument,
    update(state, notes) {
      if (!state || state.active <= AUDIO_CONFIG.ACTIVE_THRESHOLD) {
        if (voiceOn) {
          nodes.synth.triggerRelease();
          voiceOn = false;
          lastMidi = null;
        }
        return;
      }

      // pitch: quantize smoothed height -> scale note (+ instrument octave)
      const { midi } = quantizeHeightToNote(state.height, notes, lastMidi);
      const freq = midiToFreq(midi + 12 * preset.octaveShift);

      if (preset.mode === "retrigger") {
        if (midi !== lastMidi) {
          // ensure a strictly-increasing time so plucked/membrane synths
          // (which reject same-time retriggers) never throw
          const t = Math.max(Tone.now(), lastTrigT + 0.001);
          lastTrigT = t;
          nodes.synth.triggerAttackRelease(freq, "8n", t);
        }
      } else {
        if (!voiceOn) { nodes.synth.triggerAttack(freq); voiceOn = true; }
        else if (midi !== lastMidi) nodes.synth.setNote(freq);
      }
      lastMidi = midi;

      // X -> stereo pan (mirrored x is 0..1 -> -1..1)
      panner.pan.rampTo(state.index.x * 2 - 1, 0.05);

      // instrument-specific mapping (filter, timbre, ...)
      preset.update(nodes, {
        pinch: state.pinch,
        openness: state.openness,
        height: state.height,
        velocity: state.velocity,
        x: state.index.x,
      });
    },
  };
}

export function createAudioEngine(opts = {}) {
  const cfg = AUDIO_CONFIG;
  const onStatus = opts.onStatus || (() => {});

  const limiter = new Tone.Limiter(-2).toDestination();
  const master = new Tone.Gain(cfg.masterGain).connect(limiter);
  const reverb = new Tone.Reverb({ decay: cfg.reverb.decay, wet: cfg.reverb.wet }).connect(master);

  // --- Instrument mode: two independent single-instrument voices -------------
  const voices = [createHandVoice(reverb), createHandVoice(reverb)];
  voices[0].setInstrument("lead");
  voices[1].setInstrument("pad");

  // --- Orchestral mode: sample-backed ensembles (built lazily on first use) --
  // Samples stream from a CDN, so we only construct + download them when the
  // player actually switches into Orchestral mode. ens.low follows hands[0]
  // (Left hand), ens.high follows hands[1] (Right hand). We flip ens.ready only
  // once BOTH ensembles' buffers have loaded.
  const ens = { high: null, low: null, ready: false };
  function ensureOrchestral() {
    if (ens.high) return;
    onStatus("Loading orchestral samples…");
    let done = 0;
    const both = () => {
      if (++done >= 2) {
        ens.ready = true;
        onStatus("Orchestral ready — play with both hands");
      }
    };
    ens.high = createSampleEnsembleVoice(reverb, HIGH_ENSEMBLE, both);
    ens.low = createSampleEnsembleVoice(reverb, LOW_ENSEMBLE, both);
  }

  let started = false;
  let muted = false;
  let mode = "instrument"; // 'instrument' | 'orchestral'
  let harmony = false;     // chord-awareness (orchestral only)
  let scaleName = cfg.scale;
  let rootMidi = keyToMidi(cfg.rootKey, cfg.rootOctave);
  let notes = buildScaleNotes(scaleName, rootMidi, cfg.octaves);

  const rebuild = () => (notes = buildScaleNotes(scaleName, rootMidi, cfg.octaves));

  const silenceMode = (m) => {
    if (m === "instrument") { voices[0].update(null); voices[1].update(null); }
    else { ens.high?.releaseAll(); ens.low?.releaseAll(); }
  };

  return {
    instruments: INSTRUMENTS.map(({ id, name, color }) => ({ id, name, color })),
    ensembles: {
      high: { name: HIGH_ENSEMBLE.name, color: HIGH_ENSEMBLE.color },
      low: { name: LOW_ENSEMBLE.name, color: LOW_ENSEMBLE.color },
    },

    async start() {
      if (started) return;
      await Tone.start();
      // Tone defaults lookAhead to 0.1s (100ms) for rock-solid transport
      // scheduling, but we trigger everything live from gesture — that latency
      // reads as sluggish. 30ms keeps clicks/glitches away while feeling tight.
      Tone.getContext().lookAhead = 0.03;
      await reverb.ready;
      started = true;
    },

    // Lightweight runtime snapshot for the on-screen debug overlay.
    debugInfo() {
      const ctx = Tone.getContext();
      const activeVoices =
        mode === "instrument"
          ? (voices[0].active ? 1 : 0) + (voices[1].active ? 1 : 0)
          : (ens.low?.currentMidi != null ? 1 : 0) +
            (ens.high?.currentMidi != null ? 1 : 0);
      return {
        mode,
        ctxState: ctx.rawContext?.state ?? ctx.state,
        lookAhead: +ctx.lookAhead.toFixed(3),
        activeVoices,
        orchestralReady: ens.ready,
      };
    },

    update(hands) {
      if (!started) return;
      if (mode === "instrument") {
        voices[0].update(hands[0], notes);
        voices[1].update(hands[1], notes);
      } else {
        // Left hand -> Low Ensemble, Right hand -> High Ensemble. When harmony
        // is on, the High voice snaps toward chord tones of the Low voice's
        // currently-sustained root so the two hands agree harmonically.
        ens.low?.update(hands[0], notes, { scaleName });
        ens.high?.update(hands[1], notes, {
          scaleName,
          harmonyRoot: harmony ? ens.low?.currentMidi : null,
        });
      }
    },

    setMode(m) {
      if (m === mode) return;
      silenceMode(mode); // release the outgoing set so it doesn't hang
      mode = m;
      if (m === "orchestral") ensureOrchestral();
    },
    getMode() { return mode; },
    orchestralReady() { return ens.ready; },
    setHarmony(on) { harmony = !!on; },

    setInstrument(handIndex, id) {
      voices[handIndex].setInstrument(id);
    },
    instrumentOf(handIndex) {
      return voices[handIndex].instrumentId;
    },
    setScale(name) { scaleName = name; rebuild(); },
    setKey(key) { rootMidi = keyToMidi(key, cfg.rootOctave); rebuild(); },
    setVolume(v) { cfg.masterGain = v; if (!muted) master.gain.rampTo(v, 0.05); },
    setMuted(m) { muted = m; master.gain.rampTo(m ? 0 : cfg.masterGain, 0.08); },
  };
}
