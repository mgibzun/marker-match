import assert from 'node:assert/strict';
import { test } from 'node:test';
import { smartCandidates } from '../../src/ai/index.ts';
import { labToSrgb } from '../../src/core/index.ts';
import type { Lab } from '../../src/core/types.ts';

/** Цвет по светлоте, насыщенности и оттенку. */
const color = (l: number, c: number, hue: number): Lab => [l, c * Math.cos((hue * Math.PI) / 180), c * Math.sin((hue * Math.PI) / 180)];
const marker = (number: number, lab: Lab, enabled = true) => ({ number, name: `M${number}`, lab, rgb: labToSrgb(lab), enabled });
const numbers = (list: { markerNumber: number }[]): number[] => list.map((c) => c.markerNumber);

/** Двадцать тусклых коричневых вокруг цвета. */
const muddy = Array.from({ length: 20 }, (_, i) => marker(100 + i, color(48 + (i % 5) * 2, 28 + i / 2, 60 + i)));
const ORANGE = color(55, 60, 58);

test('чистый маркер того же оттенка попадает в список, хотя по ΔE он далеко', () => {
  const bright = marker(300, color(72, 84, 55));
  const list = smartCandidates(ORANGE, [...muddy, bright]);
  assert.equal(list.length, 15);
  assert.ok(numbers(list).includes(300));
  assert.ok(list.at(-1)!.markerNumber === 300, 'по ΔE он последний');
  // Другой оттенок, слишком светлый и тусклый такой привилегии не получают.
  const others = [marker(301, color(72, 84, 100)), marker(302, color(95, 84, 55)), marker(303, color(75, 20, 55))];
  assert.deepEqual(numbers(smartCandidates(ORANGE, [...muddy, ...others])).filter((n) => n > 300), []);
});

test('для почти серого в списке есть нейтральные, а не только цветные соседи', () => {
  const coloured = Array.from({ length: 20 }, (_, i) => marker(100 + i, color(28 + (i % 4), 13 + (i % 3), 340 + i)));
  const greys = [marker(400, color(12, 2, 0)), marker(401, color(45, 3, 200)), marker(402, color(70, 1, 0))];
  const list = numbers(smartCandidates(color(29, 6, 345), [...coloured, ...greys]));
  assert.ok(list.includes(400) && list.includes(401));
  assert.ok(!list.includes(402), 'слишком светлый');
});

test('список по возрастанию ΔE, без отключённых; выбранный сейчас есть всегда', () => {
  const far = marker(500, color(90, 10, 200));
  const off = marker(501, ORANGE, false);
  const list = smartCandidates(ORANGE, [far, off, ...muddy], 500);
  assert.equal(list.length, 16);
  assert.ok(numbers(list).includes(500) && !numbers(list).includes(501));
  assert.deepEqual(list.map((c) => c.deltaE), list.map((c) => c.deltaE).sort((a, b) => a - b));
  assert.deepEqual(list[0], { markerNumber: list[0].markerNumber, name: `M${list[0].markerNumber}`, rgb: list[0].rgb, deltaE: list[0].deltaE });
  assert.equal(smartCandidates(ORANGE, muddy.slice(0, 3)).length, 3, 'маленький набор отдаётся целиком');
  assert.deepEqual(smartCandidates(ORANGE, []), []);
});

test('оттенки по обе стороны нуля считаются близкими', () => {
  const pinks = Array.from({ length: 12 }, (_, i) => marker(100 + i, color(50, 20, 355 + i)));
  const list = numbers(smartCandidates(color(50, 60, 355), [...pinks, marker(600, color(70, 80, 8))]));
  assert.ok(list.includes(600));
});
