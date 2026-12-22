/** Подбор маркеров под цвета легенды (ТЗ 5.3). */
import { deltaE2000 } from './color.ts';
import { HARMONY_WEIGHT, disagreement, familyLinks, harmonize, harmonyScores } from './harmony.ts';
import type { HarmonyTask } from './harmony.ts';
import type { LegendColor, MarkerColor, MarkerPick, MatchMode, MatchOptions, PickWarning } from './types.ts';

/** ΔE выбранного маркера больше этого — близкого маркера нет. */
export const NO_CLOSE_MATCH = 10;
/** ΔE между маркерами разных значков меньше этого — на странице их не различить. */
export const SIMILAR_MARKERS = 3;
/**
 * Маркер сочетается с родственными хуже лучшего возможного больше чем на столько — предупреждение.
 * На образцах автоматический подбор отстаёт не больше чем на 3,6, явно чужой оттенок — на 5 и больше.
 */
export const BREAKS_HARMONY = 4;
const DEFAULT_TOP_K = 5;

/** Процент совпадения для экрана: 100 − 2·ΔE, не меньше 0, целое. */
export function matchPercent(deltaE: number): number {
  return Math.max(0, Math.round(100 - 2 * deltaE));
}

const DIGITS = '1234567890';
const LETTERS = 'abcdefghjkmnpqrstuvwxyz';

/**
 * Значки по умолчанию: 1..9, 0, затем a..z без i, l, o — всего 33.
 * Дальше контракт не определён: идут заглавные A..Z без I, L, O, а после них порядковые номера.
 */
export function defaultSymbols(count: number): string[] {
  const known = [...DIGITS, ...LETTERS, ...LETTERS.toUpperCase()];
  return Array.from({ length: Math.max(0, Math.floor(count)) }, (_, i) => known[i] ?? String(i + 1));
}

/**
 * Задача о назначениях для прямоугольной матрицы, строк не больше, чем столбцов.
 * Венгерский алгоритм кратчайшими дополняющими путями, O(строки² · столбцы).
 * Возвращает номер столбца для каждой строки.
 */
export function assignRows(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0].length;
  if (n > m) throw new Error('assignRows: строк больше, чем столбцов');
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const rowOf = new Int32Array(m + 1);
  const way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    rowOf[0] = i;
    let column = 0;
    const slack = new Float64Array(m + 1).fill(Infinity);
    const used = new Uint8Array(m + 1);
    do {
      used[column] = 1;
      const row = rowOf[column];
      let delta = Infinity;
      let next = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const reduced = cost[row - 1][j - 1] - u[row] - v[j];
        if (reduced < slack[j]) {
          slack[j] = reduced;
          way[j] = column;
        }
        if (slack[j] < delta) {
          delta = slack[j];
          next = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[rowOf[j]] += delta;
          v[j] -= delta;
        } else {
          slack[j] -= delta;
        }
      }
      column = next;
    } while (rowOf[column] !== 0);
    while (column !== 0) {
      const previous = way[column];
      rowOf[column] = rowOf[previous];
      column = previous;
    }
  }
  const result = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (rowOf[j] > 0) result[rowOf[j] - 1] = j - 1;
  return result;
}

/**
 * Подбор. Отключённые маркеры не участвуют, поэтому и закрепление на отключённом или
 * отсутствующем маркере не действует: значок подбирается заново, locked в ответе — false.
 * Закреплённый маркер в режимах harmony и unique занят; в режиме nearest повторы допустимы.
 * Порядок маркеров во входном массиве на результат не влияет.
 */
