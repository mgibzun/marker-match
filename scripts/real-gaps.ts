/**
 * Каких оттенков не хватает в наборе, что докупить и с каких страниц начать: node scripts/real-gaps.ts → out/gaps-report.html
 * Считает по набору public/data/marker-set.json и всем снятым страницам: полоски 1, 5, 6, 68, 89 и образцы 6, 13, 15, 35.
 * Запросов к API нет: рамки и значки берутся из out/real-cache/.
 * Перед первым запуском: python scripts/core-make-fixtures.py и node scripts/real-build-set.ts
 */
import { readFileSync } from 'node:fs';
import { analyzeReference, deltaE2000, describeColor, detectLegend, labToSrgb, matchLegend, matchPercent, renderPreview } from '../src/core/index.ts';
import type { Lab, LegendDetection, MatchMode, Quad, ReferenceAnalysis, ReferenceLayout } from '../src/core/index.ts';
import { assignRows } from '../src/core/match.ts';
import { median, quantile } from '../src/core/stats.ts';
import type { Backup } from '../src/storage/backup.ts';
import { firstShots, loadCards, PAGE_PAINTS, ROOM_CARDS, SUN_CARDS } from './real-cards.ts';
import { css, escape, figure, ink, legendOf, loadPhoto, num, path, referenceOf, writeReport } from './real-common.ts';
import type { SavedSmart } from './real-common.ts';

/** Дальше этого ближайший маркер считается неподходящим. Почему 6 — в разделе отчёта «Откуда порог». */
const FAR = 6;
/** Один маркер закрывает все цвета не дальше этого от своего: столько же, сколько нужно для оценки «хорошо». */
const COVER = 6;
/** Ближе этого разницу не отличить от шума измерения, поэтому выигрыш от покупки там не считается. */
const NOISE_FLOOR = 3;
/** Сколько оттенков советовать. */
const TO_BUY = 10;
/** С уверенностью ниже этой цвет чуть перешёл порог, скорее всего, из-за ошибки съёмки: в группы он не входит. */
const LIKELY_NOISE = 0.2;
/** Маркеры ближе этого — почти один цвет: тот же порог, что у предупреждения в приложении. */
const TWINS = 3;

const { set } = JSON.parse(readFileSync(path('public/data/marker-set.json'), 'utf8')) as Backup;
type Marker = (typeof set.markers)[number];
const markerOf = (number: number): Marker => {
  const marker = set.markers.find((item) => item.number === number);
  if (!marker) throw new Error(`Маркера ${number} нет в наборе`);
  return marker;
};

/* ---------- Цвета страниц ---------- */

const quad = (...v: number[]): Quad => [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];
// Рамки страницы 6 размечены глазами, те же, что в real-reference-006.ts.
const SIX_SYMBOLS = [...'1234567890abcdefhj'];
const SIX: ReferenceLayout = { picture: quad(146, 163, 1326, 131, 1395, 1750, 228, 1790), strip: { quad: quad(386, 1793, 1235, 1768, 1236, 1810, 387, 1835), count: 18 } };
const SIX_FINISHED = quad(226, 1887, 1210, 1868, 1211, 1918, 227, 1938);
/** На полоске страницы 6 эти квадраты закрашены пробами: их цвет — не печать. */
const TRIED = '89de';

interface Use {
  page: number;
  symbol: string;
  lab: Lab;
  /** Доля картинки, известна только по образцу. */
  share: number | null;
  /** Второе измерение страницы 6, по полоске: подтверждает цвет, но в распределение не входит. */
  repeat: boolean;
  nearest: { marker: Marker; deltaE: number };
  /** С какой вероятностью близкого маркера нет и на самом деле, если учесть шум и светлоту снимка. */
  sure: number;
}

const nearestIn = (lab: Lab, labs: readonly Lab[]): number => {
  let best = Infinity;
  for (const other of labs) {
    // Делитель светлоты в CIEDE2000 не больше 1,75: далёкие по светлоте можно не считать.
    if (Math.abs(other[0] - lab[0]) < 1.75 * best) best = Math.min(best, deltaE2000(lab, other));
  }
  return best;
};
const markerLabs = set.markers.map(({ lab }) => lab);
const byDistance = (lab: Lab): { marker: Marker; deltaE: number }[] =>
  set.markers.map((marker) => ({ marker, deltaE: deltaE2000(lab, marker.lab) })).sort((a, b) => a.deltaE - b.deltaE);
const labsOf = ({ squares }: LegendDetection): Lab[] => squares.map(({ measurement }) => measurement.lab);

const usesOf = (page: number, symbols: readonly string[], labs: Lab[], shares: number[] | null, repeat = false): Use[] =>
  labs.map((lab, i) => ({ page, symbol: symbols[i], lab, share: shares?.[i] ?? null, repeat, nearest: byDistance(lab)[0], sure: 0 }));

async function stripUses(photo: string, page: number): Promise<Use[]> {
  const { strip, symbols } = await legendOf(photo);
  return usesOf(page, symbols, labsOf(detectLegend(loadPhoto(photo), { quad: strip, count: symbols.length })), null, page === 6);
}

const analyses = new Map<number, ReferenceAnalysis>();
async function referenceUses(photo: string, page: number): Promise<Use[]> {
  let [layout, symbols] = [SIX, SIX_SYMBOLS];
  if (page !== 6) {
    const found = await referenceOf(photo);
    symbols = found.symbols;
    layout = { picture: found.picture, strip: { quad: found.strip, count: symbols.length } };
  }
  const analysis = analyzeReference(loadPhoto(photo), layout);
  analyses.set(page, analysis);
  return usesOf(page, symbols, labsOf(analysis.legend), analysis.shares);
}

const [one, five, sixStrip, sixtyEight, eightyNine, six, thirteen, fifteen, thirtyFive] = await Promise.all([
  stripUses('page-001', 1),
  stripUses('page-05-princesses', 5),
  stripUses('page-006-partly-colored', 6),
  stripUses('page-068', 68),
  stripUses('page-089', 89),
  referenceUses('reference-006', 6),
  referenceUses('reference-013', 13),
  referenceUses('reference-015', 15),
  referenceUses('reference-035', 35),
]);
/** Каждая страница по одному разу. */
const pages = [one, five, six, thirteen, fifteen, thirtyFive, sixtyEight, eightyNine];
const main = pages.flat();
const all = [...main, ...sixStrip.filter(({ symbol }) => !TRIED.includes(symbol))];

/* ---------- Шум измерения ---------- */

const [sun, room] = [await loadCards(SUN_CARDS), await loadCards(ROOM_CARDS)];
/** Одна и та же краска на двух снимках карточки, после поправки светлоты. У 135 на солнце ровный блик. */
const paintPairs = sun.flatMap(({ samples }, card) =>
  samples.flatMap((sample, i): [Lab, Lab][] => {
    const other = room[card].samples[i];
    return sample.status === 'painted' && other.status === 'painted' && sample.number !== 135 ? [[sample.measured.lab, other.measured.lab]] : [];
  }),
);
const sixFinished = labsOf(detectLegend(loadPhoto('page-006-finished'), { quad: SIX_FINISHED, count: 18 }));
/** Одна и та же печать страницы 6: полоска на солнце, полоска в комнате, образец в комнате. Без чёрного и проб. */
const printed = SIX_SYMBOLS.flatMap((symbol, i) => (i > 0 && !TRIED.includes(symbol) ? [i] : []));
const printPairs = {
  strips: printed.map((i): [Lab, Lab] => [sixStrip[i].lab, sixFinished[i]]),
  reference: printed.map((i): [Lab, Lab] => [sixStrip[i].lab, six[i].lab]),
};
const gaps = (pairs: [Lab, Lab][]): number[] => pairs.map(([a, b]) => deltaE2000(a, b));
const paintsOnPage = PAGE_PAINTS.map(({ number, lab }) => deltaE2000(lab, markerOf(number).lab));
const noise = [...paintPairs.filter((_, i) => i % 5 === 0), ...printPairs.strips, ...printPairs.reference].map(([a, b]): Lab => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]);

