/** Общее для тестов распознавания: подменённый fetch, «модель», которая видит отправленные картинки, и рисованные фото. */
import type { TestContext } from 'node:test';
import type { MessageRequest } from '../../src/ai/transport.ts';
import type { AiContext, AiErrorKind } from '../../src/ai/types.ts';
import { AiError, DEFAULT_MODEL } from '../../src/ai/types.ts';
import type { Point, Quad, RasterImage, Rgb } from '../../src/core/types.ts';

export const KEY = 'sk-ant-api03-Secret_Value-42';

/* ---------- Подмена API ---------- */

export interface Call {
  url: string;
  init: RequestInit;
  headers: Headers;
  /** Разобранное тело. У GET-запросов его нет. */
  body: MessageRequest;
}
type Reply = (call: Call, index: number) => Response | Promise<Response>;

/** Подменяет fetch до конца теста. Возвращает список сделанных запросов. */
export function fakeApi(t: TestContext, reply: Reply): Call[] {
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const call: Call = { url, init, headers: new Headers(init.headers), body };
    calls.push(call);
    return reply(call, calls.length - 1);
  });
  return calls;
}

/** Успешный ответ Messages API, value — то, что написала модель. */
export function answer(value: unknown, extra: object = {}): Response {
  return Response.json({
    model: DEFAULT_MODEL,
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1000, output_tokens: 100 },
    ...extra,
  });
}

/** Ошибка API. По умолчанию просит повторить без паузы. */
export function failure(status: number, type: string, message = '', extra: { headers?: Record<string, string>; code?: string } = {}): Response {
  const details = extra.code ? { error_code: extra.code } : null;
  return Response.json({ type: 'error', error: { type, message, details } }, { status, headers: { 'retry-after': '0', ...extra.headers } });
}

/** Сервер молчит. Как настоящий fetch, прерывается только сигналом. */
export function silence({ init }: Call): Promise<Response> {
  return new Promise((_, reject) => {
    const stop = (): void => reject(new DOMException('This operation was aborted', 'AbortError'));
    if (init.signal?.aborted) stop();
    else init.signal?.addEventListener('abort', stop);
  });
}

/** Таймеры срабатывают сразу. Возвращает заказанные паузы, кроме предела времени на запрос. */
export function fastTimers(t: TestContext, { expireRequests = false } = {}): number[] {
  const pauses: number[] = [];
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms = 0) => {
    if (ms >= 60_000) return real(run, expireRequests ? 0 : ms);
    pauses.push(ms);
    return real(run, 0);
  });
  return pauses;
}

/** Проверка для assert.rejects: AiError нужного вида, текст подходит, ключа нигде нет. */
export function aiError(kind: AiErrorKind, message = /./): (error: unknown) => boolean {
  return (error) => {
    if (!(error instanceof AiError)) throw error;
    if (error.kind !== kind || !message.test(error.message)) throw new Error(`ждали ${kind} ${message}, получили ${error.kind}: ${error.message}`);
    if (everything(error).includes(KEY)) throw new Error('ключ попал в ошибку');
    return true;
  };
}

/** Всё, что можно прочитать из ошибки и её причин. */
export function everything(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return [error.name, error.message, error.stack, JSON.stringify(error, Object.getOwnPropertyNames(error)), everything(error.cause ?? '')].join('\n');
}

/* ---------- «Модель», которая видит картинку ---------- */

export interface Eyes {
  context: AiContext;
  /** Отправленные картинки по порядку. */
  images: RasterImage[];
  /** Картинка из запроса. */
  look(call: Call): RasterImage;
}

/** Вместо JPEG в запрос кладётся номер картинки, по нему «модель» достаёт сами пиксели. */
export function eyes(settings: Partial<AiContext['settings']> = {}, signal?: AbortSignal): Eyes {
  const images: RasterImage[] = [];
  return {
    images,
    context: {
      settings: { apiKey: KEY, model: DEFAULT_MODEL, ...settings },
      encodeJpeg: async (image) => String(images.push(image) - 1),
      signal,
    },
    look: ({ body }) => {
      const block = body.messages[0].content[0];
      if (block.type !== 'image') throw new Error('первым в запросе должно идти изображение');
      return images[Number(block.source.data)];
    },
  };
}

