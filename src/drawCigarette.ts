import type { DrawState, HandLandmarks } from './useTracking';

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

let scratchCanvas: HTMLCanvasElement | null = null;

function getScratchCanvas(width: number, height: number): HTMLCanvasElement {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
  }
  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  return scratchCanvas;
}

function avgZ(hand: HandLandmarks, indices: number[]): number {
  let sum = 0;
  for (const idx of indices) {
    sum += hand[idx].z ?? 0;
  }
  return sum / indices.length;
}

function drawCylinderCigarette(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  thickness: number,
  emberGlow = 0,
  emberPulse = 0
) {
  const halfT = thickness / 2;
  const filterEnd = 0.3 * length;
  const bodyEnd = 0.9 * length;
  const ashEnd = 0.95 * length;
  const radius = Math.min(halfT, thickness * 0.28);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // Bentuk silinder berujung sedikit membulat sebagai clip
  ctx.beginPath();
  ctx.roundRect(0, -halfT, length, thickness, radius);
  ctx.clip();

  // Filter cokelat jingga 30% dengan gradasi silinder
  const filterGrad = ctx.createLinearGradient(0, -halfT, 0, halfT);
  filterGrad.addColorStop(0, '#e89848');
  filterGrad.addColorStop(0.35, '#cc762b');
  filterGrad.addColorStop(1, '#7d4010');
  ctx.fillStyle = filterGrad;
  ctx.fillRect(0, -halfT, filterEnd, thickness);

  // Batang putih gading dengan gradasi silinder
  const bodyGrad = ctx.createLinearGradient(0, -halfT, 0, halfT);
  bodyGrad.addColorStop(0, '#fffdf7');
  bodyGrad.addColorStop(0.45, '#f2ede0');
  bodyGrad.addColorStop(1, '#c4bdb0');
  ctx.fillStyle = bodyGrad;
  ctx.fillRect(filterEnd, -halfT, bodyEnd - filterEnd, thickness);

  // Ujung abu dengan gradasi silinder
  const ashGrad = ctx.createLinearGradient(0, -halfT, 0, halfT);
  ashGrad.addColorStop(0, '#9c9c9c');
  ashGrad.addColorStop(0.5, '#6b6b6b');
  ashGrad.addColorStop(1, '#3d3d3d');
  ctx.fillStyle = ashGrad;
  ctx.fillRect(bodyEnd, -halfT, ashEnd - bodyEnd, thickness);

  // Bara oranye menyala di ujung, makin terang & berdenyut saat ISAP
  const glow = Math.max(0, Math.min(1, emberGlow));
  const pulse = 0.5 + 0.5 * emberPulse;
  const boost = glow * (0.45 + 0.55 * pulse);
  const topG = Math.round(179 + boost * 65);
  const topB = Math.round(56 + boost * 90);
  const midG = Math.round(85 + boost * 80);
  const midB = Math.round(0 + boost * 35);
  const botR = Math.round(168 + boost * 75);
  const botG = Math.round(34 + boost * 55);

  const emberGrad = ctx.createLinearGradient(0, -halfT, 0, halfT);
  emberGrad.addColorStop(0, `rgb(255,${topG},${topB})`);
  emberGrad.addColorStop(0.5, `rgb(255,${midG},${midB})`);
  emberGrad.addColorStop(1, `rgb(${botR},${botG},0)`);
  ctx.fillStyle = emberGrad;
  ctx.fillRect(ashEnd, -halfT, length - ashEnd, thickness);

  ctx.restore();
}

