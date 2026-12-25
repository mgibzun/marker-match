/**
 * Рабочий документ для раскрашивания: коды страниц 13, 15 и 35 по цветным образцам и новому набору.
 * node scripts/real-pages.ts → out/pages-13-15-35-report.html, в консоли ещё и страница 6
 * Перед первым запуском: python scripts/core-make-fixtures.py и node scripts/real-build-set.ts
 *
 * Запросы платные, ответы лежат в out/real-cache/. Набор изменился — смените RUN, иначе вернётся прежний подбор.
 */
import { readFileSync } from 'node:fs';
import { smartCandidates } from '../src/ai/index.ts';
import type { SmartMatchItem, SmartMatchPick } from '../src/ai/index.ts';
import { analyzeReference, deltaE2000, describeColor, matchLegend, missingColors, renderPreview } from '../src/core/index.ts';
import type { Lab, MissingColor, Quad, RasterImage, ReferenceAnalysis, ReferenceLayout, Rgb } from '../src/core/index.ts';
import type { Backup } from '../src/storage/backup.ts';
import { css, escape, figure, ink, loadPhoto, num, path, referenceOf, smartOf, writeReport } from './real-common.ts';

const RUN = 'room';
const PAGES = [
  { photo: 'reference-013', number: 13, title: 'Ариэль и Себастьян' },
  { photo: 'reference-015', number: 15, title: 'Рапунцель' },
  { photo: 'reference-035', number: 35, title: 'Замок у моря' },
];
/** Отличие от образца (ΔE2000), с которого стоит сделать пробу, и доля картинки, с которой участок большой. */
const TRY_FIRST = 7;
const LARGE = 0.05;

const { set } = JSON.parse(readFileSync(path('public/data/marker-set.json'), 'utf8')) as Backup;
type Marker = (typeof set.markers)[number];
const markerOf = (number: number | null): Marker => {
  const marker = set.markers.find((item) => item.number === number);
  if (!marker) throw new Error(`Маркера ${number} нет в наборе`);
  return marker;
};
const paint = (analysis: ReferenceAnalysis, numbers: (number | null)[]): RasterImage =>
  renderPreview(analysis, numbers.map((number): Rgb => markerOf(number).rgb));
const usualCode = (labs: Lab[], symbols: string[]): (number | null)[] =>
  matchLegend(labs.map((lab, i) => ({ symbol: symbols[i], lab })), set.markers, { mode: 'harmony' }).map(({ markerNumber }) => markerNumber);

interface Row {
  symbol: string;
  need: Lab;
  share: number;
  marker: Marker;
  deltaE: number;
  reason: string;
  /** Маркер обычного подбора: в причинах модель называет его прежним. */
  before: number | null;
  /** Что выбрал второй прогон, если не то же самое. */
  other: number | null;
}

interface Page {
  number: number;
  title: string;
  analysis: ReferenceAnalysis;
  usual: (number | null)[];
  rows: Row[];
  note: string | null;
  missing: MissingColor[];
  cost: number;
}

async function solve({ photo, number, title }: (typeof PAGES)[number]): Promise<Page> {
  const { picture, strip, symbols } = await referenceOf(photo);
  const analysis = analyzeReference(loadPhoto(photo), { picture, strip: { quad: strip, count: symbols.length } });
  if (!analysis.confident) throw new Error(`${photo}: разбор образца сомнителен`);
  const squares = analysis.legend.squares.map(({ measurement }) => measurement);
  const labs = squares.map(({ lab }) => lab);
  const usual = usualCode(labs, symbols);
  const items = labs.map((lab, i): SmartMatchItem => ({
    symbol: symbols[i],
    rgb: squares[i].rgb,
    share: analysis.shares[i],
    candidates: smartCandidates(lab, set.markers, usual[i]),
    current: usual[i],
    locked: null,
  }));
  const request = { picture: analysis.picture, currentPreview: paint(analysis, usual), items, unique: true };
  // Второй прогон показывает, где модель колеблется.
  const [first, second] = await Promise.all([smartOf(photo, `${RUN}-1`, request), smartOf(photo, `${RUN}-2`, request)]);
  const rows = first.picks.map(({ symbol, markerNumber, reason }: SmartMatchPick, i): Row => {
    const marker = markerOf(markerNumber);
    const again = second.picks[i].markerNumber;
    return { symbol, need: labs[i], share: analysis.shares[i], marker, deltaE: deltaE2000(labs[i], marker.lab), reason, before: first.current[i], other: again === markerNumber ? null : again };
  });
  const missing = missingColors([{ pageId: photo, colors: labs.map((lab, i) => ({ symbol: symbols[i], lab })) }], set.markers);
  return { number, title, analysis, usual, rows, note: first.note, missing, cost: (first.usage.costUsd ?? 0) + (second.usage.costUsd ?? 0) };
}

