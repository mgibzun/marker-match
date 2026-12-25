/** Флаги unpainted и glare: пустые образцы и блики на карточке и под пипеткой. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromLinear, LINEAR_LUT } from '../../src/core/color.ts';
import type { LinearRgb } from '../../src/core/color.ts';
import { deltaE2000, detectLegend, measureCard, measurePoint, refineCardGrid } from '../../src/core/index.ts';
import type { CardGrid, Measurement, Point, Quad, QualityFlag, RasterImage, Rgb } from '../../src/core/index.ts';
import { linear, loadSample, placed, random, render } from './helpers.ts';
import { legendScene } from './legend-scene.ts';

/* ---------- Синтетическая карточка с печатными контурами ---------- */

const ROWS = 3;
const COLS = 4;
type Cell = {
  paint?: Rgb;
  /** Наибольшая прибавка света в пятнах блика. */
  glare?: number;
  /** Во сколько раз гладкая краска ярче, чем paint. */
  gain?: number;
  /** Не закрашен, но посередине след от пробы. */
  smear?: Rgb;
};
const EMPTY = 0;
const CREAM = 1;
const WHITE = 2;
const BLACK_GLARE = 5;
const BLUE_GLARE = 6;
const CELLS: Cell[] = [
  {}, { paint: [252, 249, 240] }, { paint: [255, 255, 252] }, { paint: [200, 40, 60] },
  { paint: [20, 20, 24] }, { paint: [20, 20, 24], glare: 0.25 }, { paint: [70, 110, 200], glare: 0.6 }, { paint: [60, 140, 80] },
  { paint: [250, 238, 150] }, {}, { paint: [120, 80, 50] }, { paint: [70, 110, 200] },
];
const EMPTIES = CELLS.flatMap(({ paint }, i) => (paint ? [] : [i]));
const GLARES = CELLS.flatMap(({ glare }, i) => (glare ? [i] : []));

/** Мазки блестят пятнами: вытянутые светлые пятна вразброс по образцу. */
const SPOTS = (() => {
  const rnd = random(31);
  return Array.from({ length: 34 }, () => ({ u: 0.9 * rnd() - 0.45, v: 0.54 * rnd() - 0.27, w: 0.03 + 0.05 * rnd(), h: 0.012 + 0.02 * rnd(), power: 0.4 + 0.6 * rnd() }));
})();
const shine = (du: number, dv: number): number =>
  Math.min(1, SPOTS.reduce((sum, { u, v, w, h, power }) => sum + power * Math.exp(-(((du - u) / w) ** 2) - ((dv - v) / h) ** 2), 0));

const daylight = (x: number, y: number): LinearRgb => {
  const k = 0.75 - 0.00025 * x - 0.0001 * y;
  return [k, 0.98 * k, 0.94 * k];
};

/** step — шаг сетки в пикселях. */
function cardScene(step = 110, light = daylight, cells = CELLS): { image: RasterImage; grid: CardGrid } {
  const [width, height] = [(COLS + 0.5) * step, (ROWS + 0.5) * step].map(Math.round);
  const { toSurface } = placed([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }], COLS + 0.5, ROWS + 0.5);
  const paint = (x: number, y: number): LinearRgb | null => {
    const [u, v] = [x - 0.75, y - 0.75];
    const [c, r] = [Math.round(u), Math.round(v)];
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return null;
    const [du, dv] = [u - c, v - r];
    const cell = cells[r * COLS + c];
    if (Math.abs(du) > 0.44 || Math.abs(dv) > 0.26) return null;
    const outline = Math.abs(du) > 0.42 || Math.abs(dv) > 0.24;
    if (!cell.paint) return outline ? [0.05, 0.05, 0.05] : cell.smear && Math.abs(du) < 0.28 && dv > -0.16 && dv < 0.03 ? linear(cell.smear) : null;
    const color = linear(cell.paint);
    const shown = cell.glare ? cell.glare * shine(du, dv) : 0;
    // Сквозь слой краски контур едва виден.
    return color.map((value) => (outline ? 0.8 : (cell.gain ?? 1)) * value + shown) as LinearRgb;
  };
  const at = (u: number, v: number): Point => ({ x: (u + 0.75) * step, y: (v + 0.75) * step });
  const image = render({ width, height, light: (x, y) => light((x * 110) / step, (y * 110) / step), layers: [{ toSurface, paint }], noise: 1 });
  return { image, grid: { rows: ROWS, cols: COLS, corners: [at(0, 0), at(COLS - 1, 0), at(COLS - 1, ROWS - 1), at(0, ROWS - 1)] } };
}

