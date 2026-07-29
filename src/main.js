import { createHandTracker } from "./hand-tracking.js";
import { deriveFeatures, createHandChannel, KEYS } from "./mapping.js";
import { createVisuals } from "./visuals.js";
import { createAudioEngine, AUDIO_CONFIG } from "./audio-engine.js";
import { createLanding } from "./landing/landing.js";

const canvas = document.getElementById("stage");
const video = document.getElementById("webcam");
const statusEl = document.getElementById("status");
const hintEl = document.getElementById("hint");
const panel = document.getElementById("panel");

const setStatus = (t) => (statusEl.textContent = t);

// Channel 0 tracks the Left hand, channel 1 the Right, so identities stay
// stable frame-to-frame (MediaPipe can reorder the results array).
const channels = [createHandChannel(), createHandChannel()];
let visuals = null;
let audio = null;
let lastT = performance.now();
let lastHandCount = -1;

// Single source of truth for control-panel state. UI wiring reads/writes this
// rather than each control tracking its own disconnected flags.
const uiState = {
  mode: "instrument", // 'instrument' | 'orchestral'
  muted: false,
  panelIdle: false,
};

function assignByHandedness(hands) {
  const slots = [null, null]; // [Left, Right]
  for (const h of hands) {
    const idx = h.handedness === "Left" ? 0 : 1;
    if (!slots[idx]) slots[idx] = h;
  }
  // resolve collisions (two hands labelled the same) into any free slot
  for (const h of hands) {
    if (slots[0] === h || slots[1] === h) continue;
    if (!slots[0]) slots[0] = h;
    else if (!slots[1]) slots[1] = h;
  }
  return slots;
}

function onResults(hands, now) {
  const dt = (now - lastT) / 1000;
  lastT = now;

  if (hands.length !== lastHandCount) {
    lastHandCount = hands.length;
    console.log(`[hands] tracking ${hands.length} hand(s)`,
      hands.map((h) => h.handedness));
  }

  const aspect = window.innerWidth / window.innerHeight;
  const assigned = assignByHandedness(hands);

  const states = channels.map((ch, i) => {
    const hand = assigned[i];
    const feat = hand ? deriveFeatures(hand, aspect) : null;
    return ch.update(feat, dt);
  });

  visuals.update(states);
  audio?.update(states);
}

