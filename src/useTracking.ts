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

export interface HandPoint {
  x: number;
  y: number;
}
export type HandLandmarks = HandPoint[];

export interface FaceInfo {
  mouthCenter: HandPoint | null;
}

export interface TrackingState {
  hand: HandLandmarks | null;
  face: FaceInfo | null;
  fps: number;
  handDetected: boolean;
  faceDetected: boolean;
  ratio: number | null;
  pinch: boolean;
  filterTipDist: number | null;
  mouthDist: number | null;
  error: string | null;
}

export interface UseTrackingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  faceEnabled: boolean;
  threshold: number;
  requireRingPinky: boolean;
  flipDirection: boolean;
  onDraw: (ctx: CanvasRenderingContext2D, state: DrawState) => void;
}

export interface DrawState {
  hand: HandLandmarks | null;
  face: FaceInfo | null;
  pinch: boolean;
  threshold: number;
  requireRingPinky: boolean;
  flipDirection: boolean;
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
    faceEnabled,
    threshold,
    requireRingPinky,
    flipDirection,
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
    filterTipDist: null,
    mouthDist: null,
    error: null,
  });

  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const runningRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const frameCountRef = useRef(0);
  const pinchFramesRef = useRef(0);
  const pinchActiveRef = useRef(false);
  const smoothedPosRef = useRef<HandPoint | null>(null);
  const smoothedAngleRef = useRef<number | null>(null);
  const lastDebugUpdateRef = useRef(0);
  const fpsCounterRef = useRef({ frames: 0, last: performance.now() });
  const faceToggleRef = useRef(false);
  const handFirstRef = useRef(true);

  const frameDataRef = useRef<{
    hand: HandLandmarks | null;
    face: FaceInfo | null;
    ratio: number | null;
    pinch: boolean;
    filterTipDist: number | null;
    mouthDist: number | null;
  }>({
    hand: null,
    face: null,
    ratio: null,
    pinch: false,
    filterTipDist: null,
    mouthDist: null,
  });

  // sinkronkan opsi ke ref agar loop tidak perlu restart
  useEffect(() => {
    faceToggleRef.current = faceEnabled;
  }, [faceEnabled]);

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
  }, [videoRef]);

  const loadModels = useCallback(async () => {
    if (handLandmarkerRef.current && faceLandmarkerRef.current) return;
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);

    let hand: HandLandmarker;
    try {
      hand = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    } catch {
      hand = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    }
    handLandmarkerRef.current = hand;

    let face: FaceLandmarker;
    try {
      face = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
      });
    } catch {
      face = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
      });
    }
    faceLandmarkerRef.current = face;
  }, []);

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
    setState({
      hand: fd.hand,
      face: fd.face,
      fps: Math.round(fps),
      handDetected: !!fd.hand,
      faceDetected: !!fd.face,
      ratio: fd.ratio,
      pinch: fd.pinch,
      filterTipDist: fd.filterTipDist,
      mouthDist: fd.mouthDist,
      error: null,
    });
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

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    frameCountRef.current++;
    fpsCounterRef.current.frames++;

    const now = performance.now();
    const videoTime = video.currentTime;

    // Jalankan deteksi hanya jika frame video berubah
    if (videoTime !== lastVideoTimeRef.current) {
      lastVideoTimeRef.current = videoTime;

      const useFace = faceToggleRef.current;

      // Bergantian per frame jika wajah ON
      let runHand = true;
      let runFace = false;
      if (useFace) {
        if (handFirstRef.current) {
          runHand = true;
          runFace = false;
        } else {
          runHand = false;
          runFace = true;
        }
        handFirstRef.current = !handFirstRef.current;
      }

      let handLm: HandLandmarks | null = null;

      if (runHand && handLandmarkerRef.current) {
        try {
          const res = handLandmarkerRef.current.detectForVideo(video, now);
          if (res.landmarks && res.landmarks.length > 0) {
            handLm = res.landmarks[0].map((p) => ({
              x: p.x * canvas.width,
              y: p.y * canvas.height,
            }));
          }
        } catch {
          // abaikan error frame
        }
      }

      if (runFace && faceLandmarkerRef.current) {
        try {
          const res = faceLandmarkerRef.current.detectForVideo(video, now);
          if (res.faceLandmarks && res.faceLandmarks.length > 0) {
            const fm = res.faceLandmarks[0];
            const lip13 = fm[13];
            const lip14 = fm[14];
            frameDataRef.current.face = {
              mouthCenter: {
                x: ((lip13.x + lip14.x) / 2) * canvas.width,
                y: ((lip13.y + lip14.y) / 2) * canvas.height,
              },
            };
          } else {
            frameDataRef.current.face = null;
          }
        } catch {
          frameDataRef.current.face = null;
        }
      } else if (!useFace) {
        frameDataRef.current.face = null;
      }

      if (handLm) {
        frameDataRef.current.hand = handLm;

        // === DETEKSI JEPIT ===
        const palm = dist(handLm[0], handLm[9]);
        const ratio = palm > 0 ? dist(handLm[8], handLm[12]) / palm : 0;
        frameDataRef.current.ratio = ratio;

        const indexStraight = dist(handLm[0], handLm[8]) > dist(handLm[0], handLm[6]);
        const middleStraight = dist(handLm[0], handLm[12]) > dist(handLm[0], handLm[10]);

        let ringPinkyOk = true;
        if (requireRingPinky) {
          ringPinkyOk =
            dist(handLm[0], handLm[16]) < dist(handLm[0], handLm[14]) &&
            dist(handLm[0], handLm[20]) < dist(handLm[0], handLm[18]);
        }

        if (pinchActiveRef.current) {
          if (ratio > threshold + 0.1) {
            pinchActiveRef.current = false;
            pinchFramesRef.current = 0;
          }
        } else {
          if (ratio < threshold && indexStraight && middleStraight && ringPinkyOk) {
            pinchFramesRef.current++;
            if (pinchFramesRef.current >= 3) {
              pinchActiveRef.current = true;
            }
          } else {
            pinchFramesRef.current = 0;
          }
        }
        frameDataRef.current.pinch = pinchActiveRef.current;

        // === JARAK UJUNG FILTER KE MULUT / TELAPAK ===
        if (pinchActiveRef.current) {
          const anchor = cigaretteAnchor(handLm);
          const dir = cigaretteDirection(handLm, flipDirection);
          const length = 1.1 * palm;
          // ujung filter berada di 30% panjang dari jangkar ke arah filter (berlawanan arah bara)
          // Kita definisikan: jangkar di 30% dari ujung filter.
          // ujung filter = anchor - dir * (0.3 * length)
          const filterTip = {
            x: anchor.x - dir.x * 0.3 * length,
            y: anchor.y - dir.y * 0.3 * length,
          };
          const mouth = frameDataRef.current.face?.mouthCenter;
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

        // === HALUSKAN POSISI & SUDUT ===
        const anchor = cigaretteAnchor(handLm);
        const dir = cigaretteDirection(handLm, flipDirection);
        const angle = Math.atan2(dir.y, dir.x);

        if (smoothedPosRef.current) {
          smoothedPosRef.current = {
            x: smoothedPosRef.current.x + (anchor.x - smoothedPosRef.current.x) * 0.5,
            y: smoothedPosRef.current.y + (anchor.y - smoothedPosRef.current.y) * 0.5,
          };
        } else {
          smoothedPosRef.current = anchor;
        }

        if (smoothedAngleRef.current !== null) {
          let diff = angle - smoothedAngleRef.current;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          smoothedAngleRef.current += diff * 0.5;
        } else {
          smoothedAngleRef.current = angle;
        }
      } else {
        frameDataRef.current.hand = null;
        frameDataRef.current.ratio = null;
        frameDataRef.current.pinch = false;
        frameDataRef.current.filterTipDist = null;
        frameDataRef.current.mouthDist = null;
        pinchActiveRef.current = false;
        pinchFramesRef.current = 0;
        smoothedPosRef.current = null;
        smoothedAngleRef.current = null;
      }
    }

    // === GAMBAR ===
    onDraw(ctx, {
      hand: frameDataRef.current.hand,
      face: frameDataRef.current.face,
      pinch: frameDataRef.current.pinch,
      threshold,
      requireRingPinky,
      flipDirection,
    });

    updateDebug();
    rafRef.current = requestAnimationFrame(loop);
  }, [canvasRef, videoRef, onDraw, updateDebug, threshold, requireRingPinky, flipDirection]);

  const startCamera = useCallback(async () => {
    setState((s) => ({ ...s, error: null }));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error('Elemen video tidak ditemukan');
      video.srcObject = stream;
      await video.play();

      await loadModels();

      runningRef.current = true;
      lastVideoTimeRef.current = -1;
      pinchActiveRef.current = false;
      pinchFramesRef.current = 0;
      smoothedPosRef.current = null;
      smoothedAngleRef.current = null;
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
      setState((s) => ({ ...s, error: msg }));
      stopCamera();
    }
  }, [videoRef, loadModels, loop, stopCamera]);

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