const flagged = (cells: readonly Measurement[], flag: QualityFlag): number[] => cells.flatMap(({ flags }, i) => (flags.includes(flag) ? [i] : []));
const base = cardScene();

test('карточка: пустые образцы и блики находятся, остальные чистые', () => {
  const { cells } = measureCard(base.image, base.grid);
  assert.deepEqual(flagged(cells, 'unpainted'), EMPTIES);
  assert.deepEqual(flagged(cells, 'glare'), GLARES);
  cells.forEach(({ flags }, i) => EMPTIES.includes(i) || GLARES.includes(i) || assert.deepEqual(flags, [], `образец ${i}`));
});

test('карточка: почти белая краска не считается пустой, даже когда по цвету от бумаги не отличается', () => {
  const { cells } = measureCard(base.image, base.grid);
  const fromPaper = (i: number): number => deltaE2000(cells[i].lab, [100, 0, 0]);
  assert.ok(fromPaper(WHITE) < 2, `белая краска: ${fromPaper(WHITE).toFixed(1)}`);
  assert.ok(fromPaper(CREAM) > 2.5, `кремовая: ${fromPaper(CREAM).toFixed(1)}`);
  assert.deepEqual([cells[WHITE].flags, cells[CREAM].flags], [[], []]);
});

test('карточка: бледный след от пробы не делает пустой образец закрашенным', () => {
  const cells: Cell[] = CELLS.map((cell, i) => (i === EMPTY ? { smear: [236, 240, 215] } : i === CREAM ? { paint: [236, 240, 215] } : cell));
  const { image, grid } = cardScene(110, daylight, cells);
  const measured = measureCard(image, grid).cells;
  assert.ok(deltaE2000(measured[EMPTY].lab, [100, 0, 0]) > 2.5, 'цвет зоны уже не бумага');
  assert.deepEqual(flagged(measured, 'unpainted'), EMPTIES);
});

test('карточка: блик на бледной краске отличается от гладкой белой краски, которая белее бумаги', () => {
  const white: Rgb = [255, 254, 250];
  const cream: Rgb = [252, 246, 236];
  const cells: Cell[] = [
    { paint: white }, { paint: white, gain: 1.05 }, { paint: white, gain: 1.1 }, { paint: white, glare: 0.2 },
    { paint: cream, glare: 0.2 }, { paint: cream }, { paint: [255, 246, 190], gain: 1.2 }, { paint: white, gain: 1.05, glare: 0.2 },
    {}, { paint: [252, 240, 242] }, { paint: [252, 240, 242], glare: 0.25 }, { paint: white },
  ];
  // Рваные отсветы на белой, кремовой и розовой, а у гладкой жёлтой такой яркости без блика не бывает.
  for (const step of [110, 70]) {
    const { image, grid } = cardScene(step, daylight, cells);
    const measured = measureCard(image, grid).cells;
    assert.deepEqual(flagged(measured, 'glare'), [3, 4, 6, 7, 10], `шаг ${step}`);
    assert.deepEqual(flagged(measured, 'unpainted'), [8], `шаг ${step}`);
  }
});

test('карточка: пустые находятся и на мелком фото, где контур размыт', () => {
  for (const step of [45, 70]) {
    const { image, grid } = cardScene(step);
    assert.deepEqual(flagged(measureCard(image, grid).cells, 'unpainted'), EMPTIES, `шаг ${step}`);
  }
});

