import type { DrawState } from './useTracking';

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export function drawFrame(ctx: CanvasRenderingContext2D, state: DrawState) {
  const { hand, face, pinch, cigarette, hideCigarette, showHandPoints } = state;

  // Gambar titik tengah bibir jika wajah terdeteksi / tersimpan
  if (face && face.mouthCenter) {
    ctx.beginPath();
    ctx.arc(face.mouthCenter.x, face.mouthCenter.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ff00ff';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  if (!hand) return;

  if (showHandPoints) {
    // Gambar 21 titik tangan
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

    // Gambar garis koneksi tangan
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2;
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(hand[a].x, hand[a].y);
      ctx.lineTo(hand[b].x, hand[b].y);
      ctx.stroke();
    }
  }

  // Gambar rokok jika jepit aktif dan tidak disembunyikan (Mode NORMAL)
  if (!hideCigarette && pinch && cigarette) {
    const { anchor, angle, palm } = cigarette;
    const length = 1.1 * palm;
    const thickness = 0.12 * palm;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    // Jangkar berada di 30% panjang dari ujung filter.
    // Ujung filter = anchor - dir * 0.3 * length
    const filterTip = {
      x: anchor.x - dirX * 0.3 * length,
      y: anchor.y - dirY * 0.3 * length,
    };

    ctx.save();
    ctx.translate(filterTip.x, filterTip.y);
    ctx.rotate(angle);

    // Badan rokok (putih)
    ctx.fillStyle = '#f0f0f0';
    ctx.fillRect(0, -thickness / 2, length, thickness);

    // Filter cokelat (30% pertama dari ujung filter)
    const filterLen = 0.3 * length;
    ctx.fillStyle = '#8b5a2b';
    ctx.fillRect(0, -thickness / 2, filterLen, thickness);

    // Ujung bara oranye
    const emberLen = 0.08 * length;
    ctx.fillStyle = '#ff6600';
    ctx.fillRect(length - emberLen, -thickness / 2, emberLen, thickness);

    ctx.restore();
  }
}
