// Geometric Canvas-2D renderer. Consumes smoothed hand states (mapping.js) via
// update(hands) — `hands` is the fixed length-2 channel array; each entry has
// an `active` value so we draw only hands actually in frame (0, 1, or 2).
//
// Style: clean lines / polygons / rings tied directly to landmark positions.
// No particles, no glow. The canvas is transparent so the bright webcam shows
// through underneath.

// ---- Tunable constants -----------------------------------------------------
export const CONFIG = {
  // per-hand colors (2 hands) + accent for pinch rings / connectors
  HAND_COLORS: ["#7cf5d0", "#ff6ec7"],
  ACCENT: "#ffffff",

  STROKE_MIN: 1.5, // closed hand
  STROKE_MAX: 5,   // open hand
  FILL_MAX_ALPHA: 0.16, // polygon fill when fully open
  SPOKE_WIDTH: 1,
  SPOKE_ALPHA: 0.5,

  RING_MIN_R: 6,       // px, when fully pinched
  RING_STROKE: 2,

  ECHO_FRAMES: 4,      // motion-echo depth
  ECHO_ALPHA: 0.28,    // base alpha of the faintest→boldest echoes
  ECHO_VEL_SCALE: 1.6, // how much hand speed reveals echoes

  CONNECT_MIN_W: 1.5,  // two-hand connector when far
  CONNECT_MAX_W: 7,    // when close
  ACTIVE_THRESHOLD: 0.15,
};

import { createPrismaticFill } from "./prismatic-fill.js";

