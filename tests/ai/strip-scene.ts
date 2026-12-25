/** Рисованная полоска и «модель», которая находит её концы на отправленной картинке. */
import assert from 'node:assert/strict';
import type { Point, Quad, RasterImage, Rgb } from '../../src/core/types.ts';
import { blobs, box, fill, promptOf, sheet } from './helpers.ts';
import type { Call } from './helpers.ts';

export const SYMBOLS = [...'1234567890abcdefghjkmnp'];
/** Первый квадрат красный, последний синий, остальные серые: по ним «модель» находит концы полоски. */
export const RED: Rgb = [220, 20, 20];
export const BLUE: Rgb = [20, 20, 220];
const GREY: Rgb = [120, 120, 120];

export interface DrawnStrip {
  /** Рамка по внешним краям: [начало-верх, конец-верх, конец-низ, начало-низ]. */
  quad: Quad;
  symbols: string[];
}

/** Рисует полоску с шагом step. Квадраты занимают 0,9 шага. */
export function drawStrip(photo: RasterImage, origin: Point, degrees: number, step: number, symbols = SYMBOLS, first = RED, last = BLUE): DrawnStrip {
  const at = sheet(origin, degrees, step);
  const end = symbols.length - 1;
  symbols.forEach((_, i) => fill(photo, box(at, i, 0, 0.45, 0.45), i === 0 ? first : i === end ? last : GREY));
  return { quad: [at(-0.5, -0.45), at(end + 0.5, -0.45), at(end + 0.5, 0.45), at(-0.5, 0.45)], symbols };
}

export const near = (a: Rgb, b: Rgb): boolean => a.every((v, i) => Math.abs(v - b[i]) < 60);

/** Центр пятна заданного цвета. */
export function centreOf(image: RasterImage, color: Rgb): Point {
  const blob = blobs(image).find((b) => near(b.rgb, color));
  assert.ok(blob, 'пятно должно быть видно на отправленной картинке');
  return blob.centre;
}

/** Что ответила бы модель, видя картинку: центры красного и синего квадратов в пикселях картинки. */
export function see(image: RasterImage, symbols: string[], first = RED, last = BLUE): object {
  const [a, b] = [centreOf(image, first), centreOf(image, last)];
  const step = Math.hypot(a.x - b.x, a.y - b.y) / (symbols.length - 1);
  return { first_square: a, last_square: b, square_size: step * 0.9, symbols, fully_visible: true };
}

export const zoomed = (call: Call): boolean => promptOf(call).includes('enlarged cut-out');
