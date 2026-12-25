/** Чего не хватает в наборе (ТЗ FR-35) и названия цветов словами. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deltaE2000, describeColor, detectLegend, labToSrgb, missingColors, srgbToLab } from '../../src/core/index.ts';
import type { Lab, MarkerColor, MissingColor, PageLegend, Quad, Rgb } from '../../src/core/index.ts';
import { SAME_COLOR } from '../../src/core/missing.ts';
import { assertFast, loadSample, random } from './helpers.ts';

const marker = (number: number, lab: Lab, enabled = true): MarkerColor => ({ number, lab, enabled });
const page = (pageId: string, ...labs: Lab[]): PageLegend => ({ pageId, colors: labs.map((lab, i) => ({ symbol: String(i + 1), lab })) });
/** Набор из одного белого маркера: всё цветное от него далеко. */
const WHITE = [marker(100, [97, 0, 0])];
const TEAL: Lab = [45, -28, -8];
const ROSE: Lab = [55, 45, 5];
const near = ([l, a, b]: Lab, dl: number, da = 0, db = 0): Lab => [l + dl, a + da, b + db];
const short = (found: MissingColor[]): [string[], number][] => found.map(({ pageIds, uses }) => [pageIds, uses.length]);

test('чего не хватает: один цвет на многих страницах — одна строка, частые сверху', () => {
  const pages = [
    page('п1', TEAL, [96, 1, 1]),
    page('п2', ROSE, near(TEAL, 2, 1, 1)),
    page('п3', near(TEAL, -2, -1, -1)),
    page('п4', near(TEAL, 1, -1, 2)),
  ];
  const found = missingColors(pages, WHITE);
  assert.deepEqual(short(found), [[['п1', 'п2', 'п3', 'п4'], 4], [['п2'], 1]]);
  assert.deepEqual(found[0].uses, [{ pageId: 'п1', symbol: '1' }, { pageId: 'п2', symbol: '2' }, { pageId: 'п3', symbol: '1' }, { pageId: 'п4', symbol: '1' }]);
  // Представитель — середина группы, а не цвет с первой страницы.
  assert.ok(deltaE2000(found[0].lab, near(TEAL, 0.25, -0.25, 0.5)) < 1e-6);
  assert.deepEqual(found[0].rgb, labToSrgb(found[0].lab));
  assert.equal(found[0].name, describeColor(found[0].lab));
  assert.equal(found[0].nearest?.markerNumber, 100);
  assert.equal(found[0].nearest?.deltaE, deltaE2000(found[0].lab, WHITE[0].lab));
});

test('чего не хватает: близкие объединяются, разные — нет', () => {
  const close = near(TEAL, 4);
  const apart = near(TEAL, 11);
  assert.ok(deltaE2000(TEAL, close) < SAME_COLOR && deltaE2000(TEAL, apart) > 2 * SAME_COLOR);
  assert.deepEqual(short(missingColors([page('п1', TEAL), page('п2', close)], WHITE)), [[['п1', 'п2'], 2]]);
  assert.deepEqual(short(missingColors([page('п1', TEAL), page('п2', apart)], WHITE)).length, 2);
  // Плавный ряд оттенков не слипается в одну группу: каждый не дальше порога от её центра.
  const chain = Array.from({ length: 12 }, (_, i) => page(`п${i}`, near([30, -28, -8], 3 * i)));
  const groups = missingColors(chain, WHITE);
  assert.ok(groups.length >= 3 && groups.length <= 6, `групп ${groups.length}`);
  const labOf = new Map(chain.map(({ pageId, colors }) => [pageId, colors[0].lab]));
  for (const { lab, pageIds } of groups) for (const id of pageIds) assert.ok(deltaE2000(lab, labOf.get(id) as Lab) <= SAME_COLOR);
  assert.equal(groups.flatMap(({ uses }) => uses).length, 12);
});

