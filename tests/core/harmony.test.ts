import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deltaE2000 } from '../../src/core/color.ts';
import { HARMONY_WEIGHT, familyLinks, harmonyTotal, isFlipped, mismatch } from '../../src/core/harmony.ts';
import type { HarmonyTask } from '../../src/core/harmony.ts';
import { defaultSymbols, matchLegend } from '../../src/core/index.ts';
import type { Lab, LegendColor, MarkerColor, MarkerPick, MatchMode } from '../../src/core/index.ts';
import { random } from './helpers.ts';

const MODES: MatchMode[] = ['harmony', 'unique', 'nearest'];
const legendOf = (labs: Lab[]): LegendColor[] => labs.map((lab, i) => ({ symbol: defaultSymbols(labs.length)[i], lab }));
const markersOf = (labs: Lab[]): MarkerColor[] => labs.map((lab, i) => ({ number: 100 + i, lab, enabled: true }));
const numbers = (picks: MarkerPick[]) => picks.map((p) => p.markerNumber);

/** Цвета, похожие на настоящую легенду: несколько основных цветов и их оттенки. */
function shades(rnd: () => number, count: number, families: number): Lab[] {
  const bases = Array.from({ length: families }, (): Lab => [25 + 50 * rnd(), 60 * rnd() - 25, 60 * rnd() - 25]);
  return Array.from({ length: count }, (_, i): Lab => {
    const [l, a, b] = bases[i % families];
    const tint = 0.6 + 0.8 * rnd();
    return [Math.min(95, Math.max(8, l + 40 * rnd() - 20)), a * tint + 6 * rnd() - 3, b * tint + 6 * rnd() - 3];
  });
}

function taskOf(legend: LegendColor[], markers: MarkerColor[], weight = HARMONY_WEIGHT): HarmonyTask {
  return {
    cost: legend.map((l) => markers.map((m) => deltaE2000(l.lab, m.lab))),
    markers: markers.map((m) => m.lab),
    links: familyLinks(legend.map((l) => l.lab)),
    weight,
  };
}
const indices = (picks: MarkerPick[], markers: MarkerColor[]): number[] =>
  picks.map((p) => markers.findIndex((m) => m.number === p.markerNumber));

/* ---------- Семейства ---------- */

test('семейства: светлый и тёмный тон одного оттенка связаны, другой оттенок — нет', () => {
  const legend = legendOf([
    [77, 16, 9], // телесный
    [60, 26, 22], // тень на коже
    [44, -10, -15], // синий
    [75, -12, -12], // голубой
    [42, 46, 3], // розовый
  ]);
  for (const mode of MODES) {
    const picks = matchLegend(legend, markersOf([[50, 0, 0], [70, 10, 10], [30, 5, 5], [60, 0, -20], [40, 30, 0]]), { mode });
    assert.deepEqual(picks.map((p) => p.related), [['2'], ['1'], ['4'], ['3'], []], mode);
  }
  assert.deepEqual(matchLegend(legend, [], { mode: 'harmony' }).map((p) => p.related), [['2'], ['1'], ['4'], ['3'], []]);
});

test('семейства: серые связаны, хотя угол оттенка у них любой; связь взаимна', () => {
  const grays = familyLinks([[35, 2, 0], [45, -2, 0], [30, 0, 3], [55, 0, -3], [50, 45, 30]]);
  assert.deepEqual(grays.map((list) => list.map((l) => l.to)), [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2], []]);
  const rnd = random(21);
  const links = familyLinks(shades(rnd, 30, 6));
  links.forEach((list, i) => list.forEach((link) => {
    const mirror = links[link.to].find((l) => l.to === i);
    assert.ok(mirror);
    assert.equal(mirror.share, link.share);
    assert.equal(mirror.order + link.order, 0);
  }));
  assert.ok(links.some((list) => list.length > 1));
});

/* ---------- Что исправляет harmony ---------- */

