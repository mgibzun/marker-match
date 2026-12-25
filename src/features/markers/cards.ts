/** Действия с карточками образцов без экрана: раскладка, сомнительные номера, перенос цветов в набор. */
import type { CardCellRecognition } from '../../ai/index.ts';
import { CARD_ONE_ID, DEFAULT_COLS, DEFAULT_ROWS, nextCardTitle } from '../../storage/card-one.ts';
import { BROKEN_NUMBERS, newId, now, NUMBER_MAX, NUMBER_MIN } from '../../storage/types.ts';
import type { CardLayout, CellColor, MarkerSet, StoredMarker } from '../../storage/types.ts';

export function newCard(set: MarkerSet): CardLayout {
  return {
    id: newId(),
    title: nextCardTitle(set.cards),
    rows: DEFAULT_ROWS,
    cols: DEFAULT_COLS,
    cells: new Array<null>(DEFAULT_ROWS * DEFAULT_COLS).fill(null),
    confirmed: false,
  };
}

/** Сменить размер сетки, сохранив номера на своих местах. */
export function resizeCard(card: CardLayout, rows: number, cols: number): CardLayout {
  const move = <T>(items: readonly (T | null)[]): (T | null)[] =>
    Array.from({ length: rows * cols }, (_, i) => {
      const [row, col] = [Math.floor(i / cols), i % cols];
      return row < card.rows && col < card.cols ? (items[row * card.cols + col] ?? null) : null;
    });
  return { ...card, rows, cols, cells: move(card.cells), names: card.names && move(card.names), colors: undefined };
}

/* ---------- Образцы, которые не стоит брать в набор ---------- */

/**
 * Почему образец по умолчанию не попадает в набор: вместо краски бумага, цвет испорчен бликом,
 * маркер не работает (broken) или образец закрашен другой краской, а сам маркер измерен отдельно (apart).
 */
export type SkipReason = 'unpainted' | 'glare' | 'broken' | 'apart';

/** unsure — номера, прочитанные неуверенно: по ним решать, что маркер не работает, рано. */
export function skipReason(card: CardLayout, cell: number, set: MarkerSet, unsure?: ReadonlySet<number>): SkipReason | null {
  const [number, flags] = [card.cells[cell], card.colors?.[cell]?.flags ?? []];
  if (apartMarker(card, cell, set)) return 'apart';
  if (number !== null && BROKEN_NUMBERS.includes(number) && !unsure?.has(cell)) return 'broken';
  return flags.includes('unpainted') ? 'unpainted' : flags.includes('glare') ? 'glare' : null;
}

/**
 * Маркер, чей образец на карточке закрашен не им. Номера у такого образца нет, осталось только название:
 * по нему и находим маркер, измеренный отдельно.
 */
export function apartMarker({ cells, names }: CardLayout, cell: number, { markers }: MarkerSet): StoredMarker | null {
  const name = cells[cell] === null && names?.[cell];
  return (name && markers.find((marker) => marker.name === name && !marker.source && !cells.includes(marker.number))) || null;
}

/** Образцы сохранённой карточки, которые не попали в набор. */
export function leftOut(card: CardLayout, set: MarkerSet): Set<number> {
  const known = new Set<number | null>(set.markers.map(({ number }) => number));
  return new Set((card.colors ?? []).flatMap((_, i) => (skipReason(card, i, set) && !known.has(card.cells[i]) ? [i] : [])));
}

/** Из них те, что ещё нужно закрасить или переснять. */
export const toShoot = (card: CardLayout, set: MarkerSet): Set<number> =>
  new Set([...leftOut(card, set)].filter((i) => !['broken', 'apart'].includes(skipReason(card, i, set) ?? '')));

/** Дописать прочитанные номера туда, где их не хватает: пока образец не закрашен, номера у него не спрашивают. */
export function fillNumbers(card: CardLayout, places: ReadonlySet<number>, seen: readonly CardCellRecognition[]): CardLayout {
  const wanted = (i: number): boolean => places.has(i) && card.cells[i] === null;
  return {
    ...card,
    cells: card.cells.map((number, i) => (wanted(i) ? (seen[i]?.number ?? null) : number)),
    names: card.cells.map((_, i) => (wanted(i) ? seen[i]?.name : card.names?.[i]) ?? null),
  };
}

