/** Пипетка на раскрашенной странице, через которую проходит граница тени. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LinearRgb } from '../../src/core/color.ts';
import { deltaE2000, measurePoint, srgbToLab } from '../../src/core/index.ts';
import type { Point, RasterImage, Rgb } from '../../src/core/index.ts';
import { linear, placed, render } from './helpers.ts';

const WIDTH = 900;
const HEIGHT = 640;
/** Граница тени: выше неё света вдвое меньше и он холоднее, полутень около 16 px. */
const EDGE = 300;
const shadow = (_: number, y: number): LinearRgb => {
  const lit = Math.min(1, Math.max(0, (y - EDGE) / 16 + 0.5));
  return [0.36 + 0.36 * lit, 0.38 + 0.35 * lit, 0.42 + 0.34 * lit];
};
const even = (): LinearRgb => [0.7, 0.71, 0.74];

/** Пятно краски 300..620 × 60..560 на листе, справа вплотную к нему — светло-серая краска, вокруг печатный контур. */
const GREY: LinearRgb = [0.6, 0.6, 0.6];
function page(color: Rgb, light: (x: number, y: number) => LinearRgb): RasterImage {
  const paint = linear(color);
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
          if (y < 57 || y > 563 || x < 297 || x > 800) return null;
          if (x > 620) return GREY;
          return x < 300 || y < 60 || y > 560 ? [0.05, 0.05, 0.05] : paint;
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
  ['в тени', { x: 380, y: 150 }],
  ['в тени далеко от края', { x: 460, y: 190 }],
  ['в тени у границы', { x: 360, y: 270 }],
  ['на свету у границы', { x: 360, y: 335 }],
  ['на свету', { x: 400, y: 460 }],
];

for (const [name, color] of PAINTS) {
  test(`пипетка: ${name}, граница тени цвет не меняет`, () => {
    const image = page(color, shadow);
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
    const image = page(color, even);
    for (const x of [330, 460, 600]) {
      const error = deltaE2000(measurePoint(image, { x, y: 300 }, 8).lab, srgbToLab(color));
      assert.ok(error < 2, `${name}, x ${x}: ΔE ${error.toFixed(1)}`);
    }
  }
});