test('harmony восстанавливает порядок «светлее — темнее», который unique переворачивает', () => {
  const legend = legendOf([[70, 14, 20], [62, 22, 20]]);
  const markers = markersOf([[64, 14, 20], [67, 22, 20], [78, 14, 20]]);
  const lightness = (picks: MarkerPick[]) => indices(picks, markers).map((x) => markers[x].lab[0]);
  const [l1, l2] = lightness(matchLegend(legend, markers, { mode: 'unique' }));
  assert.ok(l1 < l2, 'случай подобран так, что unique ошибается');
  const picks = matchLegend(legend, markers, { mode: 'harmony' });
  const [h1, h2] = lightness(picks);
  assert.ok(h1 > h2);
  assert.deepEqual(numbers(picks), [102, 101]);
});

test('harmony не даёт оттенку уйти в сторону у одного из пары', () => {
  // Тень на коже есть только чуть светлее нужной. Для светлого тона есть сиреневатый маркер
  // нужной светлоты и телесный, который светлее ровно настолько же, насколько маркер тени.
  const legend = legendOf([[75, 16, 18], [60, 24, 27]]);
  const markers = markersOf([[75, 17, 11], [83, 16, 18], [68, 24, 27]]);
  const unique = matchLegend(legend, markers, { mode: 'unique' });
  const harmony = matchLegend(legend, markers, { mode: 'harmony' });
  assert.deepEqual(numbers(unique), [100, 102]);
  assert.deepEqual(numbers(harmony), [101, 102]);
  assert.ok(harmony[0].deltaE! - unique[0].deltaE! < 2, 'плата за сочетаемость невелика');
});

test('harmonyWeight: 0 — как unique, больше вес — меньше расхождение и больше сумма ΔE', () => {
  const rnd = random(31);
  const [zero, normal, strong] = [0, HARMONY_WEIGHT, 3].map((weight) => ({ weight, deltaE: 0, gap: 0, flips: 0 }));
  for (let round = 0; round < 10; round++) {
    const legend = legendOf(shades(rnd, 16, 4));
    const markers = markersOf(shades(rnd, 60, 12));
    const pairs = familyLinks(legend.map((l) => l.lab));
    for (const total of [zero, normal, strong]) {
      const picks = matchLegend(legend, markers, { mode: 'harmony', harmonyWeight: total.weight });
      if (total === zero) assert.deepEqual(numbers(picks), numbers(matchLegend(legend, markers, { mode: 'unique' })));
      if (total === normal) assert.deepEqual(picks, matchLegend(legend, markers, { mode: 'harmony' }));
      const labs = indices(picks, markers).map((x) => markers[x].lab);
      total.deltaE += picks.reduce((sum, p) => sum + p.deltaE!, 0);
      pairs.forEach((list, i) => list.forEach((link) => {
        total.gap += link.share * mismatch(link, labs[i], labs[link.to]);
        if (isFlipped(link, labs[i], labs[link.to])) total.flips++;
      }));
    }
  }
  assert.ok(zero.deltaE < normal.deltaE && normal.deltaE < strong.deltaE);
  assert.ok(zero.gap > normal.gap && normal.gap > strong.gap);
  assert.ok(zero.flips > 0 && normal.flips < zero.flips / 2, `перевёрнуто: ${zero.flips}, ${normal.flips}`);
  assert.ok(strong.flips <= normal.flips);
});

/* ---------- Качество поиска ---------- */

/** Наименьшее значение целевой функции среди всех расстановок разных маркеров. */
function bruteForce(task: HarmonyTask): number {
  const chosen: number[] = [];
  let best = Infinity;
  const visit = (): void => {
    if (chosen.length === task.cost.length) {
      best = Math.min(best, harmonyTotal(task, chosen));
      return;
    }
    for (let x = 0; x < task.markers.length; x++) {
      if (chosen.includes(x)) continue;
      chosen.push(x);
      visit();
      chosen.pop();
    }
  };
  visit();
  return best;
}

