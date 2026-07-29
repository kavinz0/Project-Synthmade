// Orchestral mode: sample-based composite ensembles.
//
// Realism-first (per spec): each layer is a REAL recorded instrument loaded via
// Tone.Sampler from the CC0 `tonejs-instruments` set (VSCO2 Community Edition),
// pulled straight off the jsdelivr CDN. Tone.Sampler pitch-shifts between the
// few sampled notes to cover the whole range, so we ship a REDUCED note map per
// instrument (fast load) and let the sampler fill the gaps.
//
// A hand plays a whole section as one voice: every layer sounds each note
// together, mixed through a shared master filter + panner into the effects bus.
//
// This step wires PITCH + FILTER only. Openness-blend, velocity-brightness,
// humanization, and convolution reverb arrive in later steps.

import * as Tone from "tone";
import {
  quantizeHeightToNote,
  midiToFreq,
  foldMidiToRange,
  snapToChordTone,
} from "./mapping.js";

const CDN = "https://cdn.jsdelivr.net/gh/nbrosowsky/tonejs-instruments@master/samples/";
const expoMap = (t, min, max) => min * Math.pow(max / min, t);
const midiToNote = (m) => Tone.Frequency(m, "midi").toNote();
const ACTIVE_THRESHOLD = 0.15;

// Reduced multisample maps (note -> filename). Chosen to span each instrument's
// useful range with ~5-6 files so load stays light; Sampler interpolates.
const SAMPLE_MAPS = {
  // High section
  violin: { C4: "C4.mp3", G4: "G4.mp3", C5: "C5.mp3", G5: "G5.mp3", C6: "C6.mp3", G6: "G6.mp3" },
  flute: { C4: "C4.mp3", A4: "A4.mp3", E5: "E5.mp3", C6: "C6.mp3", A6: "A6.mp3" },
  trumpet: { C4: "C4.mp3", G4: "G4.mp3", D5: "D5.mp3", A5: "A5.mp3", C6: "C6.mp3" },
  harp: { C3: "C3.mp3", G3: "G3.mp3", C5: "C5.mp3", G5: "G5.mp3", A6: "A6.mp3" },
  // Low section (all VSCO2 Community Edition — CC0)
  cello: { C2: "C2.mp3", G2: "G2.mp3", C3: "C3.mp3", G3: "G3.mp3", C4: "C4.mp3", G4: "G4.mp3" },
  contrabass: { G1: "G1.mp3", C2: "C2.mp3", E2: "E2.mp3", A2: "A2.mp3", E3: "E3.mp3", B3: "B3.mp3" },
  bassoon: { G2: "G2.mp3", C3: "C3.mp3", G3: "G3.mp3", C4: "C4.mp3", G4: "G4.mp3" },
  trombone: { F2: "F2.mp3", C3: "C3.mp3", F3: "F3.mp3", C4: "C4.mp3", F4: "F4.mp3" },
  "french-horn": { C2: "C2.mp3", G2: "G2.mp3", D3: "D3.mp3", A3: "A3.mp3", C4: "C4.mp3" },
};

// ---- Ensemble definitions ---------------------------------------------------
// kind 'sampler' -> real recording; kind 'choir' -> synth pad fallback (no free
// choir sample in the set). level = base mix gain; octave = voicing offset.
export const HIGH_ENSEMBLE = {
  id: "high",
  name: "High Ensemble",
  color: "#ffd27c",
  lo: 60, // MIDI C4
  hi: 95, // MIDI B6
  layers: [
    { kind: "sampler", inst: "violin", role: "bed", level: 0.9, octave: 0 },
    { kind: "sampler", inst: "trumpet", role: "edge", level: 0.4, octave: 0 },
    { kind: "sampler", inst: "flute", role: "color", level: 0.35, octave: 0 },
    { kind: "sampler", inst: "harp", role: "sparkle", level: 0.5, octave: 1 },
    { kind: "choir", inst: "choir", role: "warmth", level: 0.45, octave: 0 },
  ],
};

// Left hand: the foundation. All sustained/harmonic — NO percussion. Cello is
// the singing lead, contrabass the floor an octave down, bassoon + horn the
// warm inner glue, trombone the brass edge. Bassoon rides +1 octave so its
// samples sit in a comfortable (un-stretched) register.
export const LOW_ENSEMBLE = {
  id: "low",
  name: "Low Ensemble",
  color: "#ff9d5c",
  lo: 24, // MIDI C1
  hi: 59, // MIDI B3
  layers: [
    { kind: "sampler", inst: "cello", role: "bed", level: 0.85, octave: 0 },
    { kind: "sampler", inst: "contrabass", role: "floor", level: 0.7, octave: 0 },
    { kind: "sampler", inst: "bassoon", role: "warmth", level: 0.5, octave: 1 },
    { kind: "sampler", inst: "trombone", role: "edge", level: 0.45, octave: 0 },
    { kind: "sampler", inst: "french-horn", role: "glue", level: 0.45, octave: 0 },
  ],
};

