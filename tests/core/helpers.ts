/** Общее для тестов ядра: синтетические фото, загрузка подготовленных образцов, проверка скорости. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fromLinear, toLinear } from '../../src/core/color.ts';
import type { LinearRgb } from '../../src/core/color.ts';
import { applyHomography, fitHomography } from '../../src/core/geometry.ts';
import type { Homography } from '../../src/core/geometry.ts';
import type { Point, Quad, RasterImage, Rgb } from '../../src/core/types.ts';

/** Повторяемый генератор случайных чисел 0..1 (mulberry32). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function elapsed(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** Работа, похожая на подбор: тысячи небольших массивов и их суммирование. */
function probe(): number {
  const columns = Array.from({ length: 3000 }, (_, k) => new Float64Array(288).map((_, x) => Math.sqrt(k * x + 1)));
  const row = new Float64Array(288);
  for (let k = 0; k < 30000; k++) {
    const [p, q] = [columns[(k * 7919) % 3000], columns[(k * 104729) % 3000]];
    for (let x = 0; x < 288; x++) row[x] += p[x] - q[x];
  }
  return row[5];
}
/** Время probe на свободном ноутбуке проекта с небольшим запасом, мс. */
const PROBE_MS = 25;
/** Под нагрузкой порог растёт не больше чем во столько раз. */
const MAX_SLOWDOWN = 4;

/**
 * Проверяет, что run укладывается в limit миллисекунд на свободном компьютере.
 *
 * Тесты идут параллельно, и соседние процессы замедляют счёт в 4–7 раз. Поэтому засчитывается лучший
 * из пяти запусков, а если не уложился ни один, порог умножается на замедление, измеренное тут же
 * работой постоянного объёма. На свободном компьютере замедления нет и порог остаётся строгим.
 */
export function assertFast(limit: number, run: () => unknown): void {
  const times: number[] = [];
  const probes: number[] = [];
  while (times.length < 5) {
    times.push(elapsed(run));
    if (Math.min(...times) < limit) return;
    probes.push(elapsed(probe));
  }
  const slowdown = Math.min(MAX_SLOWDOWN, Math.max(1, Math.min(...probes) / PROBE_MS));
  assert.ok(
    Math.min(...times) < limit * slowdown,
    `запуски, мс: ${times.map((t) => t.toFixed(0)).join(', ')}; порог ${limit} × ${slowdown.toFixed(1)}`,
  );
}

export const linear = (rgb: Rgb): LinearRgb => [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])];
export const PAPER: LinearRgb = [1, 1, 1];

/** Поверхность в своих координатах: отражение относительно бумаги, null — прозрачно. */
export interface Layer {
  /** Координаты фото → координаты поверхности. */
  toSurface: Homography;
  paint(u: number, v: number): LinearRgb | null;
}

export interface Scene {
  width: number;
  height: number;
  /** Свет и оттенок камеры в точке фото: цвет чистой бумаги в линейном RGB. */
  light(x: number, y: number): LinearRgb;
  layers: Layer[];
  /** Среднеквадратичный шум камеры в единицах sRGB. */
  noise?: number;
}

/** Рисует сцену: свет × отражение, сглаживание 3×3 в линейном RGB, затем 8 бит sRGB. */
export function render(scene: Scene): RasterImage {
  const { width, height, light, layers } = scene;
  const data = new Uint8ClampedArray(width * height * 4);
  const rnd = random(12345);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const lit = light(x, y);
      const sum = [0, 0, 0];
      for (let k = 0; k < 9; k++) {
        const px = x + ((k % 3) - 1) / 3;
        const py = y + (Math.floor(k / 3) - 1) / 3;
        let color = PAPER;
        for (const layer of layers) {
          const h = layer.toSurface;
          const w = h[6] * px + h[7] * py + h[8];
          const u = (h[0] * px + h[1] * py + h[2]) / w;
          const v = (h[3] * px + h[4] * py + h[5]) / w;
          color = layer.paint(u, v) ?? color;
        }
        for (let c = 0; c < 3; c++) sum[c] += color[c] / 9;
      }
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const jitter = scene.noise ? scene.noise * Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd()) : 0;
        data[o + c] = fromLinear(Math.min(1, sum[c] * lit[c])) + jitter;
      }
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Гомографии между прямоугольником [0..w]×[0..h] поверхности и четырёхугольником на фото. */
export function placed(quad: Quad, w: number, h: number): { toPhoto: Homography; toSurface: Homography } {
  const corners: Quad = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const toPhoto = fitHomography(corners, quad);
  const toSurface = fitHomography(quad, corners);
  if (!toPhoto || !toSurface) throw new Error('вырожденный четырёхугольник');
  return { toPhoto, toSurface };
}

export const at = (h: Homography, x: number, y: number): Point => applyHomography(h, x, y);

export function gap(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function maxGap(a: readonly Point[], b: readonly Point[]): number {
  return Math.max(...a.map((p, i) => gap(p, b[i])));
}

/** Образец, подготовленный scripts/core-make-fixtures.py. null — файлов нет. */
export function loadSample(name: string): RasterImage | null {
  const base = new URL(`../../samples/raw/${name}`, import.meta.url);
  if (!existsSync(new URL(`${base.href}.json`)) || !existsSync(new URL(`${base.href}.rgba`))) return null;
  const { width, height } = JSON.parse(readFileSync(new URL(`${base.href}.json`), 'utf8')) as RasterImage;
  return { width, height, data: new Uint8Array(readFileSync(new URL(`${base.href}.rgba`))) };
}
