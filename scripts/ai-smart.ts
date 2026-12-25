/**
 * Умный подбор на настоящем Claude API: страница 6, на которую пожаловался владелец.
 *
 *   node scripts/ai-smart.ts                  два прогона, отчёт out/smart-006-report.html
 *   node scripts/ai-smart.ts --effort high    другая глубина рассуждений
 *   node scripts/ai-smart.ts --page ИМЯ       другой образец из input/book, без сравнения с выданным кодом
 *   node scripts/ai-smart.ts --tag v4         новая метка в кэше: нужна после правки вопроса
 *
 * Запросы платные. Ответы лежат в out/smart-cache/: повторный запуск их не тратит,
 * чтобы спросить заново, уберите файл. Ключ берётся из .env.local.
 * Перед первым запуском: python scripts/core-make-fixtures.py
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_MODEL, smartCandidates } from '../src/ai/index.ts';
import type { ReferenceRecognition, SmartMatchItem, SmartMatchRequest, SmartMatchResult } from '../src/ai/index.ts';
import { findReference } from '../src/ai/reference.ts';
import { createSession } from '../src/ai/session.ts';
import type { Session } from '../src/ai/session.ts';
import { matchSmart } from '../src/ai/smart.ts';
import type { Effort } from '../src/ai/transport.ts';
import { analyzeReference, deltaE2000, matchLegend, renderPreview } from '../src/core/index.ts';
import type { Lab, RasterImage, Rgb } from '../src/core/index.ts';
import type { Backup } from '../src/storage/backup.ts';
import { describe, hasPhoto, loadPhoto, NO_KEY, path, readKey, toJpeg } from './ai-common.ts';

const CACHE = 'out/smart-cache/';
const LOG = `${CACHE}requests.jsonl`;
/** Предел запросов на всю задачу: скрипт остановится сам. */
const BUDGET = 40;
const RUNS = 2;

/** Код страницы 6, выданный раньше: по нему она закрашена. */
const GIVEN: Record<string, number> = {
  1: 152, 2: 146, 3: 139, 4: 273, 5: 349, 6: 397, 7: 351, 8: 120, 9: 376, 0: 323,
  a: 156, b: 148, c: 370, d: 278, e: 127, f: 158, h: 142, j: 322,
};
/** На что пожаловался владелец: место на картинке в долях её сторон [x, y, ширина, высота]. */
const COMPLAINTS: [string, readonly number[]][] = [
  ['Блики в волосах (значок 2)', [0.03, 0.09, 0.48, 0.27]],
  ['Цепочка и серьги (значки e и d)', [0.08, 0.27, 0.36, 0.24]],
];

/* ---------- Запуск ---------- */

interface Options {
  page: string;
  effort?: Effort;
  /** Метка варианта в имени файла кэша: меняйте её вместе с запросом, чтобы сравнить старый и новый. */
  tag: string;
}

function readArguments(args: string[]): Options | string {
  const options: Options = { page: 'reference-006', tag: 'v3' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--page' && args[i + 1]) options.page = args[++i];
    else if (args[i] === '--tag' && args[i + 1]) options.tag = args[++i];
    else if (args[i] === '--effort' && /^(low|medium|high|xhigh|max)$/.test(args[i + 1] ?? '')) options.effort = args[++i] as Effort;
    else return `Непонятный аргумент: ${args[i]}\nМожно: --page ИМЯ, --effort low|medium|high|xhigh|max, --tag МЕТКА`;
  }
  return options;
}

