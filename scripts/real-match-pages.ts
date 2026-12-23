/**
 * Подбор маркеров по страницам книги: node scripts/real-match-pages.ts → out/real-pages-report.html
 * Набор берётся из public/data/marker-set.json: сначала запустите scripts/real-build-set.ts.
 */
import { readFileSync } from 'node:fs';
import { LINEAR_LUT, luminance } from '../src/core/color.ts';
import { deltaE2000, detectLegend, labToSrgb, matchLegend, matchPercent } from '../src/core/index.ts';
import type { Lab, LegendDetection, MarkerPick, PickWarning, Point, Quad, RasterImage } from '../src/core/index.ts';
import { normalizedLabs, paperColor, robustLab, sampleZone } from '../src/core/measure.ts';
import type { Backup } from '../src/storage/backup.ts';
import { css, escape, figure, ink, label, legendOf, loadPhoto, num, outline, path, sentRequests, writeReport } from './real-common.ts';
import type { Crop } from './real-common.ts';

const PAGES = [
  { photo: 'page-001', title: 'Страница 1' },
  { photo: 'page-05-princesses', title: 'Страница 5, снята вчера в помещении' },
  { photo: 'page-006-partly-colored', title: 'Страница 6, частично раскрашена' },
  { photo: 'page-068', title: 'Страница 68' },
  { photo: 'page-089', title: 'Страница 89' },
];
/** Номера, подписанные от руки на странице 6. */
const HER_PICKS: [string, number][] = [['8', 344], ['9', 331], ['b', 148], ['c', 334]];
/** Что на самом деле видно в этих квадратах на увеличенном фото. */
const IN_SQUARE: Record<string, string> = {
  '8': 'печать, внизу мазок маркером',
  '9': 'пробы несколькими разными синими',
  b: 'печать',
  c: 'печать, внизу мазок маркером',
};
/**
 * Места рисунка на странице 6, закрашенные маркером: [x0, y0, x1, y1] краски и чистой бумаги рядом, в том же свете.
 * Номер известен только из подписи под квадратом, какой маркер лежит на рисунке, проверяется по цвету.
 */
type Box = [number, number, number, number];
const PATCHES: { what: string; hers: number; light: string; paint: Box; paper: Box }[] = [
  { what: 'джинн, значок 8', hers: 344, light: 'солнце', paint: [1220, 1290, 1246, 1330], paper: [1267, 1290, 1274, 1330] },
  { what: 'джинн, значок 8', hers: 344, light: 'тень', paint: [1180, 545, 1205, 635], paper: [1242, 545, 1251, 635] },
  { what: 'кожа, значок c', hers: 334, light: 'солнце', paint: [600, 1265, 635, 1300], paper: [676, 1265, 700, 1300] },
  { what: 'тень на коже, значок b', hers: 148, light: 'солнце', paint: [250, 975, 280, 1005], paper: [190, 985, 215, 1010] },
  { what: 'плащ, значок 9', hers: 331, light: 'солнце', paint: [62, 1070, 84, 1190], paper: [28, 1070, 42, 1190] },
  { what: 'плащ, значок 9', hers: 331, light: 'тень', paint: [80, 480, 102, 580], paper: [47, 480, 62, 580] },
];
const WARNINGS: Record<PickWarning, string> = {
  'no-close-match': 'близкого маркера нет',
  'similar-to-other': 'почти как у другого значка',
  'breaks-harmony': 'спорит с родственными',
};

const { set } = JSON.parse(readFileSync(path('public/data/marker-set.json'), 'utf8')) as Backup;
const markers = new Map(set.markers.map((marker) => [marker.number, marker]));
/** Образцы, которых нет в наборе: пустые и сомнительные. */
const skipped = new Map(
  set.cards.flatMap(({ cells, names }) => cells.map((n, i): [number | null, string] => [n, names?.[i] ?? ''])).filter(([n]) => n !== null && !markers.has(n)),
);

