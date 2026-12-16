import {
  HandLandmarker,
  FaceLandmarker,
  FilesetResolver,
} from '@mediapipe/tasks-vision';

const WASM_VERSION = '1.2.0';
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${WASM_VERSION}/wasm`;

const HAND_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export interface WorkerPoint {
  x: number;
  y: number;
  z?: number;
}

export type WorkerRequest =
  | { type: 'init' }
  | {
      type: 'detect';
      task: 'hand' | 'face';
      bitmap: ImageBitmap;
      timestamp: number;
    }
  | { type: 'dispose' };

export type WorkerResponse =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | {
      type: 'handResult';
      landmarks: WorkerPoint[] | null;
      detectMs: number;
      error: string | null;
    }
  | {
      type: 'faceResult';
      mouthCenter: WorkerPoint | null;
      lip13: WorkerPoint | null;
      lip14: WorkerPoint | null;
      corner61: WorkerPoint | null;
      corner291: WorkerPoint | null;
      detectMs: number;
      error: string | null;
    };

interface WorkerGlobal {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
}

const workerSelf = self as unknown as WorkerGlobal;

let handLandmarker: HandLandmarker | null = null;
let faceLandmarker: FaceLandmarker | null = null;
let lastTimestamp = 0;

async function initModels() {
  try {
    handLandmarker?.close();
    faceLandmarker?.close();
    handLandmarker = null;
    faceLandmarker = null;

    let fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
    try {
      fileset = await FilesetResolver.forVisionTasks(WASM_URL, true);
    } catch (err) {
      const e = err as Error;
      throw new Error(`fileset: ${e?.message || 'Gagal memuat fileset WASM.'}`);
    }

    async function setFactory() {
      const mod = await import(/* @vite-ignore */ fileset.wasmLoaderPath);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (self as any).ModuleFactory = mod.default;
    }

    try {
      await setFactory();
      handLandmarker = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 1,
        canvas: new OffscreenCanvas(1, 1),
      });
    } catch (err) {
      const e = err as Error;
      throw new Error(`tangan: ${e?.message || 'Gagal memuat model tangan.'}`);
    }

    try {
      await setFactory();
      faceLandmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        canvas: new OffscreenCanvas(1, 1),
      });
    } catch (err) {
      const e = err as Error;
      throw new Error(`wajah: ${e?.message || 'Gagal memuat model wajah.'}`);
    }

    workerSelf.postMessage({ type: 'ready' });
  } catch (err) {
    const e = err as Error;
    workerSelf.postMessage({
      type: 'error',
      message: e?.message || 'Gagal memuat model MediaPipe di worker.',
    });
  }
}

workerSelf.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'init') {
    void initModels();
    return;
  }

  if (msg.type === 'dispose') {
    handLandmarker?.close();
    faceLandmarker?.close();
    handLandmarker = null;
    faceLandmarker = null;
    return;
  }

  if (msg.type === 'detect') {
    const { task, bitmap, timestamp } = msg;
    const width = bitmap.width;
    const height = bitmap.height;
    const ts = timestamp > lastTimestamp ? timestamp : lastTimestamp + 1;
    lastTimestamp = ts;

    if (task === 'hand') {
      let landmarks: WorkerPoint[] | null = null;
      let detectMs = 0;
      let error: string | null = null;
      try {
        if (!handLandmarker) {
          throw new Error('HandLandmarker belum siap.');
        }
        const t0 = performance.now();
        const res = handLandmarker.detectForVideo(bitmap, ts);
        detectMs = performance.now() - t0;

        if (res.landmarks && res.landmarks.length > 0) {
          landmarks = res.landmarks[0].map((p) => ({
            x: p.x * width,
            y: p.y * height,
            z: p.z,
          }));
        }
      } catch (err) {
        const e = err as Error;
        error = e?.message || 'Error deteksi tangan di worker.';
      } finally {
        bitmap.close();
      }

      workerSelf.postMessage({
        type: 'handResult',
        landmarks,
        detectMs,
        error,
      });
      return;
    }

    if (task === 'face') {
      let mouthCenter: WorkerPoint | null = null;
      let lip13: WorkerPoint | null = null;
      let lip14: WorkerPoint | null = null;
      let corner61: WorkerPoint | null = null;
      let corner291: WorkerPoint | null = null;
      let detectMs = 0;
      let error: string | null = null;
      try {
        if (!faceLandmarker) {
          throw new Error('FaceLandmarker belum siap.');
        }
        const t0 = performance.now();
        const res = faceLandmarker.detectForVideo(bitmap, ts);
        detectMs = performance.now() - t0;

        if (res.faceLandmarks && res.faceLandmarks.length > 0) {
          const fm = res.faceLandmarks[0];
          const toPx = (p: { x: number; y: number }): WorkerPoint => ({
            x: p.x * width,
            y: p.y * height,
          });
          lip13 = toPx(fm[13]);
          lip14 = toPx(fm[14]);
          corner61 = toPx(fm[61]);
          corner291 = toPx(fm[291]);
          mouthCenter = {
            x: (lip13.x + lip14.x) / 2,
            y: (lip13.y + lip14.y) / 2,
          };
        }
      } catch (err) {
        const e = err as Error;
        error = e?.message || 'Error deteksi wajah di worker.';
      } finally {
        bitmap.close();
      }

      workerSelf.postMessage({
        type: 'faceResult',
        mouthCenter,
        lip13,
        lip14,
        corner61,
        corner291,
        detectMs,
        error,
      });
    }
  }
};
