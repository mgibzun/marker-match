/**
 * Готовый набор, который поставляется вместе с сайтом: public/data/marker-set.json (ТЗ FR-23).
 *
 * Пустое устройство получает его сразу. Если человек уже что-то измерил сам, набор только предлагается
 * (src/features/markers/ready-offer.ts): недостающие маркеры добавляются, а измеренное человеком
 * меняется лишь по его отдельному выбору.
 *
 * Чтобы отличать своё от готового, устройство помнит подписи маркеров, взятых из готового набора.
 * Маркер, измеренный заново, подписи не соответствует и считается измеренным человеком.
 */
import { parseBackup } from './backup.ts';
import type { Backup } from './backup.ts';
import { nextCardTitle } from './card-one.ts';
import { installSet, loadReady, loadSet, saveReady } from './db.ts';
import { newId, now } from './types.ts';
import type { CardLayout, CellColor, MarkerSet, StoredMarker } from './types.ts';

/* ---------- Файл с сайта ---------- */

let loading: Promise<Backup | null> | null = null;

/** Готовый набор с сайта. null — его нет или он не скачался. */
export function readySet(): Promise<Backup | null> {
  loading ??= download().then((found) => {
    if (!found) loading = null;
    return found;
  });
  return loading;
}

async function download(): Promise<Backup | null> {
  try {
    const response = await fetch('./data/marker-set.json', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const backup = parseBackup(await response.text());
    return backup.set.markers.length > 0 ? backup : null;
  } catch (error) {
    // Нет сети или файл с ошибкой: приложение работает и без готового набора.
    console.warn('Готовый набор не загружен', error);
    return null;
  }
}

/**
 * Первый запуск получает готовый набор целиком.
 * Новый файл на сайте сам заменяет прежний, только пока человек ничего не измерял и не менял.
 */
export async function installDefaultSet(): Promise<void> {
  const current = await loadSet();
  if (current.markers.length > 0 && !current.bundled) return;
  const ready = await readySet();
  if (!ready || ready.exportedAt === current.bundled) return;
  await installSet({ ...ready.set, bundled: ready.exportedAt }, { settled: ready.exportedAt, marks: marksOf(ready.set) });
}

/* ---------- Своё и готовое ---------- */

const markerMark = ({ number, lab, measuredAt }: StoredMarker): string => `${number}|${measuredAt}|${lab.join()}`;
const cardMark = ({ measuredAt }: CardLayout): string => `card|${measuredAt}`;
const marksOf = ({ markers, cards }: MarkerSet): string[] => [...markers.map(markerMark), ...cards.map(cardMark)];

export interface ReadyDifference {
  /** Номера, которых на устройстве нет. */
  add: number[];
  /** Взяты из прежнего готового набора, в новом цвет другой. */
  renew: number[];
  /** Измерены человеком. */
  own: number[];
}

export function compareReady(set: MarkerSet, ready: MarkerSet, marks: ReadonlySet<string>): ReadyDifference {
  const have = new Map(set.markers.map((marker) => [marker.number, marker]));
  const result: ReadyDifference = { add: [], renew: [], own: [] };
  for (const marker of ready.markers) {
    const mine = have.get(marker.number);
    if (!mine) result.add.push(marker.number);
    else if (markerMark(mine) !== markerMark(marker)) result[marks.has(markerMark(mine)) ? 'renew' : 'own'].push(marker.number);
  }
  return result;
}

export interface ReadyState {
  difference: ReadyDifference;
  /** Метка набора на сайте. */
  stamp: string;
  /** Сколько маркеров в готовом наборе. */
  total: number;
  /** Об этой версии человек уже решил: снова предлагать её не нужно. */
  settled: boolean;
  /** На устройстве есть маркеры из прежней версии. */
  updated: boolean;
}

/** Чем набор на устройстве отличается от готового. null — ничем или готового нет. */
export async function readyState(set: MarkerSet): Promise<ReadyState | null> {
  const ready = await readySet();
  if (!ready) return null;
  const memory = await loadReady();
  const difference = compareReady(set, ready.set, new Set(memory.marks));
  if (!difference.add.length && !difference.renew.length && !difference.own.length) return null;
  return {
    difference,
    stamp: ready.exportedAt,
    total: ready.set.markers.length,
    settled: memory.settled === ready.exportedAt,
    updated: difference.renew.length > 0,
  };
}

/** «Не сейчас»: больше не предлагать, пока на сайте не появится другая версия. */
export async function settleReady(stamp: string): Promise<void> {
  await saveReady({ ...(await loadReady()), settled: stamp });
}

/** Номера маркеров на устройстве, взятых из готового набора. */
export async function readyNumbers(set: MarkerSet): Promise<Set<number>> {
  const marks = new Set((await loadReady()).marks);
  return new Set(set.markers.flatMap((marker) => (marks.has(markerMark(marker)) ? [marker.number] : [])));
}

/** Загрузить готовый набор. replaceOwn — и вместо того, что измерил человек. */
export async function applyReady(replaceOwn: boolean): Promise<ReadyDifference | null> {
  const ready = await readySet();
  if (!ready) return null;
  const [set, memory] = [await loadSet(), await loadReady()];
  const marks = new Set(memory.marks);
  const difference = compareReady(set, ready.set, marks);
  const { bundled: _, ...merged } = mergeReady(set, ready.set, marks, replaceOwn);
  // Прежние подписи нужны, только пока такие маркеры ещё есть на устройстве.
  const kept = marksOf(merged).filter((mark) => marks.has(mark));
  await installSet({ ...merged, updatedAt: now() }, { settled: ready.exportedAt, marks: [...new Set([...kept, ...marksOf(ready.set)])] });
  return difference;
}

/* ---------- Слияние ---------- */

export function mergeReady(set: MarkerSet, ready: MarkerSet, marks: ReadonlySet<string>, replaceOwn: boolean): MarkerSet {
  const { add, renew, own } = compareReady(set, ready, marks);
  const write = new Set([...add, ...renew, ...(replaceOwn ? own : [])]);
  /** Измерены отдельно: их образцы на карточках закрашены не тем, поэтому номеров там быть не должно. */
  const apart = new Set(ready.markers.flatMap(({ number, source }) => (source || (own.includes(number) && !replaceOwn) ? [] : [number])));
  const { cards, home } = mergeCards(set.cards, ready.cards, marks, replaceOwn, apart);

  /** Ячейка карточки на этом устройстве, где лежит этот номер. */
  const place = ({ number, source }: StoredMarker): StoredMarker['source'] => {
    const card = source && cards.find(({ id }) => id === home.get(source.cardId));
    const cell = card?.colors ? card.cells.indexOf(number) : -1;
    return card && cell >= 0 ? { cardId: card.id, cell } : undefined;
  };
  const markers = new Map(set.markers.map((marker) => [marker.number, marker]));
  for (const marker of ready.markers) {
    if (!write.has(marker.number)) continue;
    const old = markers.get(marker.number);
    // Маркер из прежнего готового набора мог быть отключён там же, а не человеком: решает новый набор.
    const enabled = old && own.includes(marker.number) ? old.enabled : marker.enabled;
    markers.set(marker.number, { ...marker, name: marker.name ?? old?.name, enabled, source: place(marker) });
  }

  /** Цвет ячейки совпадает с цветом маркера, который из неё взят. */
  const paint = (card: CardLayout): CardLayout => ({
    ...card,
    colors: card.colors?.map((color, cell): CellColor => {
      const marker = markers.get(card.cells[cell] ?? -1);
      return marker?.source?.cardId === card.id && marker.source.cell === cell ? { lab: marker.lab, rgb: marker.rgb, flags: marker.quality ?? [] } : color;
    }),
  });
  return { ...set, cards: cards.map(paint), markers: [...markers.values()].sort((a, b) => a.number - b.number) };
}

/** Какая доля номеров должна совпасть, чтобы считать, что это одна и та же карточка. */
const SAME_CARD = 0.5;

/**
 * Та же бумажная карточка могла быть снята человеком под другим названием, поэтому карточки сличаются по номерам.
 * home: карточка готового набора → карточка на устройстве.
 */
function mergeCards(
  mine: readonly CardLayout[],
  ready: readonly CardLayout[],
  marks: ReadonlySet<string>,
  replaceOwn: boolean,
  apart: ReadonlySet<number>,
): { cards: CardLayout[]; home: Map<string, string> } {
  const cards = [...mine];
  const home = new Map<string, string>();
  for (const theirs of ready) {
    const index = sameCard(cards, theirs);
    if (index < 0) {
      const id = cards.some((card) => card.id === theirs.id) ? newId() : theirs.id;
      const title = cards.some((card) => card.title === theirs.title) ? nextCardTitle(cards) : theirs.title;
      cards.push({ ...theirs, id, title });
      home.set(theirs.id, id);
      continue;
    }
    const card = cards[index];
    home.set(theirs.id, card.id);
    if (card.rows !== theirs.rows || card.cols !== theirs.cols) continue;
    const shotByOwner = card.colors !== undefined && !marks.has(cardMark(card));
    const cells = card.cells.map((number, i) => {
      if (number !== null) return theirs.cells[i] === null && apart.has(number) ? null : number;
      return card.cells.includes(theirs.cells[i]) ? null : theirs.cells[i];
    });
    cards[index] = {
      ...card,
      cells,
      names: cells.map((number, i) => {
        const name = number === theirs.cells[i] ? (theirs.names?.[i] ?? null) : null;
        // У образца без номера название важнее: по нему узнаётся маркер, измеренный отдельно.
        return number === null ? (name ?? card.names?.[i] ?? null) : (card.names?.[i] ?? name);
      }),
      ...(theirs.colors && (replaceOwn || !shotByOwner) ? { colors: theirs.colors, measuredAt: theirs.measuredAt } : {}),
    };
  }
  if (cards.length > mine.length) cards.sort((a, b) => a.title.localeCompare(b.title, 'ru', { numeric: true }));
  return { cards, home };
}

function sameCard(cards: readonly CardLayout[], theirs: CardLayout): number {
  const numbers = theirs.cells.filter((number) => number !== null);
  let [best, found] = [SAME_CARD, -1];
  cards.forEach(({ cells }, i) => {
    const share = numbers.filter((number) => cells.includes(number)).length / (numbers.length || 1);
    if (share > best) [best, found] = [share, i];
  });
  return found;
}
