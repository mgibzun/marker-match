/**
 * Автоматический поиск полоски и карточки через модуль src/ai.
 * Никогда не бросает: если не вышло, возвращает причину словами, и экран переходит к ручной разметке.
 */
import { AiError, recognizeCard, recognizeLegend } from '../../ai/index.ts';
import type { AiContext, AiErrorKind, CardRecognition, LegendRecognition } from '../../ai/index.ts';
import { demoCard, demoLegend, isDemo } from '../../app/demo.ts';
import { loadKey, loadSettings, saveSettings } from '../../storage/settings.ts';
import { now } from '../../storage/types.ts';
import { busy } from '../../ui/sheet.ts';
import { encodeJpeg } from './load.ts';
import type { Photo } from './load.ts';

export interface Attempt<T> {
  value: T | null;
  /** Почему не вышло. null — вышло или пользователь сам отменил. */
  reason: string | null;
}

const FAILED = 'Автоматически разобрать это фото не получилось.';
const NOT_FOUND = {
  legend: 'Найти полоску с цветами на этом фото не получилось. Покажите её сами или снимите крупнее.',
  card: 'Найти образцы на этом фото не получилось. Покажите их сами или снимите карточку целиком.',
};

/** Пусто — берём текст самой ошибки: модуль распознавания пишет его по-русски и для человека. */
const REASONS: Partial<Record<AiErrorKind, string>> = {
  'no-key': 'Автоматический поиск не подключён: для него нужен ключ в настройках.',
  auth: 'Ключ в настройках не подходит, поэтому автоматический поиск не сработал.',
  network: 'Нет связи с интернетом, поэтому автоматический поиск не сработал.',
  refusal: FAILED,
  'bad-output': FAILED,
};

function reasonOf(error: unknown, what: 'legend' | 'card'): string {
  if (!(error instanceof AiError)) return FAILED;
  return error.kind === 'not-found' ? NOT_FOUND[what] : (REASONS[error.kind] ?? error.message);
}

export const hasKey = (): boolean => isDemo || loadKey() !== '';

async function attempt<T extends LegendRecognition | CardRecognition>(
  what: 'legend' | 'card',
  text: string,
  run: (context: AiContext) => Promise<T>,
): Promise<Attempt<T>> {
  if (!hasKey()) return { value: null, reason: reasonOf(new AiError('no-key', ''), what) };
  const abort = new AbortController();
  const context: AiContext = {
    settings: { apiKey: loadKey(), model: loadSettings().model },
    encodeJpeg,
    signal: abort.signal,
  };
  try {
    const value = await busy(text, () => run(context), { label: 'Показать вручную', run: () => abort.abort() });
    if (!isDemo) saveSettings({ lastUsage: { what, at: now(), usage: value.usage } });
    return { value, reason: null };
  } catch (error) {
    // Запросы до ошибки или отмены тоже стоили денег.
    if (!isDemo && error instanceof AiError && error.usage) {
      saveSettings({ lastUsage: { what, at: now(), usage: error.usage, failed: true } });
    }
    if (abort.signal.aborted) return { value: null, reason: null };
    // Только вид и текст ошибки: ни ключа, ни фото в журнал не пишем.
    console.warn('Распознавание не удалось:', error instanceof Error ? `${error.name}: ${error.message}` : 'неизвестная ошибка');
    return { value: null, reason: reasonOf(error, what) };
  }
}

export const findLegend = (photo: Photo): Promise<Attempt<LegendRecognition>> =>
  attempt('legend', 'Ищу полоску с цветами и читаю значки…', (context) =>
    isDemo ? demoLegend(photo.image, context.signal) : recognizeLegend(photo.image, context),
  );

export const findCard = (photo: Photo): Promise<Attempt<CardRecognition>> =>
  attempt('card', 'Ищу образцы и читаю номера. Это может занять минуту…', (context) =>
    isDemo ? demoCard(photo.image, context.signal) : recognizeCard(photo.image, context),
  );