/**
 * Насколько цвет страницы может быть светлее измеренного. Снимки на солнце сходятся с карточками.
 * Страница 5 снята вместе с самым первым снимком карточки 1, он темнее нынешних: отставание берётся по нему.
 * На образцах 13, 15 и 35 чёрный номер страницы темнее, чем на образце 6 (L около 15 против 22).
 */
const { curve } = firstShots(room[0]);
function possibleLift({ page, lab: [l] }: Pick<Use, 'page' | 'lab'>): number {
  if (page === 5) return Math.max(0, curve(Math.min(l, 90))) * Math.min(1, (100 - l) / 10);
  return page === 13 || page === 15 || page === 35 ? 7 * Math.min(1, (100 - l) / 85) : 0;
}
const LIFTS = [0, 0.5, 1];
const lifted = (use: Pick<Use, 'page' | 'lab'>, part: number): Lab => [use.lab[0] + part * possibleLift(use), use.lab[1], use.lab[2]];

for (const use of all) {
  if (use.nearest.deltaE <= FAR) continue;
  const tries = LIFTS.flatMap((part) => noise.map(([l, a, b]): Lab => {
    const lab = lifted(use, part);
    return [lab[0] + l, lab[1] + a, lab[2] + b];
  }));
  use.sure = tries.filter((lab) => nearestIn(lab, markerLabs) > FAR).length / tries.length;
}
/**
 * Недостающие цвета. Значок страницы 6 измерен дважды, но считается один раз: цвет берётся с образца,
 * а с полоски — только если по образцу маркер нашёлся. Уверенность — средняя по двум измерениям.
 */
const wanted = all.filter((use) => {
  const twin = use.page === 6 ? all.find((other) => other !== use && other.page === 6 && other.symbol === use.symbol) : undefined;
  if (twin && !use.repeat) use.sure = twin.sure = (use.sure + twin.sure) / 2;
  return use.nearest.deltaE > FAR && use.sure >= LIKELY_NOISE && !(use.repeat && twin && twin.nearest.deltaE > FAR);
});

/* ---------- Что значит 90 % ---------- */

const GRADES: { title: string; from: number }[] = [
  { title: 'лучше 94 %', from: 94 },
  { title: '88–94 %', from: 88 },
  { title: '80–88 %', from: 80 },
  { title: 'хуже 80 %', from: -1 },
];
const gradeOf = (deltaE: number): number => GRADES.findIndex(({ from }) => matchPercent(deltaE) >= from);
const spreadOf = (values: number[]): number[] => GRADES.map((_, k) => values.filter((value) => gradeOf(value) === k).length / values.length);
const goodShare = (values: number[]): number => values.filter((value) => matchPercent(value) >= 88).length / values.length;

const chosen = (mode: MatchMode, extra: readonly Lab[] = [], from = pages): number[] => {
  const markers = [...set.markers, ...extra.map((lab, i) => ({ number: 1000 + i, lab, enabled: true }))];
  return from.flatMap((page) => matchLegend(page.map(({ symbol, lab }) => ({ symbol, lab })), markers, { mode }).map(({ deltaE }) => deltaE ?? NaN));
};
const nearestAll = main.map(({ nearest }) => nearest.deltaE);
const harmonyAll = chosen('harmony');
const noisyAll = main.flatMap(({ lab }) => noise.map(([l, a, b]) => nearestIn([lab[0] + l, lab[1] + a, lab[2] + b], markerLabs)));
const liftedAll = main.map((use) => nearestIn(lifted(use, 1), markerLabs));

/** Медиана у набора поменьше: случайные части нынешнего. Последовательность случайных чисел всегда одна. */
let seed = 7;
const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
function smallerSet(size: number): number {
  const runs = Array.from({ length: 15 }, () => {
    const part = markerLabs.map((lab) => ({ lab, key: random() })).sort((a, b) => a.key - b.key).slice(0, size).map(({ lab }) => lab);
    return median(main.map(({ lab }) => nearestIn(lab, part)));
  });
  return median(runs);
}
const half = smallerSet(143);
const quarter = smallerSet(72);
/** Вдвое больше маркеров — расстояние меньше в столько раз (в среднем по двум удвоениям). */
const perDoubling = Math.sqrt(median(nearestAll) / quarter);
const doubled = median(nearestAll) * perDoubling;
/** Сколько нужно маркеров, чтобы половина цветов совпадала на 94 % и лучше. */
const forExcellent = set.markers.length * 2 ** (Math.log(3 / median(nearestAll)) / Math.log(perDoubling));

/* ---------- Недостающие оттенки ---------- */

interface Gap {
  lab: Lab;
  uses: Use[];
  pageNumbers: number[];
  area: number;
  /** На скольких страницах цвета и правда нет, в среднем с учётом сомнений. */
  expected: number;
}

const meanLab = (labs: readonly Lab[]): Lab => [0, 1, 2].map((c) => labs.reduce((sum, lab) => sum + lab[c], 0) / labs.length) as Lab;
const pagesOf = (uses: readonly Use[]): number[] => [...new Set(uses.map(({ page }) => page))].sort((a, b) => a - b);
const areaOf = (uses: readonly Use[]): number => uses.reduce((sum, { share }) => sum + (share ?? 0), 0);
const expectedOf = (uses: readonly Use[]): number =>
  pagesOf(uses).reduce((sum, page) => sum + Math.max(...uses.filter((use) => use.page === page).map(({ sure }) => sure)), 0);
/** Середина группы может оказаться рядом с маркером, который ни одному её цвету не подошёл: советовать такой оттенок незачем. */
const isNew = (lab: Lab): boolean => nearestIn(lab, markerLabs) > FAR;
const around = (center: Lab, uses: readonly Use[]): Use[] => uses.filter(({ lab }) => Math.abs(lab[0] - center[0]) <= 1.75 * COVER && deltaE2000(lab, center) <= COVER);

/** Группы: каждый раз берётся маркер, который закрыл бы больше всего страниц, потом больше площади. */
function findGaps(uses: readonly Use[]): Gap[] {
  const found: Gap[] = [];
  let left = uses.filter(({ nearest }) => nearest.deltaE > FAR);
  while (left.length) {
    // Общая середина двух цветов может подойти обоим, даже если друг до друга им далеко.
    const seeds = left.flatMap(({ lab }, i) => [
      lab,
      ...left.slice(i + 1).flatMap((other) => (Math.abs(lab[0] - other.lab[0]) < 3.5 * COVER && deltaE2000(lab, other.lab) <= 2 * COVER ? [meanLab([lab, other.lab])] : [])).filter(isNew),
    ]);
    const options = seeds.flatMap((seedLab): Gap[] => {
      let [center, members] = [seedLab, around(seedLab, left)];
      if (!members.length) return [];
      // Центр сдвигается к середине группы, пока она от этого не теряет цвета.
      for (let round = 0; round < 5; round++) {
        const next = meanLab(members.map((use) => use.lab));
        const kept = around(next, left);
        if (kept.length < members.length || !isNew(next)) break;
        [center, members] = [next, kept];
      }
      return [{ lab: center, uses: members, pageNumbers: pagesOf(members), area: areaOf(members), expected: expectedOf(members) }];
    });
    const best = options.reduce((a, b) => (compareGaps(a, b) <= 0 ? a : b));
    found.push(best);
    left = left.filter((use) => !best.uses.includes(use));
  }
  return found.sort(compareGaps);
}
const compareGaps = (a: Gap, b: Gap): number => b.pageNumbers.length - a.pageNumbers.length || b.area - a.area || b.expected - a.expected;

/* ---------- Что докупить ---------- */

/** Сумма отличий на странице, когда у каждого значка свой маркер: то, что минимизирует само приложение. */
function pageCost(rows: readonly number[][]): number {
  const columns = assignRows(rows);
  return rows.reduce((sum, row, i) => sum + row[columns[i]], 0);
}
const cost = (a: Lab, b: Lab): number => Math.max(NOISE_FLOOR, deltaE2000(a, b));

/**
 * По одному добавляется оттенок, от которого страницы в сумме становятся ближе к книге. Каждая страница
 * считается при трёх поправках светлоты: оттенок, нужный только из-за тёмного снимка, выигрывает мало.
 */
