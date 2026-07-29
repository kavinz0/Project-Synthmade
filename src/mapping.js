// The "instrument design" layer: converts raw MediaPipe landmarks into
// musical/visual parameters. Keep this isolated so it's easy to tweak by feel.
// Both the audio engine and the visuals consume the same feature objects so
// sound and image always agree (e.g. pitch and color both track hand height).

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
const remap = (v, lo, hi) => clamp01((v - lo) / (hi - lo));

// ---- Musical scales (source of truth for audio) ----------------------------
// Semitone offsets from the root. Every option sounds consonant so any hand
// movement stays in tune.
export const SCALES = {
  pentatonic: [0, 3, 5, 7, 10], // minor pentatonic — safest / always musical
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  wholetone: [0, 2, 4, 6, 8, 10],
};

export const KEYS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Build the ascending note table for a scale spanning `octaves` from a root
// MIDI note (inclusive of the final octave's root).
export function buildScaleNotes(scaleName, rootMidi, octaves) {
  const deg = SCALES[scaleName] || SCALES.pentatonic;
  const notes = [];
  for (let o = 0; o < octaves; o++) for (const d of deg) notes.push(rootMidi + o * 12 + d);
  notes.push(rootMidi + octaves * 12);
  return notes;
}

/**
 * Map a smoothed height [0..1] to a scale-quantized note. Returns { midi, freq }.
 * A tiny hysteresis band keeps the note from flip-flopping when the hand hovers
 * exactly on a boundary.
 */
export function quantizeHeightToNote(height, notes, prevMidi) {
  const maxIdx = notes.length - 1;
  let idx = Math.round(clamp01(height) * maxIdx);
  if (prevMidi != null) {
    const prevIdx = notes.indexOf(prevMidi);
    if (prevIdx >= 0 && Math.abs(idx - prevIdx) === 1) {
      // require the target to be clearly past the midpoint before switching
      const exact = clamp01(height) * maxIdx;
      if (Math.abs(exact - prevIdx) < 0.6) idx = prevIdx;
    }
  }
  const midi = notes[idx];
  return { midi, freq: midiToFreq(midi) };
}

/**
 * Fold a MIDI note into [lo, hi] by shifting whole octaves, preserving pitch
 * class (and therefore scale membership). Used to constrain each hand's
 * ensemble to its register instead of dropping out-of-range notes.
 */
export function foldMidiToRange(midi, lo, hi) {
  let m = midi;
  while (m < lo) m += 12;
  while (m > hi) m -= 12;
  // if the window is narrower than an octave the loops can overshoot; clamp
  return Math.max(lo, Math.min(hi, m));
}

/**
 * Soft chord-tone snap: nudge `midi` toward the nearest triad tone (root /
 * third / fifth) of the chord implied by `rootMidi` within the current scale.
 * Only snaps when a chord tone is within `maxPull` semitones, so it colors the
 * harmony without fighting the player's gesture. Returns a MIDI note.
 */
export function snapToChordTone(midi, rootMidi, scaleName, maxPull = 2) {
  if (rootMidi == null) return midi;
  const deg = SCALES[scaleName] || SCALES.pentatonic;
  // build triad pitch-classes: root, third (2 scale steps up), fifth (4 up)
  const triad = new Set();
  const baseIdx = deg.findIndex((d) => ((rootMidi - d) % 12 + 12) % 12 === 0);
  const start = baseIdx >= 0 ? baseIdx : 0;
  for (const step of [0, 2, 4]) {
    triad.add(deg[(start + step) % deg.length] % 12);
  }
  const pc = ((midi % 12) + 12) % 12;
  if (triad.has(pc)) return midi; // already a chord tone
  // search nearby semitones for the closest chord tone
  for (let d = 1; d <= maxPull; d++) {
    if (triad.has((pc + d) % 12)) return midi + d;
    if (triad.has(((pc - d) % 12 + 12) % 12)) return midi - d;
  }
  return midi;
}

// Landmark groups used to derive features.
const PALM_IDX = [0, 5, 9, 13, 17];
const TIP_IDX = [4, 8, 12, 16, 20];