/* ---------- Документ ---------- */

/** Те же слова, что в приложении. */
const closeness = (deltaE: number): string => (deltaE <= 3 ? 'отлично' : deltaE <= 6 ? 'хорошо' : deltaE <= 10 ? 'есть разница' : 'близкого нет');
const swatch = ({ number, lab, rgb }: Marker): string => `<span class="marker" style="background:${css(rgb)};color:${ink(lab)}">${number}</span>`;
const needsTry = ({ deltaE, share }: Row): boolean => deltaE > TRY_FIRST && share >= LARGE;

function row(item: Row): string {
  const { symbol, need, marker, deltaE, reason, before, other } = item;
  const why = [
    reason || 'Самый подходящий цвет в наборе.',
    /прежн/i.test(reason) ? `Прежний — ${before} ${escape(markerOf(before).name ?? '')}.` : '',
    needsTry(item) ? '<b>Большой участок, а точного цвета нет: сначала сделайте пробу.</b>' : '',
    other === null ? '' : `Можно и ${other} ${escape(markerOf(other).name ?? '')}: оба почти одинаково хороши.`,
  ].filter(Boolean);
  return `<tr><th>${escape(symbol)}</th><td><span class="need" style="background:${css(renderSrgb(need))}"></span> ${describeColor(need)}</td><td>${swatch(marker)}</td><td>${escape(marker.name ?? '')}</td><td class="${deltaE > 10 ? 'no' : deltaE > 6 ? 'warn' : 'ok'}">${closeness(deltaE)}</td><td>${why.join(' ')}</td></tr>`;
}

const renderSrgb = (lab: Lab): Rgb => {
  const square = pages.flatMap(({ analysis }) => analysis.legend.squares).find(({ measurement }) => measurement.lab === lab);
  return square?.measurement.rgb ?? [255, 255, 255];
};

function section({ number, title, analysis, usual, rows, note, missing }: Page): string {
  const code = rows.map(({ marker }) => marker.number);
  const order = [...rows].sort((a, b) => b.marker.lab[0] - a.marker.lab[0]);
  const far = rows.filter(({ deltaE }) => deltaE > 10);
  return `<section><h2>Страница ${number}. ${title}</h2>
<div class="pictures"><div><h3>Как в книге</h3>${figure(analysis.picture, '')}</div><div><h3>Как выйдет этими маркерами</h3>${figure(paint(analysis, code), '')}</div></div>
${note ? `<p>${escape(note)}</p>` : ''}
<h3>Какой значок каким маркером</h3>
<div class="scroll"><table><tr><th>Значок</th><th>Цвет в книге</th><th>Маркер</th><th>Название</th><th>Похож</th><th>Почему этот</th></tr>${rows.map(row).join('')}</table></div>
<h3>С чего начать: от светлых к тёмным</h3>
<p class="order">${order.map(({ symbol, marker }) => `<span class="step"><b>${escape(symbol)}</b>${swatch(marker)}</span>`).join('')}</p>
<h3>Чего нет в наборе</h3>
<p>${
    missing.length || far.length
      ? [
          ...missing.map(({ name, uses }) => `Для значка ${uses.map(({ symbol }) => `«${escape(symbol)}»`).join(', ')} (${name}) близкого маркера нет совсем.`),
          ...far.filter(({ symbol }) => !missing.some(({ uses }) => uses.some((use) => use.symbol === symbol))).map(({ symbol, need, marker }) => `Значок «${escape(symbol)}» (${describeColor(need)}): точного цвета нет, ${marker.number} — лучшее из того, что есть.`),
        ].join(' ')
      : 'Для каждого значка нашёлся достаточно близкий маркер.'
  }</p>
<details><summary>Обычный подбор, для сравнения</summary><div class="small-picture">${figure(paint(analysis, usual), '')}</div><p>${rows.map(({ symbol }, i) => `${escape(symbol)} → ${usual[i]}`).join(', ')}</p></details></section>`;
}