// fingertip order coming from mapping.js: thumb, index, middle, ring, pinky
// opts.prism — options forwarded to createPrismaticFill (container/id) so the
// landing page can host its own instance of the same renderer.
export function createVisuals(canvas, opts = {}) {
  const ctx = canvas.getContext("2d");
  const prism = createPrismaticFill(opts.prism);
  let W = 0, H = 0, dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener("resize", resize);

  // per-channel ring buffer of past fingertip snapshots (for motion echo)
  const history = [[], []];
  // per-hand colors (can be overridden to reflect the chosen instrument)
  const handColors = [...CONFIG.HAND_COLORS];

  const toPx = (p) => ({ x: p.x * W, y: p.y * H });
  const hex = (h, a) => {
    // #rrggbb -> rgba()
    const n = parseInt(h.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  function polygonPath(pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
  }

  function drawHand(s, color, i, hueBias) {
    const tips = s.fingertips.map(toPx); // [thumb,index,middle,ring,pinky]
    const palm = toPx(s.palm);
    const stroke = CONFIG.STROKE_MIN + (CONFIG.STROKE_MAX - CONFIG.STROKE_MIN) * s.openness;
    const alpha = s.active; // fade the whole hand in/out with presence

    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // radial spokes: palm center -> each fingertip
    ctx.lineWidth = CONFIG.SPOKE_WIDTH;
    ctx.strokeStyle = hex(color, CONFIG.SPOKE_ALPHA * alpha);
    ctx.beginPath();
    for (const t of tips) {
      ctx.moveTo(palm.x, palm.y);
      ctx.lineTo(t.x, t.y);
    }
    ctx.stroke();

    // fingertip polygon: the interior is filled by the prismatic WebGL layer
    // (composited underneath via #prism); here we only draw the crisp outline.
    prism.render(tips, {
      id: i,
      active: s.active,
      openness: s.openness,
      pinch: s.pinch,
      height: s.height,
      velocity: s.velocity,
      hueBias, // two-hand hue convergence (computed in update)
    });
    polygonPath(tips);
    ctx.lineWidth = stroke;
    ctx.strokeStyle = hex(color, alpha);
    ctx.stroke();

    // pinch ring at the thumb–index midpoint; diameter = the pinch gap
    const thumb = toPx(s.thumb);
    const index = toPx(s.index);
    const mid = { x: (thumb.x + index.x) / 2, y: (thumb.y + index.y) / 2 };
    const gap = Math.hypot(thumb.x - index.x, thumb.y - index.y);
    const r = Math.max(CONFIG.RING_MIN_R, gap / 2);
    ctx.lineWidth = CONFIG.RING_STROKE;
    ctx.strokeStyle = hex(CONFIG.ACCENT, 0.85 * alpha);
    ctx.beginPath();
    ctx.arc(mid.x, mid.y, r, 0, Math.PI * 2);
    ctx.stroke();

    return tips;
  }

  function drawEcho(snapshots, color, velFactor) {
    const n = snapshots.length;
    for (let j = 0; j < n; j++) {
      const a = CONFIG.ECHO_ALPHA * ((j + 1) / (n + 1)) * velFactor;
      if (a < 0.01) continue;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = hex(color, a);
      polygonPath(snapshots[j]);
      ctx.stroke();
    }
  }

  function connect(a, b) {
    const pa = toPx(a.palm);
    const pb = toPx(b.palm);
    const d = Math.hypot(pa.x - pb.x, pa.y - pb.y) / Math.max(W, H);
    const t = Math.min(1, d / 0.6); // 0 = hands together, 1 = far apart
    const width = CONFIG.CONNECT_MAX_W + (CONFIG.CONNECT_MIN_W - CONFIG.CONNECT_MAX_W) * t;
    const alpha = Math.min(a.active, b.active) * (0.35 + 0.5 * (1 - t));
    const grad = ctx.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
    grad.addColorStop(0, hex(handColors[0], alpha));
    grad.addColorStop(1, hex(handColors[1], alpha));
    ctx.lineWidth = width;
    ctx.strokeStyle = grad;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
  }

  return {
    setHandColor(i, hex) { handColors[i] = hex; },

    // Tear down: drop the resize listener, dispose the prism GL layer, clear the
    // 2D canvas. Used by the landing hero so it leaves nothing behind on exit.
    dispose() {
      window.removeEventListener("resize", resize);
      prism.dispose();
      ctx.clearRect(0, 0, W, H);
    },

    /** @param {Array} hands  length-2 channel states from mapping.js */
    update(hands) {
      ctx.clearRect(0, 0, W, H);
      prism.beginFrame();

      const bothActive = hands[0].active > CONFIG.ACTIVE_THRESHOLD &&
                         hands[1].active > CONFIG.ACTIVE_THRESHOLD;

      // two-hand connector drawn first (underneath the shapes)
      if (bothActive) connect(hands[0], hands[1]);

      // When both hands are near each other, pull their prismatic hues toward a
      // shared value so the two fills feel like one connected field. hueBias is
      // the per-hand nudge (0 when apart / single hand).
      const hueBias = [0, 0];
      if (bothActive) {
        const pa = toPx(hands[0].palm);
        const pb = toPx(hands[1].palm);
        const d = Math.hypot(pa.x - pb.x, pa.y - pb.y) / Math.max(W, H);
        const closeness = Math.max(0, 1 - d / 0.4); // 1 together, 0 by ~40% span
        const h0 = hands[0].height, h1 = hands[1].height;
        const mean = (h0 + h1) / 2;
        // each hand's hue is height*HUE_HEIGHT; bias shifts it toward the mean
        hueBias[0] = (mean - h0) * 0.85 * closeness;
        hueBias[1] = (mean - h1) * 0.85 * closeness;
      }

      hands.forEach((s, i) => {
        const color = handColors[i];
        const hist = history[i];

        if (s.active > CONFIG.ACTIVE_THRESHOLD) {
          const velFactor = Math.min(1, s.velocity * CONFIG.ECHO_VEL_SCALE);
          if (hist.length) drawEcho(hist, color, velFactor);
          const tips = drawHand(s, color, i, hueBias[i]);
          hist.push(tips);
          while (hist.length > CONFIG.ECHO_FRAMES) hist.shift();
        } else if (hist.length) {
          // hand left frame: let echoes drain out over a few frames
          hist.shift();
          drawEcho(hist, color, 1);
        }
      });
    },
  };
}