// A full section as one playable, sample-backed voice.
// onReady() fires once every sampler layer's buffers have loaded.
export function createSampleEnsembleVoice(bus, cfg, onReady) {
  // Gain staging: the layer levels sum well above 1 (e.g. ~2.6-2.95), which
  // used to slam the master limiter. Normalize by the level sum so the blended
  // ensemble sits comfortably below unity and leaves headroom.
  const sumLevels = cfg.layers.reduce((s, l) => s + l.level, 0) || 1;
  const outTrim = new Tone.Gain(0.85 / sumLevels).connect(bus);
  const panner = new Tone.Panner(0).connect(outTrim);
  // one master filter sweeps brightness across the whole blended mix (pinch)
  const filter = new Tone.Filter({ type: "lowpass", frequency: 6000, Q: 0.4 }).connect(panner);

  let toLoad = 0;
  let loaded = 0;
  const markLoaded = () => { if (++loaded >= toLoad) onReady?.(); };

  const layers = cfg.layers.map((def) => {
    const gain = new Tone.Gain(def.level).connect(filter);
    let node;
    if (def.kind === "sampler") {
      toLoad++;
      node = new Tone.Sampler({
        urls: SAMPLE_MAPS[def.inst],
        baseUrl: CDN + def.inst + "/",
        release: 0.5,
        onload: markLoaded,
      }).connect(gain);
    } else {
      // choir "aah" pad fallback: detuned sines, slow swell — buried warmth
      node = new Tone.Synth({
        oscillator: { type: "fatsine", count: 3, spread: 20 },
        envelope: { attack: 0.6, decay: 0.3, sustain: 0.9, release: 1.6 },
        portamento: 0.08,
      }).connect(gain);
    }
    return { def, node, gain, lastNote: null, synthOn: false };
  });
  if (toLoad === 0) onReady?.();

  let currentMidi = null;

  function releaseAll() {
    for (const L of layers) {
      if (L.def.kind === "sampler") {
        try { L.node.releaseAll(); } catch {}
        L.lastNote = null;
      } else if (L.synthOn) {
        L.node.triggerRelease();
        L.synthOn = false;
      }
    }
    currentMidi = null;
  }

  return {
    cfg,
    get currentMidi() { return currentMidi; },
    get loaded() { return toLoad === 0 || loaded >= toLoad; },
    releaseAll,
    dispose() {
      releaseAll();
      for (const L of layers) { L.node.dispose(); L.gain.dispose(); }
      filter.dispose();
      panner.dispose();
      outTrim.dispose();
    },

    /**
     * @param state  smoothed hand state (mapping.js)
     * @param notes  active scale-note table
     * @param opts   { harmonyRoot, scaleName } optional chord snapping
     */
    update(state, notes, opts = {}) {
      if (!state || state.active <= ACTIVE_THRESHOLD) {
        if (currentMidi != null) releaseAll();
        return;
      }

      // pitch: quantize height -> scale note, fold into this section's register
      let { midi } = quantizeHeightToNote(state.height, notes, currentMidi);
      midi = foldMidiToRange(midi, cfg.lo, cfg.hi);
      if (opts.harmonyRoot != null) {
        midi = foldMidiToRange(
          snapToChordTone(midi, opts.harmonyRoot, opts.scaleName),
          cfg.lo,
          cfg.hi
        );
      }
      const changed = midi !== currentMidi;
      currentMidi = midi;

      // pinch -> master brightness across the whole blend; x -> stereo pan
      filter.frequency.rampTo(expoMap(1 - state.pinch, 300, 9000), 0.05);
      panner.pan.rampTo(state.index.x * 2 - 1, 0.05);

      for (const L of layers) {
        const lmidi = midi + 12 * L.def.octave;
        if (L.def.kind === "sampler") {
          if (!L.node.loaded) continue;
          if (changed || L.lastNote == null) {
            const note = midiToNote(lmidi);
            if (L.lastNote != null) L.node.triggerRelease(L.lastNote);
            L.node.triggerAttack(note);
            L.lastNote = note;
          }
        } else {
          const freq = midiToFreq(lmidi);
          if (!L.synthOn) { L.node.triggerAttack(freq); L.synthOn = true; }
          else if (changed) L.node.setNote(freq);
        }
      }
    },
  };
}
