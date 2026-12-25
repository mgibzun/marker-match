/**
 * Готовый набор, который поставляется вместе с сайтом: public/data/marker-set.json (ТЗ FR-23).
 *
 * Пустое устройство получает его сразу. Если человек уже что-то измерил сам, набор только предлагается
 * (src/features/markers/ready-offer.ts): недостающие маркеры добавляются, цвета без поправки светлоты
 * заменяются, если человек не решил их оставить, а измеренное с поправкой меняется лишь по его отдельному выбору.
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
    return backup.set.markers.length > 0 ? { ...backup, set: allToned(backup.set) } : null;
  } catch (error) {
    // Нет сети или файл с ошибкой: приложение работает и без готового набора.
    console.warn('Готовый набор не загружен', error);
    return null;
  }
}

/** Все цвета готового набора приведены к одной светлоте, хотя признака в самом файле нет. */
const allToned = (set: MarkerSet): MarkerSet => ({
  ...set,
  markers: set.markers.map((marker) => ({ ...marker, toned: true })),
  cards: set.cards.map((card) => ({ ...card, colors: card.colors?.map((color) => ({ ...color, toned: true })) })),
});

/**
 * Первый запуск получает готовый набор целиком.
 * Новый файл на сайте сам заменяет прежний, только пока человек ничего не измерял и не менял.
 */
export async function installDefaultSet(): Promise<void> {
  const current = await loadSet();
  if (current.markers.length > 0 && !current.bundled) return;
  const ready = await readySet();
  // Тот же набор без признака поправки поставила прежняя версия приложения: ставим его ещё раз, уже с признаком.
  if (!ready || (ready.exportedAt === current.bundled && current.markers.some(({ toned }) => toned))) return;
  await installSet({ ...ready.set, bundled: ready.exportedAt }, { settled: ready.exportedAt, marks: marksOf(ready.set), checked: true });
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
  /** Сняты с образца, который закрашен другим маркером: это не их цвет. */
  wrong: number[];
  /** Измерены человеком без поправки светлоты: в готовом наборе цвет точнее. */
  untoned: number[];
  /** Измерены человеком с поправкой. */
  own: number[];
}

/**
 * Что делать с измеренным человеком. accurate — заменить всё, что без поправки; keep — оставить и его; all — заменить всё.
 * Цвет, снятый с чужой краски, заменяется всегда.
 */
export type ReadyChoice = 'accurate' | 'keep' | 'all';

/** Какие маркеры придут из готового набора. */
export const taken = ({ add, renew, wrong, untoned, own }: ReadyDifference, choice: ReadyChoice): number[] => [
  ...add,
  ...renew,
  ...wrong,
  ...(choice === 'keep' ? [] : untoned),
  ...(choice === 'all' ? own : []),
];

export function compareReady(set: MarkerSet, ready: MarkerSet, marks: ReadonlySet<string>): ReadyDifference {
  const have = new Map(set.markers.map((marker) => [marker.number, marker]));
  const apart = apartNumbers(ready);
  const kind = (mine: StoredMarker): keyof ReadyDifference => {
    if (marks.has(markerMark(mine))) return 'renew';
    if (apart.has(mine.number) && isFromCard(mine, set)) return 'wrong';
    return mine.toned ? 'own' : 'untoned';
  };
  const result: ReadyDifference = { add: [], renew: [], wrong: [], untoned: [], own: [] };
  for (const marker of ready.markers) {
    const mine = have.get(marker.number);
    if (!mine) result.add.push(marker.number);
    else if (markerMark(mine) !== markerMark(marker)) result[kind(mine)].push(marker.number);
  }
  return result;
}

/** Маркеры, измеренные отдельно, потому что их образцы на карточках закрашены другой краской. Номеров у этих ячеек нет. */
function apartNumbers({ markers, cards }: MarkerSet): Set<number> {
  const printed = new Set(cards.flatMap(({ cells }) => cells));
  return new Set(markers.flatMap(({ number, source }) => (source || printed.has(number) ? [] : [number])));
}

/**
 * Цвет снят с самого образца, а не с отдельного мазка. Мазок тоже записан за карточкой (applyOne в cards.ts),
 * но дата у него своя, а поправка светлоты бывает только у цвета с фото карточки.
 */
