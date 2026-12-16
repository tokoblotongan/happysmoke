// Asap rokok untuk canvas 2D. Semua posisi dalam piksel canvas.
export type Point = { x: number; y: number };
export type SmokeInput = {
  mouth: Point | null;
  mouthW: number;        // jarak titik bibir 61-291 dalam piksel
  dir: number;           // arah embusan (radian, 0 = kanan, positif = ke bawah)
  ember: Point | null;   // ujung bara, null jika rokok disembunyikan
};

type Puff = {
  x: number; y: number; vx: number; vy: number;
  age: number; life: number; size: number; grow: number;
  rot: number; spin: number; sprite: number; alpha: number; seed: number;
};
type Wisp = { x: number; y: number; age: number; seed: number };
type AnyCanvas = HTMLCanvasElement;

const SPRITE = 128;
const MAX_PUFFS = 170;
const WISP_LIFE = 1.6;

function makeNoise(seed: number) {
  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const u = smooth(x - xi), v = smooth(y - yi);
    const a = hash(xi, yi), b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return (x: number, y: number) => {
    let sum = 0, amp = 0.5, f = 1;
    for (let i = 0; i < 4; i++) { sum += amp * noise(x * f, y * f); f *= 2; amp *= 0.5; }
    return sum;
  };
}

