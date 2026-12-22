/** Плоская геометрия для вырезания фрагментов фото и обратного пересчёта координат. */
import type { Point, Quad } from '../core/types.ts';

/** Точка (u, v) → точка фото. */
export type PlaneMap = (u: number, v: number) => Point;

/**
 * Проективное преобразование единичного квадрата в четырёхугольник:
 * (0,0) → [0], (1,0) → [1], (1,1) → [2], (0,1) → [3]. Четырёхугольник должен быть выпуклым.
 */
export function unitToQuad([p0, p1, p2, p3]: Quad): PlaneMap {
  const dx1 = p1.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dx2 = p3.x - p2.x;
  const dy2 = p3.y - p2.y;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  const [a, b] = [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x];
  const [d, e] = [p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y];
  return (u, v) => {
    const w = g * u + h * v + 1;
    return { x: (a * u + b * v + p0.x) / w, y: (d * u + e * v + p0.y) / w };
  };
}

/** Прямоугольник [u0..u1]×[v0..v1] плоскости на фото. */
export function rectOnPhoto(map: PlaneMap, u0: number, v0: number, u1: number, v1: number): Quad {
  return [map(u0, v0), map(u1, v0), map(u1, v1), map(u0, v1)];
}

/** Выпуклый, и углы идут по часовой стрелке, то есть объект на фото не зеркальный. */
export function isUprightConvex(quad: Quad): boolean {
  return quad.every((a, i) => {
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 1e-6;
  });
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Длины сторон четырёхугольника: вдоль [0]→[1] и вдоль [0]→[3], средние по двум сторонам. */
export function quadSize([a, b, c, d]: Quad): { width: number; height: number } {
  return { width: (distance(a, b) + distance(d, c)) / 2, height: (distance(a, d) + distance(b, c)) / 2 };
}
