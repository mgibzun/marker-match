/**
 * Подбор маркеров для кода страницы поверх ядра.
 *
 * Ядру вместо значков передаются порядковые номера: значки пользователь может править как угодно,
 * в том числе случайно повторить, и закрепления при этом не должны перепутаться.
 */
import { deltaE2000 } from '../../core/index.ts';
import type { Lab, MarkerPick, MatchMode, Rgb } from '../../core/index.ts';
import type { LegendItem, PageCode, StoredMarker, StoredPick } from '../../storage/types.ts';
import { engine } from '../photo/engine.ts';

/** Режим, с которого начинается подбор (ТЗ FR-13). */
export const DEFAULT_MODE: MatchMode = 'harmony';
/** Сколько запасных показывать (ответ W3) — ещё один нужен самому выбору. */
export const SPARES = 3;
const TOP_K = 5;
/** Ближе этого два маркера на странице почти не различить (ТЗ FR-16). */
const SIMILAR = 3;

export interface MatchRequest {
  legend: LegendItem[];
  markers: StoredMarker[];
  mode: MatchMode;
  /** Что пользователь выбрал сам: порядковый номер значка → номер маркера. */
  locked?: ReadonlyMap<number, number>;
}

export type Matched = Pick<PageCode, 'legend' | 'mode' | 'picks' | 'palette'>;

export async function matchCode(request: MatchRequest): Promise<Matched> {
  const { legend, markers, mode, locked = new Map<number, number>() } = request;
  const colors = legend.map(({ lab }, i) => ({ symbol: String(i), lab }));
  const palette = markers.map(({ number, lab, enabled }) => ({ number, lab, enabled }));
  const pinned = Object.fromEntries([...locked].map(([i, number]) => [String(i), number]));
  const run = (as: MatchMode): Promise<MarkerPick[]> =>
    engine.matchLegend(colors, palette, { mode: as, topK: TOP_K, locked: pinned });
  let picks: MarkerPick[];
  try {
    picks = await run(mode);
  } catch (error) {
    if (mode === 'unique') throw error;
    console.warn(`Режим ${mode} не сработал, подбираем разные маркеры`, error);
    picks = await run('unique');
  }

  const byNumber = new Map(markers.map((marker) => [marker.number, marker]));
  const labs = picks.map((pick) => (pick.markerNumber === null ? null : (byNumber.get(pick.markerNumber)?.lab ?? null)));
  const stored = picks.map(
    (pick, i): StoredPick => ({
      markerNumber: pick.markerNumber,
      deltaE: pick.deltaE,
      candidates: pick.candidates.map(({ markerNumber, deltaE }) => ({ markerNumber, deltaE })),
      locked: pick.locked,
      related: pick.related.map(Number),
      similar: pick.warnings.includes('similar-to-other') ? twins(labs, i) : [],
      warnings: pick.warnings,
    }),
  );
  const colorsUsed: Record<string, Rgb> = {};
  for (const pick of stored) {
    for (const number of [pick.markerNumber, ...pick.candidates.map((c) => c.markerNumber)]) {
      const marker = number === null ? undefined : byNumber.get(number);
      if (marker) colorsUsed[marker.number] = marker.rgb;
    }
  }
  return { legend, mode, picks: stored, palette: colorsUsed };
}

function twins(labs: (Lab | null)[], index: number): number[] {
  const own = labs[index];
  if (!own) return [];
  return labs.flatMap((lab, i) => (i !== index && lab && deltaE2000(own, lab) < SIMILAR ? [i] : []));
}

/** Что в коде выбрано руками: порядковый номер значка → номер маркера. */
export const lockedPicks = (code: Pick<PageCode, 'picks'>): Map<number, number> =>
  new Map(code.picks.flatMap(({ markerNumber, locked }, i) => (locked && markerNumber !== null ? [[i, markerNumber] as const] : [])));

/** Подобрать заново всё, кроме выбранного руками. Умный подбор считался для прежних маркеров и больше не годится. */
export async function rematch(code: PageCode, markers: StoredMarker[], mode = code.mode): Promise<PageCode> {
  const { smart: _, ...rest } = code;
  return { ...rest, ...(await matchCode({ legend: code.legend, markers, mode, locked: lockedPicks(code) })) };
}

/**
 * Пересчитать показанный вариант кода с такими закреплениями.
 * В обычном подборе один закреплённый маркер меняет лучшие маркеры у родственных оттенков.
 * Умный подбор держится целиком: меняется только сам значок и тот, у кого забрали маркер.
 */
async function repick(code: PageCode, markers: StoredMarker[], own: ReadonlyMap<number, number>, free: number | null = null): Promise<PageCode> {
  if (!code.smart?.shown) return { ...code, ...merge(code, await matchCode({ legend: code.legend, markers, mode: code.mode, locked: own })) };
  const locked = new Map(own);
  const taken = new Set(own.values());
  code.picks.forEach(({ markerNumber }, i) => {
    if (i === free || locked.has(i) || markerNumber === null || (code.mode !== 'nearest' && taken.has(markerNumber))) return;
    locked.set(i, markerNumber);
  });
  return { ...code, ...merge(code, onlyOwn(await matchCode({ legend: code.legend, markers, mode: code.mode, locked }), own)) };
}

/** Цвета маркеров второго варианта тоже нужны: к нему можно вернуться. */
export const merge = (code: PageCode, fresh: Matched): Matched => ({ ...fresh, palette: { ...code.palette, ...fresh.palette } });

/** Замком отмечено только то, что выбрал человек, а не то, что закрепили ради расчёта. */
export const onlyOwn = (fresh: Matched, own: ReadonlyMap<number, number>): Matched => ({
  ...fresh,
  picks: fresh.picks.map((pick, i) => ({ ...pick, locked: pick.locked && own.has(i) })),
});

/** Поставить значку выбранный маркер. Если он был закреплён за другим значком, тот открепляется. */
export function choose(code: PageCode, markers: StoredMarker[], index: number, number: number): Promise<PageCode> {
  const own = lockedPicks(code);
  if (code.mode !== 'nearest') {
    for (const [i, taken] of [...own]) if (taken === number) own.delete(i);
  }
  return repick(code, markers, own.set(index, number));
}

/** Открепить значок: маркер ему снова подбирает приложение, а в умном подборе возвращается выбор Claude. */
export function release(code: PageCode, markers: StoredMarker[], index: number): Promise<PageCode> {
  const own = lockedPicks(code);
  own.delete(index);
  const { smart } = code;
  const wanted = smart?.shown ? smart.chosen[index].markerNumber : null;
  const busy = wanted !== null && code.mode !== 'nearest' && code.picks.some(({ markerNumber }, i) => i !== index && markerNumber === wanted);
  if (wanted === null || busy) return repick(code, markers, own, index);
  const picks = code.picks.map((pick, i) => (i === index ? { ...pick, markerNumber: wanted, locked: false } : pick));
  return repick({ ...code, picks }, markers, own);
}
