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

export async function matchCode(request: MatchRequest): Promise<Omit<PageCode, 'thumbnail'>> {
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
const lockedPicks = (code: PageCode): Map<number, number> =>
  new Map(code.picks.flatMap(({ markerNumber, locked }, i) => (locked && markerNumber !== null ? [[i, markerNumber] as const] : [])));

/**
 * Подобрать заново всё, кроме выбранного руками. Так же пересчитывается код после любого выбора:
 * в режиме harmony один закреплённый маркер меняет лучшие маркеры у родственных оттенков.
 */
export async function rematch(
  code: PageCode,
  markers: StoredMarker[],
  mode = code.mode,
  locked: ReadonlyMap<number, number> = lockedPicks(code),
): Promise<PageCode> {
  return { ...code, ...(await matchCode({ legend: code.legend, markers, mode, locked })) };
}

/** Поставить значку выбранный маркер. Если он был закреплён за другим значком, тот открепляется. */
export function choose(code: PageCode, markers: StoredMarker[], index: number, number: number): Promise<PageCode> {
  const locked = lockedPicks(code);
  if (code.mode !== 'nearest') {
    for (const [i, taken] of [...locked]) if (taken === number) locked.delete(i);
  }
  return rematch(code, markers, code.mode, locked.set(index, number));
}

/** Открепить значок: маркер ему снова подбирает приложение. */
export function release(code: PageCode, markers: StoredMarker[], index: number): Promise<PageCode> {
  const locked = lockedPicks(code);
  locked.delete(index);
  return rematch(code, markers, code.mode, locked);
}
