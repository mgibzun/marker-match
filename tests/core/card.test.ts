import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LinearRgb } from '../../src/core/color.ts';
import { deltaE2000, measureCard, measurePoint, refineCardGrid, srgbToLab } from '../../src/core/index.ts';
import type { CardGrid, QualityFlag, Quad, RasterImage, Rgb } from '../../src/core/index.ts';
import { at, gap, linear, maxGap, placed, random, render } from './helpers.ts';

const ROWS = 3;
const COLS = 4;
const COLORS: Rgb[] = [
  [30, 60, 150], [220, 60, 120], [250, 240, 160], [10, 10, 12],
  [120, 70, 40], [90, 170, 60], [215, 200, 215], [250, 130, 20],
  [60, 20, 40], [0, 120, 160], [235, 235, 225], [200, 30, 30],
];
const INK: LinearRgb = [0.02, 0.02, 0.02];
const TABLE: LinearRgb = [0.25, 0.16, 0.1];

/** Свет падает слева сверху, лампа тёплая. */
const daylight = (x: number, y: number): LinearRgb => {
  const k = 0.75 - 0.0003 * x - 0.00012 * y;
  return [k, 0.96 * k, 0.87 * k];
};

/** Карточка: образцы с шагом 1, поля, подписи под образцами, краска кое-где вышла за контур. */
function cardScene(quad: Quad, light = daylight, width = 640, height = 460): { image: RasterImage; grid: CardGrid } {
  const { toPhoto, toSurface } = placed(quad, COLS + 0.5, ROWS + 0.7);
  const colors = COLORS.map(linear);
  const paint = (x: number, y: number): LinearRgb | null => {
    if (x < 0 || y < 0 || x > COLS + 0.5 || y > ROWS + 0.7) return TABLE;
    const u = x - 0.75;
    const v = y - 0.75;
    const c = Math.round(u);
    const r = Math.round(v);
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return null;
    const du = u - c;
    const dv = v - r;
    const i = r * COLS + c;
    const spill = i % 5 === 1 ? 0.05 : 0;
    if (Math.abs(du) < 0.44 + spill && Math.abs(dv) < 0.26 + spill) return colors[i];
    // Подпись: штрихи под образцом.
    if (dv > 0.33 && dv < 0.44 && Math.abs(du) < 0.25 && Math.floor(du * 40) % 3 === 0) return INK;
    return null;
  };
  const image = render({ width, height, light, layers: [{ toSurface, paint }] });
  const corners: Quad = [
    at(toPhoto, 0.75, 0.75),
    at(toPhoto, COLS - 0.25, 0.75),
    at(toPhoto, COLS - 0.25, ROWS - 0.25),
    at(toPhoto, 0.75, ROWS - 0.25),
  ];
  return { image, grid: { rows: ROWS, cols: COLS, corners } };
}

const TILTED: Quad = [
  { x: 60, y: 50 },
  { x: 590, y: 25 },
  { x: 560, y: 420 },
  { x: 95, y: 390 },
];
const base = cardScene(TILTED);

function worstColor(image: RasterImage, grid: CardGrid): number {
  const { cells } = measureCard(image, grid);
  assert.equal(cells.length, ROWS * COLS);
  return Math.max(...cells.map((cell, i) => deltaE2000(cell.lab, srgbToLab(COLORS[i]))));
}

test('карточка: цвета под перспективой, градиентом света и оттенком точнее 2 ΔE', () => {
  const worst = worstColor(base.image, base.grid);
  assert.ok(worst < 2, `наибольшее отличие ${worst.toFixed(2)}`);
  const { cells } = measureCard(base.image, base.grid);
  cells.forEach((cell, i) => assert.deepEqual(cell.flags, [], `образец ${i}: ${cell.flags}`));
});

