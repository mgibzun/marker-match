import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labToXyz, linearToXyz, xyzToLab, xyzToLinear } from '../../src/core/color.ts';
import { deltaE2000, labToSrgb, srgbToLab } from '../../src/core/index.ts';
import type { Lab, Rgb } from '../../src/core/index.ts';
import { random } from './helpers.ts';

function near(actual: readonly number[], expected: readonly number[], tolerance: number, message?: string): void {
  actual.forEach((v, i) =>
    assert.ok(Math.abs(v - expected[i]) <= tolerance, `${message ?? ''} [${actual}] вместо [${expected}]`),
  );
}

// Sharma, Wu, Dalal. The CIEDE2000 Color-Difference Formula, 2005, таблица 1: L1 a1 b1, L2 a2 b2, ΔE00.
const SHARMA: number[][] = [
  [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425],
  [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
  [50, 2.8361, -74.02, 50, 0, -82.7485, 3.4412],
  [50, -1.3802, -84.2814, 50, 0, -82.7485, 1.0],
  [50, -1.1848, -84.8006, 50, 0, -82.7485, 1.0],
  [50, -0.9009, -85.5211, 50, 0, -82.7485, 1.0],
  [50, 0, 0, 50, -1, 2, 2.3669],
  [50, -1, 2, 50, 0, 0, 2.3669],
  [50, 2.49, -0.001, 50, -2.49, 0.0009, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.001, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.0011, 7.2195],
  [50, 2.49, -0.001, 50, -2.49, 0.0012, 7.2195],
  [50, -0.001, 2.49, 50, 0.0009, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.001, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.0011, -2.49, 4.7461],
  [50, 2.5, 0, 50, 0, -2.5, 4.3065],
  [50, 2.5, 0, 73, 25, -18, 27.1492],
  [50, 2.5, 0, 61, -5, 29, 22.8977],
  [50, 2.5, 0, 56, -27, -3, 31.903],
  [50, 2.5, 0, 58, 24, 15, 19.4535],
  [50, 2.5, 0, 50, 3.1736, 0.5854, 1.0],
  [50, 2.5, 0, 50, 3.2972, 0, 1.0],
  [50, 2.5, 0, 50, 1.8634, 0.5757, 1.0],
  [50, 2.5, 0, 50, 3.2592, 0.335, 1.0],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
];

test('CIEDE2000: 34 пары Шармы с точностью 1e-4, в обе стороны', () => {
  assert.equal(SHARMA.length, 34);
  SHARMA.forEach(([l1, a1, b1, l2, a2, b2, expected], i) => {
    const p: Lab = [l1, a1, b1];
    const q: Lab = [l2, a2, b2];
    assert.ok(Math.abs(deltaE2000(p, q) - expected) <= 1e-4, `пара ${i + 1}: ${deltaE2000(p, q)} вместо ${expected}`);
    assert.ok(Math.abs(deltaE2000(q, p) - expected) <= 1e-4, `пара ${i + 1} наоборот: ${deltaE2000(q, p)}`);
  });
  assert.equal(deltaE2000([41, 7, -3], [41, 7, -3]), 0);
});

test('sRGB → Lab: опорные значения D65', () => {
  near(srgbToLab([255, 255, 255]), [100, 0, 0], 1e-9, 'белый');
  near(srgbToLab([0, 0, 0]), [0, 0, 0], 1e-9, 'чёрный');
  near(srgbToLab([255, 0, 0]), [53.24, 80.09, 67.2], 0.02, 'красный');
  near(srgbToLab([0, 255, 0]), [87.73, -86.18, 83.18], 0.02, 'зелёный');
  near(srgbToLab([0, 0, 255]), [32.3, 79.19, -107.86], 0.02, 'синий');
});

test('sRGB → Lab → sRGB туда-обратно без потерь', () => {
  const levels = [0, 1, 7, 10, 11, 32, 64, 100, 128, 171, 200, 254, 255];
  for (const r of levels) for (const g of levels) for (const b of levels) {
    const rgb: Rgb = [r, g, b];
    assert.deepEqual(labToSrgb(srgbToLab(rgb)), rgb);
  }
});

test('линейный RGB ↔ XYZ ↔ Lab туда-обратно', () => {
  const rnd = random(1);
  for (let i = 0; i < 200; i++) {
    const rgb = [rnd(), rnd(), rnd()] as const;
    const xyz = linearToXyz(...rgb);
    near(xyzToLinear(xyz), rgb, 1e-12);
    near(labToXyz(xyzToLab(xyz)), xyz, 1e-12);
  }
});

test('Lab вне охвата sRGB обрезается до 0..255', () => {
  for (const lab of [[60, 120, 0], [90, -128, 128], [120, 0, 0], [-5, 0, 0]] as Lab[]) {
    for (const v of labToSrgb(lab)) assert.ok(Number.isInteger(v) && v >= 0 && v <= 255);
  }
});