// Gumpalan bertekstur, dibuat sekali lalu dipakai ulang.
function makeSprite(seed: number, create: () => AnyCanvas): AnyCanvas {
  const c = create();
  c.width = c.height = SPRITE;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(SPRITE, SPRITE);
  const fbm = makeNoise(seed);
  for (let y = 0; y < SPRITE; y++) {
    for (let x = 0; x < SPRITE; x++) {
      const nx = x / SPRITE, ny = y / SPRITE;
      const wx = fbm(nx * 3 + 5, ny * 3) - 0.47;
      const wy = fbm(nx * 3, ny * 3 + 9) - 0.47;
      const dx = (nx - 0.5) * 2 + wx * 0.9, dy = (ny - 0.5) * 2 + wy * 0.9;
      const fall = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy));
      const tex = Math.max(0, fbm(nx * 5 + wx * 3, ny * 5 + wy * 3) - 0.25) * 1.9;
      const edge = Math.max(0, 1 - Math.hypot(nx - 0.5, ny - 0.5) * 2);
      const a = Math.min(1, Math.pow(fall, 1.1) * tex * 1.5) * Math.min(1, edge * 3);
      const i = (y * SPRITE + x) * 4;
      img.data[i] = 228; img.data[i + 1] = 231; img.data[i + 2] = 235;
      img.data[i + 3] = a * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export class Smoke {
  private sprites: AnyCanvas[];
  private puffs: Puff[] = [];
  private wisps: Wisp[] = [];
  private time = 0;
  private exhaleLeft = 0;
  private exhaleTotal = 0;
  private puffDebt = 0;
  private wispDebt = 0;
  private unit = 30;
  private thick = 0.6;

  constructor(create: () => AnyCanvas = () => document.createElement('canvas')) {
    this.sprites = [1, 2, 3, 4, 5, 6].map((s) => makeSprite(s, create));
  }

  /** thickness 0..1: makin lama isapan, makin tebal. */
  exhale(seconds = 2.2, thickness = 0.6) {
    this.exhaleLeft = this.exhaleTotal = seconds;
    this.thick = Math.min(1, Math.max(0, thickness));
    this.puffDebt = 0;
  }
  /** Panggil saat mulut ditutup: semburan diakhiri dengan halus. */
  stop() {
    if (this.exhaleLeft <= 0.3) return;
    const done = 1 - this.exhaleLeft / this.exhaleTotal;
    this.exhaleLeft = 0.3;
    this.exhaleTotal = 0.3 / Math.max(0.05, 1 - done);
  }
  get busy() { return this.exhaleLeft > 0 || this.puffs.length > 0; }
  clear() { this.puffs = []; this.wisps = []; this.exhaleLeft = 0; }

  update(dt: number, input: SmokeInput) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const W = Math.max(12, input.mouthW);
    this.unit = W;

    if (this.exhaleLeft > 0 && input.mouth) {
      const done = 1 - this.exhaleLeft / this.exhaleTotal;
      const force = Math.min(1, done * 8) * (1 - done * done * 0.7);
      this.puffDebt += dt * (30 + 40 * this.thick) * force;
      while (this.puffDebt >= 1) {
        this.puffDebt -= 1;
        if (this.puffs.length >= MAX_PUFFS) this.puffs.shift();
        const angle = input.dir + (Math.random() - 0.5) * 0.3;
        const speed = W * (6 + Math.random() * 7) * (0.55 + 0.45 * force);
        this.puffs.push({
          x: input.mouth.x, y: input.mouth.y + (Math.random() - 0.5) * W * 0.12,
          vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
          age: 0, life: 1.8 + Math.random() * 1.4,
          size: W * 0.35, grow: W * (1.7 + Math.random() * 2.3) * (0.8 + 0.35 * this.thick),
          rot: Math.random() * 6.28, spin: (Math.random() - 0.5) * 1.6,
          sprite: Math.floor(Math.random() * this.sprites.length),
          alpha: (0.22 + Math.random() * 0.2) * (0.65 + 0.9 * this.thick), seed: Math.random() * 100,
        });
      }
      this.exhaleLeft -= dt;
    }

    const drag = Math.exp(-2.1 * dt);
    for (const p of this.puffs) {
      p.age += dt;
      const swirl = W * 8 * Math.min(1, p.age);
      p.vx = p.vx * drag + Math.sin(p.y / W * 1.3 + this.time * 2 + p.seed * 0.12) * swirl * dt;
      p.vy = p.vy * drag + (Math.cos(p.x / W * 1.1 - this.time * 1.7 + p.seed * 0.12) * swirl - W * 0.9) * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    this.puffs = this.puffs.filter((p) => p.age < p.life);

    for (const w of this.wisps) {
      w.age += dt;
      w.y -= W * 2.2 * dt;
      w.x += Math.sin(w.age * 4.5 + w.seed) * W * 3.2 * w.age * dt;
    }
    this.wisps = this.wisps.filter((w) => w.age < WISP_LIFE);
    if (input.ember) {
      this.wispDebt += dt * 30;
      while (this.wispDebt >= 1) {
        this.wispDebt -= 1;
        this.wisps.push({ x: input.ember.x, y: input.ember.y, age: 0, seed: this.time * 2.3 });
      }
    }
  }

  draw(ctx: CanvasRenderingContext2D) {
    ctx.save();
    // Pita asap tipis dari bara
    ctx.lineCap = 'butt';
    for (let i = 1; i < this.wisps.length; i++) {
      const a = this.wisps[i - 1], b = this.wisps[i];
      if (Math.hypot(a.x - b.x, a.y - b.y) > this.unit * 0.8) continue;
      const fade = 1 - a.age / WISP_LIFE;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = `rgba(225,230,238,${0.1 * fade})`;
      ctx.lineWidth = this.unit * (0.12 + a.age * 0.45);
      ctx.stroke();
      ctx.strokeStyle = `rgba(245,247,250,${0.45 * fade * fade})`;
      ctx.lineWidth = Math.max(0.7, this.unit * 0.06);
      ctx.stroke();
    }
    // Kepulan dari mulut
    for (const p of this.puffs) {
      const t = p.age / p.life;
      const size = p.size + p.grow * (1 - Math.exp(-2.2 * p.age));
      const fadeIn = Math.min(1, p.age * 10);
      ctx.globalAlpha = p.alpha * fadeIn * Math.pow(1 - t, 1.4);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.drawImage(this.sprites[p.sprite], -size / 2, -size / 2, size, size);
      ctx.restore();
    }
    ctx.restore();
  }
}
