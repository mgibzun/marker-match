/**
 * Демонстрация без ключа: адрес с ?demo=1.
 * Вместо Claude API подставляются примерные рамка и сетка для двух фото из samples/
 * (координаты из scripts/core-report.ts) и для рисованного образца (demo-picture.ts).
 * Данные живут в отдельной базе (src/storage/db.ts).
 */
import { AiError } from '../ai/index.ts';
import type { AiUsage, CardRecognition, LegendRecognition, ReferenceRecognition, SmartMatchRequest, SmartMatchResult } from '../ai/index.ts';
import { defaultSymbols } from '../core/index.ts';
import type { RasterImage } from '../core/index.ts';
import { cardOneLayout } from '../storage/card-one.ts';
import { DEMO_SYMBOLS } from './demo-book.ts';
import { DEMO_FRAMES, DEMO_SIZE, rough } from './demo-picture.ts';

export const isDemo = new URLSearchParams(location.search).get('demo') === '1';

export const DEMO_PAGE = './samples/page-05-princesses.webp';
export const DEMO_CARD = './samples/painted-card-1.webp';

const usage: AiUsage = { model: 'демонстрация', requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

/** Ответ приходит не сразу, чтобы был виден индикатор и работала отмена. */
function pause(signal?: AbortSignal, ms = 700): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new AiError('aborted', 'отменено'));
    });
  });
}

export async function demoLegend(image: RasterImage, signal?: AbortSignal): Promise<LegendRecognition> {
  await pause(signal);
  if (image.width !== 1280 || image.height !== 960) throw new AiError('other', 'демонстрация знает только образец страницы');
  return {
    strip: [
      { x: 1060, y: 760 },
      { x: 1060, y: 200 },
      { x: 1120, y: 200 },
      { x: 1120, y: 760 },
    ],
    // Один нечитаемый значок, чтобы было видно, как он выглядит и правится.
    symbols: defaultSymbols(23).map((symbol, i) => (i === 6 ? '?' : symbol)),
    usage,
  };
}

export async function demoReference(image: RasterImage, signal?: AbortSignal): Promise<ReferenceRecognition> {
  await pause(signal);
  if (image.width !== DEMO_SIZE.width || image.height !== DEMO_SIZE.height) throw new AiError('other', 'демонстрация знает только рисованный образец');
  return { picture: rough(DEMO_FRAMES.picture, 6), strip: rough(DEMO_FRAMES.strip, 5), symbols: [...DEMO_SYMBOLS], usage };
}

/** Вместо Claude: у трёх самых заметных цветов берётся второй кандидат, остальное не меняется. */
export async function demoSmart({ items, unique }: SmartMatchRequest, signal?: AbortSignal): Promise<SmartMatchResult> {
  await pause(signal, 3000);
  const taken = new Set(items.map(({ current }) => current));
  const wide = [...items].sort((a, b) => b.share - a.share).slice(0, 3);
  const picks = items.map((item) => {
    const other = item.candidates.find(({ markerNumber }) => markerNumber !== item.current && !(unique && taken.has(markerNumber)));
    const keep = item.locked ?? item.current ?? item.candidates[0].markerNumber;
    if (item.locked !== null || !other || !wide.includes(item)) return { symbol: item.symbol, markerNumber: keep, reason: '' };
    taken.add(other.markerNumber);
    return { symbol: item.symbol, markerNumber: other.markerNumber, reason: 'Пример причины: этот цвет занимает много места и так спокойнее соседствует с остальными.' };
  });
  return { picks, note: 'Это демонстрация: вместо Claude ответ подставлен. Изменены три самых заметных цвета.', usage };
}

export async function demoCard(image: RasterImage, signal?: AbortSignal): Promise<CardRecognition> {
  await pause(signal);
  if (image.width !== 960 || image.height !== 1280) throw new AiError('other', 'демонстрация знает только образец карточки');
  const { rows, cols, cells } = cardOneLayout();
  return {
    grid: {
      rows,
      cols,
      corners: [
        { x: 85, y: 544 },
        { x: 886, y: 542 },
        { x: 884, y: 850 },
        { x: 82, y: 852 },
      ],
    },
    // Пара сомнительных номеров, чтобы было видно, как они выглядят и правятся.
    cells: cells.map((number, i) => ({ number: i === 3 ? 256 : number, name: null, unsure: number === null || i === 3 })),
    usage,
  };
}
