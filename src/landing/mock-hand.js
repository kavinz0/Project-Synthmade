// Synthetic hand-state generator for the landing page.
//
// The live app feeds smoothed MediaPipe landmarks (mapping.js shape) into the
// exact same renderers (visuals.js / prismatic-fill.js) and audio engine. Here
// we produce that SAME state shape from a few friendly parameters (position,
// openness, pinch) so the landing's hero background and gesture tutorial can
// drive the real renderers with scripted motion — no camera, identical look.
//
// State shape consumed downstream:
//   { active, handedness, fingertips[5]{x,y}, palm, thumb, index, wrist,
//     openness, pinch, velocity, height }   — all positions normalized [0..1].
// fingertip order: [thumb, index, middle, ring, pinky] (matches mapping.js).

const lerp = (a, b, t) => a + (b - a) * t;

// index, middle, ring, pinky : [fan position, relative length]
const FINGERS = [
  [-1.5, 0.95],
  [-0.5, 1.12],
  [0.5, 1.06],
  [1.5, 0.86],
];
const BASE_LEN = 0.11; // normalized finger length at the reference scale

/**
 * @param {object} p
 * @param {number} p.cx,cy      palm center, normalized [0..1] (y down)
 * @param {number} p.openness   0 = fist, 1 = splayed
 * @param {number} p.pinch      0 = apart, 1 = thumb+index touching
 * @param {number} p.velocity   normalized speed (drives echoes / shimmer)
 * @param {string} p.handedness "Left" | "Right" (mirrors the finger fan/thumb)
 * @param {number} p.scale      overall hand size multiplier (default 1)
 */
export function mockHand({
  cx = 0.5,
  cy = 0.5,
  openness = 0.8,
  pinch = 0.2,
  velocity = 0,
  handedness = "Right",
  scale = 1,
} = {}) {
  const dir = handedness === "Left" ? -1 : 1;
  const spread = 0.16 + openness * 0.26; // fan half-angle grows when open
  const base = BASE_LEN * scale;

  const finger = ([fan, lenF]) => {
    const a = fan * spread * dir;
    const len = base * lenF;
    return { x: cx + Math.sin(a) * len, y: cy - Math.cos(a) * len };
  };
  const [index, middle, ring, pinky] = FINGERS.map(finger);

  // thumb: angled out to the inner side and lower, then drawn toward the index
  // tip as pinch increases so the thumb–index gap (and the pinch ring) closes.
  const thumbA = -1.15 * dir;
  let thumb = {
    x: cx + Math.sin(thumbA) * base * 0.9,
    y: cy - Math.cos(thumbA) * base * 0.62,
  };
  thumb = {
    x: lerp(thumb.x, index.x, pinch * 0.92),
    y: lerp(thumb.y, index.y, pinch * 0.92),
  };

  return {
    active: 1,
    handedness,
    fingertips: [thumb, index, middle, ring, pinky],
    palm: { x: cx, y: cy },
    thumb,
    index,
    wrist: { x: cx, y: cy + base * 1.5 },
    openness,
    pinch,
    velocity,
    height: 1 - cy, // raised hand (small cy) -> high pitch, matches the app
  };
}
