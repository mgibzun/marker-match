import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignRows } from '../../src/core/match.ts';
import { defaultSymbols, deltaE2000, matchLegend, matchPercent } from '../../src/core/index.ts';
import type { Lab, LegendColor, MarkerColor, MarkerPick } from '../../src/core/index.ts';
import { random } from './helpers.ts';

const randomLab = (rnd: () => number): Lab => [100 * rnd(), 120 * rnd() - 60, 120 * rnd() - 60];
const legendOf = (labs: Lab[]): LegendColor[] => labs.map((lab, i) => ({ symbol: defaultSymbols(labs.length)[i], lab }));
const markersOf = (labs: Lab[]): MarkerColor[] => labs.map((lab, i) => ({ number: 100 + i, lab, enabled: true }));
const total = (picks: MarkerPick[]): number => picks.reduce((sum, p) => sum + (p.deltaE ?? NaN), 0);

/** Полный перебор: наименьшая сумма при разных столбцах. */
function bruteForce(cost: number[][], row = 0, used = new Set<number>()): number {
  if (row === cost.length) return 0;
  let best = Infinity;
  for (let j = 0; j < cost[row].length; j++) {
    if (used.has(j)) continue;
    used.add(j);
    best = Math.min(best, cost[row][j] + bruteForce(cost, row + 1, used));
    used.delete(j);
  }
  return best;
}

test('unique совпадает с полным перебором', () => {
  const rnd = random(3);
  for (let round = 0; round < 150; round++) {
    const n = 1 + Math.floor(rnd() * 5);
    const m = n + Math.floor(rnd() * 3);
    const legend = legendOf(Array.from({ length: n }, () => randomLab(rnd)));
    const markers = markersOf(Array.from({ length: m }, () => randomLab(rnd)));
    const picks = matchLegend(legend, markers, { mode: 'unique' });
    const expected = bruteForce(legend.map((l) => markers.map((k) => deltaE2000(l.lab, k.lab))));
    assert.ok(Math.abs(total(picks) - expected) < 1e-9, `раунд ${round}: ${total(picks)} вместо ${expected}`);
    assert.equal(new Set(picks.map((p) => p.markerNumber)).size, n);
  }
});

test('назначение: целые стоимости с ничьими, пустая задача', () => {
  const rnd = random(4);
  for (let round = 0; round < 200; round++) {
    const n = 1 + Math.floor(rnd() * 5);
    const cost = Array.from({ length: n }, () => Array.from({ length: n + 1 }, () => Math.floor(rnd() * 4)));
    const result = assignRows(cost);
    assert.equal(new Set(result).size, n);
    assert.equal(result.reduce((sum, j, i) => sum + cost[i][j], 0), bruteForce(cost));
  }
  assert.deepEqual(assignRows([]), []);
  assert.deepEqual(matchLegend([], [], { mode: 'unique' }), []);
});

test('unique: закреплённый маркер занят, остальные подбираются оптимально без него', () => {
  const rnd = random(5);
  for (let round = 0; round < 60; round++) {
    const legend = legendOf(Array.from({ length: 4 }, () => randomLab(rnd)));
    const markers = markersOf(Array.from({ length: 6 }, () => randomLab(rnd)));
    const picks = matchLegend(legend, markers, { mode: 'unique', locked: { '2': 103 } });
    assert.equal(picks[1].markerNumber, 103);
    assert.deepEqual(picks.map((p) => p.locked), [false, true, false, false]);
    assert.ok([0, 2, 3].every((i) => picks[i].markerNumber !== 103));
    const rest = [0, 2, 3].map((i) => markers.filter((m) => m.number !== 103).map((m) => deltaE2000(legend[i].lab, m.lab)));
    const sum = [0, 2, 3].reduce((acc, i) => acc + (picks[i].deltaE ?? NaN), 0);
    assert.ok(Math.abs(sum - bruteForce(rest)) < 1e-9);
    assert.ok(picks[1].candidates.some((c) => c.markerNumber === 103));
  }
});

test('закрепление на отключённом или неизвестном маркере не действует', () => {
  const markers = markersOf([[50, 0, 0], [52, 0, 0], [80, 0, 0]]);
  markers[0].enabled = false;
  const legend = legendOf([[50, 0, 0]]);
  for (const number of [100, 999]) {
    const [pick] = matchLegend(legend, markers, { mode: 'unique', locked: { '1': number } });
    assert.equal(pick.markerNumber, 101);
    assert.equal(pick.locked, false);
  }
});

