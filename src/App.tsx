import { useRef, useState, useCallback } from 'react';
import {
  useTracking,
  type DelegateType,
  type DrawState,
  type TrackingMode,
} from './useTracking';
import { drawFrame } from './drawCigarette';

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [delegate, setDelegate] = useState<DelegateType>('GPU');
  const [mode, setMode] = useState<TrackingMode>('NORMAL');
  const [faceEnabled, setFaceEnabled] = useState(false);
  const [threshold, setThreshold] = useState(0.40);
  const [requireRingPinky, setRequireRingPinky] = useState(false);
  const [flipDirection, setFlipDirection] = useState(false);
  const [showHandPoints, setShowHandPoints] = useState(true);
  const [cameraOn, setCameraOn] = useState(false);

  const onDraw = useCallback((ctx: CanvasRenderingContext2D, state: DrawState) => {
    drawFrame(ctx, state);
  }, []);

  const { state, startCamera, stopCamera } = useTracking({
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
  });

  const handleStart = useCallback(async () => {
    setCameraOn(true);
    await startCamera();
  }, [startCamera]);

  const handleStop = useCallback(() => {
    setCameraOn(false);
    stopCamera();
  }, [stopCamera]);

  const faceActive = mode === 'EMBUS' || faceEnabled;

  return (
    <div className="app">
      <h1>Uji Kamera AR</h1>

      <div className="controls">
        {!cameraOn ? (
          <button onClick={handleStart}>Mulai Kamera</button>
        ) : (
          <button onClick={handleStop}>Hentikan Kamera</button>
        )}

        <button
          className={delegate === 'GPU' ? 'active' : ''}
          disabled={state.loadingModels}
          onClick={() => setDelegate('GPU')}
        >
          GPU
        </button>

        <button
          className={delegate === 'CPU' ? 'active' : ''}
          disabled={state.loadingModels}
          onClick={() => setDelegate('CPU')}
        >
          CPU
        </button>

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
            checked={requireRingPinky}
            onChange={(e) => setRequireRingPinky(e.target.checked)}
          />
          Wajib jari manis &amp; kelingking menekuk
        </label>

        <button onClick={() => setFlipDirection((v) => !v)}>
          Balik arah
        </button>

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

      <div className="debug">
        {state.loadingModels && <div className="loading">memuat model...</div>}
        <div>FPS: {state.fps}</div>
        <div>Alasan JEPIT tidak aktif: {state.pinchReason ?? '-'}</div>
        <div>Mode aktif: {mode}</div>
        <div>
          Delegate aktif: Tangan {state.handDelegate ?? '-'} | Wajah{' '}
          {state.faceDelegate ?? '-'}
        </div>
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
            <div>
              mulut: {state.mouthSource ?? '-'}
            </div>
          </>
        )}
        {state.error && <div className="error">{state.error}</div>}
      </div>
    </div>
  );
}
