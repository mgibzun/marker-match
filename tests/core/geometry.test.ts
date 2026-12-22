import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyHomography, fitHomography, isConvex, quadHomography, sampleLinear, subQuad } from '../../src/core/geometry.ts';
import { toLinear } from '../../src/core/color.ts';
import { localFit, quantile, robustCurve } from '../../src/core/stats.ts';
import type { Point, Quad } from '../../src/core/index.ts';
import { maxGap, random } from './helpers.ts';

const SQUARE: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

test('гомография: 4 точки переходят в заданные', () => {
  const rnd = random(2);
  for (let i = 0; i < 100; i++) {
    const quad = SQUARE.map((p) => ({ x: 900 * p.x + 250 * rnd(), y: 700 * p.y + 200 * rnd() })) as Quad;
    const h = quadHomography(quad);
    assert.ok(maxGap(SQUARE.map((p) => applyHomography(h, p.x, p.y)), quad) < 1e-7);
  }
});

test('гомография: тождественное преобразование', () => {
  const h = fitHomography(SQUARE, SQUARE);
  assert.ok(h);
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => assert.ok(Math.abs(h[i] - v) < 1e-9, `элемент ${i}: ${h[i]}`));
});

test('гомография: по многим точкам восстанавливается исходная, выброс с нулевым весом не влияет', () => {
  const truth = quadHomography([
    { x: 100, y: 80 },
    { x: 900, y: 140 },
    { x: 850, y: 700 },
    { x: 60, y: 620 },
  ]);
  const from: Point[] = [];
  for (let i = 0; i < 25; i++) from.push({ x: (i % 5) / 4, y: Math.floor(i / 5) / 4 });
  const to = from.map((p) => applyHomography(truth, p.x, p.y));
  to[7] = { x: 0, y: 0 };
  const weights = from.map((_, i) => (i === 7 ? 0 : 1));
  const h = fitHomography(from, to, weights, weights);
  assert.ok(h);
  assert.ok(maxGap(SQUARE.map((p) => applyHomography(h, p.x, p.y)), SQUARE.map((p) => applyHomography(truth, p.x, p.y))) < 1e-6);
});

test('гомография: вырожденные точки дают null', () => {
  const line = [0, 1, 2, 3].map((x) => ({ x, y: 0 }));
  assert.equal(fitHomography(line, SQUARE), null);
});

test('subQuad: центр и ориентация сохраняются', () => {
  const quad: Quad = [
    { x: 10, y: 10 },
    { x: 30, y: 10 },
    { x: 30, y: 30 },
    { x: 10, y: 30 },
  ];
  assert.ok(maxGap(subQuad(quad, 0.2, 0.2, 0.8, 0.8), [{ x: 14, y: 14 }, { x: 26, y: 14 }, { x: 26, y: 26 }, { x: 14, y: 26 }]) < 1e-9);
  assert.equal(isConvex(quad), true);
  assert.equal(isConvex([quad[0], quad[2], quad[1], quad[3]]), false);
});

test('билинейная выборка: центр пикселя, середина, за краем', () => {
  const image = { width: 2, height: 1, data: Uint8Array.from([0, 100, 255, 255, 255, 200, 255, 255]) };
  const out = new Float64Array(3);
  sampleLinear(image, 0, 0, out, 0);
  assert.deepEqual([...out], [0, toLinear(100), 1]);
  sampleLinear(image, 0.5, 0, out, 0);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-12);
  sampleLinear(image, 9, 5, out, 0);
  assert.deepEqual([...out], [1, toLinear(200), 1]);
});

test('сглаживание: наклон не смещает края, выброс отбрасывается', () => {
  const xs = Array.from({ length: 15 }, (_, i) => i);
  const values = xs.map((x) => 5 + 0.3 * x);
  values[6] = 40;
  const curve = robustCurve(xs, values, xs.map(() => 1), 6, 0.05);
  for (const x of [0, 6, 14]) assert.ok(Math.abs(curve(x) - (5 + 0.3 * x)) < 0.02, `x=${x}: ${curve(x)}`);
  assert.ok(Math.abs(localFit([0, 1, 2], [0, 0, 0], [1, 2, 3], [1, 1, 1], 1, 0, 3) - 2) < 1e-6);
  assert.equal(quantile([3, 1, 2], 0.5), 2);
});
