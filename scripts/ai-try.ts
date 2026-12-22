/**
 * Прогон распознавания на настоящем Claude API по образцам из samples/raw.
 *
 *   node scripts/ai-try.ts                    легенда и карточка
 *   node scripts/ai-try.ts legend             только легенда (или card)
 *   node scripts/ai-try.ts --effort low       одна глубина рассуждений на все запросы
 *   node scripts/ai-try.ts --model ИМЯ        другая модель
 *
 * Запросы платные, расход печатается в конце. Ключ берётся из .env.local (образец — .env.example).
 * Нужны Python с Pillow и подготовленные образцы: python scripts/core-make-fixtures.py
 * Пишет out/ai-report.html — фото с наложенной рамкой и сеткой.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCard } from '../src/ai/card.ts';
import { distance, unitToQuad } from '../src/ai/geometry.ts';
import { AiError, checkKey, DEFAULT_MODEL } from '../src/ai/index.ts';
import type { AiSettings, AiUsage, CardRecognition, LegendRecognition } from '../src/ai/index.ts';
import { findLegend } from '../src/ai/legend.ts';
import { createSession } from '../src/ai/session.ts';
import type { Session } from '../src/ai/session.ts';
import type { Effort } from '../src/ai/transport.ts';
import { detectLegend, refineCardGrid } from '../src/core/index.ts';
import type { CardGrid, LegendDetection, Point, Quad, RasterImage } from '../src/core/index.ts';

declare global {
  interface NodeProcess {
    loadEnvFile(path: string): void;
  }
}

const root = new URL('../', import.meta.url);
const path = (name: string): string => fileURLToPath(new URL(name, root));
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'] satisfies Effort[];

/* ---------- Правильные ответы ---------- */

const PAGE = 'page-05-princesses';
const SYMBOLS = [...'1234567890abcdefghjkmnp'];
/** Рамка, обведённая вручную: чтение снизу вверх, верх значков смотрит влево. */
const FRAME: Quad = [{ x: 1060, y: 760 }, { x: 1060, y: 200 }, { x: 1120, y: 200 }, { x: 1120, y: 760 }];

const CARD = 'painted-card-1';
const GRID: CardGrid = {
  rows: 6,
  cols: 12,
  corners: [{ x: 85, y: 544 }, { x: 886, y: 542 }, { x: 884, y: 850 }, { x: 82, y: 852 }],
};
/** ТЗ, приложение А. null — номер закрыт кляксой, правильный ответ — «не прочитан» или «не уверена». */
const NUMBERS: (number | null)[] = [
  [323, 332, 177, 250, 172, 380, 234, 345, 219, 390, 170, 203],
  [182, 169, 168, 275, 306, 188, 322, 290, 189, 366, null, 324],
  ...[112, 124, 136, 148].map((first) => Array.from({ length: 12 }, (_, i) => first + i)),
].flat();

/* ---------- Запуск ---------- */

async function main(): Promise<number> {
  const options = readArguments(process.argv.slice(2));
  if (typeof options === 'string') return stop(options, 1);
  const { tasks, model, effort } = options;

  const missing = tasks.map((task) => (task === 'legend' ? PAGE : CARD)).filter((name) => !existsSync(new URL(`samples/raw/${name}.rgba`, root)));
  if (missing.length) return stop(`Нет подготовленных образцов: ${missing.join(', ')}.\nЗапустите: python scripts/core-make-fixtures.py`);

  const apiKey = readKey();
  if (!apiKey) {
    return stop('Ключа Claude API нет, прогон пропущен.\nСкопируйте .env.example в .env.local, впишите ключ в ANTHROPIC_API_KEY и запустите скрипт снова.');
  }
  const settings: AiSettings = { apiKey, model };
  try {
    await checkKey(settings);
  } catch (error) {
    const offline = error instanceof AiError && error.kind === 'network';
    return stop(`Проверка ключа не прошла: ${describe(error)}`, offline ? 0 : 1);
  }
  console.log(`Ключ принят. Модель ${model}, глубина рассуждений: ${effort ?? 'из модуля'}. Идут платные запросы…`);

  const [legend, card] = await Promise.all([
    tasks.includes('legend') ? run(settings, effort, PAGE, findLegend) : null,
    tasks.includes('card') ? run(settings, effort, CARD, readCard) : null,
  ]);
  const sections: string[] = [];
  if (legend) sections.push(reportLegend(legend));
  if (card) sections.push(reportCard(card));
  mkdirSync(new URL('out/', root), { recursive: true });
  writeFileSync(new URL('out/ai-report.html', root), pageHtml(sections, `${model}, глубина рассуждений: ${effort ?? 'из модуля'}`));
  console.log('\nГотово: out/ai-report.html');
  return legend?.error || card?.error ? 1 : 0;
}

