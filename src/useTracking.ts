import { useEffect, useRef, useState, useCallback } from 'react';
import type { WorkerResponse } from './vision.worker';

const FACE_INTERVAL_MS = 1500;
const MOUTH_CACHE_MS = 4000;
const TIMING_WINDOW = 30;
const CIG_SMOOTH_RATE = 18;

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
  detectFps: number;
  handDetected: boolean;
  faceDetected: boolean;
  ratio: number | null;
  pinch: boolean;
  pinchReason: string | null;
  filterTipDist: number | null;
  mouthDist: number | null;
  anchorMouthDist: number | null;
  mouthSource: MouthSource | null;
  delegate: 'GPU' | null;
  loadingModels: boolean;
  videoWidth: number | null;
  videoHeight: number | null;
  handDetectMs: number | null;
  faceDetectMs: number | null;
  error: string | null;
  workerError: string | null;
}

export interface UseTrackingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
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
    detectFps: 0,
    handDetected: false,
    faceDetected: false,
    ratio: null,
    pinch: false,
    pinchReason: null,
    filterTipDist: null,
    mouthDist: null,
    anchorMouthDist: null,
    mouthSource: null,
    delegate: null,
    loadingModels: false,
    videoWidth: null,
    videoHeight: null,
    handDetectMs: null,
    faceDetectMs: null,
    error: null,
    workerError: null,
  });

  const workerRef = useRef<Worker | null>(null);
  const workerReadyRef = useRef(false);
  const workerBusyRef = useRef(false);
  const loadingModelsRef = useRef(false);
  const workerErrorRef = useRef<string | null>(null);
  const initPromiseRef = useRef<Promise<void> | null>(null);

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
  const fpsCounterRef = useRef({ frames: 0, detections: 0, last: performance.now() });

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
    workerBusyRef.current = false;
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

  const handleWorkerDetection = useCallback(
    (msg: WorkerResponse) => {
      const now = performance.now();

      if (msg.type === 'handResult') {
        workerBusyRef.current = false;
        fpsCounterRef.current.detections++;
        if (msg.detectMs > 0) {
          handAvgMsRef.current = pushSample(handSamplesRef.current, msg.detectMs);
        }
        if (msg.error) {
          workerErrorRef.current = msg.error;
        }

        if (!runningRef.current || modeRef.current !== 'NORMAL') {
          return;
        }

        const handLm = msg.landmarks;
        const curThreshold = thresholdRef.current;
        const curRequireRingPinky = requireRingPinkyRef.current;
        const curFlipDirection = flipDirectionRef.current;
        const useFace = faceToggleRef.current;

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
        return;
      }

      if (msg.type === 'faceResult') {
        workerBusyRef.current = false;
        fpsCounterRef.current.detections++;
        if (msg.detectMs > 0) {
          faceAvgMsRef.current = pushSample(faceSamplesRef.current, msg.detectMs);
        }
        if (msg.error) {
          workerErrorRef.current = msg.error;
        }

        if (!runningRef.current) return;
        const curMode = modeRef.current;
        const useFace = curMode === 'EMBUS' || faceToggleRef.current;
        if (!useFace) return;

        const detectedMouth = msg.mouthCenter;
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
          const dir = cigaretteDirection(handLm, flipDirectionRef.current);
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
      }
    },
    [resetHandState, resetMouthState]
  );

  const ensureWorkerReady = useCallback(async () => {
    if (workerRef.current && workerReadyRef.current) return;
    if (initPromiseRef.current) return initPromiseRef.current;

    loadingModelsRef.current = true;
    workerErrorRef.current = null;
    setState((s) => ({ ...s, loadingModels: true, workerError: null }));

    const p = new Promise<void>((resolve, reject) => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      const worker = new Worker(new URL('./vision.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;

      let settled = false;

      worker.onerror = (ev) => {
        const msg = ev.message || 'Kesalahan pada Web Worker.';
        workerErrorRef.current = msg;
        workerBusyRef.current = false;
        loadingModelsRef.current = false;
        setState((s) => ({
          ...s,
          loadingModels: false,
          workerError: msg,
        }));
        if (!settled) {
          settled = true;
          initPromiseRef.current = null;
          workerReadyRef.current = false;
          reject(new Error(msg));
        }
      };

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.type === 'ready') {
          workerReadyRef.current = true;
          loadingModelsRef.current = false;
          setState((s) => ({
            ...s,
            loadingModels: false,
            delegate: 'GPU',
            workerError: null,
          }));
          if (!settled) {
            settled = true;
            initPromiseRef.current = null;
            resolve();
          }
          return;
        }

        if (msg.type === 'error') {
          workerErrorRef.current = msg.message;
          loadingModelsRef.current = false;
          workerReadyRef.current = false;
          setState((s) => ({
            ...s,
            loadingModels: false,
            workerError: msg.message,
          }));
          if (!settled) {
            settled = true;
            initPromiseRef.current = null;
            reject(new Error(msg.message));
          }
          return;
        }

        handleWorkerDetection(msg);
      };

      worker.postMessage({ type: 'init' });
    });

    initPromiseRef.current = p;
    return p;
  }, [handleWorkerDetection]);

  const updateDebug = useCallback(() => {
    const now = performance.now();
    if (now - lastDebugUpdateRef.current < 200) return;
    lastDebugUpdateRef.current = now;

    const counter = fpsCounterRef.current;
    const elapsed = now - counter.last;
    let fps = 0;
    let detectFps = 0;
    if (elapsed > 0) {
      fps = (counter.frames * 1000) / elapsed;
      detectFps = (counter.detections * 1000) / elapsed;
    }
    counter.frames = 0;
    counter.detections = 0;
    counter.last = now;

    const fd = frameDataRef.current;
    const curMode = modeRef.current;
    const faceActive = curMode === 'EMBUS' || faceToggleRef.current;

    setState((s) => ({
      ...s,
      hand: fd.hand,
      face: fd.face,
      fps: Math.round(fps),
      detectFps,
      handDetected: !!fd.hand,
      faceDetected: fd.faceLive,
      ratio: fd.ratio,
      pinch: fd.pinch,
      pinchReason: fd.pinchReason,
      filterTipDist: fd.filterTipDist,
      mouthDist: fd.mouthDist,
      anchorMouthDist: fd.anchorMouthDist,
      mouthSource: fd.mouthSource,
      delegate: workerReadyRef.current ? 'GPU' : null,
      loadingModels: loadingModelsRef.current,
      videoWidth: fd.videoWidth,
      videoHeight: fd.videoHeight,
      handDetectMs: curMode === 'NORMAL' ? handAvgMsRef.current : null,
      faceDetectMs: faceActive ? faceAvgMsRef.current : null,
      workerError: workerErrorRef.current,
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

    // Kirim frame ke worker hanya jika tidak sedang memproses dan video.currentTime berubah
    if (
      workerReadyRef.current &&
      workerRef.current &&
      !loadingModelsRef.current &&
      !workerBusyRef.current &&
      videoTime !== lastVideoTimeRef.current
    ) {
      lastVideoTimeRef.current = videoTime;

      let task: 'hand' | 'face' = 'hand';
      if (curMode === 'EMBUS') {
        task = 'face';
      } else if (
        faceToggleRef.current &&
        now - lastFaceRunTimeRef.current >= FACE_INTERVAL_MS
      ) {
        task = 'face';
        lastFaceRunTimeRef.current = now;
      }

      workerBusyRef.current = true;
      createImageBitmap(video)
        .then((bitmap) => {
          if (!runningRef.current || !workerRef.current || !workerReadyRef.current) {
            bitmap.close();
            workerBusyRef.current = false;
            return;
          }
          workerRef.current.postMessage(
            {
              type: 'detect',
              task,
              bitmap,
              timestamp: performance.now(),
            },
            [bitmap]
          );
        })
        .catch(() => {
          workerBusyRef.current = false;
        });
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

    // === GAMBAR OVERLAY DI SETIAP REQUESTANIMATIONFRAME ===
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
  }, [canvasRef, videoRef, onDraw, updateDebug, resetMouthState]);

  const startCamera = useCallback(async () => {
    setState((s) => ({ ...s, error: null, workerError: null }));
    workerErrorRef.current = null;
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

      await ensureWorkerReady();

      runningRef.current = true;
      workerBusyRef.current = false;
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
      fpsCounterRef.current = { frames: 0, detections: 0, last: performance.now() };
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
  }, [videoRef, ensureWorkerReady, loop, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
      if (workerRef.current) {
        workerRef.current.postMessage({ type: 'dispose' });
        workerRef.current.terminate();
        workerRef.current = null;
      }
      workerReadyRef.current = false;
    };
  }, [stopCamera]);

  return {
    state,
    startCamera,
    stopCamera,
  };
}