/** Доля совпавших номеров среди тех, что известны и там, и там. Разные сетки — 0. */
export function agreement(card: CardLayout, rows: number, cols: number, cells: readonly CardCellRecognition[]): number {
  if (card.rows !== rows || card.cols !== cols) return 0;
  const both = card.cells.flatMap((number, i) => (number !== null && cells[i]?.number != null ? [number === cells[i].number] : []));
  return both.length < cells.length / 4 ? 0 : both.filter(Boolean).length / both.length;
}

/** Ячейки, чей номер встречается ещё раз среди тех, что идут в набор. */
export const repeats = ({ cells }: CardLayout, skipped: ReadonlySet<number>): number[] =>
  [...cells.keys()].filter((i) => cells[i] !== null && !skipped.has(i) && cells.some((other, k) => k !== i && !skipped.has(k) && other === cells[i]));

export interface Review {
  /** Номера, которые модель прочитала неуверенно. */
  unsure: Set<number>;
  /** Уже просмотренные человеком. */
  checked: Set<number>;
  /** Не идут в набор, поэтому и номер у них не важен. */
  skipped: Set<number>;
}

/** Какие ячейки стоит проверить и почему. */
export function doubts(card: CardLayout, set: MarkerSet, { unsure, checked, skipped }: Review): Map<number, string> {
  const result = new Map<number, string>();
  const twice = new Set(repeats(card, skipped));
  card.cells.forEach((number, i) => {
    if (skipped.has(i)) return;
    if (twice.has(i)) {
      result.set(i, 'Такой номер стоит на карточке дважды');
      return;
    }
    if (checked.has(i)) return;
    if (number === null) {
      result.set(i, 'Номер не виден');
      return;
    }
    const other = set.cards.find(({ id, colors, cells }) => id !== card.id && colors && cells.includes(number));
    if (other) result.set(i, `Такой номер уже есть: ${other.title}`);
    else if (number < NUMBER_MIN || number > NUMBER_MAX) result.set(i, `Обычно номера от ${NUMBER_MIN} до ${NUMBER_MAX}`);
    else if (unsure.has(i)) result.set(i, 'Номер прочитан неуверенно');
  });
  return result;
}

/** Маркеры, чей цвет снят с этой карточки: ячейка → маркер. */
const takenFrom = (set: MarkerSet, id: string): Map<number, StoredMarker> =>
  new Map(set.markers.flatMap((marker) => (marker.source?.cardId === id ? [[marker.source.cell, marker] as const] : [])));

/**
 * Записать снятую карточку в набор: прежние цвета этой карточки заменяются новыми.
 * У пропущенных образцов (skipped) остаётся цвет прошлой съёмки, если он был.
 */
export function applyCard(set: MarkerSet, card: CardLayout, skipped: ReadonlySet<number> = new Set()): MarkerSet {
  const before = takenFrom(set, card.id);
  const kept = (cell: number): StoredMarker | undefined => (skipped.has(cell) ? before.get(cell) : undefined);
  const colors = card.colors?.map((color, i): CellColor => {
    const old = kept(i);
    return old ? { lab: old.lab, rgb: old.rgb, flags: old.quality ?? [], toned: old.toned } : color;
  });
  const all = [...card.cells.keys()];
  return writeCells(
    set,
    { ...card, colors },
    new Set(all),
    all.filter((i) => !skipped.has(i) || kept(i)),
    (cell) => kept(cell)?.measuredAt,
  );
}

/**
 * Записать исправленные номера и решения «добавить» или «не добавлять» у сохранённой карточки.
 * Остальные маркеры остаются как были: их могли измерить отдельно или убрать.
 */
export function renumberCard(set: MarkerSet, card: CardLayout, skipped: ReadonlySet<number> = new Set()): MarkerSet {
  const saved = set.cards.find(({ id }) => id === card.id);
  const out = saved ? leftOut(saved, set) : new Set<number>();
  const before = takenFrom(set, card.id);
  const changed = [...card.cells.keys()].filter((i) => card.cells[i] !== saved?.cells[i] || skipped.has(i) !== out.has(i));
  return writeCells(
    set,
    card,
    new Set(changed),
    changed.filter((i) => !skipped.has(i)),
    (cell) => before.get(cell)?.measuredAt,
  );
}

