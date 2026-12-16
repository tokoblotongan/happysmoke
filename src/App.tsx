import { useRef, useState, useCallback } from 'react';
import { useTracking, type DrawState } from './useTracking';
import { drawFrame } from './drawCigarette';

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [faceEnabled, setFaceEnabled] = useState(false);
  const [threshold, setThreshold] = useState(0.35);
  const [requireRingPinky, setRequireRingPinky] = useState(false);
  const [flipDirection, setFlipDirection] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);

  const onDraw = useCallback((ctx: CanvasRenderingContext2D, state: DrawState) => {
    drawFrame(ctx, state);
  }, []);

  const { state, startCamera, stopCamera } = useTracking({
    videoRef,
    canvasRef,
    faceEnabled,
    threshold,
    requireRingPinky,
    flipDirection,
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

  return (
    <div className="app">
      <h1>Uji Kamera AR</h1>

      <div className="controls">
        {!cameraOn ? (
          <button onClick={handleStart}>Mulai Kamera</button>
        ) : (
          <button onClick={handleStop}>Hentikan Kamera</button>
        )}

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
        <div>FPS: {state.fps}</div>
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
        {state.error && <div className="error">{state.error}</div>}
      </div>
    </div>
  );
}