function drawFingerOcclusion(
  ctx: CanvasRenderingContext2D,
  hand: HandLandmarks,
  video: HTMLVideoElement,
  P: number,
  mouth: { x: number; y: number } | null
) {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  if (width <= 0 || height <= 0 || video.readyState < 2) return;

  const indexIndices = [5, 6, 7, 8];
  const middleIndices = [9, 10, 11, 12];
  const chosen =
    avgZ(hand, indexIndices) <= avgZ(hand, middleIndices)
      ? indexIndices
      : middleIndices;

  const scratch = getScratchCanvas(width, height);
  const sctx = scratch.getContext('2d');
  if (!sctx) return;

  sctx.save();
  sctx.globalCompositeOperation = 'source-over';
  sctx.clearRect(0, 0, width, height);

  // Mask garis tebal ujung bulat selebar 0.2 x P pada satu jari terpilih
  sctx.lineCap = 'round';
  sctx.lineJoin = 'round';
  sctx.lineWidth = 0.2 * P;
  sctx.strokeStyle = '#ffffff';
  sctx.beginPath();
  sctx.moveTo(hand[chosen[0]].x, hand[chosen[0]].y);
  for (let i = 1; i < chosen.length; i++) {
    sctx.lineTo(hand[chosen[i]].x, hand[chosen[i]].y);
  }
  sctx.stroke();

  // Jangan gambar ulang bagian dalam radius 0.15 x P dari M
  if (mouth) {
    sctx.globalCompositeOperation = 'destination-out';
    sctx.beginPath();
    sctx.arc(mouth.x, mouth.y, 0.15 * P, 0, Math.PI * 2);
    sctx.fill();
  }

  // Gambar ulang video hanya di area mask jari yang tersisa
  sctx.globalCompositeOperation = 'source-in';
  sctx.drawImage(video, 0, 0, width, height);
  sctx.restore();

  ctx.drawImage(scratch, 0, 0);
}

export interface DrawCigaretteState extends DrawState {
  showCigarette: boolean;
  emberGlow: number;
  emberPulse: number;
}

export function drawFrame(ctx: CanvasRenderingContext2D, state: DrawCigaretteState) {
  const {
    hand,
    face,
    video,
    palm,
    pinch,
    nearMouth,
    cigarette,
    hideCigarette,
    showHandPoints,
    fingerOcclude,
    showCigarette,
    emberGlow,
    emberPulse,
  } = state;

  const showingCig = !hideCigarette && showCigarette && pinch && cigarette;

  // 1. Jika jauh dari mulut: gambar rokok utuh terlebih dahulu lalu penutup jari
  if (showingCig && cigarette && !nearMouth) {
    drawCylinderCigarette(
      ctx,
      cigarette.filterTip.x,
      cigarette.filterTip.y,
      cigarette.angle,
      cigarette.length,
      cigarette.thickness,
      emberGlow,
      emberPulse
    );

    if (fingerOcclude && hand && video && palm && palm > 0) {
      drawFingerOcclusion(ctx, hand, video, palm, face?.mouthCenter ?? null);
    }
  }

  // 2. Gambar titik tengah bibir jika wajah terdeteksi / tersimpan
  if (face && face.mouthCenter) {
    ctx.beginPath();
    ctx.arc(face.mouthCenter.x, face.mouthCenter.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ff00ff';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 3. Gambar titik dan koneksi tangan jika aktif
  if (hand && showHandPoints) {
    for (let i = 0; i < hand.length; i++) {
      const p = hand[i];
      ctx.beginPath();
      if (i === 8) {
        ctx.fillStyle = '#00ff00';
      } else if (i === 12) {
        ctx.fillStyle = '#ff0000';
      } else {
        ctx.fillStyle = '#00aaff';
      }
      ctx.arc(p.x, p.y, i === 8 || i === 12 ? 6 : 4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2;
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(hand[a].x, hand[a].y);
      ctx.lineTo(hand[b].x, hand[b].y);
      ctx.stroke();
    }
  }

  // 4. Jika dekat mulut: gambar rokok PALING ATAS, tanpa penutup jari
  if (showingCig && cigarette && nearMouth) {
    drawCylinderCigarette(
      ctx,
      cigarette.filterTip.x,
      cigarette.filterTip.y,
      cigarette.angle,
      cigarette.length,
      cigarette.thickness,
      emberGlow,
      emberPulse
    );
  }
}
