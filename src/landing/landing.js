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

      <section class="l-step" data-step="1">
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
        <button class="l-ghost" data-action="back">← Back</button>
      </section>
    </div>

    <div class="l-dots">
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

  const osc = (t, freq, phase = 0) => 0.5 + 0.5 * Math.sin(t * freq + phase);
  function heroLoop() {
    if (!running) return;
    const t = (performance.now() - t0) / 1000;
    // two hands drifting gently, breathing open/closed, occasionally pinching —
    // an idle "performance" that shows the app's look in motion
    // kept toward the lower third and outer edges so the hands frame the
    // centered copy rather than drifting across it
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
    heroVisuals.update([left, right]);
    rafId = requestAnimationFrame(heroLoop);
  }
  heroLoop();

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
  }
  goto(0);

  root.querySelector('[data-action="start"]').addEventListener("click", () => goto(1));
  root.querySelector('[data-action="back"]').addEventListener("click", () => goto(0));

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