function shopping(from: readonly Use[][], gapsFound: readonly Gap[], count: number): { gap: Gap; gain: number }[] {
  const sheets = from.flatMap((page) => LIFTS.map((part) => page.map((use) => lifted(use, part))));
  const tables = sheets.map((sheet) => sheet.map((lab) => markerLabs.map((other) => cost(lab, other))));
  const bought: { gap: Gap; gain: number }[] = [];
  while (bought.length < count) {
    const now = tables.map(pageCost);
    let best: { gap: Gap; gain: number } | null = null;
    for (const gap of gapsFound) {
      if (bought.some((item) => item.gap === gap)) continue;
      const gain = tables.reduce((sum, table, i) => sum + now[i] - pageCost(table.map((row, k) => [...row, cost(sheets[i][k], gap.lab)])), 0) / LIFTS.length;
      if (!best || gain > best.gain) best = { gap, gain };
    }
    if (!best) break;
    bought.push(best);
    const { lab } = best.gap;
    tables.forEach((table, i) => table.forEach((row, k) => row.push(cost(sheets[i][k], lab))));
  }
  return bought;
}

const gapList = findGaps(wanted);
const toBuy = shopping(pages, gapList, TO_BUY);
const boughtLabs = toBuy.map(({ gap }) => gap.lab);
/** Честная проверка: оттенки выбраны без одной страницы и проверены на ней. */
const unseen = pages.map((page) => {
  const rest = pages.filter((other) => other !== page);
  const labs = shopping(rest, findGaps(rest.flat()), TO_BUY).map(({ gap }) => gap.lab);
  return { before: chosen('harmony', [], [page]), after: chosen('harmony', labs, [page]) };
});
const unseenBefore = goodShare(unseen.flatMap(({ before }) => before));
const unseenAfter = goodShare(unseen.flatMap(({ after }) => after));

/* ---------- Дыры и двойники самого набора ---------- */

const hueOf = ([, a, b]: Lab): number => ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
const chromaOf = ([, a, b]: Lab): number => Math.hypot(a, b);

/** Направления, равномерно по сфере: точка внутри облака маркеров, если ни в одном направлении не выходит за крайний маркер. */
const directions = Array.from({ length: 900 }, (_, i): Lab => {
  const z = 1 - (2 * i + 1) / 900;
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  const r = Math.sqrt(1 - z * z);
  return [z, r * Math.cos(turn), r * Math.sin(turn)];
});
const dot = (a: Lab, b: Lab): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const reach = directions.map((direction) => Math.max(...markerLabs.map((lab) => dot(direction, lab))));
const STEP = 4;
const inside: { lab: Lab; deltaE: number }[] = [];
for (let l = 8; l <= 96; l += STEP) {
  for (let a = -52; a <= 76; a += STEP) {
    for (let b = -56; b <= 88; b += STEP) {
      const lab: Lab = [l, a, b];
      if (directions.every((direction, i) => dot(direction, lab) <= reach[i])) inside.push({ lab, deltaE: nearestIn(lab, markerLabs) });
    }
  }
}
/** Середины самых больших пустот: дальше всего от любого маркера, друг от друга не ближе 14. */
const holes: { lab: Lab; deltaE: number; book: number }[] = [];
for (const { lab, deltaE } of [...inside].sort((x, y) => y.deltaE - x.deltaE)) {
  if (holes.length === 12) break;
  if (holes.every((hole) => deltaE2000(hole.lab, lab) > 14)) holes.push({ lab, deltaE, book: nearestIn(lab, all.map((use) => use.lab)) });
}

const twins = set.markers.map((marker) => set.markers.filter((other) => other !== marker && deltaE2000(marker.lab, other.lab) < TWINS));
/** Кучки почти одинаковых: сначала маркер, у которого больше всего близких соседей. */
const heaps: Marker[][] = [];
{
  const free = new Set(set.markers);
  const near = new Map(set.markers.map((marker, i) => [marker, twins[i]]));
  for (;;) {
    let best: Marker[] = [];
    for (const marker of free) {
      const heap = [marker, ...(near.get(marker) ?? []).filter((other) => free.has(other))];
      if (heap.length > best.length) best = heap;
    }
    if (best.length < 2) break;
    heaps.push(best);
    for (const marker of best) free.delete(marker);
  }
}

/** Области цвета для карты. Угол оттенка: 0 — розовый, 90 — жёлтый, 180 — зелёный, 270 — синий. */
const FAMILIES: { title: string; has: (lab: Lab) => boolean }[] = [
  { title: 'Розовые и красные', has: (lab) => hueOf(lab) >= 335 || hueOf(lab) < 38 },
  { title: 'Коричневые, оранжевые, жёлтые', has: (lab) => hueOf(lab) >= 38 && hueOf(lab) < 104 },
  { title: 'Зелёные и бирюзовые', has: (lab) => hueOf(lab) >= 104 && hueOf(lab) < 215 },
  { title: 'Синие и фиолетовые', has: (lab) => hueOf(lab) >= 215 && hueOf(lab) < 335 },
];

/* ---------- Слова ---------- */

/** Чем маркер отличается от нужного цвета, по убыванию заметности. */
function difference(marker: Lab, need: Lab): string {
  const [light, chroma] = [marker[0] - need[0], chromaOf(marker) - chromaOf(need)];
  const turn = ((hueOf(marker) - hueOf(need) + 540) % 360) - 180;
  // Сдвиг оттенка в тех же единицах, что светлота и насыщенность.
  const shift = 2 * Math.sqrt(chromaOf(marker) * chromaOf(need)) * Math.sin((turn * Math.PI) / 360);
  const h = hueOf(need);
  const [more, less] = h < 90 ? ['желтее', h < 30 ? 'розовее' : 'краснее'] : h < 180 ? ['зеленее', 'желтее'] : h < 270 ? ['синее', 'зеленее'] : ['краснее', 'синее'];
  const scale = 1 + 0.045 * chromaOf(need);
  // У почти серого угол оттенка ничего не значит: важно, в какую сторону его тянет подмес.
  const [da, db] = [marker[1] - need[1], marker[2] - need[2]];
  if (Math.min(chromaOf(marker), chromaOf(need)) < 8) {
    const tint = Math.abs(da) > Math.abs(db) ? (da > 0 ? 'розовее' : 'зеленее') : db > 0 ? 'желтее' : 'синее';
    return worded([
      { size: Math.abs(light), word: light > 0 ? 'светлее' : 'темнее' },
      { size: Math.hypot(da, db), word: tint },
    ]);
  }
  return worded([
    { size: Math.abs(light), word: light > 0 ? 'светлее' : 'темнее' },
    { size: Math.abs(chroma) / scale, word: chroma > 0 ? 'ярче' : 'тусклее' },
    { size: Math.abs(shift) / (1 + 0.015 * chromaOf(need)), word: shift > 0 ? more : less },
  ]);
}
const worded = (parts: { size: number; word: string }[]): string =>
  parts
    .filter(({ size }) => size > 2.5)
    .sort((a, b) => b.size - a.size)
    .map(({ size, word }) => (size > 7 ? `заметно ${word}` : word))
    .join(', ');
/** Много слабых доводов не заменяют одного ясного: для «уверенно» нужен и он. */
const sureness = ({ expected, uses }: Gap): 'уверенно' | 'скорее всего' | 'под вопросом' =>
  expected >= 1.2 && uses.some(({ sure }) => sure >= 0.6) ? 'уверенно' : expected >= 0.6 ? 'скорее всего' : 'под вопросом';

/* ---------- Проверка догадок ---------- */