const pages = await Promise.all(PAGES.map(solve));
writeReport(
  'pages-13-15-35-report',
  'Чем красить страницы 13, 15 и 35',
  `<style>
.pictures{display:grid;grid-template-columns:1fr 1fr;gap:16px}.pictures h3{margin:8px 0}.small-picture{max-width:420px}
.marker{display:inline-block;min-width:56px;padding:6px 8px;border-radius:6px;text-align:center;font-weight:700;font-size:17px;line-height:1.3;border:1px solid rgba(0,0,0,.2)}
.need{display:inline-block;width:30px;height:22px;border-radius:4px;vertical-align:middle;border:1px solid rgba(0,0,0,.2)}
section td:first-child,section th{font-size:16px}section{break-before:page}.order{line-height:3}.step{white-space:nowrap;margin-right:14px}.step b{display:inline-block;min-width:18px;margin-right:4px;font-size:17px}
@media(max-width:700px){.pictures{grid-template-columns:1fr}}</style>
<p>Номера — с маркеров, цвета плашек — с ваших карточек, снятых в комнате. На экране цвет всегда немного не такой, как на бумаге. Перед большими участками сделайте пробу на квадратике полоски, как вы делали на странице 6.</p>
<p>Образцы на фото получились контрастными, поэтому маркеры могут оказаться чуть темнее, чем в книге. Если проба темнее, возьмите соседний цвет посветлее.</p>
<p>Где стоит «есть разница», точного цвета в наборе нет, выбран тот, что лучше смотрится вместе с остальными.</p>
${pages.map(section).join('')}`,
);
for (const { number, rows, missing, cost } of pages) {
  console.log(`Страница ${number}: ${rows.map(({ symbol, marker }) => `${symbol}→${marker.number}`).join(' ')}`);
  console.log(`  сначала проба: ${rows.filter(needsTry).map(({ symbol, marker, deltaE, share }) => `${symbol} ${marker.number} (ΔE ${num(deltaE)}, ${num(100 * share, 0)} %)`).join(', ') || '—'}; дальше 10: ${rows.filter(({ deltaE }) => deltaE > 10).map(({ symbol, marker, deltaE }) => `${symbol} ${marker.number} (${num(deltaE)})`).join(', ') || '—'}; прогоны разошлись: ${rows.flatMap(({ symbol, marker, other }) => (other === null ? [] : [`${symbol} ${marker.number}/${other}`])).join(', ') || '—'}; нет в наборе: ${missing.map(({ name, uses }) => `${name} ${uses.map(({ symbol }) => symbol)}`).join(', ') || '—'}; $${cost.toFixed(3)}`);
}

/* ---------- Страница 6 на новом наборе, только обычный подбор ---------- */

const quad = (...v: number[]): Quad => [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];
const SIX: ReferenceLayout = { picture: quad(146, 163, 1326, 131, 1395, 1750, 228, 1790), strip: { quad: quad(386, 1793, 1235, 1768, 1236, 1810, 387, 1835), count: 18 } };
const six = analyzeReference(loadPhoto('reference-006'), SIX);
const symbols = [...'1234567890abcdefhj'];
const labs = six.legend.squares.map(({ measurement }) => measurement.lab);
console.log(`Страница 6, обычный подбор: ${usualCode(labs, symbols).map((number, i) => `${symbols[i]}→${number} (${num(deltaE2000(labs[i], markerOf(number).lab))})`).join(' ')}`);
