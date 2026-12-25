/** Поток с ядром цвета. Помнит последнее присланное фото. */
import * as core from '../../core/index.ts';
import type { RasterImage } from '../../core/index.ts';

export interface EngineRequest {
  id: number;
  method: 'measureCard' | 'refineCardGrid' | 'measurePoint' | 'detectLegend' | 'analyzeReference' | 'matchLegend' | 'missingColors' | 'renderPreview';
  args: unknown[];
  /** Новое фото. Не прислано — берётся прошлое. */
  image?: RasterImage;
  usesImage: boolean;
}

export type EngineReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; message: string };

/** В проекте подключены типы страницы, а не потока, поэтому нужное описано здесь. */
const port = globalThis as unknown as {
  onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
  postMessage(message: EngineReply): void;
};

let current: RasterImage | null = null;

port.onmessage = ({ data }) => {
  const { id, method, args, image, usesImage } = data;
  try {
    if (image) current = image;
    const run = core[method] as (...all: unknown[]) => unknown;
    port.postMessage({ id, ok: true, value: usesImage ? run(current, ...args) : run(...args) });
  } catch (error) {
    port.postMessage({ id, ok: false, message: error instanceof Error ? error.message : String(error) });
  }
};
