/** Рисованная карточка образцов и «модель», которая читает её по отправленным картинкам. */
import assert from 'node:assert/strict';
import type { CardGrid, Point, Quad, RasterImage } from '../../src/core/types.ts';
import { answer, blank, blobs, box, colorOf, fill, numberOf, promptOf, sheet } from './helpers.ts';
import type { Call, Eyes } from './helpers.ts';

export interface Card {
  photo: RasterImage;
  grid: CardGrid;
}

/** Цвет образца кодирует его место. Шаг столбцов — step, строк — 0,83 шага, как у настоящей карточки. */
export function drawCard(size: [number, number], origin: Point, degrees: number, step: number, rows = 6, cols = 12): Card {
  const photo = blank(...size);
  const sheetAt = sheet(origin, degrees, step);
  const at = (u: number, v: number): Point => sheetAt(u, v * 0.83);
  for (let i = 0; i < rows * cols; i++) fill(photo, box(at, i % cols, Math.floor(i / cols), 0.44, 0.24), colorOf(i));
  const corners: Quad = [at(0, 0), at(cols - 1, 0), at(cols - 1, rows - 1), at(0, rows - 1)];
  return { photo, grid: { rows, cols, corners } };
}

/** Номер, «напечатанный» под образцом: сразу видно, из какой он ячейки. */
export const FIRST = 112;
export const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => FIRST + i);

export const isPart = (call: Call): boolean => promptOf(call).includes('enlarged cut-out');

/** Центры угловых образцов на отправленной картинке, как их назвала бы модель. */
export function seeGrid(image: RasterImage, { rows, cols }: CardGrid): object {
  const seen = blobs(image);
  const centre = (i: number): Point => {
    const blob = seen.find((b) => numberOf(b.rgb) === i);
    assert.ok(blob, 'угловой образец должен быть виден');
    return blob.centre;
  };
  return {
    top_left: centre(0),
    top_right: centre(cols - 1),
    bottom_right: centre(rows * cols - 1),
    bottom_left: centre((rows - 1) * cols),
    rows,
    cols,
    fully_visible: true,
  };
}

export interface Cell {
  row: number;
  col: number;
  number: number;
  name: string;
  unsure: boolean;
}

/** Ячейки фрагмента: образцы, видимые целиком, слева направо и сверху вниз. */
export function seePart(image: RasterImage, rows: number): Cell[] {
  const seen = blobs(image).sort((a, b) => a.centre.y - b.centre.y);
  const cols = seen.length / rows;
  return Array.from({ length: rows }, (_, r) => {
    const line = seen.slice(r * cols, (r + 1) * cols).sort((a, b) => a.centre.x - b.centre.x);
    return line.map((blob, c) => {
      const number = FIRST + numberOf(blob.rgb);
      return { row: r + 1, col: c + 1, number, name: `Colour ${number}`, unsure: false };
    });
  }).flat();
}

const partRows = (call: Call): number => Number(/shows (\d+) rows/.exec(promptOf(call))?.[1]);

/** «Модель» честно отвечает по картинкам. change правит её ответ по фрагменту. */
export function honest(view: Eyes, grid: CardGrid, change: (cells: Cell[]) => unknown = (cells) => cells) {
  return (call: Call): Response => {
    const image = view.look(call);
    return answer(isPart(call) ? { cells: change(seePart(image, partRows(call))) } : { cards: [seeGrid(image, grid)] });
  };
}
