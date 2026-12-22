/**
 * Демонстрация без ключа: адрес с ?demo=1.
 * Вместо Claude API подставляются примерные рамка и сетка для двух фото из samples/
 * (координаты из scripts/core-report.ts). Данные живут в отдельной базе (src/storage/db.ts).
 */
import { AiError } from '../ai/index.ts';
import type { AiUsage, CardRecognition, LegendRecognition } from '../ai/index.ts';
import { defaultSymbols } from '../core/index.ts';
import type { RasterImage } from '../core/index.ts';
import { cardOneLayout } from '../storage/card-one.ts';

export const isDemo = new URLSearchParams(location.search).get('demo') === '1';

export const DEMO_PAGE = './samples/page-05-princesses.webp';
export const DEMO_CARD = './samples/painted-card-1.webp';

const usage: AiUsage = { model: 'демонстрация', requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

/** Ответ приходит не сразу, чтобы был виден индикатор и работала отмена. */
function pause(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 700);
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
