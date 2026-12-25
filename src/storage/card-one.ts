/**
 * Раскладка первой карточки (ТЗ, приложение А). Номер «Black Coffee» закрыт кляксой, поэтому неизвестен.
 * Десятый образец подписан 390, но закрашен другим маркером: номера здесь нет, чтобы съёмка не записала чужой цвет.
 */
import type { CardLayout } from './types.ts';

export const CARD_ONE_ID = 'card-1';
export const DEFAULT_ROWS = 6;
export const DEFAULT_COLS = 12;

const CELLS: (number | null)[] = [
  [323, 332, 177, 250, 172, 380, 234, 345, 219, null, 170, 203],
  [182, 169, 168, 275, 306, 188, 322, 290, 189, 366, null, 324],
  Array.from({ length: 48 }, (_, i) => 112 + i),
].flat();

/** Свободное название для ещё одной карточки. */
export function nextCardTitle(cards: readonly CardLayout[]): string {
  let n = 1;
  while (cards.some(({ title }) => title === `Карточка ${n}`)) n++;
  return `Карточка ${n}`;
}

export const cardOneLayout = (): CardLayout => ({
  id: CARD_ONE_ID,
  title: 'Карточка 1',
  rows: DEFAULT_ROWS,
  cols: DEFAULT_COLS,
  cells: [...CELLS],
  confirmed: true,
});