async function main(): Promise<number> {
  const options = readArguments(process.argv.slice(2));
  if (typeof options === 'string') return stop(options, 1);
  const { page, effort, tag } = options;
  if (!hasPhoto(page)) return stop(`Нет растра ${page}.\nЗапустите: python scripts/core-make-fixtures.py`);
  mkdirSync(path(CACHE), { recursive: true });
  try {
    const photo = loadPhoto(page);
    const reference = await cached(`${page}.reference`, undefined, (session): Promise<ReferenceRecognition> => findReference(session, photo));
    const { picture, strip, symbols } = reference.result;
    const analysis = analyzeReference(photo, { picture, strip: { quad: strip, count: symbols.length } });
    const labs = analysis.legend.squares.map((square) => square.measurement.lab);
    const usual = matchLegend(labs.map((lab, i) => ({ symbol: symbols[i], lab })), set.markers, { mode: 'harmony' }).map((pick) => pick.markerNumber);
    const items = labs.map((lab, i): SmartMatchItem => ({
      symbol: symbols[i],
      rgb: analysis.legend.squares[i].measurement.rgb,
      share: analysis.shares[i],
      candidates: smartCandidates(lab, set.markers, usual[i]),
      current: usual[i],
      locked: null,
    }));
    const paint = (numbers: (number | null)[]): RasterImage => renderPreview(analysis, numbers.map((n) => (n === null ? null : markerOf(n).rgb)));
    const request: SmartMatchRequest = { picture: analysis.picture, currentPreview: paint(usual), items, unique: true };

    const variant = `${page}.${tag}${effort ? `-${effort}` : ''}`;
    const runs = await Promise.all(
      Array.from({ length: RUNS }, (_, i) => cached(`${variant}.${i + 1}`, effort, (session): Promise<SmartMatchResult> => matchSmart(session, request))),
    );

    const columns: Column[] = [{ title: 'Обычный подбор', numbers: usual }];
    if (page === 'reference-006') columns.unshift({ title: 'Код, выданный раньше', numbers: symbols.map((s) => GIVEN[s] ?? null) });
    runs.forEach(({ result }, i) => columns.push({ title: `Умный подбор, прогон ${i + 1}`, numbers: result.picks.map((pick) => pick.markerNumber) }));
    print(items, labs, columns, runs);
    const name = page === 'reference-006' ? 'smart-006-report' : `smart-${page}-report`;
    writeFileSync(path(`out/${name}.html`), html(options, items, labs, analysis.picture, columns, columns.map(({ numbers }) => paint(numbers)), runs));
    console.log(`\nГотово: out/${name}.html`);
    return 0;
  } catch (error) {
    if (error instanceof MissingKey) return stop(NO_KEY);
    return stop(`Не получилось: ${describe(error)}`, 1);
  }
}

function stop(message: string, code = 0): number {
  console.log(message);
  return code;
}

/* ---------- Маркеры ---------- */

const { set } = JSON.parse(readFileSync(path('public/data/marker-set.json'), 'utf8')) as Backup;
type Marker = (typeof set.markers)[number];

function markerOf(number: number): Marker {
  const marker = set.markers.find((m) => m.number === number);
  if (!marker) throw new Error(`Маркера ${number} нет в наборе`);
  return marker;
}

/* ---------- Запросы с кэшем ---------- */

class MissingKey extends Error {}

interface Saved<T> {
  result: T;
  /** Ответы модели как есть: по ним видно ход выбора. */
  answers: string[];
  seconds: number;
}