test('refineCardGrid: сетка со сдвигом углов до 40 % шага возвращается на место', () => {
  const rnd = random(9);
  const [tl, tr, , bl] = base.grid.corners;
  const stepX = gap(tl, tr) / (COLS - 1);
  const stepY = gap(tl, bl) / (ROWS - 1);
  for (let round = 0; round < 12; round++) {
    const corners = base.grid.corners.map((p) => ({
      x: p.x + (2 * rnd() - 1) * 0.4 * stepX,
      y: p.y + (2 * rnd() - 1) * 0.4 * stepY,
    })) as Quad;
    const { grid, refined } = refineCardGrid(base.image, { ...base.grid, corners });
    assert.equal(refined, true, `раунд ${round}`);
    const error = maxGap(grid.corners, base.grid.corners);
    assert.ok(error < 0.05 * stepX, `раунд ${round}: ошибка угла ${error.toFixed(1)} px при шаге ${stepX.toFixed(0)}`);
    assert.ok(worstColor(base.image, grid) < 2);
  }
});

test('refineCardGrid: работает на фото, повёрнутом на 90°', () => {
  const { image, grid } = cardScene(
    [
      { x: 420, y: 40 },
      { x: 400, y: 600 },
      { x: 60, y: 570 },
      { x: 50, y: 70 },
    ],
    daylight,
    460,
    640,
  );
  const corners = grid.corners.map((p, i) => ({ x: p.x + [20, -25, 15, 22][i], y: p.y + [30, 25, -35, 20][i] })) as Quad;
  const result = refineCardGrid(image, { ...grid, corners });
  assert.equal(result.refined, true);
  assert.ok(maxGap(result.grid.corners, grid.corners) < 6);
  assert.ok(worstColor(image, grid) < 2);
});

test('refineCardGrid: привязка не удалась — исходная сетка и refined: false', () => {
  const rnd = random(10);
  const data = Uint8Array.from({ length: 640 * 460 * 4 }, () => 180 + 20 * rnd());
  const blank = { width: 640, height: 460, data };
  assert.deepEqual(refineCardGrid(blank, base.grid), { grid: base.grid, refined: false }, 'чистая бумага');
  const outside = { ...base.grid, corners: base.grid.corners.map((p) => ({ x: p.x + 5000, y: p.y })) as Quad };
  assert.deepEqual(refineCardGrid(base.image, outside), { grid: outside, refined: false }, 'сетка вне фото');
  const single = { ...base.grid, rows: 1 };
  assert.deepEqual(refineCardGrid(base.image, single), { grid: single, refined: false }, 'одна строка');
});

test('measurePoint: пипетка в центрах образцов и на бумаге', () => {
  const { cells } = measureCard(base.image, base.grid);
  cells.forEach(({ zone }, i) => {
    const center = { x: (zone[0].x + zone[2].x) / 2, y: (zone[0].y + zone[2].y) / 2 };
    for (const radius of [4, 10]) {
      const error = deltaE2000(measurePoint(base.image, center, radius).lab, srgbToLab(COLORS[i]));
      assert.ok(error < 2.5, `образец ${i}, радиус ${radius}: ${error.toFixed(2)}`);
    }
  });
  const [tl, tr] = base.grid.corners;
  const paper = measurePoint(base.image, { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 - 62 }, 4);
  assert.ok(paper.lab[0] > 98.5, `бумага: ${paper.lab}`);
});

function flagsUnder(light: (x: number, y: number) => LinearRgb): Set<QualityFlag> {
  const { image, grid } = cardScene(TILTED, light);
  return new Set(measureCard(image, grid).cells.flatMap((cell) => cell.flags));
}

test('флаги качества: пересвет, тень, цветная лампа', () => {
  assert.deepEqual(flagsUnder(() => [1.3, 1.25, 1.2]), new Set(['white-clipped']));
  assert.deepEqual(flagsUnder(() => [0.12, 0.12, 0.12]), new Set(['white-dark']));
  assert.deepEqual(flagsUnder(() => [0.8, 0.6, 0.3]), new Set(['white-cast']));
});

test('флаг uneven: зона задела край образца', () => {
  const [tl, , , bl] = base.grid.corners;
  const down = { x: 0.2 * (bl.x - tl.x) / 2, y: 0.2 * (bl.y - tl.y) / 2 };
  const corners = base.grid.corners.map((p) => ({ x: p.x + down.x, y: p.y + down.y })) as Quad;
  const { cells } = measureCard(base.image, { ...base.grid, corners });
  assert.ok(cells.filter((c) => c.flags.includes('uneven')).length >= 8);
});
