/** Действия с карточками образцов без экрана: раскладка, сомнительные номера, перенос цветов в набор. */
import type { CardCellRecognition } from '../../ai/index.ts';
import { CARD_ONE_ID, DEFAULT_COLS, DEFAULT_ROWS } from '../../storage/card-one.ts';
import { newId, NUMBER_MAX, NUMBER_MIN } from '../../storage/types.ts';
import type { CardLayout, MarkerSet, StoredMarker } from '../../storage/types.ts';

export function newCard(set: MarkerSet): CardLayout {
  const taken = new Set(set.cards.map(({ title }) => title));
  let n = 1;
  while (taken.has(`Карточка ${n}`)) n++;
  return {
    id: newId(),
    title: `Карточка ${n}`,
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

/** Доля совпавших номеров среди тех, что известны и там, и там. Разные сетки — 0. */
export function agreement(card: CardLayout, rows: number, cols: number, cells: readonly CardCellRecognition[]): number {
  if (card.rows !== rows || card.cols !== cols) return 0;
  const both = card.cells.flatMap((number, i) => (number !== null && cells[i]?.number != null ? [number === cells[i].number] : []));
  return both.length < cells.length / 4 ? 0 : both.filter(Boolean).length / both.length;
}

/** Какие ячейки стоит проверить и почему. checked — уже просмотренные человеком. */
export function doubts(card: CardLayout, set: MarkerSet, unsure: ReadonlySet<number>, checked: ReadonlySet<number>): Map<number, string> {
  const result = new Map<number, string>();
  card.cells.forEach((number, i) => {
    if (number !== null && card.cells.some((other, k) => k !== i && other === number)) {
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

/** Записать снятую карточку в набор: прежние цвета этой карточки заменяются новыми. */
export const applyCard = (set: MarkerSet, card: CardLayout): MarkerSet => writeCells(set, card, null);

/** Записать исправленные номера. Маркеры, чьи номера не менялись, остаются как были: их могли измерить отдельно или убрать. */
export function renumberCard(set: MarkerSet, card: CardLayout): MarkerSet {
  const before = set.cards.find(({ id }) => id === card.id);
  return writeCells(set, card, new Set([...card.cells.keys()].filter((i) => card.cells[i] !== before?.cells[i])));
}

/** cells — какие ячейки переписать, null — все. Если тот же номер измерен позже где-то ещё, остаётся более поздний цвет. */
function writeCells(set: MarkerSet, card: CardLayout, cells: ReadonlySet<number> | null): MarkerSet {
  const known = new Map(set.markers.map((marker) => [marker.number, marker]));
  const outdated = ({ source }: StoredMarker): boolean => source?.cardId === card.id && (cells?.has(source.cell) ?? true);
  const markers = new Map(set.markers.filter((marker) => !outdated(marker)).map((marker) => [marker.number, marker]));
  const measuredAt = card.measuredAt ?? new Date().toISOString();
  card.cells.forEach((number, cell) => {
    const color = card.colors?.[cell];
    if (number === null || !color || !(cells?.has(cell) ?? true)) return;
    const rival = markers.get(number);
    if (rival && rival.measuredAt > measuredAt) return;
    const marker: StoredMarker = {
      number,
      name: card.names?.[cell] ?? known.get(number)?.name,
      lab: color.lab,
      rgb: color.rgb,
      enabled: known.get(number)?.enabled ?? true,
      measuredAt,
      source: { cardId: card.id, cell },
      quality: color.flags,
    };
    markers.set(number, marker);
  });
  return { ...putCard(set, card), markers: [...markers.values()].sort((a, b) => a.number - b.number) };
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
