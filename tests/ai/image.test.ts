import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isUprightConvex, unitToQuad } from '../../src/ai/geometry.ts';
import { cutOut, fitSize, shrink } from '../../src/ai/image.ts';
import { imageLimits } from '../../src/ai/models.ts';
import type { Quad, RasterImage } from '../../src/core/types.ts';
import { farthest, sheet } from './helpers.ts';

const HIGH = imageLimits('claude-opus-5-6');
const STANDARD = imageLimits('claude-haiku-4-5');

/** Красный растёт вправо, зелёный вниз: по цвету видно, откуда взят пиксель. */
function gradient(width: number, height: number): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([((x + 0.5) / width) * 255, ((y + 0.5) / height) * 255, 0, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

test('размер отправляемого изображения совпадает с эталонной функцией из документации API', () => {
  const cases: [typeof HIGH, number, number, number, number][] = [
    [HIGH, 1920, 1080, 1920, 1080],
    [HIGH, 3840, 2160, 2576, 1449],
    [STANDARD, 1920, 1080, 1456, 819],
    [STANDARD, 1075, 1520, 924, 1307],
    // В таблице на странице Vision стоит 1269, но сама эталонная функция даёт 1270: половина — к чётному.
    [STANDARD, 2000, 1500, 1270, 952],
  ];
  for (const [limits, width, height, w, h] of cases) {
    assert.deepEqual(fitSize({ width, height }, limits), { width: w, height: h }, `${width}×${height}`);
  }
});

test('размер укладывается в оба предела при любых пропорциях', () => {
  for (const [width, height] of [[4000, 3000], [3000, 4000], [6000, 300], [300, 6000], [3000, 3000], [2577, 40], [28, 9000]]) {
    for (const limits of [HIGH, STANDARD]) {
      const size = fitSize({ width, height }, limits);
      const [cols, rows] = [Math.ceil(size.width / 28), Math.ceil(size.height / 28)];
      assert.ok(cols * rows <= limits.maxTokens && Math.max(cols, rows) * 28 <= limits.maxEdge, `${width}×${height}`);
      assert.ok(size.width >= 1 && size.height >= 1);
      if (Math.min(size.width, size.height) > 100) {
        assert.ok(Math.abs(size.width / size.height / (width / height) - 1) < 0.01, 'пропорции сохранены');
      }
    }
  }
});

test('пределы разрешения зависят от модели', () => {
  for (const model of ['claude-opus-4-7', 'claude-opus-5', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-future']) {
    assert.equal(imageLimits(model).maxEdge, 2576, model);
  }
  for (const model of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-6']) {
    assert.equal(imageLimits(model).maxEdge, 1568, model);
  }
});

test('уменьшение усредняет по площади, в том числе при дробном шаге', () => {
  const row = (...values: number[]): RasterImage => ({
    width: values.length,
    height: 1,
    data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])),
  });
  assert.deepEqual([...shrink(row(0, 100, 200, 100), { width: 2, height: 1 }).data], [50, 50, 50, 255, 150, 150, 150, 255]);
  // Три пикселя в два: средний делится пополам. (0 + 45) / 1.5 и (45 + 180) / 1.5.
  assert.deepEqual([...shrink(row(0, 90, 180), { width: 2, height: 1 }).data], [30, 30, 30, 255, 150, 150, 150, 255]);
  const same = row(1, 2, 3);
  assert.equal(shrink(same, { width: 3, height: 1 }), same, 'без уменьшения копия не нужна');
});

test('вырезанный фрагмент берёт пиксели из нужного места фото', () => {
  const photo = gradient(400, 300);
  // Чтение снизу вверх: левый край фрагмента — нижний край области на фото.
  const quad: Quad = [{ x: 100, y: 250 }, { x: 100, y: 50 }, { x: 180, y: 50 }, { x: 180, y: 250 }];
  for (const size of [{ width: 500, height: 200 }, { width: 50, height: 20 }]) {
    const cut = cutOut(photo, quad, size);
    const map = unitToQuad(quad);
    for (const [u, v] of [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.5, 0.5]]) {
      const x = Math.floor(u * size.width);
      const y = Math.floor(v * size.height);
      const o = (y * size.width + x) * 4;
      const p = map((x + 0.5) / size.width, (y + 0.5) / size.height);
      assert.ok(Math.abs(cut.data[o] - (p.x / 400) * 255) < 1.5 && Math.abs(cut.data[o + 1] - (p.y / 300) * 255) < 1.5);
    }
  }
});

test('за краем фото фрагмент белый', () => {
  const cut = cutOut(gradient(100, 100), [{ x: -50, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 60 }, { x: -50, y: 60 }], { width: 100, height: 40 });
  assert.deepEqual([...cut.data.slice(0, 4)], [255, 255, 255, 255]);
  assert.equal(cut.data[99 * 4 + 2], 0);
});

test('преобразование квадрата проходит через углы, порядок обхода проверяется', () => {
  const quad: Quad = [{ x: 60, y: 50 }, { x: 590, y: 25 }, { x: 560, y: 420 }, { x: 95, y: 390 }];
  const map = unitToQuad(quad);
  assert.ok(farthest([map(0, 0), map(1, 0), map(1, 1), map(0, 1)], quad) < 1e-9);
  assert.ok(isUprightConvex(quad));
  const at = sheet({ x: 500, y: 500 }, 200, 100);
  assert.ok(isUprightConvex([at(0, 0), at(2, 0), at(2, 1), at(0, 1)]), 'поворот не мешает');
  assert.ok(!isUprightConvex([quad[1], quad[0], quad[3], quad[2]]), 'зеркальный порядок');
  assert.ok(!isUprightConvex([quad[0], quad[2], quad[1], quad[3]]), 'стороны пересекаются');
});
