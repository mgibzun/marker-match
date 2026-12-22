/**
 * Контракт модуля распознавания через Claude API (ТЗ 5.6 и 8.1). Владелец файла — штаб.
 * Сессии этот файл не меняют. Если контракт мешает, напишите об этом в отчёте.
 *
 * Модуль возвращает только геометрию и текст. Цвета он не оценивает:
 * цвет всегда измеряет ядро по пикселям исходного фото.
 * Все координаты в результатах — пиксели ИСХОДНОГО изображения, переданного в функцию,
 * а не уменьшенной копии, отправленной в API.
 */
import type { CardGrid, Quad, RasterImage } from '../core/types.ts';

export const DEFAULT_MODEL = 'claude-opus-5-6';

export interface AiSettings {
  /** Ключ вводит пользователь. Модуль его не сохраняет и не пишет в журналы. */
  apiKey: string;
  model: string;
}

/**
 * Кодирование растра в JPEG, результат — base64 без префикса data:.
 * quality — по шкале canvas, от 0 до 1.
 * Зависит от платформы, поэтому передаётся снаружи: в браузере canvas, в Node внешний кодировщик.
 */
export type JpegEncoder = (image: RasterImage, quality: number) => Promise<string>;

export interface AiContext {
  settings: AiSettings;
  encodeJpeg: JpegEncoder;
  signal?: AbortSignal;
}

export interface AiUsage {
  model: string;
  /** Сколько запросов к API ушло на операцию. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Примерная стоимость в долларах. null, если цена модели неизвестна. */
  costUsd: number | null;
}

export interface LegendRecognition {
  /**
   * Примерная рамка полоски легенды. Сторона [0]→[1] идёт вдоль полоски в порядке чтения,
   * первый квадрат (значок «1») у точки [0]. Точность рамки не гарантируется: её уточняет ядро.
   */
  strip: Quad;
  /** Значки в порядке чтения, по одному на квадрат. Нечитаемый значок приходит как '?'. */
  symbols: string[];
  usage: AiUsage;
}

export interface CardCellRecognition {
  /** Номер маркера под образцом. null — не прочитан. */
  number: number | null;
  name: string | null;
  /** true — модель не уверена или значение не прошло проверку правдоподобия. */
  unsure: boolean;
}

export interface CardRecognition {
  /** Примерная сетка: центры угловых образцов, число строк и столбцов. Уточняет ядро. */
  grid: CardGrid;
  /** По строкам сверху вниз, в строке слева направо. Длина rows * cols. */
  cells: CardCellRecognition[];
  usage: AiUsage;
}

export type AiErrorKind =
  | 'no-key' // ключ не задан
  | 'auth' // ключ отклонён
  | 'network' // нет связи
  | 'rate-limit'
  | 'overloaded'
  | 'not-found' // на фото не найдена полоска легенды или сетка образцов: интерфейс предлагает ручную разметку
  | 'refusal' // модель отказалась отвечать
  | 'bad-output' // ответ не прошёл схему или проверку
  | 'aborted'
  | 'other';

export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** Расход на запросы, сделанные до ошибки. null, если запросов не было или расход неизвестен. */
  readonly usage: AiUsage | null;

  constructor(kind: AiErrorKind, message: string, options?: { cause?: unknown; usage?: AiUsage | null }) {
    super(message, options);
    this.name = 'AiError';
    this.kind = kind;
    this.usage = options?.usage ?? null;
  }
}

/* ---------- Функции, которые экспортирует src/ai/index.ts ---------- */

export interface AiApi {
  /** Найти полоску легенды на фото страницы и прочитать значки. Бросает AiError. */
  recognizeLegend(image: RasterImage, context: AiContext): Promise<LegendRecognition>;
  /** Найти сетку образцов на фото карточки, прочитать номера и названия. Бросает AiError. */
  recognizeCard(image: RasterImage, context: AiContext): Promise<CardRecognition>;
  /** Проверить ключ минимальным запросом. Бросает AiError вида 'auth', 'network' и т. д. */
  checkKey(settings: AiSettings, signal?: AbortSignal): Promise<void>;
}