/** Значки кожи. На образцах видно по картинке, на страницах 1 и 68 прочитано на лице; на странице 5 значки лица не читаются. */
const SKIN: { page: number; who: string; tones: [symbol: string, what: string][] }[] = [
  { page: 1, who: 'Девушка на странице 1', tones: [['7', 'лицо'], ['8', 'светлые места']] },
  { page: 6, who: 'Жасмин', tones: [['c', 'лицо и руки'], ['b', 'тени']] },
  { page: 13, who: 'Ариэль', tones: [['e', 'лицо и рука'], ['d', 'тени']] },
  { page: 15, who: 'Рапунцель', tones: [['f', 'лицо'], ['h', 'тени и рука']] },
  { page: 68, who: 'Герой страницы 68', tones: [['f', 'лицо'], ['e', 'тени']] },
];
const skin = SKIN.flatMap(({ page, who, tones }) =>
  tones.map(([symbol, what]) => {
    const use = main.find((item) => item.page === page && item.symbol === symbol);
    if (!use) throw new Error(`Нет значка ${symbol} на странице ${page}`);
    return { who, what, use };
  }),
);
const forSkin = ({ uses }: Gap): boolean => uses.some((use) => skin.some((item) => item.use === use));
/** Тёмно-красные: тёмные и средне-тёмные, оттенок от малинового до кирпичного, не коричневые. */
const isDarkRed = (lab: Lab): boolean => lab[0] < 46 && chromaOf(lab) >= 25 && (hueOf(lab) >= 350 || hueOf(lab) < 42);
const redMarkers = set.markers.filter(({ lab }) => isDarkRed(lab)).sort((a, b) => a.lab[0] - b.lab[0]);
const redUses = main.filter(({ lab }) => isDarkRed(lab)).sort((a, b) => a.lab[0] - b.lab[0]);

/* ---------- С каких страниц начать ---------- */

/** Маркер на каждый значок. extra — ещё не купленные оттенки. */
const usualCode = (page: readonly Use[], extra: readonly Lab[] = []): Lab[] => {
  const markers = [...set.markers, ...extra.map((lab, i) => ({ number: 1000 + i, lab, enabled: true }))];
  const picks = matchLegend(page.map(({ symbol, lab }) => ({ symbol, lab })), markers, { mode: 'harmony' });
  return picks.map(({ markerNumber }) => markers.find(({ number }) => number === markerNumber)?.lab ?? [0, 0, 0]);
};
/** Умный подбор страниц 13, 15 и 35 уже оплачен и лежит в кэше: его же код стоит в отчёте pages-13-15-35-report. */
const smartCode = (page: readonly Use[]): Lab[] => {
  const { picks } = JSON.parse(readFileSync(path(`out/real-cache/reference-0${page[0].page}.smart-room-1.json`), 'utf8')) as SavedSmart;
  return page.map(({ symbol }) => markerOf(picks.find((pick) => pick.symbol === symbol)?.markerNumber ?? 0).lab);
};
const numberOf = (lab: Lab): Marker => {
  const marker = set.markers.find((item) => item.lab === lab);
  if (!marker) throw new Error('Цвет не из набора');
  return marker;
};
/** Какая часть страницы закрыта хорошо: по площади, если есть образец, иначе по числу цветов. */
const coverage = (page: readonly Use[], code: readonly Lab[], from = 88): number => {
  const weight = ({ share }: Use): number => share ?? 1;
  const good = page.filter(({ lab }, i) => matchPercent(deltaE2000(lab, code[i])) >= from);
  return good.reduce((sum, use) => sum + weight(use), 0) / page.reduce((sum, use) => sum + weight(use), 0);
};

interface Advice {
  page: number;
  title: string;
  /** Каким кодом красить: им же посчитаны плашки. */
  code: 'usual' | 'smart';
  verdict: 'начать' | 'частично' | 'отложить' | 'готова';
  advice: string;
  good: string;
  off: string;
  /** Значки, о которых сказано в off. */
  show: string;
  trust: string;
}
/**
 * Порядок и слова — по расчёту и по картинкам: число не знает, что пятно на лице заметнее пятна на стене.
 * Где лежит цвет, видно на образцах 6, 13, 15 и 35, а на страницах 1, 68 и 89 прочитано по значкам на рисунке.
 */
const ADVICE: Advice[] = [
  {
    page: 89, title: 'Замок в синих тонах', code: 'usual', verdict: 'начать', advice: 'Начать с неё. Покупки ждать не нужно.',
    good: 'Сам замок: синие, голубые и сиреневые части почти как в книге. Лиц на странице нет.',
    off: 'Небо «6» выйдет серее. Розовые ворота «0» и фиолетовые кусты «8» будут ярче. Оранжевый «a» нужен только на маленькие окна.',
    show: '608a', trust: 'Средне. Полоска снята один раз, на солнце, но свет на ней ровный. Площади не известны.',
  },
  {
    page: 13, title: 'Ариэль и Себастьян', code: 'smart', verdict: 'начать', advice: 'Начать с неё или сразу после 89-й.',
    good: 'Зелёный фон, красные волосы, подушки и тени на пижаме.',
    off: 'Светлая часть пижамы «6» выйдет ярче и розовее, в книге она пыльно-лиловая. Лицо «e» чуть светлее и ярче.',
    show: '6e', trust: 'Хорошо: есть образец, площади известны. Самые тёмные цвета в книге могут быть светлее.',
  },
  {
    page: 15, title: 'Рапунцель', code: 'usual', verdict: 'частично', advice: 'Третья. Сейчас можно красить всё, кроме «e» и «c»: их лучше оставить до покупки № 1 и № 6.',
    good: 'Лицо, золотые волосы, оранжевая стена, сковорода, бирюзовая дверь.',
    off: 'Балки «e» уйдут в розовато-коричневый, узоры на стене и тень в чёлке «c» выйдут ярче. Платье «r» станет чуть синее.',
    show: 'ecr', trust: 'Хорошо: есть образец, площади известны.',
  },
  {
    page: 68, title: 'Портрет с драконом на груди', code: 'usual', verdict: 'отложить', advice: 'Подождать № 4 и № 6. Одежду и фон можно начать раньше.',
    good: 'Фон, зелёная и синяя одежда, красный пояс.',
    off: 'Лицо и шея: основной тон «f» будет желтее и тусклее, тени «e» слишком жёлтые. Дракон «m» ярче и желтее.',
    show: 'fem', trust: 'Средне. Снята на солнце, левый край полоски в тени. Площади не известны.',
  },
  {
    page: 5, title: 'Страница с принцессой', code: 'usual', verdict: 'отложить', advice: 'Сначала переснять полоску: по такому снимку код может оказаться неверным.',
    good: 'Розовые, бежевые и светло-коричневые.',
    off: 'Тёмные коричневые «h» и «d», серо-голубые «3» и «4», фиолетовый «7». Где они на рисунке, по снимку не прочитать.',
    show: 'hd47', trust: 'Плохо: старый сжатый снимок, заметно темнее остальных.',
  },
  {
    page: 35, title: 'Замок у моря', code: 'usual', verdict: 'отложить', advice: 'Отложить. Нужен приглушённый голубой для неба, № 1 и № 5 для опор моста.',
    good: 'Стены замка, бирюзовое облако, зелень.',
    off: 'Небо «j», четверть картинки: приложение предлагает серый, а ближайший голубой 368 намного ярче и лиловее. Крыши «0» светлее и коричневее, опоры моста «5» и «6» другого оттенка.',
    show: 'j056', trust: 'Хорошо: есть образец, площади известны. Крыши и опоры в книге могут быть светлее, чем на снимке.',
  },
  {
    page: 1, title: 'Девушка у моря', code: 'usual', verdict: 'отложить', advice: 'Последняя. Ей покупка поможет сильнее всех.',
    good: 'Основной тон кожи, море и небо, жёлтые полосы.',
    off: 'Юбка «9», «0», «a»: точных оранжевых и персиковых нет. Красные пояс и топ «n», светлые места на коже «8», листья «d».',
    show: '90n8', trust: 'Средне. Снята один раз, на солнце. Площади не известны.',
  },
  {
    page: 6, title: 'Жасмин и Джинн', code: 'usual', verdict: 'готова', advice: 'Уже раскрашена. По ней видно, как такие проценты выглядят на бумаге.',
    good: 'Джинн, волосы, зелёная одежда.',
    off: 'Светлый фон «7» и кожа «c» отличаются от книги сильнее всего.',
    show: '7c', trust: 'Хорошо: снята три раза. Оценка по образцу, а не по полоске на солнце.',
  },
];
const advised = ADVICE.map((item) => {
  const page = pages.find(([use]) => use.page === item.page);
  if (!page) throw new Error(`Нет страницы ${item.page}`);
  const usual = usualCode(page);
  const smart = [13, 15, 35].includes(item.page) ? smartCode(page) : null;
  return { ...item, uses: page, usual, smart, ready: item.code === 'smart' && smart ? smart : usual, later: coverage(page, usualCode(page, boughtLabs)) };
});

