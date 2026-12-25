/** Поправка светлоты снимка по печати карточки. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPrint, toneOf } from '../../src/core/card-print.ts';
import type { PrintLevels } from '../../src/core/card-print.ts';
import { gridHomography, measureCard, measureRaw } from '../../src/core/card.ts';
import { deltaE2000, refineCardGrid, srgbToLab } from '../../src/core/index.ts';
import type { CardGrid, Lab, Point, Quad, RasterImage, Rgb } from '../../src/core/index.ts';
import { measurePoint } from '../../src/core/measure.ts';
import { median, quantile } from '../../src/core/stats.ts';
import { applyTone } from '../../src/core/tone.ts';
import type { Tone } from '../../src/core/tone.ts';
import { linear, loadSample, placed, render } from './helpers.ts';

/* ---------- Кривая ---------- */

/** Печать, как на снимках-эталонах. */
const USUAL: PrintLevels = { letters: [60.3, 54.2, 90.1, 74.8, 74.8, 56.7, 67.8], black: 14.8, vivid: 1 };
const shifted = (by: number): PrintLevels => ({ ...USUAL, letters: USUAL.letters.map((l) => (l ?? 0) - by), black: 14.8 - by });
const lift = (tone: Tone, l: number): number => applyTone(tone, [l, 5, -7])[0] - l;

test('тон: печать как на эталоне — цвета не меняются', () => {
  const tone = toneOf(USUAL);
  assert.ok(tone);
  for (const l of [0, 10, 30, 50, 70, 90, 100]) assert.ok(Math.abs(lift(tone, l)) < 1e-9);
  assert.deepEqual(applyTone(tone, [40, 5, -7]).slice(1), [5, -7]);
});

test('тон: печать темнее эталона — краски светлеют меньше, чем печать, бумага на месте', () => {
  const tone = toneOf(shifted(10));
  assert.ok(tone);
  for (const l of [5, 45, 52, 65]) assert.ok(lift(tone, l) > 6 && lift(tone, l) < 10, `L ${l}: ${lift(tone, l).toFixed(1)}`);
  assert.equal(lift(tone, 100), 0);
  // Порядок «светлее — темнее» сохраняется.
  const after = Array.from({ length: 101 }, (_, l) => applyTone(tone, [l, 0, 0])[0]);
  after.forEach((value, l) => assert.ok(l === 0 || value >= after[l - 1], `L ${l}`));
});

test('тон: без опор, при блике на логотипе или невозможной печати поправки нет', () => {
  const without = (...hidden: number[]): PrintLevels => ({ ...USUAL, letters: USUAL.letters.map((l, k) => (hidden.includes(k) ? null : l)) });
  assert.ok(toneOf(without(1)), 'одной буквы из пары хватает');
  assert.equal(toneOf(without(1, 5)), null);
  assert.equal(toneOf(without(2)), null);
  assert.equal(toneOf({ ...USUAL, black: null }), null);
  assert.equal(toneOf({ ...USUAL, vivid: 0.8 }), null, 'буквы выцвели от блика');
  assert.equal(toneOf(shifted(35)), null);
  assert.equal(toneOf({ ...USUAL, letters: [60, 54, 50, 75, 75, 57, 68] }), null, 'салатовая темнее голубой');
});

/* ---------- Нарисованная карточка 6×12 ---------- */

const LETTERS: { u: number; color: Rgb }[] = [
  { u: 8.82, color: [225, 70, 75] }, { u: 9.25, color: [125, 95, 160] }, { u: 9.62, color: [215, 225, 95] }, { u: 10.02, color: [75, 180, 225] },
  { u: 10.3, color: [85, 190, 115] }, { u: 10.6, color: [75, 90, 170] }, { u: 10.88, color: [225, 100, 105] },
];
const PAINT: Rgb = [150, 60, 90];

function drawnCard(withPrint: boolean): { image: RasterImage; grid: CardGrid } {
  const [step, left, top] = [60, 1, 2.4];
  const [w, h] = [12.8, 9];
  const [width, height] = [w * step, h * step];
  const { toSurface } = placed([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }], w, h);
  const paint = (x: number, y: number) => {
    const [u, v] = [x - left, y - top];
    if (withPrint && v > -1.7 && v < -1.3) {
      const letter = LETTERS.find((item) => Math.abs(u - item.u) < 0.1);
      if (letter) return linear(letter.color);
      // Слова заголовка: чёрные штрихи, около четверти места.
      if (u > 0 && u < 8.1 && (u * 4) % 1 < 0.35) return linear([38, 38, 38]);
    }
    const [c, r] = [Math.round(u), Math.round(v)];
    return c >= 0 && r >= 0 && c < 12 && r < 6 && Math.abs(u - c) < 0.42 && Math.abs(v - r) < 0.24 ? linear(PAINT) : null;
  };
  const at = (u: number, v: number): Point => ({ x: (u + left) * step, y: (v + top) * step });
  const image = render({ width, height, light: () => [0.8, 0.79, 0.76], layers: [{ toSurface, paint }] });
  return { image, grid: { rows: 6, cols: 12, corners: [at(0, 0), at(11, 0), at(11, 5), at(0, 5)] } };
}

