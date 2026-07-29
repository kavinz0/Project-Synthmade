import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";

const WASM_PATH =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// MediaPipe hand landmark indices we care about elsewhere.
export const LM = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_TIP: 8,
  MIDDLE_TIP: 12,
  RING_TIP: 16,
  PINKY_TIP: 20,
};

// Bones to draw for a nice skeleton overlay.
export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/**
 * Sets up the webcam and MediaPipe HandLandmarker, then runs a detection loop.
 * Calls `onResults(hands, timestamp)` every animation frame, where `hands` is an
 * array (0..2) of { landmarks, handedness }. Landmarks are normalized [0..1].
 *
 * Coordinates are mirrored (x -> 1-x) so they match the mirrored webcam view,
 * which makes the interaction feel natural.
 */
export async function createHandTracker({ video, onResults, onStatus }) {
  onStatus?.("Requesting camera…");

  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    audio: false,
  });
  // Best-effort: ask the camera for auto-exposure so the feed isn't dark.
  // Not all devices/browsers support these, so failures are ignored.
  const track = stream.getVideoTracks()[0];
  try {
    await track.applyConstraints({ advanced: [{ exposureMode: "continuous" }] });
  } catch {
    /* unsupported — ignore */
  }

  video.srcObject = stream;
  await video.play();

  onStatus?.("Loading hand model…");

  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
  const landmarker = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });

  onStatus?.("Tracking — show your hands ✋");

  let lastVideoTime = -1;
  let running = true;
  let lastHands = [];

  function tick() {
    if (!running) return;
    const now = performance.now();

    // Only run the (expensive) detector on genuinely new camera frames, but
    // keep feeding the last-known hands to the render loop every frame so the
    // visuals stay smooth between detections.
    if (video.currentTime !== lastVideoTime && video.readyState >= 2) {
      lastVideoTime = video.currentTime;
      const result = landmarker.detectForVideo(video, now);
      lastHands = (result.landmarks || []).map((landmarks, i) => ({
        landmarks: landmarks.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })),
        handedness: result.handednesses?.[i]?.[0]?.categoryName ?? "Unknown",
      }));
    }

    onResults(lastHands, now);
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);

  return {
    stop() {
      running = false;
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