/* ---------- Отчёт ---------- */

const hex = (lab: Lab): string => `#${labToSrgb(lab).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const labText = (lab: Lab): string => lab.map((v) => num(v, 0)).join(' / ');
const percent = (part: number): string => `${num(100 * part, 0)} %`;
const areaText = (part: number): string => `${num(100 * part, part < 0.095 ? 1 : 0)} %`;
const block = (lab: Lab, text: string, kind = ''): string => `<span class="block ${kind}" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${text}</span>`;
const markerBlock = ({ number, lab }: Marker): string => block(lab, `<b>${number}</b>`);
const pair = (need: Lab, marker: Marker): string => `<span class="pair">${block(need, 'нужен')}${markerBlock(marker)}</span>`;
const where = (uses: readonly Use[]): string =>
  pagesOf(uses)
    .map((page) => {
      const own = uses.filter((use) => use.page === page);
      const symbols = [...new Set(own.map(({ symbol }) => symbol))].map((symbol) => `«${escape(symbol)}»`).join(', ');
      const area = areaOf(own);
      return `стр. ${page} ${symbols}${area >= 0.005 ? ` (${areaText(area)} картинки)` : ''}`;
    })
    .join('; ');
const row = (cells: string[], tag = 'td'): string => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const table = (head: string[], rows: string[][]): string => `<div class="scroll"><table>${row(head, 'th')}${rows.map((cells) => row(cells)).join('')}</table></div>`;

const BAND_COLORS = ['#0e3d7e', '#2370cd', '#519ced', '#84b9f3'];
function bars(rows: [title: string, values: number[]][]): string {
  const bar = ([title, values]: [string, number[]]): string => {
    const parts = spreadOf(values).map((part, k) =>
      part < 0.005 ? '' : `<span title="${GRADES[k].title}: ${percent(part)}" style="flex:${part};background:${BAND_COLORS[k]};color:${k < 2 ? '#fff' : '#111'}">${part >= 0.05 ? num(100 * part, 0) : ''}</span>`,
    );
    return `<div class="bar-title">${title}</div><div class="bar">${parts.join('')}</div>`;
  };
  const legend = GRADES.map(({ title }, k) => `<span><i style="background:${BAND_COLORS[k]}"></i>${title}</span>`).join('');
  return `<div class="legend">${legend}</div><div class="bars">${rows.map(bar).join('')}</div><p class="small">Числа на полосках — сколько цветов из ста.</p>`;
}

/** Карта области: вправо ярче, вверх светлее. Кружки — маркеры, квадраты — нужные цвета без близкого маркера. */
function map({ title, has }: (typeof FAMILIES)[number]): string {
  const [width, height, left, bottom] = [560, 400, 34, 34];
  const x = (lab: Lab): number => left + (Math.min(100, chromaOf(lab)) / 100) * (width - left - 12);
  const y = (lab: Lab): number => 10 + (1 - lab[0] / 100) * (height - bottom - 10);
  const grid = [0, 20, 40, 60, 80, 100]
    .map((level) => `<line x1="${left}" x2="${width - 12}" y1="${y([level, 0, 0])}" y2="${y([level, 0, 0])}"/><text x="${left - 6}" y="${y([level, 0, 0]) + 4}" text-anchor="end">${level}</text>`)
    .join('');
  const markers = set.markers
    .filter(({ lab }) => has(lab))
    .map(({ number, name, lab }) => `<circle cx="${x(lab).toFixed(1)}" cy="${y(lab).toFixed(1)}" r="6" fill="${css(labToSrgb(lab))}"><title>${number} ${escape(name ?? '')}</title></circle>`)
    .join('');
  const needs = wanted
    .filter(({ lab }) => has(lab))
    .map(({ lab, page, symbol, nearest }) => `<rect x="${(x(lab) - 7).toFixed(1)}" y="${(y(lab) - 7).toFixed(1)}" width="14" height="14" rx="2" fill="${css(labToSrgb(lab))}"><title>Нужен: стр. ${page}, «${escape(symbol)}», ${describeColor(lab)}. Ближайший ${nearest.marker.number}, ${matchPercent(nearest.deltaE)} %</title></rect>`)
    .join('');
  return `<figure><figcaption>${title}</figcaption><svg class="map" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}: маркеры и недостающие цвета по яркости и светлоте"><g class="axis">${grid}<text x="${left}" y="${height - 8}">тусклые</text><text x="${width - 12}" y="${height - 8}" text-anchor="end">яркие</text></g>${markers}${needs}</svg></figure>`;
}

const buyCard = ({ gap }: (typeof toBuy)[number], i: number): string => {
  const { lab, uses } = gap;
  const [first, second] = byDistance(lab);
  const lift = uses.reduce((sum, use) => sum + possibleLift(use), 0) / uses.length;
  const lighter: Lab = [lab[0] + lift, lab[1], lab[2]];
  return `<article class="buy"><div class="sides">${block(lab, `<b>${hex(lab)}</b>нужен`, 'big')}${block(first.marker.lab, `<b>${first.marker.number}</b>есть`, 'big')}</div>
<h3>${i + 1}. ${capital(describeColor(lab))}${isDarkRed(lab) && lab[0] > 26 ? ' (тот самый тёмно-красный)' : forSkin(gap) ? ' (нужен для кожи)' : ''}</h3>
<p>Ближайший ${first.marker.number} ${escape(first.marker.name ?? '')} — ${matchPercent(first.deltaE)} %: ${difference(first.marker.lab, lab)}. Следующий ${second.marker.number} — ${matchPercent(second.deltaE)} %.</p>
<p>Нужен: ${where(uses)}.</p>
<p class="small">Нехватка: ${sureness(gap)}. Lab ${labText(lab)}.${lift >= 3 ? ` Снимок мог выйти темнее книги, тогда нужный цвет ближе к ${block(lighter, hex(lighter), 'inline')}: из двух похожих берите тот, что светлее.` : ''}</p></article>`;
};
const capital = (text: string): string => text[0].toUpperCase() + text.slice(1);

const gapRow = (gap: Gap, i: number): string[] => {
  const { marker, deltaE } = byDistance(gap.lab)[0];
  return [
    String(i + 1),
    pair(gap.lab, marker),
    `${describeColor(gap.lab)}<br><span class="small">${hex(gap.lab)}<br>Lab ${labText(gap.lab)}</span>`,
    `${gap.pageNumbers.length}`,
    gap.area >= 0.0005 ? areaText(gap.area) : gap.uses.some(({ share }) => share !== null) ? 'меньше 0,1 %' : 'не известна',
    where(gap.uses),
    `${marker.number} ${escape(marker.name ?? '')}: ${difference(marker.lab, gap.lab)}`,
    `${matchPercent(deltaE)} %`,
    `${sureness(gap)}${toBuy.some((item) => item.gap === gap) ? '<br><b>купить</b>' : ''}`,
  ];
};
const useRow = ({ page, symbol, lab, nearest: { marker, deltaE } }: Use, first: string): string[] => [
  first,
  `стр. ${page} «${escape(symbol)}»`,
  pair(lab, marker),
  describeColor(lab),
  `${marker.number} ${escape(marker.name ?? '')}`,
  `${matchPercent(deltaE)} %`,
  deltaE <= NOISE_FLOOR ? 'почти одинаковы' : difference(marker.lab, lab) || 'близок',
];

