/** Каких цветов не хватает в наборе (ТЗ FR-35). */
import { deltaE2000, labToSrgb } from './color.ts';
import { NO_CLOSE_MATCH } from './match.ts';
import { describeColor } from './names.ts';
import type { Candidate, Lab, MarkerColor, MissingColor, PageLegend } from './types.ts';

/**
 * Цвета не дальше этого от центра группы (ΔE2000) считаются одним.
 *
 * Одна и та же легенда, снятая с другим контрастом или под жёлтой лампой, уходит не больше чем на 4
 * в 99 % квадратов, поэтому один цвет с разных страниц не дробится. Разные квадраты одной страницы
 * ближе 5 друг к другу только в 10 % случаев (ближе 6 — уже в 17 %). И один маркер цвета группы
 * подошёл бы каждой её странице с оценкой «хорошо».
 */
export const SAME_COLOR = 5;
/** Делитель светлоты в CIEDE2000 не бывает больше: по одной разнице L далёкие пары видны без расчёта. */
const MAX_LIGHTNESS_SCALE = 1.75;

interface Use {
  lab: Lab;
  pageId: string;
  symbol: string;
  /** Место во входных данных: в ответе порядок страниц и значков прежний. */
  order: number;
}

export function missingColors(pages: PageLegend[], markers: MarkerColor[]): MissingColor[] {
  const available = markers.filter((marker) => marker.enabled);
  const uses = pages
    .flatMap(({ pageId, colors }) => colors.map(({ symbol, lab }) => ({ pageId, symbol, lab })))
    .map((use, order): Use => ({ ...use, order }))
    .filter(({ lab }) => isMissing(nearestMarker(lab, available)));
  return groupUses(uses)
    .map((group) => describeGroup(group, available))
    .sort(
      (a, b) =>
        b.pageIds.length - a.pageIds.length ||
        b.uses.length - a.uses.length ||
        (b.nearest?.deltaE ?? 0) - (a.nearest?.deltaE ?? 0) ||
        b.lab[0] - a.lab[0],
    );
}

const isMissing = (nearest: Candidate | null): boolean => !nearest || nearest.deltaE > NO_CLOSE_MATCH;

function nearestMarker(lab: Lab, available: readonly MarkerColor[]): Candidate | null {
  let best: Candidate | null = null;
  for (const marker of available) {
    const deltaE = deltaE2000(lab, marker.lab);
    if (!best || deltaE < best.deltaE || (deltaE === best.deltaE && marker.number < best.markerNumber)) {
      best = { markerNumber: marker.number, deltaE, score: deltaE };
    }
  }
  return best;
}

const isSame = (a: Lab, b: Lab): boolean =>
  Math.abs(a[0] - b[0]) <= MAX_LIGHTNESS_SCALE * SAME_COLOR && deltaE2000(a, b) <= SAME_COLOR;

/**
 * Группы похожих цветов. Каждый раз берётся цвет, рядом с которым больше всего страниц, его соседи
 * образуют группу, и она уточняется вокруг своего центра. Так частый цвет собирается целиком, а
 * порядок страниц на группы не влияет.
 */
function groupUses(uses: readonly Use[]): Use[][] {
  const items = [...uses].sort(
    (a, b) => a.lab[0] - b.lab[0] || a.lab[1] - b.lab[1] || a.lab[2] - b.lab[2] || (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0),
  );
  const near = items.map((): number[] => []);
  items.forEach((item, i) => {
    near[i].push(i);
    for (let k = i + 1; k < items.length && items[k].lab[0] - item.lab[0] <= MAX_LIGHTNESS_SCALE * SAME_COLOR; k++) {
      if (!isSame(item.lab, items[k].lab)) continue;
      near[i].push(k);
      near[k].push(i);
    }
  });
  const free = new Set(items.keys());
  const groups: Use[][] = [];
  while (free.size) {
    let seed = -1;
    let best = [0, 0];
    for (const i of free) {
      const around = near[i].filter((k) => free.has(k));
      const size = [new Set(around.map((k) => items[k].pageId)).size, around.length];
      if (size[0] > best[0] || (size[0] === best[0] && size[1] > best[1])) [seed, best] = [i, size];
    }
    const members = settle(seed, near[seed].filter((k) => free.has(k)), items, free);
    for (const k of members) free.delete(k);
    groups.push(members.map((k) => items[k]));
  }
  return groups;
}

/** Сдвигать группу к её центру, пока состав меняется. Если центр ушёл от всех, остаётся последний непустой состав. */
function settle(seed: number, start: number[], items: readonly Use[], free: ReadonlySet<number>): number[] {
  let members = start;
  for (let round = 0; round < 8; round++) {
    const center = meanLab(members.map((k) => items[k].lab));
    const next = [...free].filter((k) => isSame(items[k].lab, center));
    if (!next.length) return [seed];
    if (next.length === members.length && next.every((k) => members.includes(k))) break;
    members = next;
  }
  return members;
}

function describeGroup(group: Use[], available: readonly MarkerColor[]): MissingColor {
  const uses = [...group].sort((a, b) => a.order - b.order);
  const center = meanLab(group.map(({ lab }) => lab));
  // Центр цветов, лежащих по разные стороны от маркера, может оказаться рядом с ним. Тогда группу
  // представляет её собственный цвет, ближайший к центру: близкого маркера у него нет.
  const own = group.reduce((best, use) => (deltaE2000(use.lab, center) < deltaE2000(best.lab, center) ? use : best));
  const lab = isMissing(nearestMarker(center, available)) ? center : own.lab;
  return {
    lab,
    rgb: labToSrgb(lab),
    name: describeColor(lab),
    pageIds: [...new Set(uses.map(({ pageId }) => pageId))],
    uses: uses.map(({ pageId, symbol }) => ({ pageId, symbol })),
    nearest: nearestMarker(lab, available),
  };
}

function meanLab(labs: readonly Lab[]): Lab {
  const sum: Lab = [0, 0, 0];
  for (const lab of labs) for (let c = 0; c < 3; c++) sum[c] += lab[c];
  return [sum[0] / labs.length, sum[1] / labs.length, sum[2] / labs.length];
}
