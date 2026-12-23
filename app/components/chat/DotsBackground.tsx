import { useEffect, useRef } from 'react';

/**
 * Animated dot-field background — the exact canvas used by the Games tab on
 * thefortz.me, ported so the Studio start screen shares the same texture.
 *
 * A sparse grid of small squares whose opacity pulses from a layered
 * sine/cosine flow field. The canvas itself is transparent; the page supplies
 * the magenta background and the canvas sits behind the start cards.
 */

const STEP = 18; // grid spacing (px)
const SIZE = 4; // dot size (px)
const KEEP_ABOVE = 0.72; // keep only the top slice of seeds, so the field is sparse

const BASE_COLORS: Array<[number, number, number]> = [
  [83, 177, 135],
  [83, 145, 195],
  [77, 170, 175],
  [190, 135, 100],
  [145, 115, 185],
];

// Lift each swatch toward white so the dots read on the bright background.
const COLOR_LIFT = 0.42;
const COLORS: Array<[number, number, number]> = BASE_COLORS.map(([r, g, b]) => [
  Math.round(r + (255 - r) * COLOR_LIFT),
  Math.round(g + (255 - g) * COLOR_LIFT),
  Math.round(b + (255 - b) * COLOR_LIFT),
]);

type Dot = {
  x: number;
  y: number;
  seed: number;
  color: [number, number, number];
  opacity: number;
};

function hash(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function pattern(x: number, y: number, t: number, seed: number) {
  const a = Math.sin(x * 13 + y * 5 + t * 1.1);
  const b = Math.cos(y * 11 - x * 7 + t * 0.9);
  const c = Math.sin(x * 8 - y * 12 + t * 0.8);
  const d = Math.cos(x * 17 + y * 9 - t * 0.7);

  const noise = (a + b + c + d) / 4;
  const variation = Math.sin(x * 19 + seed * 10) * Math.cos(y * 16 + seed * 8);

  return noise * 0.55 + variation * 0.25 + 0.2;
}

export default function DotsBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let W = 0;
    let H = 0;
    let dots: Dot[] = [];
    let raf = 0;
    let running = true;

    const reduceMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = () => {
      const maxDpr = Math.min(window.devicePixelRatio || 1, 2);

      W = canvas.clientWidth || window.innerWidth;
      H = canvas.clientHeight || window.innerHeight;

      const dpr = W * H * maxDpr * maxDpr > 6_000_000 ? 1 : maxDpr;

      canvas.width = Math.max(1, Math.floor(W * dpr));
      canvas.height = Math.max(1, Math.floor(H * dpr));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      dots = [];

      let col = 0;
      for (let x = 0; x < W; x += STEP) {
        let row = 0;
        for (let y = 0; y < H; y += STEP) {
          const seed = hash(col, row);

          // Keep only a few particles, so the field stays very sparse.
          if (seed > KEEP_ABOVE) {
            dots.push({
              x,
              y,
              seed,
              color: COLORS[Math.floor(seed * COLORS.length)] || COLORS[0],
              opacity: 0,
            });
          }

          row++;
        }
        col++;
      }
    };

    const drawFrame = (time: number) => {
      const t = time * 0.001;

      ctx.clearRect(0, 0, W, H);

      for (let i = 0; i < dots.length; i++) {
        const p = dots[i];
        const nx = p.x / W;
        const ny = p.y / H;

        const flow = pattern(nx, ny, t, p.seed);

        const threshold = 0.16 + p.seed * 0.17;
        const target = flow > threshold ? 0.62 : 0;

        const response = target > p.opacity ? 0.12 : 0.09;
        p.opacity += (target - p.opacity) * response;

        if (p.opacity < 0.03) continue;

        const [r, g, b] = p.color;
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${p.opacity})`;
        ctx.fillRect(p.x, p.y, SIZE, SIZE);
      }
    };

    const loop = (time: number) => {
      if (!running) return;
      drawFrame(time);
      raf = requestAnimationFrame(loop);
    };

    const start = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };

    const stop = () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        start();
      }
    };

    resize();

    if (reduceMotion) {
      drawFrame(0);
    } else {
      raf = requestAnimationFrame(loop);
      document.addEventListener('visibilitychange', onVisibility);
    }

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resize();

        if (reduceMotion) {
          drawFrame(0);
        }
      }, 120);
    };
    window.addEventListener('resize', onResize);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.clearTimeout(resizeTimer);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 0,
      }}
    />
  );
}