// Isotropic distance: scale x by aspect so pinch/openness don't skew with
// window shape (landmarks are normalized to a non-square frame).
function dist(a, b, aspect) {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function centroid(lm, idxs) {
  let x = 0, y = 0;
  for (const i of idxs) { x += lm[i].x; y += lm[i].y; }
  return { x: x / idxs.length, y: y / idxs.length };
}

/**
 * Pure, instantaneous feature extraction for a single hand.
 * `aspect` = canvas width / height. Positions are normalized [0..1] (mirrored).
 */
export function deriveFeatures(hand, aspect) {
  const lm = hand.landmarks;
  const index = { x: lm[8].x, y: lm[8].y };
  const thumb = { x: lm[4].x, y: lm[4].y };
  const wrist = { x: lm[0].x, y: lm[0].y };
  const palm = centroid(lm, PALM_IDX);

  const pinchRaw = dist(lm[4], lm[8], aspect);
  let openRaw = 0;
  for (const t of TIP_IDX) openRaw += dist(lm[t], palm, aspect);
  openRaw /= TIP_IDX.length;

  return {
    present: true,
    index,
    thumb,
    wrist,
    palm,
    fingertips: TIP_IDX.map((t) => ({ x: lm[t].x, y: lm[t].y })),
    // pinch: 1 = fingers touching, 0 = wide apart
    pinch: 1 - remap(pinchRaw, 0.03, 0.28),
    // openness: 0 = fist, 1 = splayed hand
    openness: remap(openRaw, 0.09, 0.26),
    // height: 0 = bottom of frame, 1 = top (mirrors pitch mapping)
    height: 1 - index.y,
    handedness: hand.handedness,
  };
}

/**
 * Stateful per-hand channel: smooths noisy landmarks, tracks presence with
 * hysteresis, and derives wrist velocity. Returns a stable state object every
 * frame (even when the hand leaves frame, so effects can decay gracefully).
 */
export function createHandChannel() {
  const s = {
    active: 0, // 0..1 presence (lerps so effects fade in/out)
    index: { x: 0.5, y: 0.5 },
    thumb: { x: 0.5, y: 0.5 },
    wrist: { x: 0.5, y: 0.5 },
    palm: { x: 0.5, y: 0.5 },
    fingertips: Array.from({ length: 5 }, () => ({ x: 0.5, y: 0.5 })),
    pinch: 0,
    openness: 0.5,
    height: 0.5,
    velocity: 0, // wrist speed, normalized units / sec
    handedness: "Unknown",
    _prevWrist: null,
  };

  const P = 0.35; // position smoothing
  const V = 0.5;  // scalar (pinch/openness) smoothing

  return {
    state: s,
    update(feat, dt) {
      const present = !!feat;
      s.active = lerp(s.active, present ? 1 : 0, 0.2);

      if (!present) {
        s.velocity = lerp(s.velocity, 0, 0.15);
        s._prevWrist = null;
        return s;
      }

      const lp = (a, b) => ({ x: lerp(a.x, b.x, P), y: lerp(a.y, b.y, P) });
      s.index = lp(s.index, feat.index);
      s.thumb = lp(s.thumb, feat.thumb);
      s.wrist = lp(s.wrist, feat.wrist);
      s.palm = lp(s.palm, feat.palm);
      for (let i = 0; i < 5; i++) s.fingertips[i] = lp(s.fingertips[i], feat.fingertips[i]);

      s.pinch = lerp(s.pinch, feat.pinch, V);
      s.openness = lerp(s.openness, feat.openness, V);
      s.height = lerp(s.height, feat.height, V);
      s.handedness = feat.handedness;

      // wrist velocity (normalized units/sec), smoothed
      if (s._prevWrist && dt > 0) {
        const inst = Math.hypot(feat.wrist.x - s._prevWrist.x, feat.wrist.y - s._prevWrist.y) / dt;
        s.velocity = lerp(s.velocity, inst, 0.4);
      }
      s._prevWrist = { x: feat.wrist.x, y: feat.wrist.y };
      return s;
    },
  };
}