const coverText = ({ uses, usual, smart, ready, later }: (typeof advised)[number]): string => {
  const byArea = uses[0].share !== null;
  const show = (part: number): string => (byArea ? percent(part) : String(Math.round(part * uses.length)));
  const other = smart && (ready === smart ? `обычный подбор: ${show(coverage(uses, usual))}` : `умный подбор: ${show(coverage(uses, smart))}`);
  return `<b>${show(coverage(uses, ready))}</b> ${byArea ? 'площади' : `цветов из ${uses.length}`}<br><span class="small">${other ? `${other}<br>` : ''}с покупкой: ${show(later)}</span>`;
};
const adviceRow = (item: (typeof advised)[number], i: number): string[] => {
  const shown = [...item.show].map((symbol) => item.uses.findIndex((use) => use.symbol === symbol));
  const chips = shown.map((k) => `<span class="off"><b>${escape(item.uses[k].symbol)}</b>${pair(item.uses[k].lab, numberOf(item.ready[k]))}</span>`).join(' ');
  return [
    item.verdict === 'готова' ? '' : String(i + 1),
    `<b>${item.page}</b><br>${item.title}`,
    `<span class="verdict ${{ начать: 'ok', частично: 'warn', отложить: 'no', готова: '' }[item.verdict]}">${item.verdict}</span><br>${item.advice}`,
    coverText(item),
    `<b>Хорошо:</b> ${item.good}<br><b>Разойдётся:</b> ${item.off}<div>${chips}</div>`,
    item.trust,
  ];
};
const codeLine = ({ page, title, uses, ready }: (typeof advised)[number]): string =>
  `<h3>Страница ${page}. ${title}</h3><p class="code">${uses.map(({ symbol }, i) => `<span class="off"><b>${escape(symbol)}</b>${markerBlock(numberOf(ready[i]))}</span>`).join(' ')}</p>`;
const picturesOf = ({ page, ready }: (typeof advised)[number]): string => {
  const analysis = analyses.get(page);
  return analysis ? `<div class="two"><div>${figure(analysis.picture, '')}<p class="small">В книге</p></div><div>${figure(renderPreview(analysis, ready.map((lab) => labToSrgb(lab))), '')}<p class="small">Нынешними маркерами</p></div></div>` : '';
};
const startNow = advised.filter(({ verdict }) => verdict === 'начать' || verdict === 'частично');
const sky = thirtyFive.find(({ symbol }) => symbol === 'j');
if (!sky) throw new Error('Нет неба страницы 35');

const darkRedGap = gapList.filter(({ lab }) => isDarkRed(lab));
const closeRed = redUses.filter(({ nearest }) => nearest.marker.number === 142);
const skinFar = skin.filter(({ use }) => use.nearest.deltaE > FAR);
const otherFar = main.filter((use) => !skin.some((item) => item.use === use));
const paleSkin = set.markers.filter(({ lab }) => lab[0] >= 86 && hueOf(lab) >= 30 && hueOf(lab) < 85 && chromaOf(lab) >= 7 && chromaOf(lab) <= 42);
const twinCount = twins.filter((list) => list.length).length;
const boughtChips = toBuy.map(({ gap }, i) => block(gap.lab, `<b>${hex(gap.lab)}</b>${i + 1}. ${describeColor(gap.lab)}`, 'chip-buy')).join('');

