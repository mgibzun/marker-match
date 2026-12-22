/**
 * Сочетаемость оттенков (ТЗ FR-31, FR-32): какие цвета легенды родственны и как подобрать им
 * маркеры, которые различаются между собой так же, как различаются сами цвета легенды.
 *
 * Для пары родственных значков i и j маркер значка j подсказывает, каким должен быть маркер значка i:
 * цвет маркера j плюс разность цветов легенды i − j. Расхождение — расстояние от маркера i до этого
 * цвета. Если оба маркера ошибаются одинаково (оба чуть светлее), расхождение равно нулю и пара
 * смотрится правильно; если один светлее, а другой темнее, расхождение складывается.
 *
 * Целевая функция: сумма по значкам (ΔE до своего маркера + вес × среднее расхождение с родственными)
 * плюс вес × штраф за каждую пару с перевёрнутым порядком «светлее — темнее».
 * Среднее, а не сумма: иначе в семействе из десяти коричневых связи весят в десять раз больше
 * собственного цвета, а единственная связь светлого тона кожи с тёмным теряется на их фоне.
 */
import type { Lab } from './types.ts';

/*
 * Семейство: разности светлоты, оттенка и насыщенности, делённые на эти допуски, вместе меньше 1.
 * Подобраны по странице-образцу: её легенда напечатана семействами (телесные 0-a, бордовые b-c-d,
 * охры k-m-n), и все соседи внутри них связаны, а розовые 8-9 не связаны с бордовыми.
 */
export const FAMILY_LIGHTNESS = 40;
/** Угол оттенка, градусы. */
export const FAMILY_HUE = 25;
export const FAMILY_CHROMA = 30;
/**
 * Наименьший допуск по оттенку в единицах Lab. У серых угол оттенка — почти шум измерения,
 * поэтому при малой насыщенности сравнивается само расстояние, и серые связаны между собой.
 */
export const FAMILY_NEUTRAL = 12;

/**
 * Сколько единиц ΔE своего цвета стоит единица среднего расхождения с родственными.
 * Подобран глазами на странице-образце: при 0,5 перевёрнутых пар не остаётся, а отдельный цвет теряет
 * не больше 3–4 ΔE; при 1 светлая телесная уходит в коралловую (ΔE 10 → 19).
 */
export const HARMONY_WEIGHT = 0.5;
/** При разнице светлоты в легенде от этой величины порядок «светлее — темнее» обязателен. */
export const ORDER_STEP = 5;
/** Штраф за перевёрнутый порядок, единицы ΔE. */
export const ORDER_PENALTY = 5;

/** Связь значка с родственным значком to. Хранится в обе стороны. */
export interface Link {
  to: number;
  /** Цвет легенды этого значка минус цвет легенды значка to. */
  delta: Lab;
  /** Направление насыщенности семейства на плоскости ab, единичный вектор. */
  axis: [number, number];
  /** Во сколько раз глаз терпимее к разнице насыщенности и оттенка, чем светлоты (как в CIEDE2000). */
  chromaScale: number;
  hueScale: number;
  /** 1 — этот значок светлее, −1 — темнее, 0 — светлота почти одна. */
  order: number;
  /** Доля связи в средних обоих значков. */
  share: number;
}

const chroma = (lab: Lab): number => Math.hypot(lab[1], lab[2]);

