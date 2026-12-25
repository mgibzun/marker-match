/** Недостающие оттенки: группы похожих цветов, список покупок и слова о разнице. Общее для scripts/real-gaps.ts. */
import { readFileSync } from 'node:fs';
import { deltaE2000, describeColor } from '../src/core/index.ts';
import type { Lab } from '../src/core/index.ts';
import { assignRows } from '../src/core/match.ts';
import type { Backup } from '../src/storage/backup.ts';
import { path } from './real-common.ts';

/** Дальше этого маркер считается неподходящим: до этого места процент совпадения ещё округляется до 88, до оценки «хорошо». */
export const FAR = 6.25;
/** Ближе этого разницу не отличить от шума измерения, поэтому выигрыш от покупки там не считается. */
export const NOISE_FLOOR = 3;

export const { set } = JSON.parse(readFileSync(path('public/data/marker-set.json'), 'utf8')) as Backup;
export type Marker = (typeof set.markers)[number];
export const markerLabs = set.markers.map(({ lab }) => lab);
export const markerOf = (number: number): Marker => {
  const marker = set.markers.find((item) => item.number === number);
  if (!marker) throw new Error(`Маркера ${number} нет в наборе`);
  return marker;
};

export const nearestIn = (lab: Lab, labs: readonly Lab[]): number => {
  let best = Infinity;
  for (const other of labs) {
    // Делитель светлоты в CIEDE2000 не больше 1,75: далёкие по светлоте можно не считать.
    if (Math.abs(other[0] - lab[0]) < 1.75 * best) best = Math.min(best, deltaE2000(lab, other));
  }
  return best;
};
export const byDistance = (lab: Lab): { marker: Marker; deltaE: number }[] =>
  set.markers.map((marker) => ({ marker, deltaE: deltaE2000(lab, marker.lab) })).sort((a, b) => a.deltaE - b.deltaE);

/* ---------- Группы ---------- */

export interface Need {
  page: number;
  symbol: string;
  lab: Lab;
}
export interface Gap<T extends Need> {
  lab: Lab;
  uses: T[];
  pages: number[];
}
export const pagesOf = (uses: readonly Need[]): number[] => [...new Set(uses.map(({ page }) => page))].sort((a, b) => a - b);
export const meanLab = (labs: readonly Lab[]): Lab => [0, 1, 2].map((c) => labs.reduce((sum, lab) => sum + lab[c], 0) / labs.length) as Lab;
export const covers = (center: Lab, lab: Lab, radius = FAR): boolean => Math.abs(lab[0] - center[0]) <= 1.75 * radius && deltaE2000(lab, center) <= radius;
/** Середина группы может оказаться рядом с маркером, который ни одному её цвету не подошёл: советовать такой оттенок незачем. */
const isNew = (lab: Lab): boolean => nearestIn(lab, markerLabs) > FAR;

/** Один маркер закрывает все цвета не дальше FAR. Каждый раз берётся тот, что закрыл бы больше всего страниц. */
export function findGaps<T extends Need>(needs: readonly T[]): Gap<T>[] {
  // Одна и та же краска повторяется на многих страницах: пробовать её один раз.
  const inks = [...new Map(needs.map(({ lab }) => [lab.join(), lab])).values()];
  // Общая середина двух цветов может подойти обоим, даже если друг до друга им далеко.
  const seeds = inks.flatMap((lab, i) => [lab, ...inks.slice(i + 1).flatMap((other) => (covers(lab, other, 2 * FAR) ? [meanLab([lab, other])] : [])).filter(isNew)]);
  const options = seeds.map((lab) => ({ lab, uses: needs.filter((need) => covers(lab, need.lab)) }));
  const found: Gap<T>[] = [];
  const left = new Set(needs);
  while (left.size) {
    let best: { lab: Lab; uses: T[] } | null = null;
    let most = 0;
    for (const { lab, uses } of options) {
      const own = uses.filter((need) => left.has(need));
      const value = pagesOf(own).length + own.length / 1000;
      if (value > most) [best, most] = [{ lab, uses: own }, value];
    }
    if (!best) break;
    let { lab, uses } = best;
    // Центр сдвигается к середине группы, пока она от этого не теряет цвета.
    for (let round = 0; round < 5; round++) {
      const next = meanLab(uses.map((use) => use.lab));
      const kept = [...left].filter((need) => covers(next, need.lab));
      if (kept.length < uses.length || !isNew(next)) break;
      [lab, uses] = [next, kept];
    }
    found.push({ lab, uses, pages: pagesOf(uses) });
    for (const use of uses) left.delete(use);
  }
  return found.sort((a, b) => b.pages.length - a.pages.length || b.uses.length - a.uses.length);
}

