/** Что модуль знает о моделях: пределы изображения, поддержка параметров, цены. */
import type { ImageLimits } from './image.ts';
import type { MessageResponse, TokenCounts } from './transport.ts';
import type { AiUsage } from './types.ts';

interface ModelFacts {
  /** Доллары за миллион токенов: вход, выход. */
  price: [number, number];
  /** Есть серверная замена модели при отказе (параметр fallbacks). */
  fallbacks?: true;
  /** Параметр output_config.effort вызывает ошибку. */
  noEffort?: true;
}

/** Цены Claude API на 10.12.2026. Модели нет в таблице — стоимость неизвестна, остальное работает. */
const MODELS: Record<string, ModelFacts> = {
  'claude-fable-5-2': { price: [8, 40], fallbacks: true },
  'claude-fable-5-1': { price: [10, 50], fallbacks: true },
  'claude-fable-5': { price: [10, 50], fallbacks: true },
  'claude-opus-5-6': { price: [4, 20], fallbacks: true },
  'claude-opus-5-5': { price: [4, 20], fallbacks: true },
  'claude-opus-5': { price: [5, 25], fallbacks: true },
  'claude-opus-4-8': { price: [5, 25] },
  'claude-opus-4-7': { price: [5, 25] },
  'claude-opus-4-6': { price: [5, 25] },
  'claude-sonnet-5-6': { price: [2, 10], fallbacks: true },
  'claude-sonnet-5-5': { price: [2, 10], fallbacks: true },
  'claude-sonnet-5': { price: [2, 10] },
  'claude-sonnet-4-6': { price: [3, 15] },
  // Цена для запросов до 100 тысяч токенов, здесь они всегда меньше.
  'claude-haiku-5-5': { price: [0.1, 0.5] },
  'claude-haiku-4-5': { price: [1, 5], noEffort: true },
};

/** Бета, без которой fallbacks: 'default' не принимается. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const HIGH_RESOLUTION: ImageLimits = { maxEdge: 2576, maxTokens: 4784 };
const STANDARD: ImageLimits = { maxEdge: 1568, maxTokens: 1568 };

/** Высокое разрешение — у моделей 4.7 и новее. Незнакомое имя считаем новой моделью. */
export function imageLimits(model: string): ImageLimits {
  const version = /-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (!version) return HIGH_RESOLUTION;
  return Number(version[1]) + Number(version[2] ?? 0) / 100 >= 4.07 ? HIGH_RESOLUTION : STANDARD;
}

export const supportsFallbacks = (model: string): boolean => facts(model)?.fallbacks === true;
export const supportsEffort = (model: string): boolean => facts(model)?.noEffort !== true;

/** Имя может прийти с датой выпуска: claude-haiku-4-5-20251001. */
function facts(model: string): ModelFacts | undefined {
  const id = model.replace(/-\d{8}$/, '');
  return Object.hasOwn(MODELS, id) ? MODELS[id] : undefined;
}

/** Копит расход по всем запросам одной операции. */
export class UsageMeter {
  readonly model: string;
  private requests = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private costUsd: number | null = 0;

  constructor(model: string) {
    this.model = model;
  }

  add(response: MessageResponse): void {
    this.requests++;
    const { usage } = response;
    if (!usage) return;
    // Когда отвечала запасная модель, верхний уровень описывает только её. Все попытки — в iterations.
    const attempts = usage.iterations?.length ? usage.iterations : [{ ...usage, model: response.model }];
    for (const attempt of attempts) this.addAttempt(attempt, attempt.model ?? response.model ?? this.model);
  }

  private addAttempt(counts: TokenCounts, model: string): void {
    // Кэш промптов модуль не включает: эти поля нулевые и учтены на случай, если сервер их пришлёт.
    const cached = (counts.cache_creation_input_tokens ?? 0) + (counts.cache_read_input_tokens ?? 0);
    const input = (counts.input_tokens ?? 0) + cached;
    const output = counts.output_tokens ?? 0;
    this.inputTokens += input;
    this.outputTokens += output;
    const price = facts(model)?.price;
    if (!price) this.costUsd = null;
    else if (this.costUsd !== null) this.costUsd += (input * price[0] + output * price[1]) / 1e6;
  }

  total(): AiUsage {
    const { model, requests, inputTokens, outputTokens, costUsd } = this;
    return { model, requests, inputTokens, outputTokens, costUsd };
  }
}