writeReport(
  'gaps-report',
  'Каких оттенков не хватает и с каких страниц начать',
  `<style>
.off{display:inline-flex;align-items:center;gap:5px;margin:6px 10px 0 0}.code .off{margin:0 10px 10px 0}.off>b{min-width:12px;text-align:right}
.verdict{display:inline-block;padding:2px 8px;border-radius:5px;font-weight:600;border:1px solid rgba(0,0,0,.12)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px;max-width:760px}.two .photo{margin:0;max-height:60vh}.pages td:nth-child(4){min-width:120px}.pages td:nth-child(5){min-width:330px}
.block{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;min-width:58px;min-height:40px;padding:4px 6px;border-radius:6px;font-size:13px;line-height:1.25;text-align:center;box-sizing:border-box}
.block b{font-size:15px}.pair{display:inline-flex}.pair .block:first-child{border-radius:6px 0 0 6px}.pair .block:last-child{border-radius:0 6px 6px 0}
.block.inline{display:inline-block;min-height:0;min-width:0;padding:0 6px}
.chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:14px 0}.chip-buy{min-height:62px}
.buys{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:26px 22px}.buy h3{margin:10px 0 4px}.buy p{margin:5px 0}
.sides{display:flex}.sides .big{flex:1;min-height:92px;border-radius:8px 0 0 8px}.sides .big:last-child{border-radius:0 8px 8px 0}
.bars{display:grid;grid-template-columns:minmax(150px,300px) 1fr;gap:8px 14px;align-items:center;margin:12px 0}.bar{display:flex;gap:2px;height:30px}
.bar span{display:flex;align-items:center;justify-content:center;font-weight:600;font-size:13px;border-radius:3px;min-width:3px}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px}.legend i{display:inline-block;width:13px;height:13px;border-radius:3px;margin-right:6px;vertical-align:-2px}
.maps{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:18px 22px}.maps figure{margin:0}.maps figcaption{font-weight:600}
.map{width:100%;display:block}.map circle{stroke:rgba(0,0,0,.28);stroke-width:1}.map rect{stroke:#111;stroke-width:2.5}.map .axis line{stroke:#e6e6e6}.map .axis text{font-size:12px;fill:#666}
.heap{display:inline-flex;gap:2px;margin:0 14px 10px 0}p,li{max-width:80ch}td .pair{white-space:nowrap}
@media(max-width:700px){.pages tr:first-child,.pages td:first-child{display:none}.pages table,.pages tbody,.pages tr,.pages td{display:block;border:0;min-width:0!important;padding:3px 0}.pages tr{border-top:1px solid #ddd;padding:12px 0}.pages td:nth-child(4)::before{content:'Закрыто хорошо: '}.pages td:nth-child(6)::before{content:'Можно ли верить: ';font-weight:600}.bars{grid-template-columns:1fr}.maps{grid-template-columns:1fr}}</style>
<h2>Коротко</h2>
<ul>
<li><b>90 % — это нормально.</b> Для набора из ${set.markers.length} маркеров это почти предел. Даже та же самая краска, снятая один раз на странице, а другой раз на карточке, совпадает сама с собой обычно на ${matchPercent(median(paintsOnPage))} %.</li>
<li><b>Начать можно сегодня: страницы 89 и 13, потом 15.</b> Страницы 68, 35 и 1 лучше отложить до покупки, а полоску страницы 5 — переснять.</li>
<li><b>Нынешнего набора хватает.</b> На цветных образцах ${percent(areaOf(main.filter(({ nearest }) => nearest.deltaE <= 10)) / areaOf(main))} закрашенного места имеет маркер с совпадением 80 % и выше.</li>
<li><b>Дыры в наборе есть.</b> У ${main.filter(({ nearest }) => nearest.deltaE > FAR).length} цветов из ${main.length} нет близкого маркера. Больше всего не хватает средних тонов: терракоты, загара, персикового, тёмно-красного, пыльно-розового и фиолетового.</li>
<li><b>Поштучно выгоднее, чем большой набор.</b> Ещё ${set.markers.length} случайных маркеров подняли бы обычное совпадение только до ${matchPercent(doubled)} %. А ${TO_BUY} нужных оттенков поднимают долю хороших совпадений на этих восьми страницах с ${percent(goodShare(harmonyAll))} до ${percent(goodShare(chosen('harmony', boughtLabs)))}. На страницах, которых мы не видели, прибавка будет меньше: примерно с ${percent(unseenBefore)} до ${percent(unseenAfter)}.</li>
</ul>
<div class="chips">${boughtChips}</div>
<p class="small">Экран показывает цвет не так, как бумага. По плашке и коду # ищите похожий маркер, а перед покупкой нескольких штук сделайте мазок и сравните его с квадратом в книге.</p>

<h2>С каких страниц начать</h2>
<p>Только те восемь страниц, что сняты: про остальные мы ничего не знаем. «Закрыто хорошо» — маркер совпадает на 88 % и лучше. Там, где есть цветной образец, считается площадь картинки. Где снята только полоска, площадь не известна, поэтому считаются цвета, а не место: такие страницы сравнивать с остальными можно лишь примерно. Порядок учитывает и то, куда попал неточный цвет: на лице он заметнее, чем на стене.</p>
<div class="pages">${table(['', 'Страница', 'Совет', 'Закрыто хорошо', 'Что выйдет', 'Можно ли верить'], advised.map(adviceRow))}</div>
<p class="small">На плашках слева цвет книги, справа маркер. Номера покупок — из раздела «Что докупить».</p>
${startNow.map((item) => codeLine(item) + picturesOf(item)).join('')}
<p class="small">Слева значок, на плашке номер маркера. Перед большими участками сделайте пробу на квадратике полоски.</p>

<h2>Что значит 90 %</h2>
<p>Посчитаны все ${main.length} цвета восьми страниц. «Самый близкий маркер» — лучшее, что есть в наборе. «Как в приложении» — после того как каждому значку достался свой маркер и соседние оттенки подобраны вместе, поэтому проценты чуть ниже. Умный подбор иногда нарочно берёт цвет подальше, чтобы картинка сочеталась, тогда процент ещё ниже, и это не ошибка.</p>
${bars([
    [`Самый близкий маркер, обычно ${matchPercent(median(nearestAll))} %`, nearestAll],
    [`Как в приложении, обычно ${matchPercent(median(harmonyAll))} %`, harmonyAll],
    [`Как в приложении, если докупить ${TO_BUY}`, chosen('harmony', boughtLabs)],
  ])}
<p><b>Почему не 100 %.</b> Книга напечатана любыми оттенками, а маркеров ${set.markers.length}. Нужный цвет почти всегда попадает между двумя маркерами. Если оставить случайную половину набора, среднее совпадение падает до ${matchPercent(half)} %. Если набор удвоить, оно вырастет только до ${matchPercent(doubled)} %. Чтобы половина цветов совпадала на 94 % и лучше, понадобилось бы примерно ${num(Math.round(forExcellent / 100) * 100, 0)} маркеров.</p>
<p><b>Сколько здесь ошибки съёмки.</b> На средний процент она почти не влияет: если добавить её к каждому цвету ещё раз, в среднем остаётся ${matchPercent(median(noisyAll))} %. Но отдельное число гуляет. Поэтому 88 % и 92 % у одного значка — это одно и то же.</p>
${table(
    ['Одно и то же, снятое дважды', 'Сколько пар', 'Обычно совпадает на', 'У девяти из десяти не хуже', 'Хуже 88 %'],
    (
      [
        ['Маркер на карточке: на солнце и в комнате', gaps(paintPairs)],
        ['Полоска страницы 6: на солнце и в комнате', gaps(printPairs.strips)],
        ['Страница 6: полоска и цветной образец', gaps(printPairs.reference)],
        ['Краска на странице и тот же маркер на карточке', paintsOnPage],
      ] as [string, number[]][]
    ).map(([title, values]) => [title, String(values.length), `${matchPercent(median(values))} %`, `${matchPercent(quantile(values, 0.9))} %`, `${values.filter((value) => value > FAR).length} из ${values.length}`]),
  )}
<p><b>Откуда порог.</b> Недостающим считается цвет, до которого от ближайшего маркера больше 6 единиц отличия, то есть совпадение хуже 88 %. По таблице выше видно, что ошибка съёмки даёт такое отличие редко; чаще всего — между полоской и цветным образцом. Поэтому каждый недостающий цвет проверен ещё и с учётом этой ошибки: итог стоит в столбце «Нехватка». На том же месте в приложении кончается оценка «хорошо».</p>
<p>По площади картинок дела лучше, чем по числу цветов: на образцах ${percent(areaOf(main.filter(({ nearest }) => nearest.deltaE <= FAR)) / areaOf(main))} закрашенного места имеет маркер лучше 88 %, и только у ${percent(areaOf(main.filter(({ nearest }) => nearest.deltaE > 10)) / areaOf(main))} близкого нет совсем.</p>

<h2>Что докупить</h2>
<p>Порядок — по пользе: первый оттенок улучшает страницы сильнее всего, каждый следующий добавляет к уже выбранным. Слева нужный цвет, справа лучший из имеющихся.</p>
<div class="buys">${toBuy.map(buyCard).join('')}</div>
<p><b>И ещё один, вне очереди:</b> ${block(sky.lab, hex(sky.lab), 'inline')} приглушённый голубой для неба страницы 35. По числам ему подходит ${sky.nearest.marker.number} (${matchPercent(sky.nearest.deltaE)} %), поэтому в список он не попал. Но на глаз ${markerBlock(sky.nearest.marker)} намного ярче и лиловее, а небо занимает ${percent(areaOf([sky]) / areaOf(thirtyFive))} закрашенного места.</p>

<h2>Все недостающие оттенки</h2>
<p>Похожие цвета объединены: один маркер такого цвета закрыл бы всю группу на «хорошо». Сначала те, что нужны на большем числе страниц, потом те, что занимают больше места. Площадь — сумма по цветным образцам страниц 6, 13, 15 и 35, на остальных она не известна.</p>
${table(['', 'Нужен и есть', 'Какой цвет', 'Страниц', 'Площадь', 'Где', 'Ближайший маркер', 'Совпадение', 'Нехватка'], gapList.map(gapRow))}
<p class="small">«Уверенно» — не хватает на нескольких страницах, даже если учесть ошибки съёмки. «Скорее всего» — ошибкой съёмки не объяснить, но цвет встретился на одной странице или сомнения ещё есть. «Под вопросом» — при другом снимке маркер мог бы подойти. Не вошли цвета, которые перешли порог чуть-чуть и, скорее всего, из-за съёмки: ${main.filter((use) => use.nearest.deltaE > FAR && !wanted.includes(use)).map(({ page, symbol }) => `стр. ${page} «${escape(symbol)}»`).join(', ')}.</p>

<h2>Проверка догадок</h2>
<h3>Тёмно-красный: да, не хватает</h3>
<p>Настоящих тёмно-красных в наборе почти нет: есть 142 Barn Red, а следующий чистый красный, 322 Old Red, уже заметно светлее. Остальные рядом уходят в сливовый (145, 380) или в коричневый (156, 366). На восьми страницах тёмно-красных цветов ${redUses.length}, и для ${closeRed.length} из них ближайший — один и тот же 142. Достаться он может только одному значку на странице, остальным приходится брать что-то дальше.</p>
<p>${redMarkers.map((marker) => markerBlock(marker)).join(' ')}</p>
<p class="small">Все тёмно-красные и бордовые маркеры набора, от тёмных к светлым.</p>
<details><summary>Все тёмно-красные цвета страниц, ${redUses.length}</summary>${table(['', 'Где', 'Нужен и есть', 'Какой цвет', 'Ближайший', 'Совпадение', 'Чем отличается маркер'], redUses.map((use, i) => useRow(use, String(i + 1))))}</details>
<h3>Белый: по цвету не проверить</h3>
<p>По цвету с белым всё хорошо: 320 White на карточке неотличим от бумаги. Если им недовольны, дело скорее в укрывистости: белая краска тонкая, и цвет под ней просвечивает. Измерить это мы не можем, потому что на карточке белый лежит на белом. Проверить просто: проведите белым по высохшему тёмному мазку, дайте высохнуть и пройдите второй раз. Если всё равно просвечивает, нужен другой белый маркер, с пометкой про плотное покрытие, а не другой оттенок. Белые места в книге можно и не красить: бумага уже белая.</p>
<h3>Телесные: да, это слабое место, но не светлые</h3>
<p>На пяти страницах с людьми нашлось ${skin.length} тонов кожи. Близкого маркера нет для ${skinFar.length} из них. Среди остальных цветов такое бывает в ${percent(otherFar.filter(({ nearest }) => nearest.deltaE > FAR).length / otherFar.length)} случаев.</p>
${table(['Кто', 'Где', 'Нужен и есть', 'Какой цвет', 'Ближайший', 'Совпадение', 'Чем отличается маркер'], skin.map(({ who, what, use }) => useRow(use, `${who}, ${what}`)))}
<p>Не хватает средних тонов: персикового потемнее и загара. Бледных телесных и бежевых в наборе уже ${paleSkin.length}, больше их не нужно:</p>
<p>${[...paleSkin].sort((a, b) => b.lab[0] - a.lab[0]).map(markerBlock).join(' ')}</p>
<p><b>Стоит ли брать набор телесных.</b> Только если на фото набора видны средние и тёмные тона, похожие на оттенки ${toBuy.flatMap(({ gap }, i) => (forSkin(gap) ? [`№ ${i + 1}`] : [])).join(', ')} из списка выше. Если в нём в основном бледно-розовые и кремовые, он повторит то, что есть.</p>
<p class="small">На странице 5 тоже есть лицо, но значки на нём с этого снимка не читаются.</p>

<h2>Карта набора</h2>
<p>Кружки — ваши маркеры, квадраты с чёрной рамкой — цвета страниц, для которых близкого маркера нет. Чем выше, тем светлее, чем правее, тем ярче. У красных и коричневых видно, что маркеры собрались по краям: либо яркие, либо почти серые, а в середине их мало. Квадраты попадают как раз туда. У зелёных и синих маркеры лежат ровнее.</p>
<div class="maps">${FAMILIES.map(map).join('')}</div>
<h3>Самые большие пустоты, даже если книга о них ещё не спросила</h3>
${table(
    ['Середина пустоты', 'Какой цвет', 'Ближайший маркер', 'Совпадение', 'Нужен ли в книге'],
    holes.map(({ lab, deltaE, book }) => {
      const { marker } = byDistance(lab)[0];
      return [`<span class="pair">${block(lab, 'пусто')}${markerBlock(marker)}</span>`, `${describeColor(lab)}<br><span class="small">${hex(lab)}</span>`, `${marker.number} ${escape(marker.name ?? '')}: ${difference(marker.lab, lab)}`, `${matchPercent(deltaE)} %`, book <= COVER ? 'да, похожий встречался' : book <= 10 ? 'встречался отдалённо похожий' : 'пока не встречался'];
    }),
  )}
<h3>Чего уже много</h3>
<p>У ${twinCount} маркеров из ${set.markers.length} есть почти точный двойник. Кучки по три и больше:</p>
<p>${heaps.filter((heap) => heap.length > 2).map((heap) => `<span class="heap">${heap.map(markerBlock).join('')}</span>`).join('')}</p>
<p>Пары:</p>
<p>${heaps.filter((heap) => heap.length === 2).map((heap) => `<span class="heap">${heap.map(markerBlock).join('')}</span>`).join('')}</p>
<p class="small">На карточке эти маркеры почти неотличимы. На бумаге разница может быть чуть заметнее. Если один из них высох, берите соседа, новый не нужен.</p>

<h2>Чему здесь можно верить</h2>
<ul>
<li><b>Уже сейчас:</b> 90 % — предел набора такого размера. Не хватает терракотовых и средних телесных тонов, а тёмно-красный почти один. Это видно на нескольких страницах, в том числе на снятых на солнце, где цвета сходятся с карточками.</li>
<li><b>Может измениться:</b> точный оттенок каждой покупки и весь хвост списка. Страниц снято восемь примерно из ста. Когда список составлен по семи страницам и проверен на восьмой, доля хороших совпадений растёт с ${percent(unseenBefore)} до ${percent(unseenAfter)}, а не до ${percent(goodShare(chosen('harmony', boughtLabs)))}. Поэтому сначала купите первые шесть (среди них тёмно-красный и оба телесных), а остальное решайте, когда снимете ещё страниц десять.</li>
<li><b>Осторожно с самыми тёмными цветами.</b> Образцы 13, 15 и 35 и страница 5 сняты контрастно и могли выйти темнее книги. Из-за этого часть тёмных бордовых и коричневых кажется недостающей. Такие случаи помечены «под вопросом», а у покупок рядом указан оттенок посветлее.</li>
<li><b>Цвет чужих маркеров по коду # не гарантирован.</b> Производители рисуют плашки на глаз, поэтому пробный мазок надёжнее картинки в магазине.</li>
</ul>`,
);

