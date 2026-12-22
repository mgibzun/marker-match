/**
 * Единственное место, где выполняются HTTP-запросы к Claude API.
 *
 * Официальный SDK установить нельзя (реестр npm недоступен, ТЗ 8.1), поэтому здесь fetch.
 * Интерфейс Transport повторяет вызовы SDK, и его можно заменить без правок остального кода:
 *   createMessage(body, { betas, signal }) → client.beta.messages.create({ ...body, betas }, { signal })
 *   retrieveModel(id, { signal })          → client.models.retrieve(id, undefined, { signal })
 * SDK сам делает то, что ниже написано руками: повторы, ожидание по retry-after, предел времени.
 *
 * Ключ уходит только в заголовок запроса. В тексты и причины ошибок он не попадает.
 */
import { AiError } from './types.ts';

const BASE_URL = 'https://api.anthropic.com';
const API_VERSION = '2026-10-21';
/** Предел на одну попытку: ответ без потоковой передачи приходит целиком. */
const TIMEOUT_MS = 180_000;
/** Как в SDK: до двух повторов, пауза 0,5–8 с. */
const MAX_RETRIES = 2;
const FIRST_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** Если сервер просит ждать дольше, человеку с телефоном в руках полезнее сразу увидеть ошибку. */
const MAX_RETRY_AFTER_MS = 30_000;

/* ---------- Формат Messages API: только то, чем пользуется модуль ---------- */

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: 'image/jpeg'; data: string };
  /** error — отказ вместо незаметного уменьшения на сервере, которое сдвинуло бы координаты. */
  transformations: { oversized_image: 'error' };
}
export interface TextBlock {
  type: 'text';
  text: string;
}

export interface MessageRequest {
  model: string;
  max_tokens: number;
  messages: { role: 'user'; content: (ImageBlock | TextBlock)[] }[];
  output_config: {
    effort?: Effort;
    format: { type: 'json_schema'; schema: object };
  };
  fallbacks?: 'default';
}

export interface TokenCounts {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** Ответ сервера. Поля необязательные: ему не доверяем, пока не проверили. */
export interface MessageResponse {
  model?: string;
  content?: { type: string; text?: string }[];
  stop_reason?: string | null;
  stop_details?: { category?: string | null; explanation?: string | null } | null;
  usage?: TokenCounts & {
    /** По записи на каждую попытку, когда включён fallbacks. */
    iterations?: (TokenCounts & { model?: string | null })[] | null;
  };
}

export interface Transport {
  createMessage(body: MessageRequest, options: { betas: string[]; signal?: AbortSignal }): Promise<MessageResponse>;
  /** Проверяет и ключ, и доступность модели. Бесплатно: модель не запускается. */
  retrieveModel(id: string, options: { signal?: AbortSignal }): Promise<void>;
}

/* ---------- Реализация на fetch ---------- */

export function createTransport(apiKey: string): Transport {
  const key = checkedKey(apiKey);
  return {
    async createMessage(body, { betas, signal }) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (betas.length) headers['anthropic-beta'] = betas.join(',');
      const init = { method: 'POST', headers, body: JSON.stringify(body) };
      return (await send(key, '/v1/messages', init, signal)) as MessageResponse;
    },
    async retrieveModel(id, { signal }) {
      await send(key, `/v1/models/${encodeURIComponent(id)}`, { method: 'GET', headers: {} }, signal);
    },
  };
}

/**
 * Символы, недопустимые в заголовке, отсекаются до fetch: он бросил бы ошибку,
 * в тексте которой целиком стоит значение заголовка, то есть ключ.
 */
function checkedKey(apiKey: string): string {
  const key = apiKey.trim();
  if (!key) throw new AiError('no-key', 'Ключ Claude API не задан.');
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new AiError('auth', 'В ключе Claude API есть пробелы или посторонние символы. Скопируйте его заново.');
  }
  return key;
}

interface RequestParts {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

async function send(key: string, path: string, parts: RequestParts, signal?: AbortSignal): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const outcome = await attemptOnce(key, path, parts, signal);
    if ('value' in outcome) return outcome.value;
    if (attempt >= MAX_RETRIES || outcome.retryAfterMs === null) throw outcome.error;
    const backoff = Math.min(FIRST_DELAY_MS * 2 ** attempt, MAX_DELAY_MS) * (0.75 + Math.random() * 0.25);
    await pause(outcome.retryAfterMs ?? backoff, signal);
  }
}

type Outcome =
  | { value: unknown }
  /** retryAfterMs: null — повторять бесполезно, undefined — пауза на усмотрение клиента. */
  | { error: AiError; retryAfterMs: number | null | undefined };

