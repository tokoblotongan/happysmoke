import { useEffect, useRef, useState, useCallback } from 'react';
import {
  HandLandmarker,
  FaceLandmarker,
  FilesetResolver,
} from '@mediapipe/tasks-vision';

const WASM_VERSION = '0.10.14';
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${WASM_VERSION}/wasm`;

const HAND_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const FACE_INTERVAL_MS = 1500;
const MOUTH_CACHE_MS = 4000;
const TIMING_WINDOW = 30;
const CIG_SMOOTH_RATE = 18;

export type DelegateType = 'GPU' | 'CPU';
export type TrackingMode = 'NORMAL' | 'EMBUS';
export type MouthSource = 'langsung' | 'tersimpan';

export interface HandPoint {
  x: number;
  y: number;
}
export type HandLandmarks = HandPoint[];

export interface FaceInfo {
  mouthCenter: HandPoint | null;
}

export interface CigarettePose {
  anchor: HandPoint;
  angle: number;
  palm: number;
}

export interface TrackingState {
  hand: HandLandmarks | null;
  face: FaceInfo | null;
  fps: number;
  handDetected: boolean;
  faceDetected: boolean;
  ratio: number | null;
  pinch: boolean;
  pinchReason: string | null;
  filterTipDist: number | null;
  mouthDist: number | null;
  anchorMouthDist: number | null;
  mouthSource: MouthSource | null;
  handDelegate: DelegateType | null;
  faceDelegate: DelegateType | null;
  loadingModels: boolean;
  videoWidth: number | null;
  videoHeight: number | null;
  handDetectMs: number | null;
  faceDetectMs: number | null;
  error: string | null;
}

export interface UseTrackingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  delegate: DelegateType;
  mode: TrackingMode;
  faceEnabled: boolean;
  threshold: number;
  requireRingPinky: boolean;
  flipDirection: boolean;
  showHandPoints: boolean;
  onDraw: (ctx: CanvasRenderingContext2D, state: DrawState) => void;
}

export interface DrawState {
  hand: HandLandmarks | null;
  face: FaceInfo | null;
  pinch: boolean;
  cigarette: CigarettePose | null;
  hideCigarette: boolean;
  threshold: number;
  requireRingPinky: boolean;
  flipDirection: boolean;
  showHandPoints: boolean;
}

function dist(a: HandPoint, b: HandPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function avg(pts: HandPoint[]): HandPoint {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}

function pushSample(samples: number[], value: number): number {
  samples.push(value);
  if (samples.length > TIMING_WINDOW) {
    samples.shift();
  }
  let sum = 0;
  for (const s of samples) {
    sum += s;
  }
  return sum / samples.length;
}

/** Rata-rata titik 6,7,10,11 = jangkar rokok */
export function cigaretteAnchor(lm: HandLandmarks): HandPoint {
  return avg([lm[6], lm[7], lm[10], lm[11]]);
}

/** Arah jari: dari rata-rata 5,9 ke rata-rata 8,12 */
export function fingerDirection(lm: HandLandmarks): HandPoint {
  const a = avg([lm[5], lm[9]]);
  const b = avg([lm[8], lm[12]]);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

/**
 * Arah rokok TEGAK LURUS terhadap arah jari.
 * Mengembalikan vektor satuan.
 */
export function cigaretteDirection(lm: HandLandmarks, flip: boolean): HandPoint {
  const f = fingerDirection(lm);
  // tegak lurus: (-fy, fx)
  let dx = -f.y;
  let dy = f.x;
  if (flip) {
    dx = -dx;
    dy = -dy;
  }
  return { x: dx, y: dy };
}

export function useTracking(opts: UseTrackingOptions) {
  const {
    videoRef,
    canvasRef,
    delegate,
    mode,
    faceEnabled,
    threshold,
    requireRingPinky,
    flipDirection,
    showHandPoints,
    onDraw,
  } = opts;

  const [state, setState] = useState<TrackingState>({
    hand: null,
    face: null,
    fps: 0,
    handDetected: false,
    faceDetected: false,
    ratio: null,
    pinch: false,
    pinchReason: null,
    filterTipDist: null,
    mouthDist: null,
    anchorMouthDist: null,
    mouthSource: null,
    handDelegate: null,
    faceDelegate: null,
    loadingModels: false,
    videoWidth: null,
    videoHeight: null,
    handDetectMs: null,
    faceDetectMs: null,
    error: null,
  });

  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const handDelegateRef = useRef<DelegateType | null>(null);
  const faceDelegateRef = useRef<DelegateType | null>(null);
  const loadedDelegateRef = useRef<DelegateType | null>(null);
  const loadingModelsRef = useRef(false);
  const modelLoadIdRef = useRef(0);

  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const runningRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const lastLoopTimeRef = useRef<number | null>(null);
  const lastFaceRunTimeRef = useRef(0);

  const pinchFramesRef = useRef(0);
  const pinchActiveRef = useRef(false);
  const targetCigRef = useRef<CigarettePose | null>(null);
  const smoothedCigRef = useRef<CigarettePose | null>(null);

  const lastDebugUpdateRef = useRef(0);
  const fpsCounterRef = useRef({ frames: 0, last: performance.now() });

  const delegateRef = useRef(delegate);
  const modeRef = useRef(mode);
  const faceToggleRef = useRef(faceEnabled);
  const thresholdRef = useRef(threshold);
  const requireRingPinkyRef = useRef(requireRingPinky);
  const flipDirectionRef = useRef(flipDirection);
  const showHandPointsRef = useRef(showHandPoints);

  const lastMouthRef = useRef<{ pos: HandPoint; time: number } | null>(null);
  const handSamplesRef = useRef<number[]>([]);
  const faceSamplesRef = useRef<number[]>([]);
  const handAvgMsRef = useRef<number | null>(null);
  const faceAvgMsRef = useRef<number | null>(null);

  const frameDataRef = useRef<{
    hand: HandLandmarks | null;
    face: FaceInfo | null;
    faceLive: boolean;
    mouthSource: MouthSource | null;
    ratio: number | null;
    pinch: boolean;
    pinchReason: string | null;
    filterTipDist: number | null;
    mouthDist: number | null;
    anchorMouthDist: number | null;
    videoWidth: number | null;
    videoHeight: number | null;
  }>({
    hand: null,
    face: null,
    faceLive: false,
    mouthSource: null,
    ratio: null,
    pinch: false,
    pinchReason: null,
    filterTipDist: null,
    mouthDist: null,
    anchorMouthDist: null,
    videoWidth: null,
    videoHeight: null,
  });

  const resetHandState = useCallback(() => {
    frameDataRef.current.hand = null;
    frameDataRef.current.ratio = null;
    frameDataRef.current.pinch = false;
    frameDataRef.current.pinchReason = null;
    frameDataRef.current.filterTipDist = null;
    frameDataRef.current.mouthDist = null;
    frameDataRef.current.anchorMouthDist = null;
    pinchActiveRef.current = false;
    pinchFramesRef.current = 0;
    targetCigRef.current = null;
    smoothedCigRef.current = null;
  }, []);

  const resetMouthState = useCallback(() => {
    lastMouthRef.current = null;
    frameDataRef.current.face = null;
    frameDataRef.current.faceLive = false;
    frameDataRef.current.mouthSource = null;
    frameDataRef.current.mouthDist = null;
    frameDataRef.current.anchorMouthDist = null;
  }, []);

  useEffect(() => {
    modeRef.current = mode;
    if (mode === 'EMBUS') {
      resetHandState();
      handSamplesRef.current = [];
      handAvgMsRef.current = null;
    } else {
      lastFaceRunTimeRef.current = 0;
      if (!faceToggleRef.current) {
        resetMouthState();
        faceSamplesRef.current = [];
        faceAvgMsRef.current = null;
      }
    }
  }, [mode, resetHandState, resetMouthState]);

  useEffect(() => {
    faceToggleRef.current = faceEnabled;
    if (modeRef.current === 'NORMAL' && !faceEnabled) {
      resetMouthState();
      faceSamplesRef.current = [];
      faceAvgMsRef.current = null;
    } else if (faceEnabled) {
      lastFaceRunTimeRef.current = 0;
    }
  }, [faceEnabled, resetMouthState]);

  useEffect(() => {
    thresholdRef.current = threshold;
  }, [threshold]);

  useEffect(() => {
    requireRingPinkyRef.current = requireRingPinky;
  }, [requireRingPinky]);

  useEffect(() => {
    flipDirectionRef.current = flipDirection;
  }, [flipDirection]);

  useEffect(() => {
    showHandPointsRef.current = showHandPoints;
  }, [showHandPoints]);

  const stopCamera = useCallback(() => {
    runningRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.srcObject = null;
    }
    lastLoopTimeRef.current = null;
    lastFaceRunTimeRef.current = 0;
    handSamplesRef.current = [];
    faceSamplesRef.current = [];
    handAvgMsRef.current = null;
    faceAvgMsRef.current = null;
    resetHandState();
    resetMouthState();
    frameDataRef.current.videoWidth = null;
    frameDataRef.current.videoHeight = null;
  }, [videoRef, resetHandState, resetMouthState]);

  const createLandmarkers = useCallback(async (targetDelegate: DelegateType) => {
    const loadId = ++modelLoadIdRef.current;
    loadingModelsRef.current = true;
    setState((s) => ({
      ...s,
      loadingModels: true,
      handDetectMs: null,
      faceDetectMs: null,
      error: null,
    }));

    handLandmarkerRef.current?.close();
    faceLandmarkerRef.current?.close();
    handLandmarkerRef.current = null;
    faceLandmarkerRef.current = null;
    handDelegateRef.current = null;
    faceDelegateRef.current = null;
    loadedDelegateRef.current = null;

    handSamplesRef.current = [];
    faceSamplesRef.current = [];
    handAvgMsRef.current = null;
    faceAvgMsRef.current = null;

    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
      if (loadId !== modelLoadIdRef.current) return;

      let hand: HandLandmarker;
      let handUsed: DelegateType = targetDelegate;
      try {
        hand = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL, delegate: targetDelegate },
          runningMode: 'VIDEO',
          numHands: 1,
        });
      } catch {
        if (targetDelegate === 'CPU') throw new Error('Gagal memuat model tangan');
        handUsed = 'CPU';
        hand = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 1,
        });
      }

      if (loadId !== modelLoadIdRef.current) {
        hand.close();
        return;
      }
      handLandmarkerRef.current = hand;
      handDelegateRef.current = handUsed;

      let face: FaceLandmarker;
      let faceUsed: DelegateType = targetDelegate;
      try {
        face = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL, delegate: targetDelegate },
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      } catch {
        if (targetDelegate === 'CPU') throw new Error('Gagal memuat model wajah');
        faceUsed = 'CPU';
        face = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      }

      if (loadId !== modelLoadIdRef.current) {
        face.close();
        return;
      }
      faceLandmarkerRef.current = face;
      faceDelegateRef.current = faceUsed;
      loadedDelegateRef.current = targetDelegate;
      loadingModelsRef.current = false;

      setState((s) => ({
        ...s,
        loadingModels: false,
        handDelegate: handUsed,
        faceDelegate: faceUsed,
      }));
    } catch (err) {
      if (loadId !== modelLoadIdRef.current) return;
      loadingModelsRef.current = false;
      setState((s) => ({ ...s, loadingModels: false }));
      throw err;
    }
  }, []);

  useEffect(() => {
    delegateRef.current = delegate;
    const hasLoadedOrLoading =
      handLandmarkerRef.current !== null ||
      faceLandmarkerRef.current !== null ||
      loadingModelsRef.current;

    if (hasLoadedOrLoading && loadedDelegateRef.current !== delegate) {
      createLandmarkers(delegate).catch((err) => {
        const e = err as Error;
        setState((s) => ({
          ...s,
          error: e.message || 'Model MediaPipe gagal dimuat.',
        }));
      });
    }
  }, [delegate, createLandmarkers]);

  const updateDebug = useCallback(() => {
    const now = performance.now();
    if (now - lastDebugUpdateRef.current < 200) return;
    lastDebugUpdateRef.current = now;

    const counter = fpsCounterRef.current;
    const elapsed = now - counter.last;
    let fps = 0;
    if (elapsed > 0) {
      fps = (counter.frames * 1000) / elapsed;
    }
    counter.frames = 0;
    counter.last = now;

    const fd = frameDataRef.current;
    const curMode = modeRef.current;
    const faceActive = curMode === 'EMBUS' || faceToggleRef.current;

    setState((s) => ({
      ...s,
      hand: fd.hand,
      face: fd.face,
      fps: Math.round(fps),
      handDetected: !!fd.hand,
      faceDetected: fd.faceLive,
      ratio: fd.ratio,
      pinch: fd.pinch,
      pinchReason: fd.pinchReason,
      filterTipDist: fd.filterTipDist,
      mouthDist: fd.mouthDist,
      anchorMouthDist: fd.anchorMouthDist,
      mouthSource: fd.mouthSource,
      handDelegate: handDelegateRef.current,
      faceDelegate: faceDelegateRef.current,
      loadingModels: loadingModelsRef.current,
      videoWidth: fd.videoWidth,
      videoHeight: fd.videoHeight,
      handDetectMs: curMode === 'NORMAL' ? handAvgMsRef.current : null,
      faceDetectMs: faceActive ? faceAvgMsRef.current : null,
    }));
  }, []);

  const loop = useCallback(() => {
    if (!runningRef.current) return;

    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }

    if (video.readyState < 2) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }

    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }

    frameDataRef.current.videoWidth = video.videoWidth || null;
    frameDataRef.current.videoHeight = video.videoHeight || null;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    fpsCounterRef.current.frames++;

    const now = performance.now();
    const dtSec =
      lastLoopTimeRef.current !== null
        ? Math.min(0.1, Math.max(0, (now - lastLoopTimeRef.current) / 1000))
        : 0;
    lastLoopTimeRef.current = now;

    const videoTime = video.currentTime;
    const curMode = modeRef.current;
    const useFace = curMode === 'EMBUS' || faceToggleRef.current;
    const curThreshold = thresholdRef.current;
    const curRequireRingPinky = requireRingPinkyRef.current;
    const curFlipDirection = flipDirectionRef.current;

    // Cek masa berlaku posisi mulut tersimpan (4000 ms)
    if (useFace && lastMouthRef.current) {
      if (now - lastMouthRef.current.time > MOUTH_CACHE_MS) {
        resetMouthState();
      }
    }

    // Jalankan deteksi maksimal SATU model per frame, hanya jika video.currentTime berubah
    if (!loadingModelsRef.current && videoTime !== lastVideoTimeRef.current) {
      lastVideoTimeRef.current = videoTime;

      let runHand = false;
      let runFace = false;

      if (curMode === 'EMBUS') {
        runFace = true;
      } else {
        if (
          faceToggleRef.current &&
          faceLandmarkerRef.current &&
          now - lastFaceRunTimeRef.current >= FACE_INTERVAL_MS
        ) {
          runFace = true;
          lastFaceRunTimeRef.current = now;
        } else {
          runHand = true;
        }
      }

      if (runFace && faceLandmarkerRef.current) {
        let detectedMouth: HandPoint | null = null;
        try {
          const t0 = performance.now();
          const res = faceLandmarkerRef.current.detectForVideo(video, now);
          const dt = performance.now() - t0;
          faceAvgMsRef.current = pushSample(faceSamplesRef.current, dt);

          if (res.faceLandmarks && res.faceLandmarks.length > 0) {
            const fm = res.faceLandmarks[0];
            const lip13 = fm[13];
            const lip14 = fm[14];
            detectedMouth = {
              x: ((lip13.x + lip14.x) / 2) * canvas.width,
              y: ((lip13.y + lip14.y) / 2) * canvas.height,
            };
          }
        } catch {
          detectedMouth = null;
        }

        if (detectedMouth) {
          lastMouthRef.current = { pos: detectedMouth, time: now };
          frameDataRef.current.face = { mouthCenter: detectedMouth };
          frameDataRef.current.faceLive = true;
          frameDataRef.current.mouthSource = 'langsung';
        } else if (
          lastMouthRef.current &&
          now - lastMouthRef.current.time <= MOUTH_CACHE_MS
        ) {
          frameDataRef.current.face = { mouthCenter: lastMouthRef.current.pos };
          frameDataRef.current.faceLive = false;
          frameDataRef.current.mouthSource = 'tersimpan';
        } else {
          resetMouthState();
        }

        if (curMode === 'NORMAL' && frameDataRef.current.hand) {
          const handLm = frameDataRef.current.hand;
          const palm = dist(handLm[0], handLm[9]);
          const anchor = cigaretteAnchor(handLm);
          const dir = cigaretteDirection(handLm, curFlipDirection);
          const mouth = frameDataRef.current.face?.mouthCenter;

          if (mouth && palm > 0) {
            frameDataRef.current.anchorMouthDist = dist(anchor, mouth) / palm;
          } else {
            frameDataRef.current.anchorMouthDist = null;
          }

          if (frameDataRef.current.pinch && mouth && palm > 0) {
            const length = 1.1 * palm;
            const filterTip = {
              x: anchor.x - dir.x * 0.3 * length,
              y: anchor.y - dir.y * 0.3 * length,
            };
            frameDataRef.current.mouthDist = dist(filterTip, mouth) / palm;
          } else {
            frameDataRef.current.mouthDist = null;
          }
        }
      } else if (runHand && handLandmarkerRef.current) {
        let handLm: HandLandmarks | null = null;
        try {
          const t0 = performance.now();
          const res = handLandmarkerRef.current.detectForVideo(video, now);
          const dt = performance.now() - t0;
          handAvgMsRef.current = pushSample(handSamplesRef.current, dt);

          if (res.landmarks && res.landmarks.length > 0) {
            handLm = res.landmarks[0].map((p) => ({
              x: p.x * canvas.width,
              y: p.y * canvas.height,
            }));
          }
        } catch {
          // abaikan error frame
        }

        if (handLm) {
          frameDataRef.current.hand = handLm;

          // === DETEKSI JEPIT ===
          const palm = dist(handLm[0], handLm[9]);
          const ratio = palm > 0 ? dist(handLm[8], handLm[12]) / palm : 0;
          frameDataRef.current.ratio = ratio;

          const indexStraight = dist(handLm[0], handLm[8]) > 1.2 * palm;
          const middleStraight = dist(handLm[0], handLm[12]) > 1.2 * palm;

          let ringPinkyOk = true;
          if (curRequireRingPinky) {
            ringPinkyOk =
              dist(handLm[0], handLm[16]) < dist(handLm[0], handLm[14]) &&
              dist(handLm[0], handLm[20]) < dist(handLm[0], handLm[18]);
          }

          if (pinchActiveRef.current) {
            if (ratio > curThreshold + 0.1) {
              pinchActiveRef.current = false;
              pinchFramesRef.current = 0;
            }
          } else {
            if (ratio < curThreshold && indexStraight && middleStraight && ringPinkyOk) {
              pinchFramesRef.current++;
              if (pinchFramesRef.current >= 2) {
                pinchActiveRef.current = true;
              }
            } else {
              pinchFramesRef.current = 0;
            }
          }
          frameDataRef.current.pinch = pinchActiveRef.current;

          let pinchReason: string | null = null;
          if (!pinchActiveRef.current) {
            if (!(ratio < curThreshold)) {
              pinchReason = 'rasio terlalu besar';
            } else if (!(indexStraight && middleStraight)) {
              pinchReason = 'jari tidak lurus';
            } else if (!ringPinkyOk) {
              pinchReason = 'jari manis/kelingking';
            }
          }
          frameDataRef.current.pinchReason = pinchReason;

          const anchor = cigaretteAnchor(handLm);
          const dir = cigaretteDirection(handLm, curFlipDirection);
          const mouth = frameDataRef.current.face?.mouthCenter;

          // === JARAK JEPITAN KE MULUT / TELAPAK ===
          if (useFace && mouth && palm > 0) {
            frameDataRef.current.anchorMouthDist = dist(anchor, mouth) / palm;
          } else {
            frameDataRef.current.anchorMouthDist = null;
          }

          // === JARAK UJUNG FILTER KE MULUT / TELAPAK ===
          if (pinchActiveRef.current) {
            const length = 1.1 * palm;
            // ujung filter berada di 30% panjang dari jangkar ke arah filter (berlawanan arah bara)
            // Kita definisikan: jangkar di 30% dari ujung filter.
            // ujung filter = anchor - dir * (0.3 * length)
            const filterTip = {
              x: anchor.x - dir.x * 0.3 * length,
              y: anchor.y - dir.y * 0.3 * length,
            };
            if (mouth) {
              frameDataRef.current.mouthDist = dist(filterTip, mouth) / palm;
            } else {
              frameDataRef.current.mouthDist = null;
            }
            frameDataRef.current.filterTipDist = dist(filterTip, anchor) / palm;
          } else {
            frameDataRef.current.filterTipDist = null;
            frameDataRef.current.mouthDist = null;
          }

          targetCigRef.current = {
            anchor,
            angle: Math.atan2(dir.y, dir.x),
            palm,
          };
        } else {
          resetHandState();
        }
      }
    }

    // Perbarui target sudut jika arah rokok dibalik dan tangan masih ada
    if (curMode === 'NORMAL' && frameDataRef.current.hand) {
      const handLm = frameDataRef.current.hand;
      const anchor = cigaretteAnchor(handLm);
      const dir = cigaretteDirection(handLm, curFlipDirection);
      const palm = dist(handLm[0], handLm[9]);
      targetCigRef.current = {
        anchor,
        angle: Math.atan2(dir.y, dir.x),
        palm,
      };
    }

    // === INTERPOLASI BERBASIS WAKTU UNTUK POSISI ROKOK DI SETIAP FRAME ===
    if (
      curMode === 'NORMAL' &&
      frameDataRef.current.pinch &&
      targetCigRef.current
    ) {
      const target = targetCigRef.current;
      if (!smoothedCigRef.current) {
        smoothedCigRef.current = {
          anchor: { ...target.anchor },
          angle: target.angle,
          palm: target.palm,
        };
      } else if (dtSec > 0) {
        const alpha = 1 - Math.exp(-CIG_SMOOTH_RATE * dtSec);
        const cur = smoothedCigRef.current;

        let angleDiff = target.angle - cur.angle;
        while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
        while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

        smoothedCigRef.current = {
          anchor: {
            x: cur.anchor.x + (target.anchor.x - cur.anchor.x) * alpha,
            y: cur.anchor.y + (target.anchor.y - cur.anchor.y) * alpha,
          },
          angle: cur.angle + angleDiff * alpha,
          palm: cur.palm + (target.palm - cur.palm) * alpha,
        };
      }
    } else {
      smoothedCigRef.current = null;
    }

    // === GAMBAR OVERLAY DI SETIAP FRAME ===
    onDraw(ctx, {
      hand: curMode === 'NORMAL' ? frameDataRef.current.hand : null,
      face: frameDataRef.current.face,
      pinch: curMode === 'NORMAL' ? frameDataRef.current.pinch : false,
      cigarette: smoothedCigRef.current,
      hideCigarette: curMode === 'EMBUS',
      threshold: curThreshold,
      requireRingPinky: curRequireRingPinky,
      flipDirection: curFlipDirection,
      showHandPoints: showHandPointsRef.current,
    });

    updateDebug();
    rafRef.current = requestAnimationFrame(loop);
  }, [canvasRef, videoRef, onDraw, updateDebug, resetHandState, resetMouthState]);

  const startCamera = useCallback(async () => {
    setState((s) => ({ ...s, error: null }));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 480 },
          height: { ideal: 360 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error('Elemen video tidak ditemukan');
      video.srcObject = stream;
      await video.play();

      if (
        !handLandmarkerRef.current ||
        !faceLandmarkerRef.current ||
        loadedDelegateRef.current !== delegateRef.current
      ) {
        await createLandmarkers(delegateRef.current);
      }

      runningRef.current = true;
      lastVideoTimeRef.current = -1;
      lastLoopTimeRef.current = null;
      lastFaceRunTimeRef.current = 0;
      pinchActiveRef.current = false;
      pinchFramesRef.current = 0;
      targetCigRef.current = null;
      smoothedCigRef.current = null;
      lastMouthRef.current = null;
      handSamplesRef.current = [];
      faceSamplesRef.current = [];
      handAvgMsRef.current = null;
      faceAvgMsRef.current = null;
      fpsCounterRef.current = { frames: 0, last: performance.now() };
      lastDebugUpdateRef.current = 0;

      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      const e = err as Error;
      let msg = 'Gagal memulai kamera.';
      if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
        msg = 'Izin kamera ditolak. Mohon izinkan akses kamera di browser.';
      } else if (e.name === 'NotFoundError') {
        msg = 'Kamera tidak ditemukan.';
      } else if (e.message && e.message.includes('model')) {
        msg = 'Model MediaPipe gagal dimuat. Periksa koneksi internet.';
      } else if (e.message) {
        msg = `Error: ${e.message}`;
      }
      setState((s) => ({ ...s, error: msg, loadingModels: false }));
      stopCamera();
    }
  }, [videoRef, createLandmarkers, loop, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
      handLandmarkerRef.current?.close();
      faceLandmarkerRef.current?.close();
      handLandmarkerRef.current = null;
      faceLandmarkerRef.current = null;
    };
  }, [stopCamera]);

  return {
    state,
    startCamera,
    stopCamera,
  };
}