/**
 * Допуск задан по измерению на 68 тысячах случайных задач от 3×7 до 6×8: оптимум найден не реже чем
 * в 99,5 % случаев, среднее отставание около 0,01 %, худшее, в единственной задаче, 16 %.
 */
test('поиск почти всегда находит оптимум полного перебора на малых задачах', () => {
  const rnd = random(41);
  let linked = 0;
  const gaps: number[] = [];
  for (const [rounds, symbols, count] of [[60, 3, 7], [60, 4, 7], [12, 5, 8]]) {
    for (let round = 0; round < rounds; round++) {
      const legend = legendOf(shades(rnd, symbols, 1 + (round % 2)));
      const markers = markersOf(shades(rnd, count, 3));
      const task = taskOf(legend, markers);
      linked += task.links.flat().length;
      const picks = matchLegend(legend, markers, { mode: 'harmony' });
      const [found, best] = [harmonyTotal(task, indices(picks, markers)), bruteForce(task)];
      assert.equal(new Set(numbers(picks)).size, symbols);
      assert.ok(found >= best - 1e-9);
      gaps.push(found / best - 1);
    }
  }
  assert.ok(linked > 300, 'в задачах должны быть родственные пары');
  assert.ok(gaps.filter((gap) => gap > 1e-9).length <= 2, `не оптимум: ${gaps.filter((gap) => gap > 1e-9).join(', ')}`);
  assert.ok(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length < 0.001);
});

test('harmony: один и тот же ответ при повторе и при другом порядке маркеров', () => {
  const rnd = random(51);
  const legend = legendOf(shades(rnd, 20, 5));
  const markers = markersOf(shades(rnd, 90, 15));
  const first = matchLegend(legend, markers, { mode: 'harmony' });
  assert.deepEqual(matchLegend(legend, markers, { mode: 'harmony' }), first);
  const shuffled = markers.map((m) => ({ m, key: rnd() })).sort((a, b) => a.key - b.key).map(({ m }) => m);
  assert.notDeepEqual(shuffled, markers);
  assert.deepEqual(matchLegend(legend, shuffled, { mode: 'harmony' }), first);
});

test('harmony: 30 значков и 288 маркеров не дольше 300 мс', () => {
  const rnd = random(61);
  const markers = markersOf(shades(rnd, 288, 24));
  for (const families of [6, 4, 8]) {
    const legend = legendOf(shades(rnd, 30, families));
    // Повтор до первого удачного замера: нагрузка от соседних процессов замедляет часы в несколько раз,
    // а медленный код не уложится ни в одном из десяти.
    const times: number[] = [];
    do {
      const start = performance.now();
      const picks = matchLegend(legend, markers, { mode: 'harmony' });
      times.push(performance.now() - start);
      assert.equal(new Set(numbers(picks)).size, 30);
    } while (Math.min(...times) >= 300 && times.length < 10);
    assert.ok(Math.min(...times) < 300, times.map((t) => t.toFixed(0)).join(', '));
  }
});

/* ---------- Закрепление, кандидаты, предупреждения ---------- */

test('harmony: закреплённый маркер занят, родственные подстраиваются под него', () => {
  const legend = legendOf([[70, 15, 18], [55, 20, 24], [40, -10, -20]]);
  const markers = markersOf([[70, 15, 18], [55, 20, 24], [40, -10, -20], [78, 15, 18], [63, 20, 24], [85, 12, 14]]);
  assert.deepEqual(numbers(matchLegend(legend, markers, { mode: 'harmony' })), [100, 101, 102]);
  // Светлый тон взят на 8 светлее: тень тоже сдвигается на 8, чужое семейство не меняется.
  const picks = matchLegend(legend, markers, { mode: 'harmony', harmonyWeight: 1, locked: { '1': 103 } });
  assert.deepEqual(numbers(picks), [103, 104, 102]);
  assert.deepEqual(picks.map((p) => p.locked), [true, false, false]);

  const rnd = random(71);
  for (let round = 0; round < 20; round++) {
    const colors = legendOf(shades(rnd, 8, 3));
    const set = markersOf(shades(rnd, 20, 5));
    const locked = { '2': 100 + Math.floor(rnd() * 20), '5': 999 };
    const result = matchLegend(colors, set, { mode: 'harmony', locked });
    assert.equal(result[1].markerNumber, locked['2']);
    assert.deepEqual(result.map((p) => p.locked), colors.map((_, i) => i === 1));
    assert.equal(new Set(numbers(result)).size, 8);
  }
});