/** Расстояние между цветами в долях допусков семейства: меньше 1 — родственные. */
export function familyDistance(p: Lab, q: Lab): number {
  const [cp, cq] = [chroma(p), chroma(q)];
  const hue = Math.sqrt(Math.max(0, (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 - (cp - cq) ** 2));
  const hueTolerance = Math.max(FAMILY_NEUTRAL, 2 * Math.sin((FAMILY_HUE * Math.PI) / 360) * Math.sqrt(cp * cq));
  return Math.hypot((p[0] - q[0]) / FAMILY_LIGHTNESS, hue / hueTolerance, (cp - cq) / FAMILY_CHROMA);
}

/** Связи каждого значка с родственными, в порядке легенды. */
export function familyLinks(legend: readonly Lab[]): Link[][] {
  const relatives = legend.map((p, i) => legend.map((_, j) => j).filter((j) => j !== i && familyDistance(p, legend[j]) < 1));
  return relatives.map((list, i) =>
    list.map((j) => {
      const [p, q] = [legend[i], legend[j]];
      const [a, b] = [p[1] + q[1], p[2] + q[2]];
      const length = Math.hypot(a, b);
      const mean = (chroma(p) + chroma(q)) / 2;
      const delta: Lab = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      return {
        to: j,
        delta,
        axis: length > 1e-6 ? [a / length, b / length] : [1, 0],
        chromaScale: 1 + 0.045 * mean,
        hueScale: 1 + 0.015 * mean,
        order: Math.abs(delta[0]) >= ORDER_STEP ? Math.sign(delta[0]) : 0,
        share: 1 / list.length + 1 / relatives[j].length,
      };
    }),
  );
}

/** Расхождение разности маркеров с разностью цветов легенды. */
export function mismatch(link: Link, own: Lab, other: Lab): number {
  const l = own[0] - other[0] - link.delta[0];
  const a = own[1] - other[1] - link.delta[1];
  const b = own[2] - other[2] - link.delta[2];
  const x = link.axis[0];
  const y = link.axis[1];
  const along = (a * x + b * y) / link.chromaScale;
  const across = (b * x - a * y) / link.hueScale;
  return Math.sqrt(l * l + along * along + across * across);
}

/** Порядок «светлее — темнее» у маркеров обратный порядку в легенде. */
export function isFlipped(link: Link, own: Lab, other: Lab): boolean {
  return (own[0] - other[0]) * link.order < 0;
}

/** Вклад связи в целевую функцию без общего веса. */
function linkCost(link: Link, own: Lab, other: Lab): number {
  return link.share * mismatch(link, own, other) + orderPenalty(link, own, other);
}

function orderPenalty(link: Link, own: Lab, other: Lab): number {
  return isFlipped(link, own, other) ? ORDER_PENALTY : 0;
}

/**
 * Насколько маркер own не сочетается с маркерами родственных значков, единицы ΔE: среднее расхождение
 * плюс штрафы за порядок. Для предупреждения; от веса и от точности своего цвета не зависит.
 */
export function disagreement(links: readonly Link[], own: Lab, markerOf: (symbol: number) => Lab): number {
  if (!links.length) return 0;
  const sum = links.reduce((acc, link) => {
    const other = markerOf(link.to);
    return acc + mismatch(link, own, other) + orderPenalty(link, own, other);
  }, 0);
  return sum / links.length;
}

export interface HarmonyTask {
  /** ΔE значок × маркер. */
  cost: readonly (readonly number[])[];
  markers: readonly Lab[];
  links: readonly (readonly Link[])[];
  weight: number;
}

/** Оценка каждого маркера для значка при текущем выборе остальных: ΔE плюс вес × вклад его связей. */
export function harmonyScores(task: HarmonyTask, chosen: readonly number[], symbol: number): number[] {
  const { cost, markers, links, weight } = task;
  return cost[symbol].map((deltaE, x) =>
    links[symbol].reduce((sum, link) => sum + weight * linkCost(link, markers[x], markers[chosen[link.to]]), deltaE),
  );
}

/** Значение целевой функции. */
export function harmonyTotal(task: HarmonyTask, chosen: readonly number[]): number {
  const { cost, markers, links, weight } = task;
  return chosen.reduce(
    (total, x, i) =>
      links[i].reduce(
        // Связь записана у обоих значков, поэтому берётся половина.
        (sum, link) => sum + (weight * linkCost(link, markers[x], markers[chosen[link.to]])) / 2,
        total + cost[i][x],
      ),
    0,
  );
}

/** Столько лучших кандидатов каждого значка проверяется пробной заменой. */
const TRIALS = 12;
/** Меньшее улучшение — погрешность вычислений. */
const EPSILON = 1e-9;

/**
 * Согласованный подбор: локальный поиск от готового решения start.
 *
 * Спуск: пока целевая функция уменьшается, значок получает лучший свободный маркер или два значка
 * обмениваются маркерами. Спуск застревает там, где семейство надо сдвинуть целиком, поэтому затем
 * идут пробы: значку принудительно ставится один из его лучших кандидатов, родственные подстраиваются
 * под него, и если в итоге стало лучше, изменение остаётся. На образце и семи синтетических наборах
 * результат совпал с лучшим из сотен случайных стартов.
 *
 * Значки с fixed не меняются. Случайности нет: одинаковый вход даёт одинаковый ответ.
 */
export function harmonize(task: HarmonyTask, start: readonly number[], fixed: readonly boolean[]): number[] {
  const { cost, markers, links, weight } = task;
  const count = markers.length;
  const symbols = cost.map((_, i) => i).filter((i) => !fixed[i]);
  const chosen = [...start];
  const owners = new Int32Array(count);
  for (const x of chosen) owners[x]++;

  // Вклад связи для каждого маркера значка при данном маркере родственного. Считается один раз.
  const cache = links.map((list) => list.map(() => new Map<number, Float64Array>()));
  const contribution = (symbol: number, k: number, other: number): Float64Array => {
    let values = cache[symbol][k].get(other);
    if (!values) {
      const link = links[symbol][k];
      const lab = markers[other];
      values = new Float64Array(count);
      for (let x = 0; x < count; x++) values[x] = weight * linkCost(link, markers[x], lab);
      cache[symbol][k].set(other, values);
    }
    return values;
  };
  // Номер связи значка с другим значком или −1.
  const linkTo = links.map((list) => cost.map((_, other) => list.findIndex((link) => link.to === other)));

  // Оценки всех маркеров для каждого значка при текущем выборе остальных, см. harmonyScores.
  const scores = cost.map((_, i) => Float64Array.from(harmonyScores(task, chosen, i)));
  const byDeltaE = cost.map((row) => row.map((_, x) => x).sort((p, q) => row[p] - row[q] || p - q));
  /** Насколько целевая функция изменилась с начала поиска. */
  let change = 0;

  const move = (symbol: number, marker: number): void => {
    const old = chosen[symbol];
    if (old === marker) return;
    change += scores[symbol][marker] - scores[symbol][old];
    links[symbol].forEach(({ to }) => {
      const before = contribution(to, linkTo[to][symbol], old);
      const after = contribution(to, linkTo[to][symbol], marker);
      const row = scores[to];
      for (let x = 0; x < count; x++) row[x] += after[x] - before[x];
    });
    owners[old]--;
    owners[marker]++;
    chosen[symbol] = marker;
  };

  /** Самая выгодная замена на свободный маркер. */
  const replace = (frozen: number): boolean => {
    let gain = EPSILON;
    let symbol = -1;
    let marker = -1;
    for (const i of symbols) {
      if (i === frozen) continue;
      const row = scores[i];
      const now = row[chosen[i]];
      for (const x of byDeltaE[i]) {
        // Оценка не меньше ΔE, поэтому дальше выгодных замен нет.
        if (now - cost[i][x] <= gain) break;
        if (now - row[x] > gain && !owners[x]) {
          gain = now - row[x];
          symbol = i;
          marker = x;
        }
      }
    }
    if (symbol >= 0) move(symbol, marker);
    return symbol >= 0;
  };

  /** Первый выгодный обмен маркерами между двумя значками. */
  const swap = (frozen: number): boolean => {
    for (const i of symbols) {
      for (const j of symbols) {
        if (j <= i || i === frozen || j === frozen) continue;
        const [a, b] = [chosen[i], chosen[j]];
        let delta = scores[i][b] - scores[i][a] + scores[j][a] - scores[j][b];
        const k = linkTo[i][j];
        if (k >= 0) {
          // Оценки взяты при старом маркере другого значка: общая связь пересчитывается отдельно.
          const [atA, atB] = [contribution(i, k, a), contribution(i, k, b)];
          delta += atB[a] - atB[b] + atA[b] - atA[a];
        }
        if (delta >= -EPSILON) continue;
        move(i, b);
        move(j, a);
        return true;
      }
    }
    return false;
  };

  const descend = (frozen = -1): void => {
    while (replace(frozen) || swap(frozen));
  };

  /** Пробная замена. Возвращает false и восстанавливает выбор, если лучше не стало. */
  const attempt = (symbol: number, marker: number): boolean => {
    const holder = symbols.find((i) => chosen[i] === marker);
    if (owners[marker] && holder === undefined) return false;
    const before = [...chosen];
    const level = change;
    move(symbol, marker);
    if (holder !== undefined) move(holder, before[symbol]);
    descend(symbol);
    descend();
    if (change < level - EPSILON) return true;
    before.forEach((x, i) => move(i, x));
    return false;
  };

  descend();
  for (let improved = true; improved; ) {
    improved = false;
    for (const i of symbols) {
      const row = scores[i];
      const best = cost[i].map((_, x) => x).sort((p, q) => row[p] - row[q] || p - q);
      for (const x of best.slice(0, TRIALS)) if (x !== chosen[i] && attempt(i, x)) improved = true;
    }
  }
  return chosen;
}
