import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectLegend } from '../../src/core/index.ts';
import type { Quad, RasterImage } from '../../src/core/index.ts';
import { gap, maxGap, render } from './helpers.ts';
import { checkLegend, legendScene, light } from './legend-scene.ts';

const wide = legendScene([{ x: 25, y: 40 }, { x: 875, y: 30 }, { x: 880, y: 170 }, { x: 20, y: 175 }], 23, 900, 220, 2);

test('легенда: шум камеры и рамка вдвое-втрое шире полоски', () => {
  const [a, b, c, d] = wide.strip;
  const grow = (k: number): Quad => {
    const n = k * wide.side;
    return [{ x: a.x - n / 3, y: a.y - n }, { x: b.x + n / 3, y: b.y - n }, { x: c.x + n / 3, y: c.y + n }, { x: d.x - n / 3, y: d.y + n }];
  };
  for (const k of [0.5, 1]) checkLegend(detectLegend(wide.image, { quad: grow(k) }), wide, `шире на ${k}`);
});

test('легенда: count совпал — detectedCount равен ему', () => {
  const found = detectLegend(wide.image, { quad: wide.strip, count: 23 });
  assert.deepEqual([found.squares.length, found.detectedCount, found.confident], [23, 23, true]);
});

test('легенда: count не совпал — полоска делится поровну, confident: false, detectedCount — сколько видно', () => {
  for (const count of [20, 22, 24, 30]) {
    const found = detectLegend(wide.image, { quad: wide.strip, count });
    assert.equal(found.squares.length, count);
    assert.equal(found.confident, false);
    assert.equal(found.detectedCount, 23);
    assert.ok(gap(found.squares[0].quad[0], wide.strip[0]) < 0.15 * wide.side);
    assert.ok(gap(found.squares[count - 1].quad[1], wide.strip[1]) < 0.15 * wide.side);
    const widths = found.squares.map(({ quad: q }) => gap(q[0], q[1]));
    assert.ok(Math.max(...widths) < 1.15 * Math.min(...widths), `ширины ${Math.min(...widths)}..${Math.max(...widths)}`);
  }
});

test('легенда: полоски нет — без count пусто, с count рамка делится поровну', () => {
  const image: RasterImage = render({ width: 400, height: 120, light, layers: [], noise: 1 });
  const quad: Quad = [{ x: 20, y: 40 }, { x: 380, y: 40 }, { x: 380, y: 76 }, { x: 20, y: 76 }];
  assert.deepEqual(detectLegend(image, { quad }), { squares: [], confident: false, detectedCount: 0 });
  const found = detectLegend(image, { quad, count: 10 });
  assert.equal(found.squares.length, 10);
  assert.equal(found.confident, false);
  assert.equal(found.detectedCount, 0);
  assert.ok(maxGap(found.squares[9].quad, [{ x: 344, y: 40 }, { x: 380, y: 40 }, { x: 380, y: 76 }, { x: 344, y: 76 }]) < 1e-6);
});
