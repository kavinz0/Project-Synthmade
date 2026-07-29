// Landing page — the product intro that replaces the old "Enter" button.
//
// Flow (this build): STEP 1 hero -> STEP 3 mode selection -> transition into the
// live app in the chosen mode. STEP 2 (gesture tutorial) and STEP 4 (friendly
// permission pre-prompt) are added next; the step machinery and progress dots
// here are built to have the tutorial spliced in between without restructuring.
//
// It reuses the REAL renderer (visuals.js + prismatic-fill.js) for the ambient
// hero background, fed scripted `mockHand` states — so the intro looks exactly
// like the app before the camera is ever requested.

import "./landing.css";
import { createVisuals } from "../visuals.js";
import { mockHand } from "./mock-hand.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Order of the modes shown as cards. Vocal was permanently removed earlier, so
// only the two real audio-engine modes are offered.
const MODES = [
  {
    id: "instrument",
    name: "Instrument",
    desc: "Two hands, two independent synths. Play melodies and pads side by side.",
  },
  {
    id: "orchestral",
    name: "Orchestral",
    desc: "One hand low, one hand high — conduct a whole sampled ensemble.",
  },
];

// Gesture tutorial (STEP 2). Each entry both labels a card and scripts a scene
// for the shared hero renderer via `build(gt)` — returning the length-2 hand
// state array (an inactive placeholder fills the unused channel). `gt` is the
// seconds elapsed since this gesture became active, so each scene loops on its
// own clock. All motion is centered so the demo hand sits above the cards.
const OFF = { active: 0 }; // inactive channel placeholder
const oscN = (t, f, p = 0) => 0.5 + 0.5 * Math.sin(t * f + p); // 0..1
const GESTURES = [
  {
    name: "Raise & lower",
    maps: "Pitch",
    caption: "Raise or lower a hand to move up and down the scale.",
    build: (gt) => {
      const cy = 0.44 - 0.2 * Math.sin(gt * 1.3);
      const A = mockHand({
        handedness: "Right", cx: 0.5, cy,
        openness: 0.72, pinch: 0.05,
        velocity: 0.2 + 0.35 * Math.abs(Math.cos(gt * 1.3)),
        scale: 1.5,
      });
      return [A, OFF];
    },
  },
  {
    name: "Pinch",
    maps: "Filter",
    caption: "Pinch thumb and index together to sweep the filter open and shut.",
    build: (gt) => {
      const A = mockHand({
        handedness: "Right", cx: 0.5, cy: 0.44,
        openness: 0.55, pinch: oscN(gt, 1.7),
        velocity: 0.1, scale: 1.5,
      });
      return [A, OFF];
    },
  },
  {
    name: "Open & fist",
    maps: "Timbre",
    caption: "Splay your fingers or close a fist to morph the tone's character.",
    build: (gt) => {
      const A = mockHand({
        handedness: "Right", cx: 0.5, cy: 0.44,
        openness: oscN(gt, 1.15), pinch: 0.05,
        velocity: 0.12, scale: 1.5,
      });
      return [A, OFF];
    },
  },
  {
    name: "Two hands",
    maps: "Connect",
    caption: "Bring both hands close — they link and blend into one shared field.",
    build: (gt) => {
      const spread = 0.07 + 0.13 * oscN(gt, 0.9);
      const common = { cy: 0.44, openness: 0.7, pinch: 0.08, velocity: 0.12, scale: 1.3 };
      const L = mockHand({ handedness: "Left", cx: 0.5 - spread, ...common });
      const R = mockHand({ handedness: "Right", cx: 0.5 + spread, ...common });
      return [L, R];
    },
  },
];
const GESTURE_SECS = 4.2; // dwell time before auto-advancing to the next gesture

