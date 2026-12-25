/**
 * Умный подбор (ТЗ FR-37): Claude видит картинку целиком и выбирает маркеры из 10–15 подходящих к каждому цвету.
 * Идёт в фоне: экран показывает обычный подбор, а ответ ждёт, даже если на время ушли на другой экран.
 */
import { smartCandidates } from '../../ai/index.ts';
import type { SmartMatchItem, SmartMatchRequest } from '../../ai/index.ts';
import type { RasterImage } from '../../core/index.ts';
import type { PageCode, StoredMarker, StoredReference } from '../../storage/types.ts';
import { askSmart } from '../photo/recognize.ts';
import type { Attempt } from '../photo/recognize.ts';
import { lockedPicks, matchCode, merge, onlyOwn } from './matching.ts';
import { openReference, paintWith, shareOf } from './reference.ts';

/** Ответ Claude: по выбору на каждый значок кода, в том же порядке. */
export interface SmartAnswer {
  chosen: { markerNumber: number; reason: string }[];
  note: string | null;
}

interface Job {
  answer: Promise<Attempt<SmartAnswer>>;
  stop: () => void;
}
const jobs = new Map<string, Job>();

/** Уже идущий подбор для этого кода. */
export const findJob = (id: string): Job | undefined => jobs.get(id);

export function startSmart(id: string, code: PageCode, reference: StoredReference, markers: StoredMarker[]): Job {
  jobs.get(id)?.stop();
  const abort = new AbortController();
  const job: Job = {
    answer: ask(code, reference, markers, abort.signal),
    stop: () => {
      abort.abort();
      if (jobs.get(id) === job) jobs.delete(id);
    },
  };
  jobs.set(id, job);
  return job;
}

/** Ответ получен и показан: больше его ждать не нужно. */
export const finishJob = (id: string, job: Job): void => {
  if (jobs.get(id) === job) jobs.delete(id);
};

/** Обычный вариант кода: с него начинается умный подбор и к нему можно вернуться. */
export const plainOf = ({ picks, smart }: PageCode): PageCode['picks'] => (smart?.shown ? smart.other : picks);

async function ask(code: PageCode, reference: StoredReference, markers: StoredMarker[], signal: AbortSignal): Promise<Attempt<SmartAnswer>> {
  try {
    const plain = { ...code, picks: plainOf(code) };
    const analysis = await openReference(reference);
    const request = prepare(plain, lockedPicks(code), reference, analysis.picture, await paintWith(analysis, reference, plain), markers);
    const { value, reason } = await askSmart(request, signal);
    if (!value) return { value: null, reason };
    const chosen = value.picks.map(({ markerNumber, reason: why }) => ({ markerNumber, reason: why.trim() }));
    const known = new Set(markers.map(({ number }) => number));
    if (chosen.length !== code.legend.length || chosen.some(({ markerNumber }) => !known.has(markerNumber))) {
      return { value: null, reason: 'Claude ответил непонятно.' };
    }
    return { value: { chosen, note: value.note }, reason: null };
  } catch (error) {
    console.error('Умный подбор не начался', error);
    return { value: null, reason: 'не получилось подготовить картинку.' };
  }
}

function prepare(
  { legend, picks, mode }: PageCode,
  own: ReadonlyMap<number, number>,
  reference: StoredReference,
  picture: RasterImage,
  currentPreview: RasterImage,
  markers: StoredMarker[],
): SmartMatchRequest {
  const known = new Set(markers.filter(({ enabled }) => enabled).map(({ number }) => number));
  /** Маркер могли убрать из набора уже после подбора. */
  const still = (number: number | null | undefined): number | null => (number != null && known.has(number) ? number : null);
  const items = legend.map(({ symbol, lab, rgb }, i): SmartMatchItem => {
    const current = still(picks[i].markerNumber);
    const locked = still(own.get(i));
    // Одних ближайших мало: до чистого оранжевого для золота они не доходят. Состав списка подобран в src/ai.
    return { symbol, rgb, share: shareOf(reference, i), candidates: smartCandidates(lab, markers, locked ?? current), current, locked };
  });
  return { picture, currentPreview, items, unique: mode !== 'nearest' };
}

/** Поставить в код маркеры из ответа. Что человек закрепил, пока ответ шёл, остаётся за ним. */
export async function applySmart(code: PageCode, markers: StoredMarker[], { chosen, note }: SmartAnswer): Promise<PageCode> {
  const own = lockedPicks(code);
  const locked = new Map(own);
  const taken = new Set(own.values());
  chosen.forEach(({ markerNumber }, i) => {
    if (locked.has(i) || (code.mode !== 'nearest' && taken.has(markerNumber))) return;
    locked.set(i, markerNumber);
    taken.add(markerNumber);
  });
  const fresh = onlyOwn(await matchCode({ legend: code.legend, markers, mode: code.mode, locked }), own);
  return { ...code, ...merge(code, fresh), smart: { shown: true, other: plainOf(code), chosen, note } };
}

/** Показать другой вариант: умный вместо обычного или наоборот. */
export const swapSmart = (code: PageCode): PageCode =>
  code.smart ? { ...code, picks: code.smart.other, smart: { ...code.smart, shown: !code.smart.shown, other: code.picks } } : code;
