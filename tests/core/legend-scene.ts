/** Синтетическая полоска легенды и сверка найденного с заданным. */
import assert from 'node:assert/strict';
import type { LinearRgb } from '../../src/core/color.ts';
import { deltaE2000, srgbToLab } from '../../src/core/index.ts';
import type { LegendDetection, Quad, Rgb } from '../../src/core/index.ts';
import { at, gap, linear, maxGap, placed, render } from './helpers.ts';

const PALETTE: Rgb[] = [
  [35, 35, 30], [80, 82, 80], [135, 142, 155], [145, 190, 205], [65, 108, 128], [74, 67, 76], [106, 92, 125],
  [168, 62, 97], [196, 110, 141], [236, 205, 200], [197, 126, 107], [121, 54, 45], [250, 238, 190], [77, 33, 34],
  [132, 79, 52], [102, 54, 39], [53, 37, 31], [225, 235, 240], [126, 83, 60], [215, 187, 145], [169, 125, 72],
  [123, 85, 46], [128, 74, 30], [40, 90, 60], [20, 40, 110], [230, 90, 30],
];
const MARGIN = 1.6;
const PITCH = 1.05;

export const light = (x: number, y: number): LinearRgb => {
  const k = 0.45 + 0.0003 * x + 0.0002 * y;
  return [k, 0.97 * k, 0.88 * k];
};

/** Квадраты стороной 1 с зазором, значок-скобка внутри, рядом линия рамки и штрихи рисунка. */
export function legendScene(quad: Quad, count: number, width: number, height: number, noise = 0) {
  const length = count * PITCH - (PITCH - 1);
  const { toPhoto, toSurface } = placed(quad, length + 2 * MARGIN, 1 + 2 * MARGIN);
  const colors = Array.from({ length: count }, (_, i) => PALETTE[i % PALETTE.length]);
  const paints = colors.map(linear);
  const paint = (x: number, y: number): LinearRgb | null => {
    const u = x - MARGIN;
    const v = y - MARGIN;
    if (v > -0.33 && v < -0.29) return [0.08, 0.08, 0.08];
    if (v < -0.33 && Math.abs(((u + 0.4 * v) * 1.7) % 1) < 0.06) return [0.3, 0.3, 0.3];
    const i = Math.floor(u / PITCH);
    const du = u - i * PITCH;
    if (i < 0 || i >= count || du > 1 || v < 0 || v > 1) return null;
    // Значок: светлый на тёмном, тёмный на светлом, занимает около трети центральной зоны.
    const glyph =
      (du > 0.34 && du < 0.44 && v > 0.27 && v < 0.75) || (du > 0.34 && du < 0.66 && (Math.abs(v - 0.32) < 0.05 || Math.abs(v - 0.7) < 0.05));
    if (glyph) return srgbToLab(colors[i])[0] < 55 ? [0.95, 0.95, 0.95] : [0.02, 0.02, 0.02];
    return paints[i];
  };
  const image = render({ width, height, light, layers: [{ toSurface, paint }], noise });
  const squares = colors.map((_, i): Quad => {
    const a = MARGIN + i * PITCH;
    return [at(toPhoto, a, MARGIN), at(toPhoto, a + 1, MARGIN), at(toPhoto, a + 1, MARGIN + 1), at(toPhoto, a, MARGIN + 1)];
  });
  const strip: Quad = [squares[0][0], squares[count - 1][1], squares[count - 1][2], squares[0][3]];
  const side = (gap(strip[0], strip[3]) + gap(strip[1], strip[2])) / 2;
  return { image, colors, squares, strip, side };
}

export function checkLegend(found: LegendDetection, scene: ReturnType<typeof legendScene>, label: string, tolerance = 0.12): void {
  assert.equal(found.squares.length, scene.colors.length, `${label}: число квадратов`);
  found.squares.forEach((square, i) => {
    const shift = maxGap(square.quad, scene.squares[i]);
    assert.ok(shift < tolerance * scene.side, `${label}: квадрат ${i} сдвинут на ${shift.toFixed(1)} px`);
    const error = deltaE2000(square.measurement.lab, srgbToLab(scene.colors[i]));
    assert.ok(error < 2, `${label}: квадрат ${i}, ΔE ${error.toFixed(2)}, ${square.measurement.lab.map((v) => v.toFixed(1))}`);
  });
  assert.equal(found.confident, true, `${label}: confident`);
  assert.equal(found.detectedCount, scene.colors.length, `${label}: detectedCount`);
}
