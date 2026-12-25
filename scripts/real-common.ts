/** Общее для scripts/real-*.ts: фото, распознавание с кэшем на диске, учёт запросов, вёрстка отчётов. */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readCard } from '../src/ai/card.ts';
import { DEFAULT_MODEL } from '../src/ai/index.ts';
import type { CardRecognition, LegendRecognition, ReferenceRecognition, SmartMatchRequest, SmartMatchResult } from '../src/ai/index.ts';
import { findLegend } from '../src/ai/legend.ts';
import { findReference } from '../src/ai/reference.ts';
import { createSession } from '../src/ai/session.ts';
import type { Session } from '../src/ai/session.ts';
import { matchSmart } from '../src/ai/smart.ts';
import type { Point, Quad, RasterImage } from '../src/core/index.ts';

declare global {
  interface NodeProcess {
    loadEnvFile(path: string): void;
  }
}

const root = new URL('../', import.meta.url);
export const path = (name: string): string => fileURLToPath(new URL(name, root));
/** Ответы модели: повторный запуск скриптов ничего не стоит. Чтобы спросить заново, уберите файл. */
const CACHE = 'out/real-cache/';
/** По строке на каждый отправленный запрос, включая неудачные. */
const LOG = `${CACHE}requests.jsonl`;
/** Предел по журналу: 30 запросов ушло на карточки и страницы, снятые на солнце, ещё 50 — на карточки из комнаты и образцы страниц. */
const BUDGET = 80;

/* ---------- Фото ---------- */

export function loadPhoto(name: string): RasterImage {
  if (!existsSync(path(`samples/raw/${name}.rgba`))) {
    throw new Error(`Нет растра ${name}. Запустите: python scripts/core-make-fixtures.py`);
  }
  const { width, height } = JSON.parse(readFileSync(path(`samples/raw/${name}.json`), 'utf8')) as RasterImage;
  return { width, height, data: new Uint8Array(readFileSync(path(`samples/raw/${name}.rgba`))) };
}

/** quality — шкала canvas 0..1, у Pillow 0..100. Рабочие файлы одни и те же и каждый раз перезаписываются. */
export function toJpeg({ width, height, data }: RasterImage, quality: number): string {
  mkdirSync(path(CACHE), { recursive: true });
  const [source, target] = [path(`${CACHE}work.rgba`), path(`${CACHE}work.jpg`)];
  writeFileSync(source, new Uint8Array(data));
  const args = [path('scripts/ai-jpeg.py'), source, String(width), String(height), String(Math.round(quality * 100)), target];
  const { status, stderr, error } = spawnSync('python', args, { encoding: 'utf8' });
  if (error || status !== 0) throw new Error(`Python с Pillow не сработал: ${error?.message ?? stderr.trim().split('\n').at(-1)}`);
  return readFileSync(target).toString('base64');
}

/* ---------- Распознавание ---------- */

export const cardOf = (name: string): Promise<CardRecognition> => cached(name, 'card', readCard);
export const legendOf = (name: string): Promise<LegendRecognition> => cached(name, 'legend', findLegend);
export const referenceOf = (name: string): Promise<ReferenceRecognition> => cached(name, 'reference', findReference);
/** Умный подбор. run — метка прогона: меняйте её вместе с набором или вопросом, иначе вернётся прежний ответ. */
export const smartOf = (name: string, run: string, request: SmartMatchRequest): Promise<SavedSmart> =>
  cached(name, `smart-${run}`, async (session) => ({ ...(await matchSmart(session, request)), current: request.items.map(({ current }) => current) }));
/** current — от какого обычного подбора отталкивалась модель: в причинах она называет его прежним. */
export type SavedSmart = SmartMatchResult & { current: (number | null)[] };

