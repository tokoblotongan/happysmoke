import { useRef, useState, useCallback, useEffect } from 'react';
import {
  useTracking,
  type DrawState,
  type FrameData,
  type FaceInfo,
  type TrackingMode,
} from './useTracking';
import { drawFrame } from './drawCigarette';
import { usePuffCycle } from './usePuffCycle';
import {
  spawnMouthSmoke,
  spawnEmberSmoke,
  updateSmoke,
  drawSmoke,
  type SmokeParticle,
} from './smoke';

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [mode, setMode] = useState<TrackingMode>('NORMAL');
  // Wajah default ON sesuai spesifikasi baru
  const [faceEnabled, setFaceEnabled] = useState(true);
  const [threshold, setThreshold] = useState(0.40);
  const [requireRingPinky, setRequireRingPinky] = useState(false);
  const [showHandPoints, setShowHandPoints] = useState(true);
  const [fingerOcclude, setFingerOcclude] = useState(true);
  const [cameraOn, setCameraOn] = useState(false);

  const particlesRef = useRef<SmokeParticle[]>([]);
  const lastFrameTimeRef = useRef<number>(performance.now());
  const lastMouthSpawnRef = useRef<number>(0);
  const lastEmberSpawnRef = useRef<number>(0);
  const latestFaceRef = useRef<FaceInfo | null>(null);
  const lastPubRef = useRef<{
    showCigarette: boolean;
    emberGlow: number;
    emberPulse: number;
  }>({ showCigarette: true, emberGlow: 0, emberPulse: 0 });

  const { pub, update, reset } = usePuffCycle();

  const onFrame = useCallback(
    (data: FrameData) => {
      const now = data.now;
      const dt = Math.min(0.1, Math.max(0, (now - lastFrameTimeRef.current) / 1000));
      lastFrameTimeRef.current = now;

      const face = data.face;
      latestFaceRef.current = face;

      const action = update(
        {
          pinch: data.pinch,
          hand: data.hand,
          mouthCenter: face?.mouthCenter ?? null,
          lip13: face?.lip13 ?? null,
          lip14: face?.lip14 ?? null,
          corner61: face?.corner61 ?? null,
          corner291: face?.corner291 ?? null,
          palm: data.palm,
        },
        now
      );

      lastPubRef.current = {
        showCigarette: action.showCigarette,
        emberGlow: action.emberGlow,
        emberPulse: action.emberPulse,
      };

      // spawn asap mulut
      if (action.mouthSmoke && face?.mouthCenter) {
        if (now - lastMouthSpawnRef.current > 40) {
          lastMouthSpawnRef.current = now;
          spawnMouthSmoke(
            particlesRef.current,
            face.mouthCenter.x,
            face.mouthCenter.y,
            face.mouthWidth ?? 40
          );
        }
      }

      // spawn asap ember saat SIAP + jepit aktif
      if (
        action.phase === 'SIAP' &&
        action.showCigarette &&
        data.hand &&
        data.pinch &&
        data.cigarette
      ) {
        if (now - lastEmberSpawnRef.current > 90) {
          lastEmberSpawnRef.current = now;
          const cig = data.cigarette;
          const emberTip = {
            x: cig.filterTip.x + Math.cos(cig.angle) * cig.length,
            y: cig.filterTip.y + Math.sin(cig.angle) * cig.length,
          };
          spawnEmberSmoke(particlesRef.current, emberTip.x, emberTip.y);
        }
      }

      updateSmoke(particlesRef.current, dt);
    },
    [update]
  );

  const onDraw = useCallback((ctx: CanvasRenderingContext2D, state: DrawState) => {
    const pubState = lastPubRef.current;
    drawFrame(ctx, {
      ...state,
      showCigarette: pubState.showCigarette,
      emberGlow: pubState.emberGlow,
      emberPulse: pubState.emberPulse,
    });
    drawSmoke(ctx, particlesRef.current);
  }, []);

  const { state, startCamera, stopCamera } = useTracking({
    videoRef,
    canvasRef,
    mode,
    faceEnabled,
    threshold,
    requireRingPinky,
    showHandPoints,
    fingerOcclude,
    onDraw,
    onFrame,
  });

  const handleStart = useCallback(async () => {
    setCameraOn(true);
    reset();
    particlesRef.current = [];
    await startCamera();
  }, [startCamera, reset]);

  const handleStop = useCallback(() => {
    setCameraOn(false);
    stopCamera();
  }, [stopCamera]);

  // Tombol "Ulangi" saat SELESAI
  const handleRepeat = useCallback(() => {
    reset();
    particlesRef.current = [];
  }, [reset]);

  // Tombol "Tes Asap": semburan 2.5 detik dari mulut
  const handleTestSmoke = useCallback(() => {
    const start = performance.now();
    const tick = () => {
      const now = performance.now();
      const elapsed = (now - start) / 1000;
      if (elapsed > 2.5) return;
      const face = latestFaceRef.current;
      if (face?.mouthCenter) {
        spawnMouthSmoke(
          particlesRef.current,
          face.mouthCenter.x,
          face.mouthCenter.y,
          face.mouthWidth ?? 40
        );
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, []);

  // update smoke saat kamera berhenti
  useEffect(() => {
    if (cameraOn) return;
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0, (now - lastFrameTimeRef.current) / 1000));
      lastFrameTimeRef.current = now;
      updateSmoke(particlesRef.current, dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cameraOn]);

  const faceActive = mode === 'EMBUS' || faceEnabled;
  const phaseLabel =
    pub.phase === 'SIAP'
      ? 'SIAP'
      : pub.phase === 'ISAP'
      ? 'ISAP'
      : pub.phase === 'EMBUS'
      ? 'EMBUS'
      : 'SELESAI';

  return (
    <div className="app">
      <h1>Uji Kamera AR</h1>

      <div className="controls">
        {!cameraOn ? (
          <button onClick={handleStart}>Mulai Kamera</button>
        ) : (
          <button onClick={handleStop}>Hentikan Kamera</button>
        )}

        <button onClick={() => setMode((m) => (m === 'NORMAL' ? 'EMBUS' : 'NORMAL'))}>
          Mode: {mode}
        </button>

        <label className="toggle">
          <input
            type="checkbox"
            checked={faceEnabled}
            onChange={(e) => setFaceEnabled(e.target.checked)}
          />
          Wajah ON/OFF
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={showHandPoints}
            onChange={(e) => setShowHandPoints(e.target.checked)}
          />
          Tampilkan titik tangan
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={fingerOcclude}
            onChange={(e) => setFingerOcclude(e.target.checked)}
          />
          Jari menutupi rokok
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={requireRingPinky}
            onChange={(e) => setRequireRingPinky(e.target.checked)}
          />
          Wajib jari manis &amp; kelingking menekuk
        </label>

        <button onClick={handleTestSmoke}>Tes Asap</button>

        <label className="slider">
          Ambang: {threshold.toFixed(2)}
          <input
            type="range"
            min={0.15}
            max={0.70}
            step={0.01}
            value={threshold}
            onChange={(e) => setThreshold(parseFloat(e.target.value))}
          />
        </label>
      </div>

      <div className="stage">
        <div className="mirror-wrap">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="video"
          />
          <canvas ref={canvasRef} className="canvas" />
        </div>
      </div>

      {/* Panel fase & bar di luar mirror agar teks tidak terbalik */}
      <div className="puff-panel">
        <div className="puff-hint">{pub.hint}</div>
        <div className="puff-bar">
          <div
            className="puff-bar-fill"
            style={{ width: `${Math.round(pub.bar * 100)}%` }}
          />
        </div>
        <div className="puff-count">{pub.count}/6</div>
        {pub.sessionDone && (
          <button className="repeat-btn" onClick={handleRepeat}>
            Ulangi
          </button>
        )}
      </div>

      <div className="debug">
        {state.loadingModels && <div className="loading">memuat model...</div>}
        <div>FPS layar: {state.fps}</div>
        <div>Deteksi per detik: {state.detectFps.toFixed(1)}</div>
        <div>Alasan JEPIT tidak aktif: {state.pinchReason ?? '-'}</div>
        <div>Mode aktif: {mode}</div>
        <div>Delegate aktif: {state.delegate ?? '-'}</div>
        <div>
          Ukuran video asli:{' '}
          {state.videoWidth && state.videoHeight
            ? `${state.videoWidth}x${state.videoHeight}`
            : '-'}
        </div>
        <div>
          Rata-rata detectForVideo tangan (30 terakhir):{' '}
          {state.handDetectMs !== null ? `${state.handDetectMs.toFixed(2)} ms` : '-'}
        </div>
        <div>
          Rata-rata detectForVideo wajah (30 terakhir):{' '}
          {state.faceDetectMs !== null ? `${state.faceDetectMs.toFixed(2)} ms` : '-'}
        </div>
        <div>Tangan terdeteksi: {state.handDetected ? 'Ya' : 'Tidak'}</div>
        <div>Wajah terdeteksi: {state.faceDetected ? 'Ya' : 'Tidak'}</div>
        <div>Rasio: {state.ratio !== null ? state.ratio.toFixed(3) : '-'}</div>
        <div>
          Status JEPIT:{' '}
          <span className={state.pinch ? 'pinch-on' : 'pinch-off'}>
            {state.pinch ? 'AKTIF' : 'TIDAK'}
          </span>
        </div>
        <div>
          Jarak ujung filter ke mulut / telapak:{' '}
          {state.mouthDist !== null ? state.mouthDist.toFixed(2) : '-'}
        </div>
        {faceActive && (
          <>
            <div>
              Jarak jepitan ke mulut / telapak:{' '}
              {state.anchorMouthDist !== null ? state.anchorMouthDist.toFixed(2) : '-'}
            </div>
            <div>mulut: {state.mouthSource ?? '-'}</div>
          </>
        )}
        <div>Fase: {phaseLabel}</div>
        <div>d: {pub.d !== null ? pub.d.toFixed(2) : '-'}</div>
        <div>buka: {pub.buka !== null ? pub.buka.toFixed(3) : '-'}</div>
        {state.workerError && (
          <div className="error">Error worker: {state.workerError}</div>
        )}
        {state.error && <div className="error">{state.error}</div>}
      </div>
    </div>
  );
}