/* ---------- Сводка ---------- */

const line = (values: number[]): string => `медиана ${num(median(values))} (${matchPercent(median(values))} %), ${spreadOf(values).map((part, k) => `${GRADES[k].title}: ${percent(part)}`).join(', ')}`;
console.log(`Цветов ${main.length}. Ближайший: ${line(nearestAll)}\nСочетаемость: ${line(harmonyAll)}\nС покупкой ${TO_BUY}: ${line(chosen('harmony', boughtLabs))}`);
for (const count of [3, 5, 6, 8, TO_BUY]) console.log(`  докупить ${count}: хороших ${percent(goodShare(chosen('harmony', boughtLabs.slice(0, count))))} (ближайший ${percent(goodShare(main.map(({ lab }) => nearestIn(lab, [...markerLabs, ...boughtLabs.slice(0, count)]))))})`);
console.log(`Незнакомая страница: хороших ${percent(unseenBefore)} → ${percent(unseenAfter)}`);
console.log(`Шум: карточка ${line(gaps(paintPairs))}\n  полоски ${line(gaps(printPairs.strips))}\n  полоска и образец ${line(gaps(printPairs.reference))}\n  краска на странице ${paintsOnPage.map((v) => num(v)).join(' ')}`);
console.log(`Ближайший с добавленным шумом: ${line(noisyAll)}\nЕсли снимки темнее книги: ${line(liftedAll)}`);
console.log(`Набор: четверть ${num(quarter)}, половина ${num(half)}, весь ${num(median(nearestAll))}, удвоение ×${num(perDoubling, 2)} → ${num(doubled)}; для 94 % нужно ${num(forExcellent, 0)}`);
console.log(`\nНедостающие группы: ${gapList.length}`);
gapList.forEach((gap, i) => {
  const { marker, deltaE } = byDistance(gap.lab)[0];
  console.log(`${i + 1}. ${describeColor(gap.lab)} ${hex(gap.lab)} ${labText(gap.lab)}; страниц ${gap.pageNumbers.length}, ${areaText(gap.area)}, ожидаемо ${num(gap.expected, 2)} ${sureness(gap)}; ${marker.number} (${num(deltaE)}: ${difference(marker.lab, gap.lab)}); ${gap.uses.map(({ page, symbol, nearest, sure, repeat }) => `${page}${repeat ? 'п' : ''}${symbol} ${num(nearest.deltaE)}/${num(sure, 2)}`).join(' ')}`);
});
console.log('\nКупить:');
toBuy.forEach(({ gap, gain }, i) => console.log(`${i + 1}. ${hex(gap.lab)} ${describeColor(gap.lab)} ${labText(gap.lab)}, выигрыш ${num(gain)}, ${sureness(gap)}, стр. ${gap.pageNumbers.join(', ')}`));
console.log(`\nТёмно-красных маркеров ${redMarkers.length}: ${redMarkers.map(({ number }) => number).join(' ')}; цветов ${redUses.length}, к 142 тянутся ${closeRed.length}; группы: ${darkRedGap.map(({ lab }) => hex(lab)).join(' ')}`);
console.log(`Кожа: ${skin.map(({ use }) => `${use.page}${use.symbol} ${use.nearest.marker.number} ${num(use.nearest.deltaE)}`).join(', ')}`);
console.log(`\nСтраницы: ${advised.map(({ page, uses, usual, smart, later, verdict }) => `${page} ${verdict}: обычный ${percent(coverage(uses, usual))}${smart ? `, умный ${percent(coverage(uses, smart))}` : ''}, хуже 84 % ${percent(1 - coverage(uses, usual, 84))}, с покупкой ${percent(later)}`).join('; ')}\nНебо 35: ${hex(sky.lab)} ${sky.nearest.marker.number}`);
console.log(`Пустоты: ${holes.map(({ lab, deltaE, book }) => `${describeColor(lab)} ${labText(lab)} ${num(deltaE)}/${num(book)}`).join('; ')}`);
console.log(`Двойники: ${twinCount}, кучки ${heaps.filter((heap) => heap.length > 2).map((heap) => heap.map(({ number }) => number).join('-')).join(', ')}; пар ${heaps.filter((heap) => heap.length === 2).length}`);
FAMILIES.forEach(({ title, has }) => {
  const [own, need] = [set.markers.filter(({ lab }) => has(lab)), main.filter(({ lab }) => has(lab))];
  console.log(`${title}: маркеров ${own.length}, цветов ${need.length}, без близкого ${need.filter(({ nearest }) => nearest.deltaE > FAR).length}`);
});