test('harmony: отключённые маркеры не участвуют; значков больше, чем маркеров, — без сбоя', () => {
  const rnd = random(81);
  const legend = legendOf(shades(rnd, 6, 2));
  const markers = markersOf(shades(rnd, 12, 4)).map((m, i) => ({ ...m, enabled: i % 2 === 0 }));
  const picks = matchLegend(legend, markers, { mode: 'harmony', locked: { '1': 101 } });
  assert.deepEqual(new Set(numbers(picks)), new Set([100, 102, 104, 106, 108, 110]));
  assert.ok(picks.every((p) => !p.locked && p.candidates.every((c) => c.markerNumber % 2 === 0)));
  const few = matchLegend(legend, markers.slice(0, 5), { mode: 'harmony' });
  assert.deepEqual(new Set(numbers(few)), new Set([100, 102, 104]));
  assert.deepEqual(matchLegend([], markers, { mode: 'harmony' }), []);
});

test('score кандидата — на сколько изменится целевая функция при его выборе', () => {
  const rnd = random(91);
  const legend = legendOf(shades(rnd, 10, 3));
  const markers = markersOf(shades(rnd, 40, 8));
  const picks = matchLegend(legend, markers, { mode: 'harmony', topK: 6 });
  const task = taskOf(legend, markers);
  const chosen = indices(picks, markers);
  const total = harmonyTotal(task, chosen);
  let differs = 0;
  picks.forEach((pick, i) => {
    assert.equal(pick.candidates.length, 6);
    pick.candidates.slice(1).forEach((c, k) => assert.ok(c.score >= pick.candidates[k].score));
    const own = pick.candidates.find((c) => c.markerNumber === pick.markerNumber);
    assert.ok(own);
    for (const c of pick.candidates) {
      const replaced = chosen.map((x, k) => (k === i ? markers.findIndex((m) => m.number === c.markerNumber) : x));
      assert.ok(Math.abs(harmonyTotal(task, replaced) - total - (c.score - own.score)) < 1e-9);
      assert.ok(c.score >= c.deltaE);
      if (c.score > c.deltaE) differs++;
    }
  });
  assert.ok(differs > 0);
});

test('breaks-harmony: чужой закреплённый маркер отмечен, автоматический подбор — нет', () => {
  const legend = legendOf([[75, 16, 14], [60, 24, 22], [48, 22, 22], [38, 20, 20]]);
  const markers = markersOf([[76, 16, 13], [61, 23, 22], [47, 22, 21], [38, 21, 20], [66, 4, -14], [58, 25, 21]]);
  for (const mode of MODES) {
    const picks = matchLegend(legend, markers, { mode });
    assert.ok(picks.every((p) => !p.warnings.includes('breaks-harmony')), mode);
    // Второй тон кожи закреплён на сиреневом маркере, хотя есть подходящий телесный.
    const locked = matchLegend(legend, markers, { mode, locked: { '2': 104 } });
    assert.deepEqual(locked.map((p) => p.warnings.includes('breaks-harmony')), [false, true, false, false], mode);
  }
  // Одиночный цвет ни с кем не связан: сочетаемость не нарушить.
  const [alone] = matchLegend(legendOf([[60, 24, 22]]), markers, { mode: 'harmony', locked: { '1': 104 } });
  assert.deepEqual([alone.related, alone.warnings.includes('breaks-harmony')], [[], false]);
});
