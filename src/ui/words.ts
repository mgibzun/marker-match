/** Все пояснения человеческими словами: совпадение, качество съёмки, даты, склонения. */
import { matchPercent } from '../core/index.ts';
import type { QualityFlag, Rgb } from '../core/index.ts';

/** plural(5, 'маркер', 'маркера', 'маркеров') → '5 маркеров'. */
export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const units = n % 10;
  const word = tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
  return `${n} ${word}`;
}

export type MatchGrade = 'great' | 'good' | 'fair' | 'poor';

/** Градации ТЗ FR-19. */
export function gradeOf(deltaE: number): { percent: number; grade: MatchGrade; word: string } {
  const percent = matchPercent(deltaE);
  if (percent >= 94) return { percent, grade: 'great', word: 'отлично' };
  if (percent >= 88) return { percent, grade: 'good', word: 'хорошо' };
  if (percent >= 80) return { percent, grade: 'fair', word: 'заметная разница' };
  return { percent, grade: 'poor', word: 'близкого нет' };
}

const PAPER_ADVICE: Partial<Record<QualityFlag, string>> = {
  'white-clipped': 'Бумага на фото пересвечена. Лучше переснять без вспышки и прямого солнца: цвета могут сбиться.',
  'white-dark': 'На фото темновато. Лучше переснять у окна при дневном свете.',
  'white-cast': 'Бумага на фото желтит или синит, скорее всего от лампы. Лучше переснять при дневном свете.',
};

/**
 * Замечания к съёмке одним списком. Замечание о бумаге показываем, если оно касается хотя бы
 * каждого пятого цвета; о бликах — с перечислением, где именно.
 */
export function qualityNotes(items: { name: string; flags: readonly QualityFlag[] }[]): string[] {
  const notes: string[] = [];
  for (const [flag, advice] of Object.entries(PAPER_ADVICE)) {
    const hits = items.filter((item) => item.flags.includes(flag as QualityFlag)).length;
    if (hits > 0 && hits >= items.length / 5) notes.push(advice);
  }
  const glare = items.filter((item) => item.flags.includes('glare')).map((item) => item.name);
  if (glare.length) {
    notes.push(
      `${items.length > 1 ? `Блик: ${glare.join(', ')}.` : 'На краске блик.'} Цвет получился светлее настоящего, маркер может подобраться не тот. Лучше переснять без прямого света.`,
    );
  }
  const uneven = items.filter((item) => item.flags.includes('uneven') && !item.flags.includes('glare')).map((item) => item.name);
  if (uneven.length && items.length === 1) notes.push('Цвет неровный: мог попасть блик или соседняя краска. Лучше измерить ещё раз.');
  else if (uneven.length > items.length / 3) notes.push('На многих цветах блики или неровная краска. Попробуйте снять чуть под другим углом.');
  else if (uneven.length) notes.push(`Блик или неровный цвет: ${uneven.join(', ')}. Проверьте, что там всё верно.`);
  return notes;
}

/** Цена и время умного подбора по замеру на странице из книги с моделью Opus 5.6. */
export const SMART_COST = 'около 10–12 центов и полминуты';

export const css = (rgb: Rgb): string => `rgb(${rgb.join(' ')})`;

/** Чёрная или белая надпись лучше видна на этом цвете. */
export function inkOn([r, g, b]: Rgb): string {
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#2b2520' : '#ffffff';
}

const DAY = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' });
const DAY_YEAR = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });

/** «сегодня в 14:05», «22 декабря», «3 мая 2025 г.» */
export function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return `сегодня в ${TIME.format(date)}`;
  return (date.getFullYear() === today.getFullYear() ? DAY : DAY_YEAR).format(date);
}

/** Номера по возрастанию подряд идущими отрезками: «1–3, 7, 10–12». */
export function ranges(numbers: readonly number[]): string {
  const parts: [number, number][] = [];
  for (const n of numbers) {
    const last = parts[parts.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else parts.push([n, n]);
  }
  return parts.map(([from, to]) => (from === to ? `${from}` : to === from + 1 ? `${from}, ${to}` : `${from}–${to}`)).join(', ');
}

/** «3, 5 и 7» */
export function listed(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} и ${items[items.length - 1]}`;
}