test('чего не хватает: порядок страниц не меняет группы', () => {
  const rnd = random(5);
  const pages = Array.from({ length: 30 }, (_, i) =>
    page(`п${String(i).padStart(2, '0')}`, ...Array.from({ length: 6 }, (): Lab => [20 + 60 * rnd(), 80 * rnd() - 40, 80 * rnd() - 40])));
  const key = (found: MissingColor[]): string[] => found.map(({ lab, uses }) => `${lab.map((v) => v.toFixed(6))} ${uses.map((u) => u.pageId + u.symbol).sort()}`).sort();
  const straight = missingColors(pages, WHITE);
  assert.deepEqual(key(missingColors([...pages].reverse(), WHITE)), key(straight));
  assert.equal(straight.flatMap(({ uses }) => uses).length, 180);
  for (let i = 1; i < straight.length; i++) {
    const [a, b] = [straight[i - 1], straight[i]];
    assert.ok(a.pageIds.length > b.pageIds.length || (a.pageIds.length === b.pageIds.length && a.uses.length >= b.uses.length));
  }
});

test('чего не хватает: порог, отключённые маркеры и повторы на одной странице', () => {
  const pages = [page('п1', TEAL, near(TEAL, 1))];
  assert.deepEqual(missingColors(pages, [...WHITE, marker(200, near(TEAL, 5))]), []);
  const found = missingColors(pages, [...WHITE, marker(200, near(TEAL, 5), false)]);
  assert.deepEqual(short(found), [[['п1'], 2]]);
  assert.equal(found[0].nearest?.markerNumber, 100);
});

test('чего не хватает: у цвета в ответе никогда нет близкого маркера', () => {
  // Маркер посередине между двумя цветами: до каждого больше 10, а до их середины было бы меньше.
  const [left, right]: Lab[] = [[50, -9, 8], [50, -9, -8]];
  const pages = [page('п1', left), page('п2', right), page('п3', near(TEAL, 0))];
  const rnd = random(8);
  const markers = Array.from({ length: 40 }, (_, i) => marker(i + 1, [10 + 85 * rnd(), 100 * rnd() - 50, 100 * rnd() - 50]));
  const wide = Array.from({ length: 60 }, (_, i) => page(`ш${i}`, [10 + 85 * rnd(), 100 * rnd() - 50, 100 * rnd() - 50]));
  for (const { nearest } of missingColors([...pages, ...wide], markers)) assert.ok(nearest && nearest.deltaE > 10);
});

test('чего не хватает: пустые входы', () => {
  assert.deepEqual(missingColors([], WHITE), []);
  assert.deepEqual(missingColors([page('п1')], WHITE), []);
  const found = missingColors([page('п1', TEAL)], []);
  assert.deepEqual([found.length, found[0].nearest], [1, null]);
  assert.equal(missingColors([page('п1', TEAL)], [marker(1, TEAL, false)])[0].nearest, null);
});

test('чего не хватает: книга из 100 страниц при пустом наборе считается быстро', () => {
  const rnd = random(3);
  const pages = Array.from({ length: 100 }, (_, i) => page(`п${i}`, ...Array.from({ length: 24 }, (): Lab => [15 + 75 * rnd(), 90 * rnd() - 35, 90 * rnd() - 40])));
  assertFast(1500, () => missingColors(pages, []));
});

/* ---------- Названия ---------- */

/** Опорные цвета sRGB: как их назвал бы человек. */
const NAMED: [Rgb, string][] = [
  [[255, 255, 255], 'белый'], [[250, 246, 240], 'почти белый'], [[200, 200, 200], 'светло-серый'], [[130, 130, 130], 'серый'],
  [[70, 70, 72], 'тёмно-серый'], [[38, 36, 37], 'почти чёрный'], [[0, 0, 0], 'чёрный'],
  [[255, 220, 222], 'бледно-розовый'], [[255, 245, 200], 'бледно-жёлтый'], [[205, 240, 250], 'бледно-голубой'], [[235, 222, 243], 'бледно-сиреневый'],
  [[145, 190, 207], 'светлый серо-голубой'], [[104, 130, 152], 'серо-голубой'], [[92, 104, 128], 'серо-синий'], [[62, 68, 82], 'тёмный серо-синий'], [[165, 112, 110], 'серо-розовый'], [[97, 95, 82], 'серо-оливковый'], [[95, 110, 98], 'серо-зелёный'],
  [[220, 20, 40], 'яркий красный'], [[125, 40, 50], 'бордовый'], [[85, 32, 38], 'тёмный бордовый'], [[165, 98, 80], 'кирпичный'],
  [[255, 150, 178], 'розовый'], [[230, 48, 96], 'яркий малиновый'], [[255, 130, 105], 'коралловый'],
  [[255, 130, 40], 'яркий оранжевый'], [[255, 168, 128], 'персиковый'], [[175, 90, 45], 'рыжий'], [[125, 75, 35], 'коричневый'], [[66, 48, 40], 'тёмный коричневый'],
  [[255, 215, 10], 'яркий жёлтый'], [[255, 240, 145], 'светлый жёлтый'], [[208, 178, 138], 'бежевый'], [[160, 130, 40], 'горчичный'],
  [[125, 128, 78], 'оливковый'], [[140, 195, 65], 'яркий салатовый'], [[45, 168, 95], 'зелёный'], [[60, 88, 52], 'тёмный зелёный'], [[160, 210, 168], 'светлый зелёный'],
  [[0, 160, 175], 'бирюзовый'], [[38, 125, 118], 'сине-зелёный'], [[80, 200, 255], 'голубой'], [[40, 85, 155], 'синий'], [[22, 45, 100], 'тёмный синий'],
  [[190, 148, 210], 'сиреневый'], [[88, 62, 150], 'фиолетовый'], [[62, 45, 90], 'тёмный фиолетовый'], [[165, 85, 160], 'лиловый'],
];