test('карточка: зона заехала на контур и бумагу — неровно, но не блик', () => {
  for (const shift of [0.18, 0.22, 0.26]) {
    const corners = base.grid.corners.map((p) => ({ x: p.x, y: p.y + shift * 110 })) as Quad;
    const { cells } = measureCard(base.image, { ...base.grid, corners });
    const uneven = flagged(cells, 'uneven');
    assert.ok(uneven.length >= 6, `сдвиг ${shift}: неровных ${uneven.length}`);
    assert.deepEqual(flagged(cells, 'glare').filter((i) => !GLARES.includes(i)), [], `сдвиг ${shift}`);
  }
});

test('карточка: край тени поперёк образцов — не блик', () => {
  for (const edge of [0.7, 0.75, 0.8]) {
    // Край идёт вдоль средней строки образцов.
    const shadow = (x: number, y: number): LinearRgb => {
      const lit = Math.min(1, Math.max(0, (y - (1 + edge) * 110) / 8 + 0.5));
      return daylight(x, y).map((v) => v * (0.45 + 0.55 * lit)) as LinearRgb;
    };
    const { image, grid } = cardScene(110, shadow);
    const { cells } = measureCard(image, grid);
    assert.deepEqual(flagged(cells, 'glare').filter((i) => !GLARES.includes(i)), [], `край ${edge}`);
  }
});

const centerOf = ({ zone: [a, , b] }: Measurement): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

test('пипетка: бумага, краска, блик и граница красок', () => {
  const { cells } = measureCard(base.image, base.grid);
  const flagsAt = (point: Point, radius: number): QualityFlag[] => measurePoint(base.image, point, radius).flags;
  assert.deepEqual(flagsAt(centerOf(cells[EMPTY]), 8), ['unpainted']);
  for (const i of [3, 4, 7, 10, 11]) assert.deepEqual(flagsAt(centerOf(cells[i]), 8), [], `образец ${i}`);
  for (const i of [BLACK_GLARE, BLUE_GLARE]) assert.ok(flagsAt(centerOf(cells[i]), 18).includes('glare'), `блик ${i}`);
  // Кружок наполовину на бумаге: цвет неровный, но это не блик.
  for (const i of [3, 7, 11]) {
    const { x, y } = centerOf(cells[i]);
    const flags = flagsAt({ x, y: y + 0.26 * 110 }, 14);
    assert.ok(flags.includes('uneven') && !flags.includes('glare'), `край образца ${i}: ${flags}`);
  }
});

test('легенда: сильный блик на квадрате даёт флаг, чистые квадраты — нет', () => {
  const { image, squares, strip } = legendScene([{ x: 40, y: 60 }, { x: 860, y: 70 }, { x: 858, y: 200 }, { x: 42, y: 190 }], 20, 900, 260);
  const glareOn = (hit: number[]): number[] => {
    const data = new Uint8ClampedArray(image.data);
    for (const i of hit) {
      const [a, , b] = squares[i];
      for (let y = Math.ceil(a.y); y < b.y; y++) data.fill(250, 4 * (y * image.width + Math.ceil(a.x)), 4 * (y * image.width + Math.floor(b.x)));
    }
    return flagged(detectLegend({ ...image, data }, { quad: strip, count: 20 }).squares.map(({ measurement }) => measurement), 'glare');
  };
  assert.deepEqual(glareOn([]), []);
  assert.deepEqual(glareOn([4, 11]), [4, 11]);
});

/* ---------- Реальные карточки ---------- */