/* ---------- Покупки ---------- */

const cost = (a: Lab, b: Lab): number => Math.max(NOISE_FLOOR, deltaE2000(a, b));
/** Сумма отличий на странице, когда у каждого значка свой маркер: то, что минимизирует само приложение. */
function pageCost(rows: readonly number[][]): number {
  const columns = assignRows(rows);
  return rows.reduce((sum, row, i) => sum + row[columns[i]], 0);
}
/** Маркер дальше этого от всех цветов страницы ей ничего не даёт. */
const USELESS = 12;

/** По одному добавляется оттенок, от которого вся книга в сумме становится ближе к образцу. */
export function shopping(pages: readonly (readonly Lab[])[], options: readonly Lab[], count: number): { lab: Lab; gain: number }[] {
  const tables = pages.map((page) => page.map((lab) => markerLabs.map((other) => cost(lab, other))));
  const now = tables.map(pageCost);
  const gainOf = (lab: Lab): number =>
    pages.reduce((sum, page, i) => {
      const column = page.map((own) => cost(own, lab));
      return Math.min(...column) > USELESS ? sum : sum + now[i] - pageCost(tables[i].map((row, k) => [...row, column[k]]));
    }, 0);
  // Чем больше уже куплено, тем меньше пользы от следующего: прежняя оценка — предел сверху, и пересчитывать все не нужно.
  const queue = options.map((lab) => ({ lab, gain: gainOf(lab), fresh: 0 })).sort((a, b) => b.gain - a.gain);
  const bought: { lab: Lab; gain: number }[] = [];
  while (bought.length < count && queue.length) {
    const first = queue[0];
    if (first.fresh < bought.length) {
      first.gain = gainOf(first.lab);
      first.fresh = bought.length;
      queue.sort((a, b) => b.gain - a.gain);
      continue;
    }
    queue.shift();
    bought.push({ lab: first.lab, gain: first.gain });
    pages.forEach((page, i) => {
      tables[i].forEach((row, k) => row.push(cost(page[k], first.lab)));
      now[i] = pageCost(tables[i]);
    });
  }
  return bought;
}

/* ---------- Слова ---------- */

/** Угол оттенка: 0 — розовый, 90 — жёлтый, 180 — зелёный, 270 — синий. */
export const hueOf = ([, a, b]: Lab): number => ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
export const chromaOf = ([, a, b]: Lab): number => Math.hypot(a, b);
/** Тёмно-красные: тёмные и средне-тёмные, оттенок от малинового до кирпичного, не коричневые. */
export const isDarkRed = (lab: Lab): boolean => lab[0] < 46 && chromaOf(lab) >= 25 && (hueOf(lab) >= 350 || hueOf(lab) < 42);

/** Название оттенка. Насыщенный «персиковый» в магазине искали бы среди оранжевых. */
export const shadeName = (lab: Lab): string => (describeColor(lab) === 'персиковый' && chromaOf(lab) > 45 ? 'светлый оранжевый' : describeColor(lab));

/** Чем маркер отличается от нужного цвета, по убыванию заметности. */
export function difference(marker: Lab, need: Lab): string {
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