function setupPanel() {
  const instruments = audio.instruments;
  const ens = audio.ensembles;

  // small helper: restart a one-shot CSS animation by toggling its class
  const restartAnim = (el, cls) => {
    el.classList.remove(cls);
    void el.offsetWidth; // force reflow so the animation re-fires
    el.classList.add(cls);
  };

  // --- Per-hand instrument selectors -----------------------------------------
  const optionsHtml = (selectedId) =>
    instruments
      .map((it) => `<option value="${it.id}"${it.id === selectedId ? " selected" : ""}>${it.name}</option>`)
      .join("");

  const wireInstrument = (elId, handIndex) => {
    const sel = document.getElementById(elId);
    sel.innerHTML = optionsHtml(audio.instrumentOf(handIndex));
    const applyColor = (id) => {
      const it = instruments.find((x) => x.id === id);
      if (it) visuals.setHandColor(handIndex, it.color);
    };
    applyColor(audio.instrumentOf(handIndex));
    sel.addEventListener("change", (e) => {
      audio.setInstrument(handIndex, e.target.value);
      applyColor(e.target.value);
      restartAnim(sel, "pulse"); // brief pulse acknowledging the swap
    });
  };
  wireInstrument("inst-left", 0);
  wireInstrument("inst-right", 1);

  // --- Mode: segmented control (Instrument | Orchestral) ---------------------
  const seg = document.getElementById("mode-seg");
  const segBtns = [...seg.querySelectorAll(".seg-btn")];
  const instControls = document.getElementById("inst-controls");
  const orchControls = document.getElementById("orch-controls");
  const flash = document.getElementById("mode-flash");

  const paintHandColors = (m) => {
    if (m === "orchestral") {
      // hand colors reflect the fixed ensembles (Left=Low, Right=High)
      visuals.setHandColor(0, ens.low.color);
      visuals.setHandColor(1, ens.high.color);
    } else {
      // restore colors from each hand's currently selected instrument
      const colorFor = (id) => instruments.find((x) => x.id === id)?.color;
      visuals.setHandColor(0, colorFor(audio.instrumentOf(0)));
      visuals.setHandColor(1, colorFor(audio.instrumentOf(1)));
    }
  };

  const reflectMode = (m) => {
    seg.dataset.mode = m; // CSS slides the thumb from this attribute
    segBtns.forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
    instControls.classList.toggle("hidden", m !== "instrument");
    orchControls.classList.toggle("hidden", m !== "orchestral");
    paintHandColors(m);
  };

  const applyMode = (m) => {
    if (m === uiState.mode) return;
    uiState.mode = m;
    audio.setMode(m);
    reflectMode(m);
    restartAnim(flash, "play"); // a light sweep marks the bigger context change
  };
  segBtns.forEach((b) => b.addEventListener("click", () => applyMode(b.dataset.mode)));

  document
    .getElementById("harmony")
    .addEventListener("change", (e) => audio.setHarmony(e.target.checked));

  // --- Scale / key / volume / mute -------------------------------------------
  const keySel = document.getElementById("key");
  keySel.innerHTML = KEYS.map(
    (k) => `<option value="${k}"${k === AUDIO_CONFIG.rootKey ? " selected" : ""}>${k}</option>`
  ).join("");

  document.getElementById("scale").addEventListener("change", (e) => audio.setScale(e.target.value));
  keySel.addEventListener("change", (e) => audio.setKey(e.target.value));
  document.getElementById("vol").addEventListener("input", (e) => audio.setVolume(+e.target.value));

  const muteBtn = document.getElementById("mute");
  muteBtn.addEventListener("click", () => {
    uiState.muted = !uiState.muted;
    audio.setMuted(uiState.muted);
    muteBtn.textContent = uiState.muted ? "Unmute" : "Mute";
    muteBtn.classList.toggle("on", uiState.muted);
  });

  // --- Auto-hide: recede during play, return on movement ---------------------
  const panelToggle = document.getElementById("panel-toggle");
  const IDLE_MS = 3800;
  let idleTimer = null;
  let pointerInPanel = false;

  const showPanel = () => {
    panel.classList.remove("idle");
    document.body.classList.remove("panel-idle");
    uiState.panelIdle = false;
  };
  const hidePanel = () => {
    if (pointerInPanel) return; // never hide out from under the cursor
    panel.classList.add("idle");
    document.body.classList.add("panel-idle");
    uiState.panelIdle = true;
  };
  const resetIdle = () => {
    showPanel();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(hidePanel, IDLE_MS);
  };
  window.addEventListener("mousemove", resetIdle);
  window.addEventListener("touchstart", resetIdle, { passive: true });
  panel.addEventListener("mouseenter", () => { pointerInPanel = true; clearTimeout(idleTimer); showPanel(); });
  panel.addEventListener("mouseleave", () => { pointerInPanel = false; resetIdle(); });
  panelToggle.addEventListener("click", resetIdle);

  // reveal the panel and arm the idle timer
  reflectMode(uiState.mode);
  panel.classList.remove("hidden");
  resetIdle();

  setupDebugOverlay();
}

// Live diagnostic overlay: press "D" to toggle. Shows the audio context state,
// scheduler lookAhead, current mode, and how many voices are actually sounding
// — enough to spot a stuck context, a runaway voice count, or a mode that
// failed to idle its engine.
function setupDebugOverlay() {
  const el = document.getElementById("debug");
  let on = false;
  window.addEventListener("keydown", (e) => {
    if (e.key === "d" || e.key === "D") {
      on = !on;
      el.classList.toggle("hidden", !on);
    }
  });
  const tick = () => {
    if (on && audio) {
      const d = audio.debugInfo();
      const lines = [
        `mode        ${uiState.mode}`,
        `ctx         ${d.ctxState}`,
        `lookAhead   ${d.lookAhead}s`,
        `note voices ${d.activeVoices}`,
        `orch ready  ${d.orchestralReady}`,
      ];
      el.textContent = lines.join("\n");
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Boot the live app directly into `mode` (chosen on the landing page). Runs
// inside the landing's mode-card click, so the AudioContext + camera still see
// a valid user gesture. Throws on failure so the landing can show a retry.
async function start(mode = "instrument") {
  uiState.mode = mode;

  // Create + resume audio inside the user gesture (required by browsers).
  audio = createAudioEngine({ onStatus: setStatus });
  await audio.start();
  audio.setMode(mode); // land directly in the selected mode (loads samples if orchestral)

  visuals = createVisuals(canvas);
  setupPanel(); // reflectMode(uiState.mode) paints the UI for the chosen mode
  lastT = performance.now();

  // hint fades in on start, then out after a few seconds
  requestAnimationFrame(() => hintEl.classList.add("show"));
  setTimeout(() => { hintEl.classList.remove("show"); hintEl.classList.add("faded"); }, 7000);

  // Camera comes last. If it's denied this rejects, and the landing surfaces it.
  await createHandTracker({ video, onStatus: setStatus, onResults });
}

// The landing page owns the intro + mode choice, then hands off to start().
createLanding({ onSelectMode: start });