interface Page {
  photo: string;
  title: string;
  image: RasterImage;
  strip: Quad;
  symbols: string[];
  found: LegendDetection;
  picks: MarkerPick[];
}

async function matchPage({ photo, title }: (typeof PAGES)[number]): Promise<Page> {
  const image = loadPhoto(photo);
  const { strip, symbols } = await legendOf(photo);
  const found = detectLegend(image, { quad: strip, count: symbols.length });
  const legend = found.squares.map(({ measurement }, i) => ({ symbol: symbols[i], lab: measurement.lab }));
  return { photo, title, image, strip, symbols, found, picks: matchLegend(legend, set.markers, { mode: 'harmony' }) };
}

const chip = (lab: Lab, text = lab.map((v) => num(v, 0)).join(' / ')): string =>
  `<span class="chip" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${text}</span>`;
const row = (cells: string[], tag = 'td', kind = ''): string => `<tr class="${kind}">${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const markerChip = (number: number, deltaE: number): string => {
  const marker = markers.get(number);
  return marker ? `${chip(marker.lab, `<b>${number}</b>`)} ${matchPercent(deltaE)} %` : String(number);
};

/** Часть фото вокруг полоски. */
function around(squares: readonly { quad: Quad }[], image: RasterImage): Crop {
  const points: Point[] = squares.flatMap(({ quad }) => [...quad]);
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  const x = Math.max(0, Math.min(...xs) - 40);
  const y = Math.max(0, Math.min(...ys) - 50);
  return { x, y, width: Math.min(image.width, Math.max(...xs) + 40) - x, height: Math.min(image.height, Math.max(...ys) + 50) - y };
}

/** Освещение полоски: по нему видно, не прошла ли через неё граница тени. */
function light({ squares }: LegendDetection): { range: string; jump: number; shadow: boolean } {
  const y = squares.map(({ measurement: { white } }) => luminance(LINEAR_LUT[white[0]], LINEAR_LUT[white[1]], LINEAR_LUT[white[2]]));
  const levels = squares.map(({ measurement }) => Math.max(...measurement.white));
  const jump = Math.max(...y.slice(1).map((v, i) => Math.max(v / y[i], y[i] / v)));
  return { range: `${Math.min(...levels)}–${Math.max(...levels)}`, jump, shadow: jump > 1.25 };
}

function pageSection({ photo, title, image, strip, symbols, found, picks }: Page): string {
  const overlay = found.squares
    .map(({ quad, measurement }, i) => {
      const top = { x: (quad[0].x + quad[1].x) / 2, y: Math.min(quad[0].y, quad[1].y) - 7 };
      return outline(quad, '') + outline(measurement.zone, 'bad') + label(top, symbols[i]);
    })
    .join('');
  const rows = picks.map((pick, i) => {
    const { measurement } = found.squares[i];
    const marker = pick.markerNumber === null ? undefined : markers.get(pick.markerNumber);
    if (!marker || pick.deltaE === null) return row([`<b>${escape(pick.symbol)}</b>`, chip(measurement.lab), '—', '', '', '', '', ''], 'td', 'no');
    const spare = pick.candidates.filter(({ markerNumber }) => markerNumber !== pick.markerNumber).slice(0, 4);
    const notes = [...pick.warnings.map((warning) => WARNINGS[warning]), ...measurement.flags];
    return row(
      [
        `<b>${escape(pick.symbol)}</b>`,
        chip(measurement.lab),
        chip(marker.lab),
        `<b>${marker.number}</b> ${escape(marker.name ?? '')}`,
        `${matchPercent(pick.deltaE)} % <span class="small">ΔE ${num(pick.deltaE)}</span>`,
        spare.map(({ markerNumber, deltaE }) => markerChip(markerNumber, deltaE)).join(' '),
        pick.related.map(escape).join(' '),
        notes.join('; '),
      ],
      'td',
      pick.warnings.includes('no-close-match') ? 'no' : pick.warnings.length ? 'warn' : '',
    );
  });
  const { range, jump, shadow } = light(found);
  return `<h2>${title} <span class="small">${photo}</span></h2>
