/** Одна операция распознавания: модель, транспорт, отмена, расход и общий порядок вопроса с картинкой. */
import type { RasterImage } from '../core/types.ts';
import { InvalidAnswer } from './answer.ts';
import type { ImageLimits, Size } from './image.ts';
import { FALLBACK_BETA, imageLimits, supportsEffort, supportsFallbacks, UsageMeter } from './models.ts';
import { aborted, createTransport } from './transport.ts';
import type { Effort, ImageBlock, MessageRequest, MessageResponse, TextBlock, Transport } from './transport.ts';
import { AiError, DEFAULT_MODEL } from './types.ts';
import type { AiContext, AiSettings, JpegEncoder } from './types.ts';

/** Шкала canvas, 0..1. Сильное сжатие портит мелкий текст. */
const JPEG_QUALITY = 0.9;
/** Ответы короткие (до ~1500 токенов), остальное — запас на рассуждения модели. */
const MAX_TOKENS = 16_000;
/** Сколько раз задать вопрос, если ответ не прошёл схему или проверку. */
const ATTEMPTS = 2;

export interface Session {
  readonly model: string;
  readonly limits: ImageLimits;
  readonly transport: Transport;
  readonly meter: UsageMeter;
  readonly encodeJpeg: JpegEncoder;
  readonly signal?: AbortSignal;
  /** Одна глубина рассуждений на все запросы вместо выбранных в модуле. Для scripts/ai-try.ts. */
  readonly effort?: Effort;
}

export function createSession({ settings, encodeJpeg, signal }: AiContext, effort?: Effort): Session {
  const model = modelOf(settings);
  return {
    model,
    limits: imageLimits(model),
    transport: createTransport(settings.apiKey),
    meter: new UsageMeter(model),
    encodeJpeg,
    signal,
    effort,
  };
}

/**
 * Выполняет операцию целиком. К её ошибке добавляет расход: запросы, на которые успел прийти ответ, уже оплачены.
 * Прерванный запрос в расход не входит: сколько он стоил, неизвестно.
 */
export async function operate<T>(context: AiContext, work: (session: Session) => Promise<T>): Promise<T> {
  const session = createSession(context);
  try {
    return await work(session);
  } catch (error) {
    const usage = session.meter.total();
    if (!(error instanceof AiError) || !usage.requests) throw error;
    throw new AiError(error.kind, error.message, { cause: error.cause, usage });
  }
}

export const modelOf = (settings: AiSettings): string => settings.model.trim() || DEFAULT_MODEL;

export interface Shown {
  image: RasterImage;
  /** Подпись перед картинкой. Нужна, когда их несколько. */
  caption?: string;
}

export interface Question<T> {
  /** Уже нужного размера. Координаты в ответе — пиксели первого изображения. */
  images: [Shown, ...Shown[]];
  prompt: string;
  schema: object;
  effort: Effort;
  /** Проверяет и разбирает ответ. Бросает InvalidAnswer. */
  read(answer: unknown, size: Size): T;
}

export async function ask<T>(session: Session, question: Question<T>): Promise<T> {
  const { images, prompt, schema, effort, read } = question;
  const { model, signal } = session;
  if (signal?.aborted) throw aborted();
  const content: (ImageBlock | TextBlock)[] = [];
  for (const { image, caption } of images) {
    if (caption) content.push({ type: 'text', text: caption });
    const data = await encode(session, image);
    if (signal?.aborted) throw aborted();
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data },
      transformations: { oversized_image: 'error' },
    });
  }
  content.push({ type: 'text', text: prompt });

  const body: MessageRequest = {
    model,
    max_tokens: MAX_TOKENS,
    messages: [{ role: 'user', content }],
    output_config: { format: { type: 'json_schema', schema } },
  };
  if (supportsEffort(model)) body.output_config.effort = session.effort ?? effort;
  const betas: string[] = [];
  if (supportsFallbacks(model)) {
    body.fallbacks = 'default';
    betas.push(FALLBACK_BETA);
  }

  let reason = '';
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (reason) body.messages = [{ role: 'user', content: [...content, { type: 'text', text: retryNote(reason) }] }];
    const response = await session.transport.createMessage(body, { betas, signal });
    session.meter.add(response);
    try {
      return read(answerOf(response), images[0].image);
    } catch (error) {
      if (!(error instanceof InvalidAnswer)) throw error;
      reason = error.message;
    }
  }
  throw new AiError('bad-output', `Ответ модели не прошёл проверку (${reason}).`);
}

/** Модель не видит своего прошлого ответа, поэтому ей достаточно знать, что в нём было не так. */
const retryNote = (reason: string): string =>
  `An earlier answer to this question was rejected by an automatic check. The check said, in Russian: "${reason}". Answer again and avoid this problem.`;

async function encode({ encodeJpeg }: Session, image: RasterImage): Promise<string> {
  try {
    return await encodeJpeg(image, JPEG_QUALITY);
  } catch (cause) {
    throw new AiError('other', 'Не удалось подготовить фото к отправке.', { cause });
  }
}

/** Сначала причина остановки и только потом содержимое: при отказе и обрыве JSON неполный. */
function answerOf({ stop_reason, stop_details, content }: MessageResponse): unknown {
  switch (stop_reason) {
    case 'end_turn':
      break;
    case 'refusal': {
      const category = stop_details?.category ? ` (категория ${stop_details.category})` : '';
      throw new AiError('refusal', `Модель отказалась обработать это фото${category}.`);
    }
    case 'max_tokens':
      // Повтор того же запроса упёрся бы в тот же предел.
      throw new AiError('bad-output', 'Ответ модели оборвался: достигнут предел длины.');
    case 'schema_enforcement_failed':
      throw new InvalidAnswer('ответ не соответствует схеме');
    default:
      throw new AiError('bad-output', `Модель остановилась раньше времени (${stop_reason ?? 'причина не указана'}).`);
  }
  // Ответ — последний текстовый блок: перед ним могут стоять рассуждения и отметка о смене модели.
  const text = content?.filter((block) => block.type === 'text').at(-1)?.text;
  if (!text) throw new InvalidAnswer('пустой ответ');
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidAnswer('ответ не разбирается как JSON');
  }
}
