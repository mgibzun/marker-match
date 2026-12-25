/** Проверки на реальных фото. Пропускаются, если не запускался scripts/core-make-fixtures.py. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSymbols, deltaE2000, detectLegend, matchLegend, measureCard, refineCardGrid } from '../../src/core/index.ts';
import type { CardGrid, Point, Quad } from '../../src/core/index.ts';
import { midpoint } from '../../src/core/geometry.ts';
import { measureRaw } from '../../src/core/card.ts';
import { familyLinks, isFlipped } from '../../src/core/harmony.ts';
import { assertFast, loadSample, maxGap, random } from './helpers.ts';

const page = loadSample('page-05-princesses');
const card = loadSample('painted-card-1');
const skipPage = page ? false : 'нет samples/raw/page-05-princesses, запустите scripts/core-make-fixtures.py';
const skipCard = card ? false : 'нет samples/raw/painted-card-1, запустите scripts/core-make-fixtures.py';

/** Легенда читается снизу вверх, верх значков смотрит влево. */
const PAGE_FRAME: Quad = [{ x: 1060, y: 760 }, { x: 1060, y: 200 }, { x: 1120, y: 200 }, { x: 1120, y: 760 }];
/** Концы полоски, снятые с фото глазами. */
const PAGE_STRIP: Quad = [{ x: 1082.5, y: 731.5 }, { x: 1083.5, y: 213.5 }, { x: 1105.5, y: 213.5 }, { x: 1104, y: 731.5 }];
function quadOf(...v: number[]): Quad {
  return [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];
}
const CARD_GRID: CardGrid = {
  rows: 6,
  cols: 12,
  corners: [{ x: 85, y: 544 }, { x: 886, y: 542 }, { x: 884, y: 850 }, { x: 82, y: 852 }],
};

test('страница: 23 квадрата в порядке чтения, без count и с ним', { skip: skipPage }, () => {
  assert.ok(page);
  const found = detectLegend(page, { quad: PAGE_FRAME });
  assert.equal(found.squares.length, 23);
  assert.equal(found.confident, true);
  assert.equal(found.detectedCount, 23);
  assert.deepEqual(detectLegend(page, { quad: PAGE_FRAME, count: 23 }), found);
  const forced = detectLegend(page, { quad: PAGE_FRAME, count: 21 });
  assert.deepEqual([forced.squares.length, forced.detectedCount, forced.confident], [21, 23, false]);
  const [first, last] = [found.squares[0].quad, found.squares[22].quad];
  assert.ok(maxGap([first[0], last[1], last[2], first[3]], PAGE_STRIP) < 2);
  // Опорные цвета по порядку значков: «1» почти чёрный, «4» голубой, «8» малиновый, «0» и «k» светлые.
  const lab = (symbol: string): number[] => found.squares[defaultSymbols(23).indexOf(symbol)].measurement.lab;
  assert.ok(lab('1')[0] < 25);
  assert.ok(lab('4')[2] < -5 && lab('4')[0] > 65);
  assert.ok(lab('8')[1] > 40);
  assert.ok(lab('0')[0] > 70 && lab('k')[0] > 70);
  assert.ok(lab('p')[2] > 25 && lab('p')[0] < 45);
});

test('страница: неточная рамка даёт те же квадраты и цвета', { skip: skipPage }, () => {
  assert.ok(page);
  const expected = detectLegend(page, { quad: PAGE_FRAME });
  const rnd = random(20);
  for (let round = 0; round < 6; round++) {
    const quad = PAGE_STRIP.map((p) => ({ x: p.x + 22 * (rnd() - 0.5), y: p.y + 22 * (rnd() - 0.5) })) as Quad;
    const found = detectLegend(page, { quad });
    assert.equal(found.squares.length, 23);
    found.squares.forEach((square, i) => {
      assert.ok(maxGap(square.quad, expected.squares[i].quad) < 2);
      assert.ok(deltaE2000(square.measurement.lab, expected.squares[i].measurement.lab) < 2);
    });
  }
});

