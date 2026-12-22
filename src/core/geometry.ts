/** Плоская геометрия: гомография, четырёхугольники, выборка из растра. */
import { LINEAR_LUT } from './color.ts';
import { leastSquares } from './stats.ts';
import type { Point, Quad, RasterImage } from './types.ts';

/** Матрица 3×3 по строкам. */
export type Homography = [number, number, number, number, number, number, number, number, number];

export function applyHomography(h: Homography, x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

/**
 * Гомография, переводящая точки from в to. Для 4 точек — точная, для большего числа — МНК с весами.
 * weightsX и weightsY — отдельные веса уравнений по x и y. null — точки вырождены.
 */
export function fitHomography(
  from: readonly Point[],
  to: readonly Point[],
  weightsX?: ArrayLike<number>,
  weightsY?: ArrayLike<number>,
): Homography | null {
  const a = normalizer(from);
  const b = normalizer(to);
  if (!a || !b) return null;
  const design: number[][] = [];
  const target: number[] = [];
  const weights: number[] = [];
  for (let i = 0; i < from.length; i++) {
    const x = (from[i].x - a.cx) * a.s;
    const y = (from[i].y - a.cy) * a.s;
    const u = (to[i].x - b.cx) * b.s;
    const v = (to[i].y - b.cy) * b.s;
    design.push([x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]);
    target.push(u, v);
    weights.push(weightsX ? weightsX[i] : 1, weightsY ? weightsY[i] : 1);
  }
  const p = leastSquares(design, target, weights);
  if (!p) return null;
  const inner: Homography = [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], 1];
  const fromNorm: Homography = [a.s, 0, -a.s * a.cx, 0, a.s, -a.s * a.cy, 0, 0, 1];
  const toDenorm: Homography = [1 / b.s, 0, b.cx, 0, 1 / b.s, b.cy, 0, 0, 1];
  const h = multiply(multiply(toDenorm, inner), fromNorm);
  if (!h.every(Number.isFinite) || h[8] === 0) return null;
  return h.map((v) => v / h[8]) as Homography;
}

function normalizer(points: readonly Point[]): { cx: number; cy: number; s: number } | null {
  const n = points.length;
  if (n < 4) return null;
  let cx = 0;
  let cy = 0;
  for (const p of points) {
    cx += p.x / n;
    cy += p.y / n;
  }
  let d = 0;
  for (const p of points) d += Math.hypot(p.x - cx, p.y - cy) / n;
  return d > 0 && Number.isFinite(d) ? { cx, cy, s: 1 / d } : null;
}

export function multiply(a: Homography, b: Homography): Homography {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
    }
  }
  return out as Homography;
}

const UNIT_SQUARE: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/** Единичный квадрат → четырёхугольник. Вырожденный quad приближается билинейно через центр. */
export function quadHomography(quad: Quad): Homography {
  const h = fitHomography(UNIT_SQUARE, quad);
  if (h) return h;
  const [a, b, , d] = quad;
  return [b.x - a.x, d.x - a.x, a.x, b.y - a.y, d.y - a.y, a.y, 0, 0, 1];
}

/** Часть четырёхугольника: прямоугольник [u0..u1]×[v0..v1] в его собственных координатах 0..1. */
export function subQuad(quad: Quad, u0: number, v0: number, u1: number, v1: number): Quad {
  const h = quadHomography(quad);
  return rectQuad(h, u0, v0, u1, v1);
}

export function rectQuad(h: Homography, u0: number, v0: number, u1: number, v1: number): Quad {
  return [
    applyHomography(h, u0, v0),
    applyHomography(h, u1, v0),
    applyHomography(h, u1, v1),
    applyHomography(h, u0, v1),
  ];
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Все повороты в одну сторону и ненулевая площадь. */
export function isConvex(quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!(Math.abs(cross) > 1e-9)) return false;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Точка внутри растра. Координата целого пикселя — его центр. */
export function inside(image: RasterImage, x: number, y: number): boolean {
  return x >= -0.5 && y >= -0.5 && x <= image.width - 0.5 && y <= image.height - 0.5;
}

/**
 * Билинейная выборка в линейном RGB (свет складывается линейно).
 * Пишет три числа в out начиная с offset. За краем повторяется крайний пиксель.
 */
export function sampleLinear(image: RasterImage, x: number, y: number, out: Float64Array, offset: number): void {
  const { width, height, data } = image;
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  for (let c = 0; c < 3; c++) {
    out[offset + c] =
      w00 * LINEAR_LUT[data[i00 + c]] +
      w10 * LINEAR_LUT[data[i10 + c]] +
      w01 * LINEAR_LUT[data[i01 + c]] +
      w11 * LINEAR_LUT[data[i11 + c]];
  }
}
