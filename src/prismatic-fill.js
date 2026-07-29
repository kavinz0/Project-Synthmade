// Prismatic hand fill — a dedicated WebGL layer that fills the fingertip
// polygon with a shifting iridescent (oil-slick / holographic) gradient.
//
// WHY ITS OWN CANVAS: the rest of the visuals are Canvas-2D (visuals.js). Rather
// than fight to get a shader into a 2D context, we composite a second,
// transparent WebGL canvas UNDER the 2D strokes (see z-index in style.css): the
// webcam shows through, the prism fills the palm polygon, and the crisp 2D
// geometry (spokes, outline, pinch ring) stays sharp on top.
//
// GESTURE MAPPING (build step 3): the pattern reacts to the hand —
//   velocity → animation speed   (fast motion shimmers fast, still = slow drift)
//   pinch    → pattern tightness (pinched = compressed/tight, open = broad/soft)
//   openness → saturation        (splayed = vivid rainbow, fist = muted toward gray)
//   height   → base hue rotation (raising the hand rotates the spectrum)
//   two hands close → hue ranges converge (passed in as params.hueBias)
//
// INTERFACE:
//   const prism = createPrismaticFill();
//   prism.beginFrame();                     // clear + advance clock, once per frame
//   prism.render(polygonPoints, params);    // fill one hand's polygon
//   // ...repeat render() per active hand...
// polygonPoints: array of {x,y} in CSS pixels (same space as visuals.js toPx).
// params: { id, active, openness, pinch, height, velocity, hueBias } — smoothed
//         hand state; `id` (0/1) selects the per-hand animation phase.

// ---- Tunable constants -----------------------------------------------------
const TUNING = {
  BASE_ALPHA: 0.72,   // peak opacity — translucent iridescent sheen, not a blob
  EDGE_SOFT: 1.55,    // >1 pulls the soft vignette inward from the bbox edge
  HUE_DRIFT: 0.12,    // continuous palette drift baked into the phase clock

  // velocity → speed: still hands still drift (floor); motion accelerates it
  SPEED_MIN: 0.3,
  SPEED_VEL: 2.0,
  VEL_CLAMP: 1.5,
  // pinch → spatial frequency (tightness). pinch=1 (touching) => tightest
  SCALE_MIN: 2.2,
  SCALE_PINCH: 4.0,
  // openness → saturation. fist keeps a little color so it never goes flat gray
  SAT_MIN: 0.2,
  SAT_OPEN: 0.8,
  // height → hue rotation amount (0..1 of a full palette turn)
  HUE_HEIGHT: 0.85,
};

const VERT_SRC = `
  attribute vec2 a_pos;   // clip-space position
  attribute vec2 a_uv;    // 0..1 across the polygon bounding box
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FRAG_SRC = `
  precision mediump float;
  varying vec2 v_uv;

  uniform float u_phase;   // per-hand animation clock (advances with velocity)
  uniform float u_alpha;   // overall opacity (presence)
  uniform float u_scale;   // pattern spatial frequency (tightness / pinch)
  uniform float u_sat;     // saturation (openness)
  uniform float u_hue;     // base hue rotation (height + two-hand blend)

  // Inigo Quilez cosine palette — smooth, non-garish rainbow.
  vec3 palette(float t) {
    vec3 a = vec3(0.5);
    vec3 b = vec3(0.5);
    vec3 c = vec3(1.0);
    vec3 d = vec3(0.00, 0.33, 0.67);
    return a + b * cos(6.28318 * (c * t + d));
  }

  // Cheap layered-sine "noise": a few octaves, no textures. Keeps it fast
  // enough for two hands without tanking the frame rate.
  float wave(vec2 p, float t, float scale) {
    float v = 0.0;
    v += sin(p.x * scale + t);
    v += sin(p.y * scale * 1.23 - t * 1.3);
    v += sin((p.x + p.y) * scale * 0.77 + t * 0.7);
    v += sin(length(p - 0.5) * scale * 2.6 - t * 1.5);
    return v * 0.25; // back to ~[-1,1]
  }

  void main() {
    float n = wave(v_uv, u_phase, u_scale);
    // spatial noise + continuous drift + height-driven rotation -> palette
    float hue = n * 0.5 + 0.5 + u_phase * ${TUNING.HUE_DRIFT.toFixed(3)} + u_hue;
    vec3 col = palette(hue);

    // openness -> saturation: desaturate toward luminance when the hand closes
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, u_sat);

    // soft radial fade so the fill melts toward the polygon border instead of
    // ending on a hard edge (bbox-space vignette; good enough for a soft look)
    float d = length(v_uv - 0.5) * ${TUNING.EDGE_SOFT.toFixed(3)};
    float edge = smoothstep(1.0, 0.35, d);

    gl_FragColor = vec4(col, u_alpha * edge);
  }