test('отключённые маркеры не участвуют ни в подборе, ни в кандидатах', () => {
  const markers = markersOf([[50, 0, 0], [51, 0, 0], [90, 0, 0]]);
  markers[0].enabled = false;
  for (const mode of ['unique', 'nearest'] as const) {
    const [pick] = matchLegend(legendOf([[50, 0, 0]]), markers, { mode });
    assert.equal(pick.markerNumber, 101);
    assert.deepEqual(pick.candidates.map((c) => c.markerNumber), [101, 102]);
  }
  const [none] = matchLegend(legendOf([[50, 0, 0]]), markers.map((m) => ({ ...m, enabled: false })), { mode: 'unique' });
  assert.deepEqual(none, { symbol: '1', markerNumber: null, deltaE: null, candidates: [], locked: false, related: [], warnings: [] });
});

test('nearest: у каждого значка ближайший маркер, повторы допустимы, закрепление действует', () => {
  const rnd = random(6);
  const legend = legendOf(Array.from({ length: 12 }, () => randomLab(rnd)));
  const markers = markersOf(Array.from({ length: 8 }, () => randomLab(rnd)));
  const picks = matchLegend(legend, markers, { mode: 'nearest', locked: { '3': 107 } });
  picks.forEach((pick, i) => {
    const best = Math.min(...markers.map((m) => deltaE2000(legend[i].lab, m.lab)));
    if (i === 2) assert.equal(pick.markerNumber, 107);
    else assert.equal(pick.deltaE, best);
  });
  assert.ok(new Set(picks.map((p) => p.markerNumber)).size < 12);
});

test('значков больше, чем маркеров: маркеры распределены оптимально, лишние — ближайший с предупреждением', () => {
  const rnd = random(7);
  for (let round = 0; round < 60; round++) {
    const legend = legendOf(Array.from({ length: 5 }, () => randomLab(rnd)));
    const markers = markersOf(Array.from({ length: 3 }, () => randomLab(rnd)));
    const picks = matchLegend(legend, markers, { mode: 'unique' });
    assert.deepEqual(new Set(picks.map((p) => p.markerNumber)), new Set([100, 101, 102]));
    const twins = picks.filter((p) => picks.some((q) => q !== p && q.markerNumber === p.markerNumber));
    assert.ok(twins.length >= 3);
    for (const p of twins) assert.ok(p.warnings.includes('similar-to-other'));
  }
});

test('предупреждения: пороги 10 и 3 строгие', () => {
  const gray = (l: number): Lab => [l, 0, 0];
  const far = matchLegend(legendOf([gray(50)]), markersOf([[50, 60, 0]]), { mode: 'unique' });
  assert.deepEqual(far[0].warnings, ['no-close-match']);
  const close = matchLegend(legendOf([gray(50), gray(51)]), markersOf([gray(50), gray(51)]), { mode: 'unique' });
  assert.deepEqual(close.map((p) => p.warnings), [['similar-to-other'], ['similar-to-other']]);
  const apart = matchLegend(legendOf([gray(50), gray(60)]), markersOf([gray(50), gray(60)]), { mode: 'unique' });
  assert.deepEqual(apart.map((p) => p.warnings), [[], []]);
});

test('кандидаты: по возрастанию, нужное число, выбранный всегда в списке', () => {
  const markers = markersOf(Array.from({ length: 9 }, (_, i) => [50 + 2 * i, 0, 0] as Lab));
  const legend = legendOf([[50, 0, 0], [50, 0, 0]]);
  assert.equal(matchLegend(legend, markers, { mode: 'unique' })[0].candidates.length, 5);
  const picks = matchLegend(legend, markers, { mode: 'unique', topK: 3, locked: { '1': 108 } });
  assert.deepEqual(picks[0].candidates.map((c) => c.markerNumber), [100, 101, 108]);
  for (const { candidates } of picks) {
    candidates.slice(1).forEach((c, i) => assert.ok(c.deltaE >= candidates[i].deltaE));
    for (const c of candidates) assert.equal(c.score, c.deltaE);
  }
});

test('288 маркеров и 33 значка подбираются быстро', () => {
  const rnd = random(8);
  const legend = legendOf(Array.from({ length: 33 }, () => randomLab(rnd)));
  const markers = markersOf(Array.from({ length: 288 }, () => randomLab(rnd)));
  const start = performance.now();
  const picks = matchLegend(legend, markers, { mode: 'unique' });
  assert.ok(performance.now() - start < 500);
  assert.equal(new Set(picks.map((p) => p.markerNumber)).size, 33);
});

test('matchPercent и defaultSymbols', () => {
  assert.deepEqual([0, 3, 6, 10.2, 50, 80].map(matchPercent), [100, 94, 88, 80, 0, 0]);
  assert.equal(defaultSymbols(23).join(''), '1234567890abcdefghjkmnp');
  const all = defaultSymbols(33).join('');
  assert.equal(all, '1234567890abcdefghjkmnpqrstuvwxyz');
  assert.equal(new Set(defaultSymbols(70)).size, 70);
  assert.deepEqual(defaultSymbols(0), []);
});