test('тон: печать читается на нарисованной карточке, а без печати цвета остаются как на снимке', () => {
  const { image, grid } = drawnCard(true);
  const h = gridHomography(grid);
  assert.ok(h);
  const { letters, black } = readPrint(image, h);
  LETTERS.forEach(({ color }, k) => assert.ok(Math.abs((letters[k] ?? NaN) - srgbToLab(color)[0]) < 2, `буква ${k}: ${letters[k]}`));
  assert.ok(Math.abs((black ?? NaN) - srgbToLab([38, 38, 38])[0]) < 3, `чёрный ${black}`);

  const plain = drawnCard(false);
  const measured = measureCard(plain.image, plain.grid);
  assert.equal(measured.tone, null);
  assert.deepEqual(measured.cells, measureRaw(plain.image, plain.grid).cells);
  assert.ok(deltaE2000(measured.cells[30].lab, srgbToLab(PAINT)) < 1);
  // Другая сетка — другая карточка: где у неё печать, неизвестно.
  assert.equal(measureCard(image, { ...grid, rows: 5 }).tone, null);
});

/* ---------- Настоящие карточки: солнце и комната ---------- */

/** Центры угловых образцов. empty — не закрашены на одном из снимков, veiled — ровный блик на солнце. */
const CARDS = [
  { sun: 'card-1-sun', sunAt: [1141, 91, 1126, 1394, 634, 1403, 643, 73], room: 'card-1-room', roomAt: [207, 540, 1816, 526, 1866, 1132, 183, 1166], skip: [23, 47] },
  { sun: 'card-a-yellow-green-blue', sunAt: [96, 851, 1423, 841, 1436, 1342, 88, 1352], room: 'card-a-room', roomAt: [123, 462, 1876, 456, 1886, 1112, 133, 1113], skip: [3, 23, 65] },
  { sun: 'card-b-mixed', sunAt: [1157, 141, 1153, 1395, 680, 1395, 685, 138], room: 'card-b-room', roomAt: [128, 516, 1882, 511, 1890, 1166, 130, 1181], skip: [14, 29, 41, 56, 59, 65] },
  { sun: 'card-c-pink-purple', sunAt: [99, 869, 1419, 853, 1438, 1363, 87, 1362], room: 'card-c-room', roomAt: [113, 493, 1890, 506, 1896, 1165, 109, 1165], skip: [11, 25, 29, 35] },
];
const quadOf = (c: number[]): Quad => [{ x: c[0], y: c[1] }, { x: c[2], y: c[3] }, { x: c[4], y: c[5] }, { x: c[6], y: c[7] }];
const gridOf = (photo: RasterImage, corners: number[]): CardGrid => refineCardGrid(photo, { rows: 6, cols: 12, corners: quadOf(corners) }).grid;

for (const { sun, sunAt, room, roomAt, skip } of CARDS) {
  const [bright, dim] = [loadSample(sun), loadSample(room)];
  test(`тон: ${room} и ${sun} — один маркер даёт один цвет`, { skip: bright && dim ? false : 'нет фото карточек в samples/raw' }, () => {
    assert.ok(bright && dim);
    const [sunny, indoor] = [gridOf(bright, sunAt), gridOf(dim, roomAt)];
    const gaps = (a: { lab: Lab }[], b: { lab: Lab }[]): number[] => a.flatMap(({ lab }, i) => (skip.includes(i) ? [] : [deltaE2000(lab, b[i].lab)]));
    const [p, q] = [measureCard(bright, sunny), measureCard(dim, indoor)];
    assert.ok(p.tone && q.tone);
    const before = gaps(measureRaw(bright, sunny).cells, measureRaw(dim, indoor).cells);
    const after = gaps(p.cells, q.cells);
    assert.ok(median(after) < 3.2 && quantile(after, 0.9) < 6, `после: ${median(after).toFixed(1)}, ${quantile(after, 0.9).toFixed(1)}`);
    assert.ok(median(after) < 0.45 * median(before), `до ${median(before).toFixed(1)}, после ${median(after).toFixed(1)}`);
  });
}

const card = loadSample('card-c-room');
test('тон: пустой образец не меняется, пипетка с поправкой карточки даёт тот же цвет, что и карточка', { skip: card ? false : 'нет samples/raw/card-c-room' }, () => {
  assert.ok(card);
  const grid = gridOf(card, CARDS[3].roomAt);
  const { cells, tone } = measureCard(card, grid);
  const raw = measureRaw(card, grid).cells;
  assert.ok(tone);
  assert.deepEqual(cells[25], raw[25], '287 не закрашен');
  const { zone: [a, , b], lab } = cells[10];
  const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  assert.ok(deltaE2000(measurePoint(card, center, 14, tone).lab, lab) < 2);
  assert.ok(deltaE2000(measurePoint(card, center, 14).lab, lab) > 5, 'без поправки пипетка в другой шкале');
});