export function createLanding({ onSelectMode }) {
  const root = document.createElement("div");
  root.className = "landing";
  root.innerHTML = `
    <div class="hero-viz"></div>
    <div class="l-scrim"></div>

    <div class="l-steps">
      <section class="l-step" data-step="0">
        <span class="l-eyebrow">Project Synthmade</span>
        <h1 class="l-title">Play music<br>with your hands</h1>
        <p class="l-tag">A webcam instrument. Raise, pinch, and open your hands to shape sound in the air — no controllers, no keys.</p>
        <button class="l-cta" data-action="start">Get Started</button>
      </section>

      <section class="l-step l-step--tutorial" data-step="1">
        <div class="l-head">
          <h2>How to play</h2>
          <p>Four gestures shape the sound. Watch each one on the hand above.</p>
        </div>
        <div class="l-tut-spacer"></div>
        <p class="l-caption" data-role="caption"></p>
        <div class="l-gestures">
          ${GESTURES.map(
            (g, i) => `
            <button class="l-gesture" data-gesture="${i}" aria-label="${g.name}">
              <span class="l-gesture-name">${g.name}</span>
              <span class="l-gesture-map">${g.maps}</span>
            </button>`
          ).join("")}
        </div>
        <div class="l-nav">
          <button class="l-ghost" data-action="tut-back">← Back</button>
          <button class="l-cta l-cta--sm" data-action="tut-next">Continue →</button>
        </div>
      </section>

      <section class="l-step" data-step="2">
        <div class="l-head">
          <h2>Choose your mode</h2>
          <p>Pick how you want to play. You can change instruments and settings once you're in.</p>
        </div>
        <div class="l-cards">
          ${MODES.map(
            (m) => `
            <button class="l-card" data-mode="${m.id}" aria-label="${m.name}">
              <div class="l-card-preview"></div>
              <p class="l-card-name">${m.name}</p>
              <p class="l-card-desc">${m.desc}</p>
              <div class="l-card-go">Enter →</div>
            </button>`
          ).join("")}
        </div>
        <div class="l-status" data-role="status"></div>
        <button class="l-ghost" data-action="modes-back">← Back</button>
      </section>
    </div>

    <div class="l-dots">
      <span class="l-dot"></span>
      <span class="l-dot"></span>
      <span class="l-dot"></span>
    </div>
  `;
  document.body.appendChild(root);

  // ---- Ambient hero background: real renderer, scripted hands ---------------
  const heroViz = root.querySelector(".hero-viz");
  const heroCanvas = document.createElement("canvas");
  heroCanvas.className = "prism-layer hero-stage";
  heroViz.appendChild(heroCanvas);

  const heroVisuals = createVisuals(heroCanvas, {
    prism: { container: heroViz, id: "hero-prism" },
  });
  heroVisuals.setHandColor(0, "#7cf5d0"); // cool (left)
  heroVisuals.setHandColor(1, "#ffb27c"); // warm (right)

  let rafId = 0;
  let running = true;
  const t0 = performance.now();

  // Which choreography the shared renderer plays:
  //   "ambient"  — two hands framing the hero/mode copy (steps 0 & 2)
  //   "tutorial" — one big centered hand performing the highlighted gesture (step 1)
  let heroPhase = "ambient";
  let gIndex = 0;                 // active tutorial gesture
  let gStart = performance.now(); // when it became active (per-gesture clock)

  const osc = (t, freq, phase = 0) => 0.5 + 0.5 * Math.sin(t * freq + phase);

  // The idle "performance" for the hero + mode steps: two hands drifting gently
  // toward the lower/outer edges so they frame rather than cross the copy.
  const ambientHands = (t) => {
    const left = mockHand({
      handedness: "Left",
      cx: 0.2 + Math.sin(t * 0.5) * 0.04,
      cy: 0.82 + Math.sin(t * 0.42) * 0.08,
      openness: 0.45 + 0.5 * osc(t, 0.6),
      pinch: 0.5 * osc(t, 0.9, 1.2),
      velocity: 0.15 + 0.25 * Math.abs(Math.sin(t * 0.42)),
      scale: 1.05,
    });
    const right = mockHand({
      handedness: "Right",
      cx: 0.8 + Math.sin(t * 0.46 + 1.1) * 0.04,
      cy: 0.8 + Math.sin(t * 0.52 + 2.0) * 0.09,
      openness: 0.45 + 0.5 * osc(t, 0.5, 2.0),
      pinch: 0.5 * osc(t, 0.7, 0.4),
      velocity: 0.15 + 0.25 * Math.abs(Math.cos(t * 0.52)),
      scale: 1.05,
    });
    return [left, right];
  };

  function heroLoop() {
    if (!running) return;
    const now = performance.now();
    let states;
    if (heroPhase === "tutorial") {
      // auto-advance through the gestures, keeping the cards + caption in sync
      if ((now - gStart) / 1000 > GESTURE_SECS) {
        setGesture((gIndex + 1) % GESTURES.length);
      }
      states = GESTURES[gIndex].build((now - gStart) / 1000);
    } else {
      states = ambientHands((now - t0) / 1000);
    }
    heroVisuals.update(states);
    rafId = requestAnimationFrame(heroLoop);
  }
  heroLoop();

  // ---- Tutorial card / caption sync -----------------------------------------
  const gestureEls = [...root.querySelectorAll("[data-gesture]")];
  const captionEl = root.querySelector('[data-role="caption"]');
  function setGesture(i) {
    gIndex = i;
    gStart = performance.now();
    gestureEls.forEach((el, k) => el.classList.toggle("on", k === i));
    if (captionEl) captionEl.textContent = GESTURES[i].caption;
  }
  gestureEls.forEach((el, k) => el.addEventListener("click", () => setGesture(k)));
  setGesture(0);

  // ---- Step navigation ------------------------------------------------------
  const steps = [...root.querySelectorAll(".l-step")];
  const dots = [...root.querySelectorAll(".l-dot")];
  let stepIndex = 0;

  function goto(i) {
    stepIndex = Math.max(0, Math.min(steps.length - 1, i));
    root.dataset.step = stepIndex; // lets CSS dim the hero on denser steps
    steps.forEach((s, k) => {
      s.classList.toggle("active", k === stepIndex);
      s.classList.toggle("past", k < stepIndex);
    });
    dots.forEach((d, k) => d.classList.toggle("active", k === stepIndex));
    // step 1 is the gesture tutorial — run the demo choreography there, and
    // restart it from the first gesture each time the step is entered.
    if (stepIndex === 1) {
      heroPhase = "tutorial";
      setGesture(0);
    } else {
      heroPhase = "ambient";
    }
  }

  root.querySelector('[data-action="start"]').addEventListener("click", () => goto(1));
  root.querySelector('[data-action="tut-back"]').addEventListener("click", () => goto(0));
  root.querySelector('[data-action="tut-next"]').addEventListener("click", () => goto(2));
  root.querySelector('[data-action="modes-back"]').addEventListener("click", () => goto(1));

  goto(0);

  const statusEl = root.querySelector('[data-role="status"]');
  const setStatus = (msg, isError = false) => {
    statusEl.textContent = msg || "";
    statusEl.classList.toggle("error", isError);
  };

  // ---- Mode pick -> boot the app -> transition out --------------------------
  let picking = false;
  async function pick(mode) {
    if (picking) return;
    picking = true;
    root.classList.add("busy");
    root.querySelector(`[data-mode="${mode}"]`)?.classList.add("selected");
    setStatus("Starting…");
    try {
      // Called synchronously from the click so the user gesture still counts
      // for AudioContext + camera. Resolves once the app is live.
      await onSelectMode(mode);
      // success — fade the landing away to reveal the running app
      root.classList.add("leaving");
      await wait(620);
      destroy();
    } catch (err) {
      console.error("[landing] failed to start:", err);
      picking = false;
      root.classList.remove("busy");
      root.querySelector(`[data-mode="${mode}"]`)?.classList.remove("selected");
      setStatus((err && err.message) || "Couldn't start. Please try again.", true);
    }
  }

  root.querySelectorAll("[data-mode]").forEach((card) => {
    card.addEventListener("click", () => pick(card.dataset.mode));
  });

  function destroy() {
    running = false;
    cancelAnimationFrame(rafId);
    heroVisuals.dispose();
    root.remove();
  }

  return { destroy, goto };
}