`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error("prism shader compile failed: " + log);
  }
  return sh;
}

export function createPrismaticFill(opts = {}) {
  // Own transparent canvas. By default it's inserted just after the webcam in
  // #app so it sits UNDER the 2D stage (z-index handled in CSS via #prism). The
  // landing page reuses this renderer by passing its own { container, id } so
  // the same shader drives the ambient hero background without id collisions.
  const canvas = document.createElement("canvas");
  canvas.id = opts.id || "prism";
  canvas.classList.add("prism-layer");
  if (opts.container) {
    opts.container.appendChild(canvas);
  } else {
    const host = document.getElementById("app") || document.body;
    const webcam = document.getElementById("webcam");
    if (webcam && webcam.nextSibling) host.insertBefore(canvas, webcam.nextSibling);
    else host.appendChild(canvas);
  }

  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: false,
    antialias: true,
    depth: false,
  });
  if (!gl) {
    console.warn("[prism] WebGL unavailable — prismatic fill disabled");
    return { beginFrame() {}, render() {}, resize() {}, dispose() {} };
  }

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error("prism program link failed: " + gl.getProgramInfoLog(prog));
  }
  gl.useProgram(prog);

  const a_pos = gl.getAttribLocation(prog, "a_pos");
  const a_uv = gl.getAttribLocation(prog, "a_uv");
  const u_phase = gl.getUniformLocation(prog, "u_phase");
  const u_alpha = gl.getUniformLocation(prog, "u_alpha");
  const u_scale = gl.getUniformLocation(prog, "u_scale");
  const u_sat = gl.getUniformLocation(prog, "u_sat");
  const u_hue = gl.getUniformLocation(prog, "u_hue");

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const STRIDE = 4 * 4; // 4 floats * 4 bytes: [x, y, u, v]
  gl.enableVertexAttribArray(a_pos);
  gl.vertexAttribPointer(a_pos, 2, gl.FLOAT, false, STRIDE, 0);
  gl.enableVertexAttribArray(a_uv);
  gl.vertexAttribPointer(a_uv, 2, gl.FLOAT, false, STRIDE, 2 * 4);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let W = 0, H = 0, dpr = 1;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener("resize", resize);

  // Per-hand animation clocks. We accumulate phase = Σ dt·speed rather than
  // multiplying a global clock by speed, so changing velocity smoothly changes
  // the shimmer RATE without the pattern jumping.
  const phases = [0, 0];
  let lastT = performance.now();
  let frameDt = 0;

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // Interleaved vertex scratch: triangle fan = center + 5 tips + closing tip.
  // 7 verts * 4 floats.
  const verts = new Float32Array(7 * 4);

  function beginFrame() {
    const now = performance.now();
    frameDt = Math.min(0.05, (now - lastT) / 1000); // cap dt to avoid jumps
    lastT = now;
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /**
   * Fill one hand's fingertip polygon with the prismatic gradient.
   * @param {Array<{x:number,y:number}>} pts  fingertip pixel coords (5 pts)
   * @param {object} params  smoothed hand state (gesture mapping arrives later)
   */
  function render(pts, params = {}) {
    if (!pts || pts.length < 3) return;

    // bounding box for UV mapping + centroid for the triangle fan
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cx = 0, cy = 0;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      cx += p.x; cy += p.y;
    }
    cx /= pts.length; cy /= pts.length;
    const spanX = Math.max(1e-3, maxX - minX);
    const spanY = Math.max(1e-3, maxY - minY);

    // pixel -> clip space (flip Y); pixel -> bbox UV
    const toClipUV = (x, y, i) => {
      verts[i]     = (x / W) * 2 - 1;
      verts[i + 1] = 1 - (y / H) * 2;
      verts[i + 2] = (x - minX) / spanX;
      verts[i + 3] = (y - minY) / spanY;
    };

    // fan: [center, t0, t1, t2, t3, t4, t0]
    toClipUV(cx, cy, 0);
    for (let k = 0; k < 5; k++) toClipUV(pts[k].x, pts[k].y, (k + 1) * 4);
    toClipUV(pts[0].x, pts[0].y, 6 * 4);

    // ---- gesture -> uniforms -------------------------------------------------
    const id = params.id === 1 ? 1 : 0;
    const active = clamp01(params.active ?? 1);
    const alpha = TUNING.BASE_ALPHA * active;
    if (alpha <= 0.001) return;

    const openness = clamp01(params.openness ?? 1);
    const pinch = clamp01(params.pinch ?? 0);
    const height = clamp01(params.height ?? 0.5);
    const velocity = Math.max(0, params.velocity ?? 0);
    const hueBias = params.hueBias ?? 0;

    // velocity -> speed (still hands keep a gentle drift floor)
    const speed = TUNING.SPEED_MIN +
      Math.min(velocity, TUNING.VEL_CLAMP) * TUNING.SPEED_VEL;
    phases[id] += frameDt * speed;

    // pinch -> tightness, openness -> saturation, height(+blend) -> hue
    const scale = TUNING.SCALE_MIN + pinch * TUNING.SCALE_PINCH;
    const sat = TUNING.SAT_MIN + openness * TUNING.SAT_OPEN;
    const hue = height * TUNING.HUE_HEIGHT + hueBias;

    gl.uniform1f(u_phase, phases[id]);
    gl.uniform1f(u_alpha, alpha);
    gl.uniform1f(u_scale, scale);
    gl.uniform1f(u_sat, sat);
    gl.uniform1f(u_hue, hue);

    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, 7);
  }

  return {
    beginFrame,
    render,
    resize,
    dispose() {
      window.removeEventListener("resize", resize);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      canvas.remove();
    },
  };
}