test('название цвета: опорные цвета', () => {
  assert.deepEqual(NAMED.map(([rgb]) => describeColor(srgbToLab(rgb))), NAMED.map(([, name]) => name));
});

test('название цвета: любой цвет получает короткое правильное название', () => {
  const words = new Set<string>();
  for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) words.add(describeColor(srgbToLab([r, g, b])));
  for (const name of words) assert.match(name, /^((тёмный|светлый|яркий|почти) )?([а-яё]+-)?[а-яё]+(ый|ий|ой)$/, name);
  assert.ok(words.size < 110, `названий ${words.size}`);
  // Одно слово не повторяется дважды: нет «тёмный тёмно-серый».
  for (const name of words) assert.ok(!/тёмный тёмно|светлый светло|светлый бледно/.test(name), name);
});

/* ---------- Реальные страницы ---------- */

const STRIPS: { name: string; count: number; strip: number[] }[] = [
  { name: 'page-001', count: 24, strip: [232, 1766, 1213, 1833, 1211, 1871, 229, 1804] },
  { name: 'page-05-princesses', count: 23, strip: [1060, 760, 1060, 200, 1120, 200, 1120, 760] },
  { name: 'page-006-partly-colored', count: 18, strip: [177, 1863, 1127, 1850, 1128, 1897, 178, 1910] },
  { name: 'page-068', count: 23, strip: [99, 1902, 1195, 1810, 1199, 1855, 103, 1947] },
  { name: 'page-089', count: 12, strip: [299, 1840, 1203, 1890, 1200, 1937, 296, 1887] },
];
const SET = new URL('../../public/data/marker-set.json', import.meta.url);
const photos = STRIPS.map(({ name }) => loadSample(name));
const skip = photos.every(Boolean) && existsSync(SET) ? false : 'нет фото страниц в samples/raw или public/data/marker-set.json';

test('чего не хватает: реальные страницы и набор владельца', { skip }, () => {
  const pages = STRIPS.map(({ name, count, strip: s }, i): PageLegend => {
    const photo = photos[i];
    assert.ok(photo);
    const quad: Quad = [{ x: s[0], y: s[1] }, { x: s[2], y: s[3] }, { x: s[4], y: s[5] }, { x: s[6], y: s[7] }];
    const { squares } = detectLegend(photo, { quad, count });
    return { pageId: name, colors: squares.map(({ measurement }, k) => ({ symbol: String(k + 1), lab: measurement.lab })) };
  });
  const { set } = JSON.parse(readFileSync(SET, 'utf8')) as { set: { markers: MarkerColor[] } };
  const found = missingColors(pages, set.markers);
  // Набор большой: почти всё закрывается, остаются единицы. С десятой частью набора список заметно длиннее.
  assert.ok(found.length <= 5, found.map(({ name, uses }) => `${name} ${uses.length}`).join(', '));
  const few = missingColors(pages, set.markers.filter((_, i) => i % 10 === 0));
  assert.ok(few.length > found.length + 5 && few[0].pageIds.length >= 3, `${few.length}, ${few[0].pageIds}`);
});
