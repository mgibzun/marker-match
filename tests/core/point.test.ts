/** Пипетка на раскрашенной странице, через которую проходит граница тени. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linearToLab } from '../../src/core/color.ts';
import type { LinearRgb } from '../../src/core/color.ts';
import { deltaE2000, measurePoint, srgbToLab } from '../../src/core/index.ts';
import type { Point, RasterImage, Rgb } from '../../src/core/index.ts';
import { linear, placed, render } from './helpers.ts';

const WIDTH = 900;
const HEIGHT = 640;
/** Граница тени на высоте edge: выше неё (или ниже, если below) света вдвое меньше и он холоднее, полутень около 16 px. */
const shadowAt = (edge: number, below = false) => (_: number, y: number): LinearRgb => {
  const lit = Math.min(1, Math.max(0, ((below ? edge - y : y - edge) / 16) + 0.5));
  return [0.36 + 0.36 * lit, 0.38 + 0.35 * lit, 0.42 + 0.34 * lit];
};
const shadow = shadowAt(300);
const even = (): LinearRgb => [0.7, 0.71, 0.74];

/** Пятно краски 300..560 × 90..520 на листе, справа вплотную к нему — светло-серая краска, вокруг печатный контур. */
const GREY: LinearRgb = [0.6, 0.6, 0.6];
function page(paint: LinearRgb, light: (x: number, y: number) => LinearRgb): RasterImage {
  const { toSurface } = placed([{ x: 0, y: 0 }, { x: WIDTH, y: 0 }, { x: WIDTH, y: HEIGHT }, { x: 0, y: HEIGHT }], WIDTH, HEIGHT);
  return render({
    width: WIDTH,
    height: HEIGHT,
    light,
    noise: 1.5,
    layers: [
      {
        toSurface,
        paint: (x, y) => {
          if (y < 87 || y > 523 || x < 297 || x > 720) return null;
          if (x > 560) return GREY;
          return x < 300 || y < 90 || y > 520 ? [0.05, 0.05, 0.05] : paint;
        },
      },
    ],
  });
}

const PAINTS: [string, Rgb][] = [
  ['сине-зелёный', [70, 100, 115]],
  ['тёмно-синий', [25, 45, 95]],
  ['кожа', [196, 150, 104]],
  ['бледно-жёлтый', [246, 236, 170]],
  ['серый', [150, 150, 150]],
];
/** В глубине тени, у самой границы с обеих сторон, на солнце. */
const SPOTS: [string, Point][] = [
  ['в тени', { x: 380, y: 160 }],
  ['в тени далеко от края', { x: 440, y: 200 }],
  ['в тени у границы', { x: 360, y: 270 }],
  ['на свету у границы', { x: 360, y: 335 }],
  ['на свету', { x: 400, y: 440 }],
];

for (const [name, color] of PAINTS) {
  test(`пипетка: ${name}, граница тени цвет не меняет`, () => {
    const image = page(linear(color), shadow);
    for (const [where, center] of SPOTS) {
      for (const radius of [5, 12]) {
        const { lab } = measurePoint(image, center, radius);
        const error = deltaE2000(lab, srgbToLab(color));
        assert.ok(error < 2.5, `${where}, радиус ${radius}: ΔE ${error.toFixed(1)}, ${lab.map((v) => v.toFixed(0))}`);
      }
    }
  });
}

test('пипетка: без тени соседняя светлая краска не сходит за бумагу', () => {
  for (const [name, color] of PAINTS) {
    const image = page(linear(color), even);
    for (const x of [330, 440, 540]) {
      const error = deltaE2000(measurePoint(image, { x, y: 300 }, 8).lab, srgbToLab(color));
      assert.ok(error < 2, `${name}, x ${x}: ΔE ${error.toFixed(1)}`);
    }
  }
});

test('пипетка: граница тени идёт по бумаге вдоль края краски', () => {
  // Нижний край краски — 520, контур до 523, полутень 522..538: краска целиком в одном свете, бумага под ней — в другом.
  for (const [name, color] of PAINTS) {
    for (const [where, below] of [['краска в тени', false], ['краска на свету', true]] as const) {
      const image = page(linear(color), shadowAt(530, below));
      for (const x of [340, 400]) {
        const error = deltaE2000(measurePoint(image, { x, y: 490 }, 8).lab, srgbToLab(color));
        assert.ok(error < 2.5, `${name}, ${where}, x ${x}: ΔE ${error.toFixed(1)}`);
      }
    }
  }
});

test('пипетка: краска, у которой красный канал ярче бумаги, в тени у границы', () => {
  for (const paint of [[1.22, 0.42, 0.06], [1.12, 0.8, 0.05]] as LinearRgb[]) {
    const image = page(paint, shadow);
    for (const [where, center] of SPOTS) {
      const error = deltaE2000(measurePoint(image, center, 8).lab, linearToLab(...paint));
      assert.ok(error < 2.5, `${paint}, ${where}: ΔE ${error.toFixed(1)}`);
    }
  }
});
