/** Общее для scripts/ai-*.ts: ключ, растры, JPEG. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiError } from '../src/ai/index.ts';
import type { RasterImage } from '../src/core/index.ts';

declare global {
  interface NodeProcess {
    loadEnvFile(path: string): void;
  }
}

export const root = new URL('../', import.meta.url);
export const path = (name: string): string => fileURLToPath(new URL(name, root));

export const NO_KEY = 'Ключа Claude API нет, прогон пропущен.\nСкопируйте .env.example в .env.local, впишите ключ в ANTHROPIC_API_KEY и запустите скрипт снова.';

/** Только из .env.local: ключ из окружения мог остаться от другого проекта, а запросы платные. */
export function readKey(): string {
  const name: string = 'ANTHROPIC_API_KEY';
  delete process.env[name];
  try {
    process.loadEnvFile(path('.env.local'));
  } catch {
    return '';
  }
  return process.env[name]?.trim() ?? '';
}

export function describe(error: unknown): string {
  if (error instanceof AiError) return `${error.message} [${error.kind}]${error.cause instanceof Error ? ` (${error.cause.message})` : ''}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Растры готовит python scripts/core-make-fixtures.py. */
export const hasPhoto = (name: string): boolean => existsSync(path(`samples/raw/${name}.rgba`));
export function loadPhoto(name: string): RasterImage {
  const { width, height } = JSON.parse(readFileSync(path(`samples/raw/${name}.json`), 'utf8')) as RasterImage;
  return { width, height, data: new Uint8Array(readFileSync(path(`samples/raw/${name}.rgba`))) };
}

/** quality — шкала canvas 0..1, у Pillow 0..100. */
export function toJpeg({ width, height, data }: RasterImage, quality: number): string {
  const folder = mkdtempSync(join(tmpdir(), 'marker-match-'));
  try {
    const [source, target] = [join(folder, 'image.rgba'), join(folder, 'image.jpg')];
    writeFileSync(source, new Uint8Array(data));
    const args = [path('scripts/ai-jpeg.py'), source, String(width), String(height), String(Math.round(quality * 100)), target];
    const { status, stderr, error } = spawnSync('python', args, { encoding: 'utf8' });
    if (error || status !== 0) throw new Error(`Python с Pillow не сработал: ${error?.message ?? stderr.trim().split('\n').at(-1)}`);
    return readFileSync(target).toString('base64');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