function isFromCard({ source, measuredAt, toned }: StoredMarker, { cards }: MarkerSet): boolean {
  const card = source && cards.find(({ id }) => id === source.cardId);
  return card !== undefined && (toned === true || measuredAt === card.measuredAt);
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
  let memory = await loadReady();
  const difference = compareReady(set, ready.set, new Set(memory.marks));
  if (!memory.checked) {
    // Один раз после обновления: прежнее «не сейчас» не было решением о неверных цветах.
    const spoiled = difference.wrong.length + difference.untoned.length > 0;
    memory = { ...memory, settled: spoiled ? undefined : memory.settled, checked: true };
    await saveReady(memory);
  }
  if (!Object.values(difference).some((numbers) => numbers.length)) return null;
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

/** Загрузить готовый набор. */
export async function applyReady(choice: ReadyChoice): Promise<ReadyDifference | null> {
  const ready = await readySet();
  if (!ready) return null;
  const [set, memory] = [await loadSet(), await loadReady()];
  const marks = new Set(memory.marks);
  const difference = compareReady(set, ready.set, marks);
  const { bundled: _, ...merged } = mergeReady(set, ready.set, marks, choice);
  // Прежние подписи нужны, только пока такие маркеры ещё есть на устройстве.
  const kept = marksOf(merged).filter((mark) => marks.has(mark));
  await installSet({ ...merged, updatedAt: now() }, { settled: ready.exportedAt, marks: [...new Set([...kept, ...marksOf(ready.set)])], checked: true });
  return difference;
}

/* ---------- Слияние ---------- */

export function mergeReady(set: MarkerSet, ready: MarkerSet, marks: ReadonlySet<string>, choice: ReadyChoice): MarkerSet {
  const write = new Set(taken(compareReady(set, ready, marks), choice));
  const apart = apartNumbers(ready);
  /** На карточке остаётся хотя бы один цвет, который измерил человек. */
  const isOwn = (card: CardLayout): boolean =>
    card.colors !== undefined &&
    !marks.has(cardMark(card)) &&
    set.markers.some((marker) => marker.source?.cardId === card.id && !write.has(marker.number) && !marks.has(markerMark(marker)));
  const { cards, home } = mergeCards(set.cards, ready.cards, isOwn, apart);

  /** Ячейка карточки на этом устройстве, где лежит этот номер. */
  const place = ({ number, source }: StoredMarker, id = source && home.get(source.cardId)): StoredMarker['source'] => {
    const card = cards.find((item) => item.id === id);
    const cell = card?.colors ? card.cells.indexOf(number) : -1;
    return card && cell >= 0 ? { cardId: card.id, cell } : undefined;
  };
  const markers = new Map(set.markers.map((marker) => [marker.number, marker]));
  for (const marker of ready.markers) {
    const old = markers.get(marker.number);
    const name = marker.name ?? old?.name;
    if (write.has(marker.number)) markers.set(marker.number, { ...marker, name, source: place(marker) });
    // Тот же маркер загрузила прежняя версия приложения, ещё без признака поправки.
    else if (old && markerMark(old) === markerMark(marker)) markers.set(marker.number, { ...old, toned: true });
    // Свой мазок остаётся, но за карточкой больше не числится: номера у её образца уже нет, осталось название.
    else if (old?.source && apart.has(marker.number)) markers.set(marker.number, { ...old, name, source: place(old, old.source.cardId) });
  }

  /** Цвет ячейки совпадает с цветом маркера, который из неё взят. */
  const paint = (card: CardLayout): CardLayout => ({
    ...card,
    colors: card.colors?.map((color, cell): CellColor => {
      const marker = markers.get(card.cells[cell] ?? -1);
      return marker?.source?.cardId === card.id && marker.source.cell === cell ? { lab: marker.lab, rgb: marker.rgb, flags: marker.quality ?? [], toned: marker.toned } : color;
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
  isOwn: (card: CardLayout) => boolean,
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
      ...(theirs.colors && !isOwn(card) ? { colors: theirs.colors, measuredAt: theirs.measuredAt } : {}),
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
