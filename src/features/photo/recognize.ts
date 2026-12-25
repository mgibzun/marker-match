/**
 * Автоматический поиск полоски и карточки через модуль src/ai.
 * Никогда не бросает: если не вышло, возвращает причину словами, и экран переходит к ручной разметке.
 */
import { AiError, chooseMarkers, recognizeCard, recognizeLegend, recognizeReference } from '../../ai/index.ts';
import type {
  AiContext,
  AiErrorKind,
  AiUsage,
  CardRecognition,
  LegendRecognition,
  ReferenceRecognition,
  SmartMatchRequest,
  SmartMatchResult,
} from '../../ai/index.ts';
import { demoCard, demoLegend, demoReference, demoSmart, isDemo } from '../../app/demo.ts';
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
  reference: 'Найти картинку с полоской цветов на этом фото не получилось. Покажите их сами или снимите так, чтобы и картинка, и полоска были видны целиком.',
};

type What = keyof typeof NOT_FOUND;

/** Пусто — берём текст самой ошибки: модуль распознавания пишет его по-русски и для человека. */
const REASONS: Partial<Record<AiErrorKind, string>> = {
  'no-key': 'Автоматический поиск не подключён: для него нужен ключ в настройках.',
  auth: 'Ключ в настройках не подходит, поэтому автоматический поиск не сработал.',
  network: 'Нет связи с интернетом, поэтому автоматический поиск не сработал.',
  refusal: FAILED,
  'bad-output': FAILED,
};

function reasonOf(error: unknown, what: What): string {
  if (!(error instanceof AiError)) return FAILED;
  return error.kind === 'not-found' ? NOT_FOUND[what] : (REASONS[error.kind] ?? error.message);
}

export const hasKey = (): boolean => isDemo || loadKey() !== '';

const contextOf = (signal: AbortSignal): AiContext => ({
  settings: { apiKey: loadKey(), model: loadSettings().model },
  encodeJpeg,
  signal,
});

/** Только вид и текст ошибки: ни ключа, ни фото в журнал не пишем. */
const log = (error: unknown): void =>
  console.warn('Claude не ответил как нужно:', error instanceof Error ? `${error.name}: ${error.message}` : 'неизвестная ошибка');

async function attempt<T extends LegendRecognition | CardRecognition | ReferenceRecognition>(
  what: What,
  text: string,
  run: (context: AiContext) => Promise<T>,
): Promise<Attempt<T>> {
  if (!hasKey()) return { value: null, reason: reasonOf(new AiError('no-key', ''), what) };
  const abort = new AbortController();
  try {
    const value = await busy(text, () => run(contextOf(abort.signal)), { label: 'Показать вручную', run: () => abort.abort() });
    if (!isDemo) saveSettings({ lastUsage: { what, at: now(), usage: value.usage } });
    return { value, reason: null };
  } catch (error) {
    // Запросы до ошибки или отмены тоже стоили денег.
    if (!isDemo && error instanceof AiError && error.usage) {
      saveSettings({ lastUsage: { what, at: now(), usage: error.usage, failed: true } });
    }
    if (abort.signal.aborted) return { value: null, reason: null };
    log(error);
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

export const findReference = (photo: Photo): Promise<Attempt<ReferenceRecognition>> =>
  attempt('reference', 'Ищу картинку и её полоску с цветами…', (context) =>
    isDemo ? demoReference(photo.image, context.signal) : recognizeReference(photo.image, context),
  );

/* ---------- Умный подбор ---------- */

const SMART_REASONS: Partial<Record<AiErrorKind, string>> = {
  'no-key': 'для умного нужен ключ Claude API в настройках.',
  auth: 'ключ в настройках не подходит.',
  network: 'нет связи с интернетом.',
  refusal: 'Claude не стал подбирать цвета для этой картинки.',
  'bad-output': 'Claude ответил непонятно.',
};

/** Почему умный подбор не сработал: продолжение фразы «Показан обычный подбор: …». */
const smartReason = (error: unknown): string =>
  error instanceof AiError ? (SMART_REASONS[error.kind] ?? error.message.replace(/^./, (letter) => letter.toLowerCase())) : 'умный не получился.';

/** Почему умный подбор сейчас и запускать незачем. null — можно. */
export function smartObstacle(): { reason: string; noKey: boolean } | null {
  if (!hasKey()) return { reason: smartReason(new AiError('no-key', '')), noKey: true };
  if (!isDemo && !navigator.onLine) return { reason: smartReason(new AiError('network', '')), noKey: false };
  return null;
}

function countSmart(usage: AiUsage, failed: boolean): void {
  const { count = 0, totalUsd = 0 } = loadSettings().smartUsage ?? {};
  saveSettings({ smartUsage: { at: now(), usage, failed: failed || undefined, count: count + 1, totalUsd: totalUsd + (usage.costUsd ?? 0) } });
}

/** Спросить Claude о маркерах. Экран не закрывает: пока идёт ответ, показан обычный подбор. */
export async function askSmart(request: SmartMatchRequest, signal: AbortSignal): Promise<Attempt<SmartMatchResult>> {
  try {
    const value = isDemo ? await demoSmart(request, signal) : await chooseMarkers(request, contextOf(signal));
    if (!isDemo) countSmart(value.usage, false);
    return { value, reason: null };
  } catch (error) {
    if (!isDemo && error instanceof AiError && error.usage) countSmart(error.usage, true);
    if (signal.aborted) return { value: null, reason: null };
    log(error);
    return { value: null, reason: smartReason(error) };
  }
}
