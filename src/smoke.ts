export interface SmokeParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size0: number;
  size1: number;
  rotation: number;
  rotSpeed: number;
  alpha: number;
  origin: 'mouth' | 'ember';
}

let smokeSprite: HTMLCanvasElement | null = null;

/** Buat SATU gambar lingkaran lembut (gradasi radial) sekali saja. */
export function getSmokeSprite(): HTMLCanvasElement {
  if (smokeSprite) return smokeSprite;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2
  );
  grad.addColorStop(0, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  smokeSprite = c;
  return c;
}

export function spawnMouthSmoke(
  particles: SmokeParticle[],
  x: number,
  y: number,
  mouthWidth: number
): void {
  if (particles.length >= 80) return;
  const baseSize = Math.max(8, mouthWidth * 0.35);
  particles.push({
    x,
    y,
    vx: (Math.random() - 0.5) * 0.04 * mouthWidth,
    vy: 0.06 * mouthWidth + Math.random() * 0.02 * mouthWidth,
    age: 0,
    life: 2 + Math.random(),
    size0: baseSize * (0.5 + Math.random() * 0.3),
    size1: baseSize * (4 + Math.random() * 2),
    rotation: Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 0.8,
    alpha: 0.55 + Math.random() * 0.2,
    origin: 'mouth',
  });
}

export function spawnEmberSmoke(
  particles: SmokeParticle[],
  x: number,
  y: number
): void {
  // hitung partikel ember yang masih hidup
  let emberCount = 0;
  for (const p of particles) {
    if (p.origin === 'ember' && p.age < p.life) emberCount++;
  }
  if (emberCount >= 25) return;
  particles.push({
    x,
    y,
    vx: (Math.random() - 0.5) * 6,
    vy: -18 - Math.random() * 14,
    age: 0,
    life: 1.2 + Math.random() * 0.8,
    size0: 4 + Math.random() * 3,
    size1: 14 + Math.random() * 8,
    rotation: Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 1.2,
    alpha: 0.35 + Math.random() * 0.15,
    origin: 'ember',
  });
}

export function updateSmoke(particles: SmokeParticle[], dt: number): void {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.age += dt;
    if (p.age >= p.life) {
      particles.splice(i, 1);
      continue;
    }
    const t = p.age / p.life;

    if (p.origin === 'mouth') {
      // melambat: kecepatan dikurangi seiring waktu
      const damp = 1 - t * 0.85;
      p.x += p.vx * dt * damp;
      p.y += p.vy * dt * damp;
      // naik sedikit setelah awal
      if (t > 0.3) p.vy -= 4 * dt;
    } else {
      // ember: naik berkelok
      p.x += (p.vx + Math.sin(p.age * 3 + p.rotation) * 10) * dt;
      p.y += p.vy * dt;
      p.vy *= 1 - 0.15 * dt;
    }
    p.rotation += p.rotSpeed * dt;
  }
}

export function drawSmoke(
  ctx: CanvasRenderingContext2D,
  particles: SmokeParticle[]
): void {
  const sprite = getSmokeSprite();
  for (const p of particles) {
    const t = p.age / p.life;
    const size = p.size0 + (p.size1 - p.size0) * t;
    // pudar di akhir
    const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
    const alpha = p.alpha * fade;
    if (alpha <= 0.01) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rotation);
    ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
    ctx.restore();
  }
}
