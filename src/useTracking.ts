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

const MOUTH_CACHE_MS = 2000;

export type DelegateType = 'GPU' | 'CPU';
export type MouthSource = 'langsung' | 'tersimpan';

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
  anchorMouthDist: number | null;
  mouthSource: MouthSource | null;
  handDelegate: DelegateType | null;
  faceDelegate: DelegateType | null;
  videoWidth: number | null;
  videoHeight: number | null;
  handDetectMs: number | null;
  faceDetectMs: number | null;
  error: string | null;
}

export interface UseTrackingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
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
    filterTipDist: null,
    mouthDist: null,
    anchorMouthDist: null,
    mouthSource: null,
    handDelegate: null,
    faceDelegate: null,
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
  const faceToggleRef = useRef(faceEnabled);
  const thresholdRef = useRef(threshold);
  const requireRingPinkyRef = useRef(requireRingPinky);
  const flipDirectionRef = useRef(flipDirection);
  const showHandPointsRef = useRef(showHandPoints);
  const handFirstRef = useRef(true);

  const lastMouthRef = useRef<{ pos: HandPoint; time: number } | null>(null);
  const handTimingRef = useRef({ sum: 0, count: 0, avg: null as number | null });
  const faceTimingRef = useRef({ sum: 0, count: 0, avg: null as number | null });

  const frameDataRef = useRef<{
    hand: HandLandmarks | null;
    face: FaceInfo | null;
    faceLive: boolean;
    mouthSource: MouthSource | null;
    ratio: number | null;
    pinch: boolean;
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
    filterTipDist: null,
    mouthDist: null,
    anchorMouthDist: null,
    videoWidth: null,
    videoHeight: null,
  });

  // sinkronkan opsi ke ref agar loop tidak perlu restart
  useEffect(() => {
    faceToggleRef.current = faceEnabled;
    if (!faceEnabled) {
      lastMouthRef.current = null;
      frameDataRef.current.face = null;
      frameDataRef.current.faceLive = false;
      frameDataRef.current.mouthSource = null;
      frameDataRef.current.mouthDist = null;
      frameDataRef.current.anchorMouthDist = null;
      faceTimingRef.current = { sum: 0, count: 0, avg: null };
    }
  }, [faceEnabled]);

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
    lastMouthRef.current = null;
    handTimingRef.current = { sum: 0, count: 0, avg: null };
    faceTimingRef.current = { sum: 0, count: 0, avg: null };
    frameDataRef.current = {
      hand: null,
      face: null,
      faceLive: false,
      mouthSource: null,
      ratio: null,
      pinch: false,
      filterTipDist: null,
      mouthDist: null,
      anchorMouthDist: null,
      videoWidth: null,
      videoHeight: null,
    };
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
      handDelegateRef.current = 'GPU';
    } catch {
      hand = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 1,
      });
      handDelegateRef.current = 'CPU';
    }
    handLandmarkerRef.current = hand;

    let face: FaceLandmarker;
    try {
      face = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
      });
      faceDelegateRef.current = 'GPU';
    } catch {
      face = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
      });
      faceDelegateRef.current = 'CPU';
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

    if (handTimingRef.current.count > 0) {
      handTimingRef.current.avg =
        handTimingRef.current.sum / handTimingRef.current.count;
      handTimingRef.current.sum = 0;
      handTimingRef.current.count = 0;
    }

    if (faceTimingRef.current.count > 0) {
      faceTimingRef.current.avg =
        faceTimingRef.current.sum / faceTimingRef.current.count;
      faceTimingRef.current.sum = 0;
      faceTimingRef.current.count = 0;
    }

    const fd = frameDataRef.current;
    setState({
      hand: fd.hand,
      face: fd.face,
      fps: Math.round(fps),
      handDetected: !!fd.hand,
      faceDetected: fd.faceLive,
      ratio: fd.ratio,
      pinch: fd.pinch,
      filterTipDist: fd.filterTipDist,
      mouthDist: fd.mouthDist,
      anchorMouthDist: fd.anchorMouthDist,
      mouthSource: fd.mouthSource,
      handDelegate: handDelegateRef.current,
      faceDelegate: faceDelegateRef.current,
      videoWidth: fd.videoWidth,
      videoHeight: fd.videoHeight,
      handDetectMs: handTimingRef.current.avg,
      faceDetectMs: faceToggleRef.current ? faceTimingRef.current.avg : null,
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

    frameDataRef.current.videoWidth = video.videoWidth || null;
    frameDataRef.current.videoHeight = video.videoHeight || null;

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
    const useFace = faceToggleRef.current;
    const curThreshold = thresholdRef.current;
    const curRequireRingPinky = requireRingPinkyRef.current;
    const curFlipDirection = flipDirectionRef.current;

    // Cek masa berlaku posisi mulut tersimpan (2 detik)
    if (useFace && frameDataRef.current.mouthSource === 'tersimpan') {
      if (!lastMouthRef.current || now - lastMouthRef.current.time > MOUTH_CACHE_MS) {
        lastMouthRef.current = null;
        frameDataRef.current.face = null;
        frameDataRef.current.mouthSource = null;
        frameDataRef.current.mouthDist = null;
        frameDataRef.current.anchorMouthDist = null;
      }
    }

    // Jalankan deteksi hanya jika frame video berubah
    if (videoTime !== lastVideoTimeRef.current) {
      lastVideoTimeRef.current = videoTime;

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

      if (runFace && faceLandmarkerRef.current) {
        let detectedMouth: HandPoint | null = null;
        try {
          const t0 = performance.now();
          const res = faceLandmarkerRef.current.detectForVideo(video, now);
          const dt = performance.now() - t0;
          faceTimingRef.current.sum += dt;
          faceTimingRef.current.count += 1;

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
          lastMouthRef.current = null;
          frameDataRef.current.face = null;
          frameDataRef.current.faceLive = false;
          frameDataRef.current.mouthSource = null;
        }
      } else if (!useFace) {
        lastMouthRef.current = null;
        frameDataRef.current.face = null;
        frameDataRef.current.faceLive = false;
        frameDataRef.current.mouthSource = null;
      }

      if (runHand && handLandmarkerRef.current) {
        let handLm: HandLandmarks | null = null;
        try {
          const t0 = performance.now();
          const res = handLandmarkerRef.current.detectForVideo(video, now);
          const dt = performance.now() - t0;
          handTimingRef.current.sum += dt;
          handTimingRef.current.count += 1;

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

          const indexStraight = dist(handLm[0], handLm[8]) > dist(handLm[0], handLm[6]);
          const middleStraight = dist(handLm[0], handLm[12]) > dist(handLm[0], handLm[10]);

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
              if (pinchFramesRef.current >= 3) {
                pinchActiveRef.current = true;
              }
            } else {
              pinchFramesRef.current = 0;
            }
          }
          frameDataRef.current.pinch = pinchActiveRef.current;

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

          // === HALUSKAN POSISI & SUDUT ===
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
          frameDataRef.current.anchorMouthDist = null;
          pinchActiveRef.current = false;
          pinchFramesRef.current = 0;
          smoothedPosRef.current = null;
          smoothedAngleRef.current = null;
        }
      } else if (frameDataRef.current.hand) {
        // Perbarui jarak jepitan/filter jika wajah baru saja berubah pada giliran deteksi wajah
        const handLm = frameDataRef.current.hand;
        const palm = dist(handLm[0], handLm[9]);
        const anchor = cigaretteAnchor(handLm);
        const dir = cigaretteDirection(handLm, curFlipDirection);
        const mouth = frameDataRef.current.face?.mouthCenter;

        if (useFace && mouth && palm > 0) {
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

    // === GAMBAR OVERLAY MEMAKAI HASIL DETEKSI TERAKHIR ===
    onDraw(ctx, {
      hand: frameDataRef.current.hand,
      face: frameDataRef.current.face,
      pinch: frameDataRef.current.pinch,
      threshold: curThreshold,
      requireRingPinky: curRequireRingPinky,
      flipDirection: curFlipDirection,
      showHandPoints: showHandPointsRef.current,
    });

    updateDebug();
    rafRef.current = requestAnimationFrame(loop);
  }, [canvasRef, videoRef, onDraw, updateDebug]);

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

      await loadModels();

      runningRef.current = true;
      lastVideoTimeRef.current = -1;
      pinchActiveRef.current = false;
      pinchFramesRef.current = 0;
      smoothedPosRef.current = null;
      smoothedAngleRef.current = null;
      lastMouthRef.current = null;
      handTimingRef.current = { sum: 0, count: 0, avg: null };
      faceTimingRef.current = { sum: 0, count: 0, avg: null };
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