<p class="small">Квадратов ${found.squares.length}, деление ${found.confident ? 'уверенное' : 'неуверенное'}. Бумага у полоски ${range} из 255, наибольший скачок света между соседними квадратами ×${num(jump, 2)}: граница тени ${shadow ? 'проходит через полоску' : 'полоску не задела'}.</p>
${figure(image, outline(strip, 'frame') + overlay, around(found.squares, image))}
<div class="scroll"><table>${row(['Значок', 'Цвет страницы', 'Маркер', 'Номер и название', 'Совпадение', 'Запасные', 'Родственные', 'Замечания'], 'th')}${rows.join('')}</table></div>
<details><summary>Всё фото</summary>${figure(image, outline(strip, 'frame') + overlay)}</details>`;
}

/* ---------- Сверка со страницей 6 ---------- */

interface Verdict {
  symbol: string;
  hers: number;
  ours: number | null;
  place: number;
  fromSquare: number;
  between: number;
  square: Lab;
}

function verdicts({ symbols, found, picks }: Page): Verdict[] {
  return HER_PICKS.map(([symbol, hers]) => {
    const i = symbols.indexOf(symbol);
    const pick = picks[i];
    const square = found.squares[i].measurement.lab;
    const target = markers.get(hers);
    if (!target) throw new Error(`Маркера ${hers} нет в наборе`);
    const ours = pick.markerNumber === null ? undefined : markers.get(pick.markerNumber);
    const fromSquare = deltaE2000(square, target.lab);
    return {
      symbol,
      hers,
      ours: pick.markerNumber,
      place: 1 + set.markers.filter((marker) => deltaE2000(square, marker.lab) < fromSquare).length,
      fromSquare,
      between: ours ? deltaE2000(ours.lab, target.lab) : NaN,
      square,
    };
  });
}

/** Та же краска на рисунке и на карточке: насколько сходятся измерения двух фото. */
function samePaint({ image }: Page): { what: string; hers: number; light: string; lab: Lab; deltaE: number; place: number; nearest: number }[] {
  const quad = ([x0, y0, x1, y1]: Box): Quad => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  return PATCHES.map(({ what, hers, light: lit, paint, paper }) => {
    const white = paperColor(sampleZone(image, quad(paper)));
    const target = markers.get(hers);
    if (!white || !target) throw new Error(`Не измерить: ${what}`);
    const lab = robustLab(normalizedLabs(sampleZone(image, quad(paint)), white));
    const near = [...set.markers].sort((a, b) => deltaE2000(lab, a.lab) - deltaE2000(lab, b.lab));
    return { what, hers, light: lit, lab, deltaE: deltaE2000(lab, target.lab), place: 1 + near.indexOf(target), nearest: near[0].number };
  });
}

const pages = await Promise.all(PAGES.map(matchPage));
const colored = pages.find(({ photo }) => photo === 'page-006-partly-colored');
if (!colored) throw new Error('нет страницы 6');
const checked = verdicts(colored);
const paints = samePaint(colored);
const spares = (symbol: string): number[] => colored.picks[colored.symbols.indexOf(symbol)].candidates.map(({ markerNumber }) => markerNumber);
const checkTable = `<table>${row(['Значок', 'Что в квадрате', 'Цвет квадрата', 'Её маркер', 'ΔE квадрата до её маркера', 'Место её маркера по близости', 'Наш выбор', 'Её маркер среди запасных', 'ΔE между выборами'], 'th')}${checked
  .map(({ symbol, hers, ours, place, fromSquare, between, square }) =>
    row([
      `<b>${symbol}</b>`,
      IN_SQUARE[symbol],
      chip(square),
      `${chip(markers.get(hers)?.lab ?? square, `<b>${hers}</b>`)} ${escape(markers.get(hers)?.name ?? '')}`,
      num(fromSquare),
      `${place} из ${set.markers.length}`,
      ours === null ? '—' : `${chip(markers.get(ours)?.lab ?? square, `<b>${ours}</b>`)} ${escape(markers.get(ours)?.name ?? '')}`,
      ours === hers ? 'первый вариант' : spares(symbol).includes(hers) ? 'да' : 'нет',
      num(between),
    ], 'td', ours === hers ? 'ok' : spares(symbol).includes(hers) ? 'warn' : 'no'),
  )
  .join('')}</table>`;

const paintTable = `<table>${row(['Место рисунка', 'Свет', 'Цвет на странице', 'Маркер по подписи', 'ΔE с карточкой', 'Место среди всех маркеров', 'Самый близкий'], 'th')}${paints
  .map(({ what, hers, light: lit, lab, deltaE, place, nearest }) =>
    row([what, lit, chip(lab), chip(markers.get(hers)?.lab ?? lab, `<b>${hers}</b>`), num(deltaE), `${place} из ${set.markers.length}`, chip(markers.get(nearest)?.lab ?? lab, `<b>${nearest}</b>`)], 'td', place === 1 ? 'ok' : 'no'),
  )
  .join('')}</table>`;

writeReport(
  'real-pages-report',
  'Подбор маркеров по страницам',
  `<p>Набор: ${set.markers.length} маркеров. Не участвуют ${skipped.size}: ${[...skipped].map(([n, name]) => `${n} ${escape(name)}`).join(', ')}. Запросов к API на всю задачу: ${sentRequests()}.</p>