async function cached<T>(name: string, kind: string, recognize: (session: Session, photo: RasterImage) => Promise<T>): Promise<T> {
  const file = path(`${CACHE}${name}.${kind}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T;
  mkdirSync(path(CACHE), { recursive: true });
  const session = createSession({
    settings: { apiKey: readKey(), model: DEFAULT_MODEL },
    encodeJpeg: async (image, quality) => toJpeg(image, quality),
  });
  const { createMessage } = session.transport;
  session.transport.createMessage = async (body, options) => {
    if (sentRequests() >= BUDGET) throw new Error(`Исчерпан предел в ${BUDGET} запросов`);
    appendFileSync(path(LOG), `${JSON.stringify({ at: new Date().toISOString(), name, kind })}\n`);
    return createMessage(body, options);
  };
  const result = await recognize(session, loadPhoto(name));
  writeFileSync(file, JSON.stringify(result, null, 1));
  const { requests, costUsd } = session.meter.total();
  console.log(`${name}: ${requests} запр., $${costUsd?.toFixed(4) ?? '?'}`);
  return result;
}

export const sentRequests = (): number => (existsSync(path(LOG)) ? readFileSync(path(LOG), 'utf8').trim().split('\n').length : 0);

/** Только из .env.local: ключ из окружения мог остаться от другого проекта, а запросы платные. */
function readKey(): string {
  const name: string = 'ANTHROPIC_API_KEY';
  delete process.env[name];
  process.loadEnvFile(path('.env.local'));
  const key = process.env[name]?.trim();
  if (!key) throw new Error('В .env.local нет ANTHROPIC_API_KEY');
  return key;
}

/* ---------- Отчёты ---------- */

export const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
export const num = (value: number, digits = 1): string => value.toFixed(digits).replace(/^-(?=[0.]*$)/, '').replace('.', ',').replace('-', '−');
export const css = (rgb: readonly number[]): string => `rgb(${rgb.join(',')})`;
/** Чёрный или белый текст — что читается на этом цвете. */
export const ink = ([l]: readonly number[]): string => (l > 60 ? '#111' : '#fff');
export const outline = (quad: Quad, kind: string): string =>
  `<polygon class="${kind}" points="${quad.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
export const label = ({ x, y }: Point, text: string): string => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}">${escape(text)}</text>`;

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Фото с разметкой поверх. crop — показать только эту часть. */
export function figure(photo: RasterImage, overlay: string, crop?: Crop): string {
  const { x, y, width, height } = crop ?? { x: 0, y: 0, width: photo.width, height: photo.height };
  const href = `data:image/jpeg;base64,${toJpeg(photo, 0.85)}`;
  return `<svg class="photo" viewBox="${x} ${y} ${width} ${height}"><image href="${href}" width="${photo.width}" height="${photo.height}"/>${overlay}</svg>`;
}

const STYLE = `
body{font:15px/1.45 system-ui,sans-serif;margin:24px auto;max-width:1240px;padding:0 16px;color:#1c1c1c;background:#fff}
h1{font-size:26px}h2{margin-top:44px;border-top:1px solid #ddd;padding-top:20px}h3{margin-top:26px}
.photo{width:100%;max-height:92vh;display:block;margin:12px 0;background:#eee}
.photo polygon{fill:none;stroke-width:2;stroke:#0ff}
.photo polygon.frame{stroke:#f0f;stroke-dasharray:8 6}
.photo polygon.bad{stroke:#f00;stroke-width:4}.photo polygon.doubt{stroke:#f80;stroke-width:4}
.photo text{font:600 15px system-ui;fill:#fff;stroke:#000;stroke-width:3px;paint-order:stroke;text-anchor:middle}
table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #ddd;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f6f6f6}
.scroll{overflow-x:auto}.chip{display:inline-block;min-width:44px;padding:3px 6px;border-radius:4px;text-align:center}
.grid{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;margin:12px 0}
.cell{border-radius:5px;padding:6px 4px;font-size:11px;line-height:1.25;min-height:52px;border:1px solid #ccc;overflow:hidden}
.cell b{display:block;font-size:14px}
.cell.empty{background:repeating-linear-gradient(45deg,#fff,#fff 6px,#f0f0f0 6px,#f0f0f0 12px)!important;color:#777!important}
.cell.doubt{outline:3px solid #f80}
.small{color:#666;font-size:13px}.ok{background:#e4f6e4}.warn{background:#fff0d8}.no{background:#fde2e0}`;

export function writeReport(name: string, title: string, body: string): void {
  mkdirSync(path('out'), { recursive: true });
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${STYLE}</style>`;
  writeFileSync(path(`out/${name}.html`), `<!doctype html><html lang="ru">${head}<h1>${escape(title)}</h1>${body}</html>\n`);
  console.log(`Готово: out/${name}.html`);
}