export function matchLegend(legend: LegendColor[], markers: MarkerColor[], options: MatchOptions): MarkerPick[] {
  const available = uniqueByNumber(markers.filter((m) => m.enabled)).sort((a, b) => a.number - b.number);
  const topK = Math.max(1, Math.floor(options.topK ?? DEFAULT_TOP_K));
  const links = familyLinks(legend.map((item) => item.lab));
  const related = links.map((list) => list.map((link) => legend[link.to].symbol));
  if (!available.length) {
    return legend.map(({ symbol }, i) => ({
      symbol,
      markerNumber: null,
      deltaE: null,
      candidates: [],
      locked: false,
      related: related[i],
      warnings: [],
    }));
  }

  const labs = available.map((marker) => marker.lab);
  const cost = legend.map((item) => labs.map((lab) => deltaE2000(item.lab, lab)));
  const indexOf = new Map(available.map((marker, i) => [marker.number, i]));
  const pinned = legend.map(({ symbol }) => {
    const locks = options.locked;
    const number = locks && Object.hasOwn(locks, symbol) ? locks[symbol] : undefined;
    return number === undefined ? undefined : indexOf.get(number);
  });

  const task: HarmonyTask = { cost, markers: labs, links, weight: Math.max(0, options.harmonyWeight ?? HARMONY_WEIGHT) };
  const chosen = choose(task, pinned, options.mode);
  const markerOf = (symbol: number) => labs[chosen[symbol]];

  /** Есть маркер, который сочетается с родственными заметно лучше и при этом не слишком далёк от цвета. */
  const breaksHarmony = (i: number): boolean => {
    const own = disagreement(links[i], labs[chosen[i]], markerOf);
    if (own <= BREAKS_HARMONY) return false;
    const limit = Math.max(NO_CLOSE_MATCH, cost[i][chosen[i]]);
    return labs.some(
      (lab, x) =>
        cost[i][x] <= limit &&
        (options.mode === 'nearest' || !chosen.includes(x)) &&
        own - disagreement(links[i], lab, markerOf) > BREAKS_HARMONY,
    );
  };

  return legend.map(({ symbol }, i) => {
    const pick = chosen[i];
    const deltaE = cost[i][pick];
    const scores = options.mode === 'harmony' ? harmonyScores(task, chosen, i) : cost[i];
    const warnings: PickWarning[] = [];
    if (deltaE > NO_CLOSE_MATCH) warnings.push('no-close-match');
    const twin = chosen.some(
      (other, k) => k !== i && (other === pick || deltaE2000(labs[other], labs[pick]) < SIMILAR_MARKERS),
    );
    if (twin) warnings.push('similar-to-other');
    if (breaksHarmony(i)) warnings.push('breaks-harmony');
    return {
      symbol,
      markerNumber: available[pick].number,
      deltaE,
      candidates: topCandidates(scores, pick, topK).map((x) => ({
        markerNumber: available[x].number,
        deltaE: cost[i][x],
        score: scores[x],
      })),
      locked: pinned[i] !== undefined,
      related: related[i],
      warnings,
    };
  });
}

/** Номер маркера для каждого значка. */
function choose(task: HarmonyTask, pinned: (number | undefined)[], mode: MatchMode): number[] {
  if (mode === 'nearest') return task.cost.map((row, i) => pinned[i] ?? nearestIndex(row));
  const unique = assignUnique(task.cost, pinned);
  return mode === 'unique' ? unique : harmonize(task, unique, pinned.map((p) => p !== undefined));
}

/**
 * Каждому значку свой маркер при наименьшей сумме ΔE. Если значков больше, чем свободных маркеров,
 * маркеры достаются тем, с кем сумма наименьшая, а остальные получают ближайший маркер с повтором:
 * его ΔE до маркера другого значка равно 0, поэтому предупреждение 'similar-to-other' ставится само.
 */
function assignUnique(cost: HarmonyTask['cost'], pinned: (number | undefined)[]): number[] {
  const taken = new Set(pinned.filter((p) => p !== undefined));
  const freeRows = cost.map((_, i) => i).filter((i) => pinned[i] === undefined);
  const freeColumns = (cost[0] ?? []).map((_, j) => j).filter((j) => !taken.has(j));
  const chosen = pinned.map((p, i) => p ?? nearestIndex(cost[i]));
  if (freeRows.length <= freeColumns.length) {
    const assigned = assignRows(freeRows.map((i) => freeColumns.map((j) => cost[i][j])));
    freeRows.forEach((row, i) => (chosen[row] = freeColumns[assigned[i]]));
  } else {
    const assigned = assignRows(freeColumns.map((j) => freeRows.map((i) => cost[i][j])));
    freeColumns.forEach((column, j) => (chosen[freeRows[assigned[j]]] = column));
  }
  return chosen;
}

function nearestIndex(row: readonly number[]): number {
  let best = 0;
  for (let j = 1; j < row.length; j++) if (row[j] < row[best]) best = j;
  return best;
}

/** Лучшие topK по оценке. Выбранный маркер всегда в списке: если он хуже, занимает последнее место. */
function topCandidates(scores: readonly number[], chosen: number, topK: number): number[] {
  const top = scores
    .map((_, x) => x)
    .sort((a, b) => scores[a] - scores[b] || a - b)
    .slice(0, topK);
  if (!top.includes(chosen)) top[top.length - 1] = chosen;
  return top;
}

function uniqueByNumber(markers: MarkerColor[]): MarkerColor[] {
  const seen = new Set<number>();
  return markers.filter((m) => !seen.has(m.number) && seen.add(m.number));
}