type Task = 'legend' | 'card';
interface Options {
  tasks: Task[];
  model: string;
  effort?: Effort;
}

/** Строка — сообщение об ошибке. */
function readArguments(args: string[]): Options | string {
  const options: Options = { tasks: [], model: DEFAULT_MODEL };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === 'legend' || arg === 'card') options.tasks.push(arg);
    else if (arg === '--model' && args[i + 1]) options.model = args[++i];
    else if (arg === '--effort' && EFFORTS.includes(args[i + 1])) options.effort = args[++i] as Effort;
    else return `Непонятный аргумент: ${arg}\nМожно: legend, card, --model ИМЯ, --effort ${EFFORTS.join('|')}`;
  }
  if (!options.tasks.length) options.tasks = ['legend', 'card'];
  return options;
}

/** Только из .env.local: ключ из окружения мог остаться от другого проекта, а запросы платные. */
function readKey(): string {
  const name: string = 'ANTHROPIC_API_KEY';
  delete process.env[name];
  try {
    process.loadEnvFile(path('.env.local'));
  } catch {
    return '';
  }
  return process.env[name]?.trim() ?? '';
}

function stop(message: string, code = 0): number {
  console.log(message);
  return code;
}

function describe(error: unknown): string {
  if (error instanceof AiError) return `${error.message} [${error.kind}]${error.cause instanceof Error ? ` (${error.cause.message})` : ''}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/* ---------- Один прогон ---------- */

interface Sent {
  width: number;
  height: number;
  jpeg: string;
}
interface Run<T> {
  name: string;
  photo: RasterImage;
  result: T | null;
  /** Пустая строка — ошибки не было. */
  error: string;
  /** Известен и тогда, когда распознавание не удалось. */
  usage: AiUsage;
  seconds: number;
  sent: Sent[];
}

async function run<T>(settings: AiSettings, effort: Effort | undefined, name: string, recognize: (session: Session, photo: RasterImage) => Promise<T>): Promise<Run<T>> {
  const photo = loadPhoto(name);
  const sent: Sent[] = [];
  const encodeJpeg = async (image: RasterImage, quality: number): Promise<string> => {
    const jpeg = toJpeg(image, quality);
    sent.push({ width: image.width, height: image.height, jpeg });
    return jpeg;
  };
  const session = createSession({ settings, encodeJpeg }, effort);
  const start = performance.now();
  const outcome = await recognize(session, photo).then(
    (result) => ({ result, error: '' }),
    (error: unknown) => ({ result: null, error: describe(error) }),
  );
  return { name, photo, ...outcome, usage: session.meter.total(), seconds: (performance.now() - start) / 1000, sent };
}

function loadPhoto(name: string): RasterImage {
  const { width, height } = JSON.parse(readFileSync(new URL(`samples/raw/${name}.json`, root), 'utf8')) as RasterImage;
  return { width, height, data: new Uint8Array(readFileSync(new URL(`samples/raw/${name}.rgba`, root))) };
}

/** quality — шкала canvas 0..1, у Pillow 0..100. */
function toJpeg({ width, height, data }: RasterImage, quality: number): string {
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

/* ---------- Сравнение с правильными ответами ---------- */

const farthest = (a: readonly Point[], b: readonly Point[]): number => Math.max(...a.map((p, i) => distance(p, b[i])));
const n1 = (v: number): string => v.toFixed(1).replace('.', ',');
const spent = ({ usage, seconds }: Run<unknown>): string =>
  `запросов ${usage.requests}, токенов: вход ${usage.inputTokens}, выход ${usage.outputTokens}; ` +
  `стоимость ${usage.costUsd === null ? 'неизвестна' : `$${usage.costUsd.toFixed(4)}`}; время ${n1(seconds)} с`;

/** Печатает и возвращает строки итога. */
function say(title: string, lines: string[]): string {
  console.log(`\n${title}`);
  for (const line of lines) console.log(`  ${line}`);
  return `<ul>${lines.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>`;
}

function outerFrame({ squares }: LegendDetection): Quad | null {
  if (!squares.length) return null;
  const [first, last] = [squares[0].quad, squares[squares.length - 1].quad];
  return [first[0], last[1], last[2], first[3]];
}

function reportLegend(done: Run<LegendRecognition>): string {
  const { photo, result, error } = done;
  if (!result) return section(done, 'Легенда страницы', say('Легенда', [`Ошибка: ${error}`, spent(done)]), '');
  const { strip, symbols } = result;
  const found = detectLegend(photo, { quad: strip, count: symbols.length });
  const truth = outerFrame(detectLegend(photo, { quad: FRAME, count: SYMBOLS.length }));
  const wrong = SYMBOLS.flatMap((s, i) => (symbols[i] === s ? [] : [`${i + 1}-й: ${symbols[i] ?? 'нет'} вместо ${s}`]));
  const summary = say('Легенда', [
    `значков ${symbols.length} из ${SYMBOLS.length}: ${symbols.join(' ')}`,
    wrong.length ? `ошибки: ${wrong.join('; ')}` : 'все значки верны',
    `рамка отстоит от настоящей на ${truth ? n1(farthest(strip, truth)) : '?'} px, высота полоски ${n1(distance(strip[0], strip[3]))} px`,
    `ядро по этой рамке: квадратов ${found.squares.length}, само видит ${found.detectedCount}, уверенность: ${found.confident ? 'да' : 'нет'}`,
    spent(done),
  ]);
  const tags = found.squares.map(({ quad }, i) => {
    const at = unitToQuad(quad)(0.5, 1.6);
    return tag(at, symbols[i], symbols[i] === SYMBOLS[i] ? 'good' : 'bad');
  });
  const overlay = outline(strip, 'ai') + found.squares.map((s) => outline(s.quad, 'core')).join('') + tags.join('');
  return section(done, 'Легенда страницы', summary, overlay);
}

function reportCard(done: Run<CardRecognition>): string {
  const { photo, result, error } = done;
  if (!result) return section(done, 'Карточка образцов', say('Карточка', [`Ошибка: ${error}`, spent(done)]), '');
  const { grid, cells } = result;
  const sameShape = grid.rows === GRID.rows && grid.cols === GRID.cols;
  const truth = refineCardGrid(photo, GRID).grid.corners;
  const place = (i: number): string => `${Math.floor(i / grid.cols) + 1}.${(i % grid.cols) + 1}`;
  const said = (i: number): string => `${place(i)}: ${cells[i].number ?? 'не прочитан'}${NUMBERS[i] === null ? ' (номер закрыт кляксой)' : ` вместо ${NUMBERS[i]}`}`;
  /** good — верно, doubt — неверно или пусто, но с пометкой, bad — ошибка без пометки: её никто не заметит. */
  const verdicts = cells.map(({ number, unsure }, i) => {
    if (sameShape && NUMBERS[i] !== null && number === NUMBERS[i]) return 'good';
    if (unsure) return 'doubt';
    return 'bad';
  });
  const pick = (kind: string): number[] => verdicts.flatMap((v, i) => (v === kind ? [i] : []));
  const needless = cells.flatMap((c, i) => (verdicts[i] === 'good' && c.unsure ? [place(i)] : []));
  const summary = say('Карточка', [
    `сетка ${grid.rows}×${grid.cols}${sameShape ? '' : ' вместо 6×12: сравнение номеров ниже не имеет смысла'}`,
    `углы отстоят от настоящих на ${n1(farthest(grid.corners, truth))} px`,
    `верных номеров: ${pick('good').length} из ${NUMBERS.filter((n) => n !== null).length}, один закрыт кляксой`,
    `ошибки без пометки «не уверена»: ${pick('bad').map(said).join('; ') || 'нет'}`,
    `ошибки и пропуски с пометкой: ${pick('doubt').map(said).join('; ') || 'нет'}`,
    `верные номера с лишней пометкой: ${needless.join(', ') || 'нет'}`,
    spent(done),
  ]);
  const map = unitToQuad(grid.corners);
  const at = (i: number): Point => map((i % grid.cols) / (grid.cols - 1), Math.floor(i / grid.cols) / (grid.rows - 1));
  const overlay = outline(grid.corners, 'ai') + cells.map((c, i) => tag(at(i), String(c.number ?? '—'), verdicts[i])).join('');
  const names = Array.from({ length: grid.rows }, (_, r) => {
    const row = cells.slice(r * grid.cols, (r + 1) * grid.cols);
    return `<tr>${row.map((c, i) => `<td class="${verdicts[r * grid.cols + i]}"><b>${c.number ?? '—'}</b>${c.unsure ? ' ?' : ''}<br>${escape(c.name ?? '—')}</td>`).join('')}</tr>`;
  });
  return section(done, 'Карточка образцов', summary, overlay, `<div class="scroll"><table>${names.join('')}</table></div>`);
}

/* ---------- Страница ---------- */

const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const outline = (quad: Quad, kind: string): string => `<polygon class="${kind}" points="${quad.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`;
const tag = ({ x, y }: Point, text = '?', kind = ''): string => `<text class="${kind}" x="${x.toFixed(1)}" y="${y.toFixed(1)}">${escape(text)}</text>`;

function section({ name, photo, sent }: Run<unknown>, title: string, summary: string, overlay: string, more = ''): string {
  // Браузер сам умеет webp, поэтому исходный файл встраивается без перекодирования.
  const source = readFileSync(new URL(`samples/${name}.webp`, root)).toString('base64');
  const { width, height } = photo;
  const parts = sent.map(
    (s) => `<figure><img src="data:image/jpeg;base64,${s.jpeg}" alt=""><figcaption>${s.width}×${s.height}, ${Math.round((s.jpeg.length * 0.75) / 1024)} КБ</figcaption></figure>`,
  );
  return `<h2>${title}</h2>${summary}
<svg viewBox="0 0 ${width} ${height}"><image href="data:image/webp;base64,${source}" width="${width}" height="${height}"/>${overlay}</svg>
${more}<details><summary>Что было отправлено: ${sent.length}</summary>${parts.join('')}</details>`;
}

function pageHtml(sections: string[], subtitle: string): string {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>marker-match: отчёт распознавания</title>
<style>
:root{color-scheme:light}
body{font:15px/1.5 system-ui,"Segoe UI",sans-serif;color:#1c1c1c;background:#fff;margin:0 auto;padding:32px 24px 80px;max-width:1240px}
h1{font-size:28px;margin:0 0 8px}h2{font-size:21px;margin:48px 0 8px}
svg{display:block;width:100%;background:#eee}
polygon{fill:none;stroke-width:1.5}.ai{stroke:#ff2fd0}.core{stroke:#00c2ff}
svg text{font:700 13px system-ui,sans-serif;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#fff;stroke-width:3px;fill:#1c1c1c}
svg .good{fill:#0a7a28}svg .doubt{fill:#b36b00}svg .bad{fill:#d0021b}
table{border-collapse:collapse;font-size:12px;margin:16px 0}td{padding:4px 8px;border:1px solid #e4e4e4;vertical-align:top}
td.doubt{background:#fff3dc}td.bad{background:#ffe0e0}
.scroll{overflow-x:auto}figure{margin:16px 0}img{max-width:100%}figcaption{color:#707070}
.key{font-weight:600}
</style></head><body>
<h1>Отчёт распознавания</h1>
<p>${escape(subtitle)}. ${new Date().toLocaleString('ru-RU')}</p>
<p><span class="key" style="color:#ff2fd0">Розовая рамка</span> — ответ модуля, <span class="key" style="color:#0090c0">голубая</span> — квадраты, найденные ядром по этой рамке.
Номера и значки: <span class="key" style="color:#0a7a28">верно</span>, <span class="key" style="color:#b36b00">неверно или пусто, но с пометкой «не уверена»</span>, <span class="key" style="color:#d0021b">ошибка без пометки</span>.</p>
${sections.join('\n')}
</body></html>
`;
}

// Последней строкой: к этому моменту определены все константы выше.
process.exitCode = await main();