/**
 * Убрать из набора маркеры ячеек clear и записать заново ячейки write.
 * Если тот же номер измерен позже где-то ещё, остаётся более поздний цвет.
 */
function writeCells(
  set: MarkerSet,
  card: CardLayout,
  clear: ReadonlySet<number>,
  write: readonly number[],
  /** Когда снят цвет ячейки, если не вместе со всей карточкой. */
  takenAt: (cell: number) => string | undefined,
): MarkerSet {
  const known = new Map(set.markers.map((marker) => [marker.number, marker]));
  const outdated = ({ source }: StoredMarker): boolean => source?.cardId === card.id && clear.has(source.cell);
  const markers = new Map(set.markers.filter((marker) => !outdated(marker)).map((marker) => [marker.number, marker]));
  const shotAt = card.measuredAt ?? now();
  for (const cell of write) {
    const [number, color] = [card.cells[cell], card.colors?.[cell]];
    if (number === null || !color) continue;
    const measuredAt = takenAt(cell) ?? shotAt;
    const rival = markers.get(number);
    if (rival && rival.measuredAt > measuredAt) continue;
    markers.set(number, {
      number,
      name: card.names?.[cell] ?? known.get(number)?.name,
      lab: color.lab,
      rgb: color.rgb,
      enabled: known.get(number)?.enabled ?? true,
      measuredAt,
      source: { cardId: card.id, cell },
      quality: color.flags,
      toned: color.toned,
    });
  }
  return { ...putCard(set, card), markers: [...markers.values()].sort((a, b) => a.number - b.number) };
}

/**
 * Записать цвет одного маркера. Если его образец есть на снятой карточке, ячейка получает тот же цвет:
 * иначе на экране карточки остался бы прежний.
 */
export function applyOne(set: MarkerSet, number: number, { lab, rgb, flags, toned }: CellColor): MarkerSet {
  const old = set.markers.find((marker) => marker.number === number);
  const taken = set.cards.filter(({ colors, cells }) => colors && cells.includes(number));
  const card = taken.find(({ id }) => id === old?.source?.cardId) ?? taken[0];
  const cell = card ? (card.id === old?.source?.cardId && card.cells[old.source.cell] === number ? old.source.cell : card.cells.indexOf(number)) : -1;
  const name = old?.name ?? set.cards.map(({ cells, names }) => names?.[cells.indexOf(number)]).find(Boolean) ?? undefined;
  const source = card && { cardId: card.id, cell };
  const marker: StoredMarker = { number, name, lab, rgb, enabled: old?.enabled ?? true, measuredAt: now(), source, quality: flags, toned };
  return {
    ...set,
    cards: set.cards.map((item) => (item === card ? { ...item, colors: item.colors?.map((color, i) => (i === cell ? { lab, rgb, flags, toned } : color)) } : item)),
    markers: [...set.markers.filter((item) => item !== old), marker].sort((a, b) => a.number - b.number),
  };
}

/** Обновить только саму карточку, цвета в наборе не трогать. */
export function putCard(set: MarkerSet, card: CardLayout): MarkerSet {
  const exists = set.cards.some(({ id }) => id === card.id);
  return { ...set, cards: exists ? set.cards.map((item) => (item.id === card.id ? card : item)) : [...set.cards, card] };
}

/** Номера первой карточки встроены в приложение: удалять их нельзя, только снятые цвета. */
export const isBuiltIn = (id: string): boolean => id === CARD_ONE_ID;

export function removeCard(set: MarkerSet, id: string): MarkerSet {
  return {
    ...set,
    cards: isBuiltIn(id)
      ? set.cards.map((card) => (card.id === id ? { ...card, colors: undefined, measuredAt: undefined } : card))
      : set.cards.filter((card) => card.id !== id),
    markers: set.markers.filter(({ source }) => source?.cardId !== id),
  };
}

/** Начало первого ряда: по нему карточку легко узнать. */
export const firstNumbers = ({ cells }: CardLayout): string =>
  cells
    .slice(0, 5)
    .map((number) => number ?? '?')
    .join(', ');