/** Номера ячеек по строкам. Центры угловых образцов сняты с фото. */
const REAL: { name: string; corners: number[]; unpainted: number[]; glare: number[]; pale: number[] }[] = [
  // Ещё один блик, 135 в ячейке 47, ровный: он виден только в сравнении с другим снимком.
  // На последней карточке 35 — это 259 Soft Pink с полосами отсветов, 71 — гладкий 320 White.
  { name: 'card-1-sun', corners: [1141, 91, 1126, 1394, 634, 1403, 643, 73], unpainted: [], glare: [23], pale: [38] },
  { name: 'card-a-yellow-green-blue', corners: [96, 851, 1423, 841, 1436, 1342, 88, 1352], unpainted: [3, 65], glare: [23], pale: [14] },
  { name: 'card-b-mixed', corners: [1157, 141, 1153, 1395, 680, 1395, 685, 138], unpainted: [14, 29, 41, 56, 59, 65], glare: [], pale: [68, 69] },
  { name: 'card-c-pink-purple', corners: [99, 869, 1419, 853, 1438, 1363, 87, 1362], unpainted: [25, 29], glare: [11, 35], pale: [16, 71] },
  // Сняты в комнате. Пусты только 359 и 287, на обоих следы от проб.
  { name: 'card-1-room', corners: [207, 540, 1816, 526, 1866, 1132, 183, 1166], unpainted: [], glare: [], pale: [38] },
  { name: 'card-a-room', corners: [123, 462, 1876, 456, 1886, 1112, 133, 1113], unpainted: [65], glare: [], pale: [3, 14] },
  { name: 'card-b-room', corners: [128, 516, 1882, 511, 1890, 1166, 130, 1181], unpainted: [], glare: [], pale: [68, 69] },
  { name: 'card-c-room', corners: [113, 493, 1890, 506, 1896, 1165, 109, 1165], unpainted: [25], glare: [], pale: [16, 35, 71] },
];

/** Уменьшить фото вдвое, усредняя свет. */
function half({ width, height, data }: RasterImage): RasterImage {
  const [w, h] = [Math.floor(width / 2), Math.floor(height / 2)];
  const out = new Uint8ClampedArray(4 * w * h).fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const from = 4 * (2 * y * width + 2 * x);
      for (let c = 0; c < 3; c++) {
        const sum = [0, 4, 4 * width, 4 * width + 4].reduce((total, step) => total + LINEAR_LUT[data[from + step + c]], 0);
        out[4 * (y * w + x) + c] = fromLinear(sum / 4);
      }
    }
  }
  return { width: w, height: h, data: out };
}

for (const { name, corners: c, unpainted, glare, pale } of REAL) {
  const photo = loadSample(name);
  test(`реальная карточка ${name}: пустых ${unpainted.length}, с видимым бликом ${glare.length}`, { skip: photo ? false : `нет samples/raw/${name}` }, () => {
    assert.ok(photo);
    const corners: Quad = [{ x: c[0], y: c[1] }, { x: c[2], y: c[3] }, { x: c[4], y: c[5] }, { x: c[6], y: c[7] }];
    const { grid, refined } = refineCardGrid(photo, { rows: 6, cols: 12, corners });
    assert.equal(refined, true);
    const { cells } = measureCard(photo, grid);
    assert.deepEqual(flagged(cells, 'unpainted'), unpainted);
    assert.deepEqual(flagged(cells, 'glare'), glare);
    for (const i of pale) assert.deepEqual(cells[i].flags, [], `бледная краска в ячейке ${i}`);
    const small = { ...grid, corners: grid.corners.map((p) => ({ x: p.x / 2, y: p.y / 2 })) as Quad };
    assert.deepEqual(flagged(measureCard(half(photo), small).cells, 'unpainted'), unpainted, 'фото вдвое меньше');
    // Сетка сползла на пятую часть шага: почти все зоны задели контур и бумагу, и это не блики.
    const [tl, , , bl] = grid.corners;
    const slipped = grid.corners.map((p) => ({ x: p.x + (0.2 * (bl.x - tl.x)) / 5, y: p.y + (0.2 * (bl.y - tl.y)) / 5 })) as Quad;
    const wrong = measureCard(photo, { ...grid, corners: slipped }).cells;
    assert.ok(flagged(wrong, 'uneven').length > 50);
    const mistaken = flagged(wrong, 'glare').filter((i) => !glare.includes(i));
    assert.ok(mistaken.length <= 2, `сползшая сетка: ложные блики ${mistaken}`);
  });
}