async function attemptOnce(key: string, path: string, parts: RequestParts, signal?: AbortSignal): Promise<Outcome> {
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(BASE_URL + path, {
      method: parts.method,
      headers: {
        ...parts.headers,
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: parts.body,
      signal: controller.signal,
      // При переадресации на другой сайт браузер отправил бы туда и x-api-key.
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw aborted();
    if (controller.signal.aborted) {
      // Повтор после трёх минут ожидания только удвоил бы его.
      return { error: new AiError('network', 'Claude API не ответил за три минуты.'), retryAfterMs: null };
    }
    const message = 'Нет связи с Claude API. Проверьте интернет и VPN.';
    return { error: new AiError('network', message, { cause: safeCause(error, key) }), retryAfterMs: undefined };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }

  const body = parseJson(text);
  if (response.ok) {
    if (isObject(body)) return { value: body };
    // Так отвечает не API, а посредник: страница входа в сеть, прокси.
    return { error: new AiError('network', 'Вместо Claude API ответил посторонний сервер.'), retryAfterMs: null };
  }
  const failure = readFailure(response.status, body, key);
  return { error: toAiError(failure), retryAfterMs: retryDelay(failure, response.headers) };
}

/* ---------- Ошибки API ---------- */

interface Failure {
  status: number;
  /** error.type из тела ответа. */
  type: string;
  /** error.details.error_code: уточняет причину внутри type. */
  code: string;
  message: string;
}

function readFailure(status: number, body: unknown, key: string): Failure {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const details = isObject(error.details) ? error.details : {};
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    status,
    type: text(error.type),
    code: text(details.error_code),
    message: redact(text(error.message), key).slice(0, 500),
  };
}

function toAiError({ status, type, code, message }: Failure): AiError {
  const suffix = message ? ` Ответ сервера: ${message}` : '';
  // Документированный случай: код 401, но ключ ни при чём. Отдельного error_code у него нет.
  if (status === 401 && message.startsWith('CORS requests are not allowed')) {
    return new AiError('other', 'Настройки организации в Claude Console запрещают запросы прямо из браузера.');
  }
  if (status === 401) return new AiError('auth', 'Claude API отклонил ключ: он неверный, отозван или просрочен.');
  if (status === 403) return new AiError('auth', `У ключа нет прав на этот запрос.${suffix}`);
  if (status === 402) return new AiError('other', `Не хватает средств или есть проблема с оплатой Claude API.${suffix}`);
  if (status === 404) return new AiError('other', `Модель недоступна для этого ключа.${suffix}`);
  if (status === 429 && code === 'enforced_spend_limit_reached') {
    return new AiError('rate-limit', 'Исчерпан месячный лимит расходов Claude API.');
  }
  if (status === 429) return new AiError('rate-limit', 'Слишком много запросов к Claude API. Повторите через минуту.');
  if (status === 529 || type === 'overloaded_error') {
    return new AiError('overloaded', 'Claude API перегружен. Повторите позже.');
  }
  if (status >= 500) return new AiError('other', `Сбой на стороне Claude API (код ${status}). Повторите позже.${suffix}`);
  return new AiError('other', `Claude API не принял запрос (код ${status}).${suffix}`);
}

/** Правила повторов из документации: x-should-retry важнее кода ответа. */
function retryDelay({ status, code }: Failure, headers: Headers): number | null | undefined {
  const should = headers.get('x-should-retry');
  const byStatus = status === 408 || status === 409 || status === 429 || status >= 500;
  if (should === 'false' || (should !== 'true' && !byStatus)) return null;
  if (code === 'enforced_spend_limit_reached') return null;
  const seconds = Number.parseFloat(headers.get('retry-after') ?? '');
  if (!(seconds >= 0)) return undefined;
  return seconds * 1000 > MAX_RETRY_AFTER_MS ? null : seconds * 1000;
}

/* ---------- Мелочи ---------- */

export function aborted(): AiError {
  return new AiError('aborted', 'Распознавание отменено.');
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const stop = (): void => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Исходную ошибку не отдаём как есть: в ней могут быть параметры запроса вместе с ключом. */
function safeCause(error: unknown, key: string): Error {
  const describe = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  const inner = error instanceof Error && error.cause !== undefined ? ` (${describe(error.cause)})` : '';
  return new Error(redact(describe(error) + inner, key));
}

function redact(text: string, key: string): string {
  return text.replaceAll(key, '[ключ]').replace(/sk-ant-[\w-]+/g, '[ключ]');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
