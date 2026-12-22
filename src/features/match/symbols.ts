/** Значки легенды: сколько бы их ни стало, уже введённые не теряются. */
import { defaultSymbols } from '../../core/index.ts';

const KNOWN = defaultSymbols(120);

/** Так модуль распознавания помечает подпись, которую не смог прочитать. */
const UNREAD = '?';
export const isUnread = (symbol: string): boolean => symbol === UNREAD;

/** Привести список значков к новой длине. Недостающие продолжают обычный порядок. */
export function fitSymbols(symbols: readonly string[], count: number): string[] {
  if (symbols.length >= count) return symbols.slice(0, count);
  const result = [...symbols];
  // Счёт продолжаем от последнего обычного значка, даже если за ним стоят нечитаемые.
  const last = result.map((symbol) => KNOWN.includes(symbol)).lastIndexOf(true);
  let next = last < 0 ? 0 : KNOWN.indexOf(result[last]) + result.length - last;
  while (result.length < count) {
    while (next < KNOWN.length && result.includes(KNOWN[next])) next++;
    result.push(KNOWN[next] ?? String(result.length + 1));
    next++;
  }
  return result;
}

/** Обычные значки, которые идут после данного. null — значок не из обычного порядка. */
export function following(symbol: string, count: number): string[] | null {
  const start = KNOWN.indexOf(symbol);
  return start < 0 ? null : KNOWN.slice(start + 1, start + 1 + count);
}

/** Значки, которые встречаются больше одного раза. */
export const repeated = (symbols: readonly string[]): string[] => [
  ...new Set(symbols.filter((symbol, i) => !isUnread(symbol) && symbols.indexOf(symbol) !== i)),
];