test('страница: на ткани, краю листа, рисунке и руке уверенного ответа нет', { skip: skipPage }, () => {
  assert.ok(page);
  const box = (x0: number, y0: number, x1: number, y1: number): Quad =>
    x1 - x0 > y1 - y0
      ? [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
      : [{ x: x0, y: y1 }, { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }];
  const places: [string, Quad][] = [
    ['ткань слева', box(100, 200, 130, 800)],
    ['левый край листа', box(225, 260, 255, 780)],
    ['нижний край листа', box(300, 785, 690, 815)],
    ['рисунок', box(400, 400, 900, 440)],
    ['рука', box(720, 850, 880, 880)],
    ['закрашенное лицо', box(400, 40, 560, 80)],
  ];
  for (const [name, quad] of places) assert.equal(detectLegend(page, { quad }).confident, false, name);
  // Ткань справа рядом с полоской: уверенный ответ возможен, но только если это сама легенда.
  const beside = detectLegend(page, { quad: box(1180, 200, 1210, 700) });
  if (beside.confident) {
    const expected = detectLegend(page, { quad: PAGE_FRAME });
    beside.squares.forEach((square, i) => assert.ok(maxGap(square.quad, expected.squares[i].quad) < 7));
  }
});

test('страница: рамка сдвинута вбок мимо полоски — находится сама полоска', { skip: skipPage }, () => {
  assert.ok(page);
  const expected = detectLegend(page, { quad: PAGE_FRAME });
  const beside: Quad = [{ x: 1115, y: 732 }, { x: 1115, y: 214 }, { x: 1145, y: 214 }, { x: 1145, y: 732 }];
  const found = detectLegend(page, { quad: beside });
  assert.equal(found.squares.length, 23);
  found.squares.forEach((square, i) => assert.ok(maxGap(square.quad, expected.squares[i].quad) < 7));
});

/** Сегодняшние фото: раскрытая книга на солнце. Центры первого и последнего квадратов сняты глазами. */
const BOOK: { name: string; count: number; strip: Quad; first: Point; last: Point }[] = [
  { name: 'page-068', count: 23, strip: quadOf(99, 1902, 1195, 1810, 1199, 1855, 103, 1947), first: { x: 124, y: 1922 }, last: { x: 1173, y: 1834 } },
  { name: 'page-089', count: 12, strip: quadOf(299, 1840, 1203, 1890, 1200, 1937, 296, 1887), first: { x: 335, y: 1865 }, last: { x: 1163, y: 1911 } },
  { name: 'page-001', count: 24, strip: quadOf(232, 1766, 1213, 1833, 1211, 1871, 229, 1804), first: { x: 250, y: 1787 }, last: { x: 1192, y: 1850 } },
  { name: 'page-006-partly-colored', count: 18, strip: quadOf(177, 1863, 1127, 1850, 1128, 1897, 178, 1910), first: { x: 204, y: 1887 }, last: { x: 1101, y: 1874 } },
];
for (const { name, count, strip, first, last } of BOOK) {
  const photo = loadSample(name);
  test(`книга на солнце, ${name}: ${count} квадратов`, { skip: photo ? false : `нет samples/raw/${name}` }, () => {
    assert.ok(photo);
    const found = detectLegend(photo, { quad: strip });
    assert.deepEqual([found.squares.length, found.detectedCount, found.confident], [count, count, true]);
    assert.deepEqual(detectLegend(photo, { quad: strip, count }), found);
    const center = (i: number): Point => midpoint(midpoint(found.squares[i].quad[0], found.squares[i].quad[2]), midpoint(found.squares[i].quad[1], found.squares[i].quad[3]));
    assert.ok(maxGap([center(0), center(count - 1)], [first, last]) < 5);
  });
}

test('карточка: 72 образца, самый тёмный — 324 Black', { skip: skipCard }, () => {
  assert.ok(card);
  const { grid, refined } = refineCardGrid(card, CARD_GRID);
  assert.equal(refined, true);
  assert.notDeepEqual(grid, CARD_GRID);
  const { cells } = measureCard(card, grid);
  assert.equal(cells.length, 72);
  const darkest = cells.reduce((best, cell, i) => (cell.lab[0] < cells[best].lab[0] ? i : best), 0);
  assert.equal(darkest, 23);
  assert.deepEqual(cells.flatMap((c) => c.flags), []);
});

test('карточка: сдвинутая сетка сходится к той же', { skip: skipCard }, () => {
  assert.ok(card);
  const expected = refineCardGrid(card, CARD_GRID).grid;
  const rnd = random(21);
  for (let round = 0; round < 4; round++) {
    const corners = expected.corners.map((p) => ({ x: p.x + 58 * (rnd() - 0.5), y: p.y + 48 * (rnd() - 0.5) })) as Quad;
    const { grid, refined } = refineCardGrid(card, { ...CARD_GRID, corners });
    assert.equal(refined, true);
    assert.ok(maxGap(grid.corners, expected.corners) < 2);
  }
  // На целый столбец в сторону: у края остаётся пустой столбец, привязывать нельзя.
  const aside = { ...CARD_GRID, corners: expected.corners.map((p) => ({ x: p.x + 73, y: p.y })) as Quad };
  assert.deepEqual(refineCardGrid(card, aside), { grid: aside, refined: false });
});

test('подбор легенды по карточке во всех режимах, фото обрабатывается быстрее 2 секунд', { skip: skipPage || skipCard }, () => {
  assert.ok(page && card);
  const { grid } = refineCardGrid(card, CARD_GRID);
  assertFast(2000, () => detectLegend(page, { quad: PAGE_FRAME }));
  const { squares } = detectLegend(page, { quad: PAGE_FRAME });
  const legend = squares.map((s, i) => ({ symbol: defaultSymbols(23)[i], lab: s.measurement.lab }));
  const raw = measureRaw(card, grid).cells;
  for (const cells of [raw, measureCard(card, grid).cells]) {
    const markers = cells.map((cell, k) => ({ number: k + 1, lab: cell.lab, enabled: true }));
    const unique = matchLegend(legend, markers, { mode: 'unique' });
    const nearest = matchLegend(legend, markers, { mode: 'nearest' });
    assert.equal(new Set(unique.map((p) => p.markerNumber)).size, 23);
    unique.forEach((p, i) => assert.ok((p.deltaE ?? 0) >= (nearest[i].deltaE ?? 0)));

    // Легенда напечатана семействами: телесные, бордовые, охры, розовые, голубые, тёмно-серые.
    const harmony = matchLegend(legend, markers, { mode: 'harmony' });
    const related = new Map(harmony.map((p) => [p.symbol, p.related]));
    for (const [a, b] of ['0a', 'bc', 'cd', 'km', 'mn', '89', '45', '12', 'ej']) assert.ok(related.get(a)?.includes(b), a + b);
    for (const [a, b] of ['8b', '0k', '4p', '7a', '90', '6d']) assert.ok(!related.get(a)?.includes(b), a + b);

    // Порядок «светлее — темнее» исправлен полностью, сумма ΔE выросла меньше чем на 7 %.
    const links = familyLinks(legend.map((l) => l.lab));
    const flips = (picks: typeof harmony): number => {
      const labs = picks.map((p) => markers[(p.markerNumber ?? 0) - 1].lab);
      return links.flatMap((list, i) => list.filter((link) => isFlipped(link, labs[i], labs[link.to]))).length / 2;
    };
    const total = (picks: typeof harmony): number => picks.reduce((sum, p) => sum + (p.deltaE ?? NaN), 0);
    assert.equal(new Set(harmony.map((p) => p.markerNumber)).size, 23);
    // На цветах со снимка есть что исправлять. С поправкой светлоты перевёрнутых пар меньше.
    if (cells === raw) assert.ok(flips(unique) >= 4, `перевёрнутых пар ${flips(unique)}`);
    assert.equal(flips(harmony), 0);
    assert.ok(total(harmony) < 1.07 * total(unique));
    assert.ok(harmony.every((p) => !p.warnings.includes('breaks-harmony')));
  }
});