async function cached<T>(name: string, effort: Effort | undefined, work: (session: Session) => Promise<T>): Promise<Saved<T>> {
  const file = path(`${CACHE}${name}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Saved<T>;
  const apiKey = readKey();
  if (!apiKey) throw new MissingKey();
  const session = createSession({ settings: { apiKey, model: DEFAULT_MODEL }, encodeJpeg: async (image, quality) => toJpeg(image, quality) }, effort);
  const { createMessage } = session.transport;
  const answers: string[] = [];
  session.transport.createMessage = async (body, options) => {
    const sent = existsSync(path(LOG)) ? readFileSync(path(LOG), 'utf8').trim().split('\n').length : 0;
    if (sent >= BUDGET) throw new Error(`Исчерпан предел в ${BUDGET} запросов`);
    appendFileSync(path(LOG), `${JSON.stringify({ at: new Date().toISOString(), name })}\n`);
    const response = await createMessage(body, options);
    answers.push(response.content?.filter((block) => block.type === 'text').at(-1)?.text ?? '');
    return response;
  };
  const start = performance.now();
  try {
    const saved = { result: await work(session), answers, seconds: (performance.now() - start) / 1000 };
    writeFileSync(file, JSON.stringify(saved, null, 1));
    return saved;
  } finally {
    const { requests, inputTokens, outputTokens, costUsd } = session.meter.total();
    console.log(`${name}: запросов ${requests}, вход ${inputTokens}, выход ${outputTokens}, $${costUsd?.toFixed(4) ?? '?'}, ${num((performance.now() - start) / 1000)} с`);
  }
}

/* ---------- Итог ---------- */

interface Column {
  title: string;
  numbers: (number | null)[];
}

const num = (value: number, digits = 1): string => value.toFixed(digits).replace('.', ',');
const lch = ([l, a, b]: Lab): string => `L${l.toFixed(0)} C${Math.hypot(a, b).toFixed(0)}`;

function print(items: SmartMatchItem[], labs: Lab[], columns: Column[], runs: Saved<SmartMatchResult>[]): void {
  console.log(`\n${columns.map((c) => c.title).join(' → ')}`);
  items.forEach((item, i) => {
    const cells = columns.map(({ numbers }) => {
      const n = numbers[i];
      return n === null ? '—' : `${n} ${lch(markerOf(n).lab)} ΔE${deltaE2000(labs[i], markerOf(n).lab).toFixed(0)}`;
    });
    console.log(`${item.symbol} [${lch(labs[i])}, ${num(item.share * 100)} %]: ${cells.join(' → ')} | ${runs.map((r) => r.result.picks[i].reason || '=').join(' / ')}`);
  });
  runs.forEach((r, i) => console.log(`Прогон ${i + 1}: ${r.result.note ?? 'без комментария'}`));
  console.log(`Совпало в прогонах: ${same(runs)} из ${items.length}`);
}

const same = ([a, b]: Saved<SmartMatchResult>[]): number => a.result.picks.filter((pick, i) => pick.markerNumber === b.result.picks[i].markerNumber).length;
const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const chip = (rgb: Rgb, text = ''): string =>
  `<span class="chip" style="background:rgb(${rgb.join(',')});color:${rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 > 128 ? '#111' : '#fff'}">${text}</span>`;

function html(options: Options, items: SmartMatchItem[], labs: Lab[], picture: RasterImage, columns: Column[], previews: RasterImage[], runs: Saved<SmartMatchResult>[]): string {
  const shown = [{ title: 'Образец', image: picture }, ...columns.map(({ title }, i) => ({ title, image: previews[i] }))];
  const { width, height } = picture;
  // Картинка объявляется один раз, дальше на неё ссылаются и общий вид, и крупные планы.
  const defs = shown.map(({ image }, i) => `<image id="p${i}" width="${width}" height="${height}" href="data:image/jpeg;base64,${toJpeg(image, 0.92)}"/>`);
  const view = (i: number, [x, y, w, h]: readonly number[]): string =>
    `<figure><svg viewBox="${x * width} ${y * height} ${w * width} ${h * height}"><use href="#p${i}"/></svg><figcaption>${shown[i].title}</figcaption></figure>`;
  const line = (area: readonly number[]): string => `<div class="row">${shown.map((_, i) => view(i, area)).join('')}</div>`;

  const cell = (n: number | null, i: number): string => {
    if (n === null) return '<td>—</td>';
    const { rgb, name, lab } = markerOf(n);
    return `<td>${chip(rgb, `<b>${n}</b>`)}<br><small>${escape(name ?? '')}<br>ΔE ${num(deltaE2000(labs[i], lab))}</small></td>`;
  };
  const rows = items.map((item, i) => {
    const reasons = runs.map((r) => escape(r.result.picks[i].reason) || 'без изменений').join('<hr>');
    return `<tr><th>${escape(item.symbol)}</th><td>${chip(item.rgb)}</td><td>${num(item.share * 100)} %</td>${columns.map(({ numbers }) => cell(numbers[i], i)).join('')}<td class="why">${reasons}</td></tr>`;
  });
  const usage = runs.map((r, i) => `<li>Прогон ${i + 1}: запросов ${r.result.usage.requests}, токенов: вход ${r.result.usage.inputTokens}, выход ${r.result.usage.outputTokens}; $${r.result.usage.costUsd?.toFixed(4) ?? '?'}; ${num(r.seconds)} с. ${escape(r.result.note ?? '')}</li>`);
  const complaints = options.page === 'reference-006' ? COMPLAINTS.map(([title, area]) => `<h2>${title}</h2>${line(area)}`) : [];

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Умный подбор: ${options.page}</title>
<style>
:root{color-scheme:light}body{font:15px/1.45 system-ui,"Segoe UI",sans-serif;color:#1c1c1c;background:#fff;margin:0 auto;padding:28px 20px 80px;max-width:1500px}
h1{font-size:27px;margin:0 0 8px}h2{font-size:20px;margin:40px 0 8px}
.row{display:grid;grid-template-columns:repeat(${shown.length},1fr);gap:12px}figure{margin:0}svg{display:block;width:100%;background:#eee}figcaption{font-size:13px;color:#555;margin-top:4px}
table{border-collapse:collapse}th,td{border:1px solid #ddd;padding:5px 8px;text-align:left;vertical-align:top}thead th{background:#f6f6f6}
.chip{display:inline-block;min-width:52px;min-height:20px;padding:3px 6px;border-radius:4px;text-align:center}small{color:#666}.why{max-width:360px}hr{border:0;border-top:1px solid #eee}.scroll{overflow-x:auto}
</style></head><body>
<h1>Умный подбор: ${options.page}</h1>
<ul>${usage.join('')}<li>Одинаковый маркер в обоих прогонах: ${same(runs)} из ${items.length} значков.</li></ul>
<svg width="0" height="0" style="position:absolute"><defs>${defs.join('')}</defs></svg>
${line([0, 0, 1, 1])}
${complaints.join('')}
<h2>Значок → маркер</h2>
<div class="scroll"><table><thead><tr><th>Значок</th><th>На образце</th><th>Площадь</th>${columns.map(({ title }) => `<th>${title}</th>`).join('')}<th>Причина (по прогонам)</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
</body></html>
`;
}

// Последней строкой: к этому моменту определены все константы выше.
process.exitCode = await main();
