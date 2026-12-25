/** Геометрия для экрана: порядок точек рамки, положение ячеек сетки. Измерения делает только ядро. */
import type { Point, Quad } from '../core/index.ts';

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Четыре точки, поставленные по углам полоски в любом порядке → рамка для ядра.
 * Обход по часовой стрелке, сторона [0]→[1] — длинная. Начало угадываем: слева направо,
 * а у вертикальной полоски снизу вверх (так ложится страница, снятая боком).
 */
export function frameFromPoints(points: readonly Point[]): Quad {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const [a, b, c, d] = [...points].sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
  const quad: Quad = distance(a, b) + distance(c, d) >= distance(b, c) + distance(d, a) ? [a, b, c, d] : [b, c, d, a];
  const dx = quad[1].x - quad[0].x + quad[2].x - quad[3].x;
  const dy = quad[1].y - quad[0].y + quad[2].y - quad[3].y;
  const forward = Math.abs(dx) >= Math.abs(dy) ? dx > 0 : dy < 0;
  return forward ? quad : turnAround(quad);
}

/** Та же рамка, но начинается с другого конца. */
export const turnAround = ([a, b, c, d]: Quad): Quad => [c, d, a, b];

/** Точка (u, v) единичного квадрата внутри четырёхугольника с учётом перспективы. */
export function pointInQuad([p0, p1, p2, p3]: Quad, u: number, v: number): Point {
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dx2 = p3.x - p2.x;
  const dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = det ? (sx * dy2 - dx2 * sy) / det : 0;
  const k = det ? (dx1 * sy - sx * dy1) / det : 0;
  const w = g * u + k * v + 1;
  return {
    x: ((p1.x - p0.x + g * p1.x) * u + (p3.x - p0.x + k * p3.x) * v + p0.x) / w,
    y: ((p1.y - p0.y + g * p1.y) * u + (p3.y - p0.y + k * p3.y) * v + p0.y) / w,
  };
}

export function isInside(quad: Quad, point: Point): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b] = [quad[i], quad[(i + 1) % 4]];
    const cross = Math.sign((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x));
    if (cross !== 0 && sign !== 0 && cross !== sign) return false;
    sign ||= cross;
  }
  return true;
}


/**
 * Углы картинки по часовой стрелке от левого верхнего. turns — сколько раз картинку повернули:
 * её верх может быть сбоку, если лист сняли боком.
 */
export function cornersFromPoints(points: readonly Point[], turns = 0): Quad {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const around = [...points].sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
  return around.map((_, i) => around[(i + turns) % 4]) as Quad;
}

/** Сколько поворотов в рамке, которую вернуло распознавание. */
export function turnsOf(quad: Quad): number {
  const [first] = quad;
  return Math.max(0, cornersFromPoints(quad).findIndex(({ x, y }) => x === first.x && y === first.y));
}