<p class="small">Голубая рамка — найденный квадрат, красная — зона измерения, пунктир — рамка от модели. Проценты: 100 % — цвета неотличимы.</p>
<h2>Сверка с её выбором на странице 6</h2><div class="scroll">${checkTable}</div>
<h3>Та же краска на рисунке и на карточке</h3>
<p class="small">Большие области страницы 6 уже закрашены. Если маркер тот же, цвет на странице должен совпасть с карточкой. 344, 334 и 148 совпали. Плащ с 331 не совпал: вероятно, он закрашен другим маркером.</p><div class="scroll">${paintTable}</div>
${pages.map(pageSection).join('')}`,
);

for (const { title, symbols, found, picks } of pages) {
  const { range, jump } = light(found);
  console.log(`\n${title}: ${found.squares.length} (${found.confident ? 'уверенно' : 'неуверенно'}), бумага ${range}, скачок ×${num(jump, 2)}`);
  console.log(picks.map((pick) => `${pick.symbol}→${pick.markerNumber} (${pick.deltaE === null ? '—' : num(pick.deltaE)}${pick.warnings.map((w) => `, ${w}`).join('')})`).join('  '));
  const deltas = picks.map(({ deltaE }) => deltaE ?? NaN).sort((a, b) => a - b);
  console.log(`ΔE: среднее ${num(deltas.reduce((a, b) => a + b, 0) / deltas.length)}, наибольшее ${num(deltas.at(-1) ?? NaN)}; значков ${symbols.length}`);
}
console.log('\nСтраница 6, та же краска на рисунке и на карточке:');
for (const { what, hers, light: lit, lab, deltaE, place, nearest } of paints) {
  console.log(`${what}, ${lit}: ${lab.map((v) => num(v, 0)).join('/')}; до ${hers} ΔE ${num(deltaE)}, место ${place}, ближе всех ${nearest}`);
}
console.log('\nСтраница 6, сверка:');
for (const { symbol, hers, ours, place, fromSquare, between, square } of checked) {
  console.log(`${symbol}: её ${hers}, наш ${ours}; квадрат ${square.map((v) => num(v, 0)).join('/')} (${IN_SQUARE[symbol]}), маркер ${markers.get(hers)?.lab.map((v) => num(v, 0)).join('/')}; ΔE до её ${num(fromSquare)}, место ${place}; между выборами ${num(between)}; среди запасных: ${spares(symbol).includes(hers)} ${spares(symbol)}`);
}
