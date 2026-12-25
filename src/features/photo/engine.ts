/**
 * Ядро цвета в отдельном потоке, чтобы интерфейс не замирал.
 * Если поток не запустился, считаем прямо здесь: медленнее, но результат тот же.
 */
import * as core from '../../core/index.ts';
import type { CoreApi, RasterImage } from '../../core/index.ts';
import type { EngineReply, EngineRequest } from './engine-worker.ts';

type ImageMethod = 'measureCard' | 'refineCardGrid' | 'measurePoint' | 'detectLegend' | 'analyzeReference';
type Method = ImageMethod | 'matchLegend' | 'missingColors' | 'renderPreview';
type Rest<A> = A extends [RasterImage, ...infer Tail] ? Tail : never;

let worker: Worker | null | undefined;
let lastImage: RasterImage | null = null;
let counter = 0;
const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function giveUp(error: Error): void {
  console.warn('Расчёты идут в основном потоке:', error.message);
  worker?.terminate();
  worker = null;
  lastImage = null;
  for (const { reject } of waiting.values()) reject(error);
  waiting.clear();
}

function start(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./engine-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<EngineReply>) => {
      const task = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.ok) task?.resolve(data.value);
      else task?.reject(new CoreFailure(data.message));
    };
    worker.onerror = (event) => giveUp(new Error(event.message || 'поток не запустился'));
  } catch (error) {
    worker = null;
    console.warn('Поток для расчётов недоступен', error);
  }
  return worker;
}

/** Ошибка самого расчёта: повторять её в основном потоке незачем. */
class CoreFailure extends Error {}

async function call(method: Method, image: RasterImage | null, args: unknown[]): Promise<unknown> {
  const target = start();
  if (target) {
    try {
      return await new Promise((resolve, reject) => {
        const id = ++counter;
        waiting.set(id, { resolve, reject });
        // Фото передаём потоку один раз, дальше он помнит его сам.
        const fresh = image !== null && image !== lastImage;
        if (fresh) lastImage = image;
        const request: EngineRequest = { id, method, args, image: fresh ? image : undefined, usesImage: image !== null };
        target.postMessage(request);
      });
    } catch (error) {
      if (error instanceof CoreFailure) throw error;
    }
  }
  const run = core[method] as (...all: unknown[]) => unknown;
  return image ? run(image, ...args) : run(...args);
}

const withImage =
  <M extends ImageMethod>(method: M) =>
  (image: RasterImage, ...args: Rest<Parameters<CoreApi[M]>>): Promise<ReturnType<CoreApi[M]>> =>
    call(method, image, args) as Promise<ReturnType<CoreApi[M]>>;

export const engine = {
  measureCard: withImage('measureCard'),
  refineCardGrid: withImage('refineCardGrid'),
  measurePoint: withImage('measurePoint'),
  detectLegend: withImage('detectLegend'),
  analyzeReference: withImage('analyzeReference'),
  renderPreview: (...args: Parameters<CoreApi['renderPreview']>): Promise<ReturnType<CoreApi['renderPreview']>> =>
    call('renderPreview', null, args) as Promise<ReturnType<CoreApi['renderPreview']>>,
  matchLegend: (...args: Parameters<CoreApi['matchLegend']>): Promise<ReturnType<CoreApi['matchLegend']>> =>
    call('matchLegend', null, args) as Promise<ReturnType<CoreApi['matchLegend']>>,
  missingColors: (...args: Parameters<CoreApi['missingColors']>): Promise<ReturnType<CoreApi['missingColors']>> =>
    call('missingColors', null, args) as Promise<ReturnType<CoreApi['missingColors']>>,
};