export const promptOf = ({ body }: Call): string => {
  const block = body.messages[0].content[1];
  return block.type === 'text' ? block.text : '';
};

export interface Blob {
  centre: Point;
  /** Цвет в центре. */
  rgb: Rgb;
}

/** Закрашенные пятна, целиком попавшие в кадр. Смотрим не каждый пиксель: точность около пикселя, зато быстро. */
export function blobs({ width, height, data }: RasterImage): Blob[] {
  const step = width > 1400 ? 4 : 2;
  const cols = Math.floor(width / step);
  const rows = Math.floor(height / step);
  const offset = (cell: number): number => (Math.floor(cell / cols) * step * width + (cell % cols) * step) * 4;
  const painted = (o: number): boolean => Math.min(data[o], data[o + 1], data[o + 2]) < 200;
  const visited = new Uint8Array(cols * rows);
  const found: Blob[] = [];
  for (let start = 0; start < cols * rows; start++) {
    if (visited[start] || !painted(offset(start))) continue;
    visited[start] = 1;
    const stack = [start];
    let [count, sumX, sumY, cropped] = [0, 0, 0, false];
    while (stack.length) {
      const cell = stack.pop()!;
      const x = cell % cols;
      const y = Math.floor(cell / cols);
      count++;
      sumX += x;
      sumY += y;
      // Соседей обрезанного пятна всё равно обходим, чтобы не принять остаток за отдельное.
      if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) cropped = true;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        const next = ny * cols + nx;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || visited[next] || !painted(offset(next))) continue;
        visited[next] = 1;
        stack.push(next);
      }
    }
    if (cropped || count < 9) continue;
    const centre = { x: (sumX / count) * step + step / 2, y: (sumY / count) * step + step / 2 };
    const o = (Math.floor(centre.y) * width + Math.floor(centre.x)) * 4;
    found.push({ centre, rgb: [data[o], data[o + 1], data[o + 2]] });
  }
  return found;
}

/* ---------- Рисованные фото ---------- */

const PAPER = 250;

export function blank(width: number, height: number): RasterImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(PAPER) };
}

/** Закрашивает выпуклый четырёхугольник. */
export function fill(image: RasterImage, quad: Quad, rgb: Rgb): void {
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(image.height, Math.max(...ys)); y++) {
    for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(image.width, Math.max(...xs)); x++) {
      const inside = quad.every((a, i) => {
        const b = quad[(i + 1) % 4];
        return (b.x - a.x) * (y + 0.5 - a.y) - (b.y - a.y) * (x + 0.5 - a.x) >= 0;
      });
      if (inside) image.data.set(rgb, (y * image.width + x) * 4);
    }
  }
}

/** Координаты листа, повёрнутого на фото: u — по ходу чтения, v — вниз по листу. */
export function sheet(origin: Point, degrees: number, unit: number): (u: number, v: number) => Point {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180) * unit, Math.sin((degrees * Math.PI) / 180) * unit];
  return (u, v) => ({ x: origin.x + u * cos - v * sin, y: origin.y + u * sin + v * cos });
}

/** Прямоугольник на листе: центр и половины сторон. */
export function box(at: (u: number, v: number) => Point, u: number, v: number, halfU: number, halfV: number): Quad {
  return [at(u - halfU, v - halfV), at(u + halfU, v - halfV), at(u + halfU, v + halfV), at(u - halfU, v + halfV)];
}

export function farthest(a: readonly Point[], b: readonly Point[]): number {
  return Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
}

/** Число ↔ цвет, который переживает уменьшение и поворот фото. */
export const colorOf = (n: number): Rgb => [30 + 28 * (n % 6), 30 + 28 * (Math.floor(n / 6) % 6), 30 + 28 * Math.floor(n / 36)];
export function numberOf(rgb: Rgb): number {
  const [a, b, c] = rgb.map((v) => Math.round((v - 30) / 28));
  return a + b * 6 + c * 36;
}
