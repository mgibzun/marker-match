/**
 * Страница 6: образец, превью нашим кодом и то, что получилось на бумаге.
 * node scripts/real-reference-006.ts → out/reference-006-report.html
 * Перед первым запуском: python scripts/core-make-fixtures.py
 */
import { gridHomography } from '../src/core/card.ts';
import { labToXyz, linearToLab, LINEAR_LUT, xyzToLinear } from '../src/core/color.ts';
import type { LinearRgb } from '../src/core/color.ts';
import { rectQuad } from '../src/core/geometry.ts';
import { analyzeReference, deltaE2000, describeColor, detectLegend, labToSrgb, matchLegend, renderPreview } from '../src/core/index.ts';
import type { CardGrid, Lab, LegendDetection, MarkerColor, Quad, RasterImage } from '../src/core/index.ts';
import { sampleZone } from '../src/core/measure.ts';
import { flattenPicture } from '../src/core/picture.ts';
import { median, quantile } from '../src/core/stats.ts';
import { firstShots, loadCards, markVeiled, SUN_CARDS } from './real-cards.ts';
import { css, escape, figure, ink, loadPhoto, num, writeReport } from './real-common.ts';

const SYMBOLS = '1234567890abcdefhj';
/** Код, который приложение выдало раньше по полоске, снятой на солнце. */
const OLD_CODE = [152, 146, 139, 273, 349, 397, 351, 120, 376, 323, 156, 148, 370, 278, 127, 158, 142, 322];
/** Подписано от руки под квадратами готовой страницы. */
const HAND: Record<string, number> = { '5': 315, '8': 344, '9': 331, b: 148, c: 334 };
/** Эти квадраты страницы закрашены пробами: их цвет — не печать. */
const TRIED = '89de';

// Рамки размечены глазами.
const quad = (...v: number[]): Quad => [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];
const REFERENCE = { picture: quad(146, 163, 1326, 131, 1395, 1750, 228, 1790), strip: { quad: quad(386, 1793, 1235, 1768, 1236, 1810, 387, 1835), count: SYMBOLS.length } };
const FINISHED = { picture: quad(108, 32, 1386, 58, 1390, 1854, 70, 1862), strip: quad(226, 1887, 1210, 1868, 1211, 1918, 227, 1938) };
const SUNNY_STRIP = quad(177, 1863, 1127, 1850, 1128, 1897, 178, 1910);

const cards = await loadCards(SUN_CARDS, 'raw');
const shots = firstShots(cards[0]);
markVeiled(shots);
/** Код для страницы выдавался по карточкам, снятым на солнце, поэтому и набор здесь тот же. */
const set = {
  markers: cards.flatMap((card) => card.samples).filter(({ status }) => status === 'painted').map(({ number, measured }): MarkerColor => ({ number, lab: measured.lab, enabled: true })),
};
const samples = new Map(cards.flatMap((card) => card.samples).map((sample) => [sample.number, sample]));
/** Карточка 1 снята ещё и в комнате. */
const roomLab = new Map(shots.pairs.map(({ sample, other: home }): [number, Lab] => [sample.number, home.lab]));
const markerLab = (number: number): Lab => {
  const sample = samples.get(number);
  if (!sample) throw new Error(`Нет маркера ${number}`);
  return sample.measured.lab;
};
const nameOf = (number: number | null): string => (number === null ? '—' : `${number} ${samples.get(number)?.name ?? ''}`);

/* ---------- Образец и превью ---------- */

const analysis = analyzeReference(loadPhoto('reference-006'), REFERENCE);
const labsOf = ({ squares }: LegendDetection): Lab[] => squares.map(({ measurement }) => measurement.lab);
const legendOf = (labs: Lab[]) => labs.map((lab, i) => ({ symbol: SYMBOLS[i], lab }));
const printed = labsOf(analysis.legend);
const picks = matchLegend(legendOf(printed), set.markers, { mode: 'harmony' });
const newCode = picks.map(({ markerNumber }) => markerNumber ?? 0);
const preview = (code: number[]): RasterImage => renderPreview(analysis, code.map((number) => labToSrgb(markerLab(number))));

/* ---------- Готовая страница: цвет каждого значка ---------- */

const finished = flattenPicture(loadPhoto('page-006-finished'), FINISHED.picture, FINISHED.strip, 600);
const onPage = SYMBOLS.split('').map((_, k): { lab: Lab; count: number } | null => {
  // Рисунок тот же, поэтому место каждого значка известно с образца. Края заливок пропускаются.
  const { width, height } = analysis.picture;
  const labs: Lab[] = [];
  for (let y = 5; y < height - 5; y++) {
    for (let x = 5; x < width - 5; x++) {
      if (![-5, 0, 5].every((dy) => [-5, 0, 5].every((dx) => analysis.classes[(y + dy) * width + x + dx] === k))) continue;
      const i = 3 * (Math.floor(((y + 0.5) / height) * finished.height) * finished.width + Math.floor(((x + 0.5) / width) * finished.width));
      labs.push(linearToLab(finished.pixels[i], finished.pixels[i + 1], finished.pixels[i + 2]));
    }
  }
  return labs.length < 60 ? null : { count: labs.length, lab: [0, 1, 2].map((c) => median(labs.map((lab) => lab[c]))) as Lab };
});

/* ---------- Почему «2» — 146 ---------- */

const strips: [string, Lab[]][] = [
  ['страница на солнце', labsOf(detectLegend(loadPhoto('page-006-partly-colored'), { quad: SUNNY_STRIP, count: SYMBOLS.length }))],
  ['готовая страница, комната', labsOf(detectLegend(loadPhoto('page-006-finished'), { quad: FINISHED.strip, count: SYMBOLS.length }))],
  ['образец, комната', printed],
];
const rawReference = labsOf(detectLegend(loadPhoto('reference-006'), REFERENCE.strip));
const withBlack: MarkerColor[] = [...set.markers, ...[324, 135].map((number) => ({ number, lab: roomLab.get(number) ?? markerLab(number), enabled: true }))];
const roomSet: MarkerColor[] = set.markers.map((marker) => ({ ...marker, lab: roomLab.get(marker.number) ?? marker.lab }));
const choose = (labs: Lab[], markers: MarkerColor[], mode: 'nearest' | 'unique' | 'harmony'): string => {
  const { markerNumber, deltaE } = matchLegend(legendOf(labs), markers, { mode })[1];
  return `<b>${markerNumber}</b> (${num(deltaE ?? 0)})`;
};

/* ---------- Две точки: бумага и печатный чёрный ---------- */

/** Каким считать настоящий печатный чёрный, доля бумаги. */
const TRUE_BLACK = 0.02;
const toLinear = (lab: Lab): LinearRgb => xyzToLinear(labToXyz(lab));
const twoPoint = (lab: Lab, black: readonly number[]): Lab =>
  linearToLab(...(toLinear(lab).map((v, c) => Math.max(0, ((v - black[c]) / (1 - black[c])) * (1 - TRUE_BLACK) + TRUE_BLACK)) as LinearRgb));

/** Самые тёмные точки крупного чёрного заголовка карточки, линейный RGB относительно бумаги. */
function headerBlack(image: RasterImage, grid: CardGrid, white: readonly number[]): number[] {
  const h = gridHomography(grid);
  if (!h) throw new Error('вырожденная сетка');
  const pixels = sampleZone(image, rectQuad(h, 0.2, -1.6, 8.2, -0.95));
  const rows = Array.from({ length: pixels.length / 3 }, (_, i) => [0, 1, 2].map((c) => pixels[3 * i + c] / LINEAR_LUT[white[c]])).sort((a, b) => a[1] - b[1]);
  const dark = rows.slice(Math.floor(0.01 * rows.length), Math.floor(0.05 * rows.length));
  return [0, 1, 2].map((c) => median(dark.map((row) => row[c])));
}

const clear = shots.pairs.filter(({ sample }) => !sample.measured.flags.includes('glare'));
const [sun, room] = [clear.map(({ sample }) => sample.measured.lab), clear.map(({ other: home }) => home.lab)];
const [sunBlack, roomBlack] = [headerBlack(cards[0].image, cards[0].grid, cards[0].samples[5].measured.white), headerBlack(shots.image, shots.grid, shots.pairs[5].other.white)];
const gaps = (a: Lab[], b: Lab[]): number[] => a.map((lab, i) => deltaE2000(lab, b[i]));
const grey = (level: number): number[] => [level, level, level];
let limit = { middle: Infinity, sun: 0, room: 0 };
for (let a = 0; a <= 0.1; a += 0.005) {
  for (let b = 0; b <= 0.1; b += 0.005) {
    const middle = median(gaps(sun.map((lab) => twoPoint(lab, grey(a))), room.map((lab) => twoPoint(lab, grey(b)))));
    if (middle < limit.middle) limit = { middle, sun: a, room: b };
  }
}
const pure = [...SYMBOLS].flatMap((symbol, i) => (i > 0 && !TRIED.includes(symbol) ? [i] : []));
const stripGaps = (a: Lab[], b: Lab[]): number[] => gaps(pure.map((i) => a[i]), pure.map((i) => b[i]));
const byOwnBlack = (labs: Lab[]): Lab[] => labs.map((lab) => twoPoint(lab, toLinear(labs[0]).map((v) => Math.max(0, v))));
const [sunny, indoor] = [strips[0][1], strips[1][1]];
const twoPointRows: [string, number[], number[]][] = [
  ['Карточка 1, солнце и комната: чёрный заголовок', gaps(sun, room), gaps(sun.map((lab) => twoPoint(lab, sunBlack)), room.map((lab) => twoPoint(lab, roomBlack)))],
  ['Карточка 1: лучший возможный чёрный, подобран перебором', gaps(sun, room), gaps(sun.map((lab) => twoPoint(lab, grey(limit.sun))), room.map((lab) => twoPoint(lab, grey(limit.room))))],
  ['Полоска страницы, солнце и комната: квадрат «1»', stripGaps(sunny, indoor), stripGaps(byOwnBlack(sunny), byOwnBlack(indoor))],
  ['Мелкие квадраты образца и полоска страницы: квадрат «1»', stripGaps(rawReference, indoor), stripGaps(byOwnBlack(rawReference), byOwnBlack(indoor))],
  ['Цвета образца, уточнённые по картинке, и полоска страницы', stripGaps(printed, indoor), stripGaps(byOwnBlack(printed), byOwnBlack(indoor))],
];

/* ---------- Отчёт ---------- */

const chip = (lab: Lab, text = lab.map((v) => num(v, 0)).join(' / ')): string => `<span class="chip" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${text}</span>`;
const row = (cells: string[], tag = 'td'): string => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const table = (head: string[], rows: string[][]): string => `<div class="scroll"><table>${row(head, 'th')}${rows.map((cells) => row(cells)).join('')}</table></div>`;
const summary = (values: number[]): string => `медиана ${num(median(values))}, 90 % до ${num(quantile(values, 0.9))}`;
const shown = (title: string, image: RasterImage): string => `<div><h3>${title}</h3>${figure(image, '')}</div>`;
const far = (deltaE: number): string => `<span class="${deltaE > 8 ? 'no' : deltaE > 5 ? 'warn' : 'ok'}">${num(deltaE)}</span>`;

const codeRows = printed.map((lab, i) => {
  const page = onPage[i];
  const number = OLD_CODE[i];
  return [
    `<b>${SYMBOLS[i]}</b>`,
    num(100 * analysis.shares[i]),
    `${chip(lab)} ${describeColor(lab)}`,
    `${chip(markerLab(number), String(number))} ${escape(samples.get(number)?.name ?? '')}`,
    far(deltaE2000(lab, markerLab(number))),
    `${chip(markerLab(newCode[i]), String(newCode[i]))} ${escape(samples.get(newCode[i])?.name ?? '')}`,
    far(deltaE2000(lab, markerLab(newCode[i]))),
    page ? chip(page.lab) : 'мало места',
    page ? num(deltaE2000(page.lab, markerLab(number))) : '',
    HAND[SYMBOLS[i]] ? `${HAND[SYMBOLS[i]]}${page ? `, ΔE ${num(deltaE2000(page.lab, markerLab(HAND[SYMBOLS[i]])))}` : ''}` : '',
  ];
});
const lab146 = roomLab.get(146) ?? markerLab(146);
writeReport(
  'reference-006-report',
  'Страница 6: образец, превью и результат',
  `<div class="four">${shown('Образец', analysis.picture)}${shown('Превью: код, который мы выдали', preview(OLD_CODE))}${shown('Превью: нынешний подбор от образца', preview(newCode))}${shown('Что получилось на бумаге', loadPhoto('page-006-finished'))}</div>
<style>.four{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}.four h3{min-height:3em}@media(max-width:800px){.four{grid-template-columns:1fr 1fr}}</style>
<h2>Значок за значком</h2>
<p class="small">ΔE до 5 почти не видна, больше 8 заметна сразу. Цвет на бумаге снят в комнате, цвета маркеров — на солнце, поэтому совпадение до 5 означает «скорее всего этот маркер».</p>
${table(['Значок', 'Площадь, %', 'Образец', 'Выданный код', 'ΔE до образца', 'Нынешний подбор', 'ΔE до образца', 'На бумаге', 'ΔE до выданного', 'Подписано от руки'], codeRows)}
<h2>Почему «2» стал коричневым</h2>
${table(['Откуда цвет «2»', 'Цвет', 'nearest', 'unique', 'harmony', 'harmony, в наборе есть чёрный 324', 'harmony, карточка 1 снята в комнате'], strips.map(([title, labs]) => [title, chip(labs[1]), choose(labs, set.markers, 'nearest'), choose(labs, set.markers, 'unique'), choose(labs, set.markers, 'harmony'), choose(labs, withBlack, 'harmony'), choose(labs, roomSet, 'harmony')]))}
<p>Маркер 146 Cocoa: на карточке, снятой на солнце, ${chip(markerLab(146))}, на той же карточке в комнате ${chip(lab146)}. Соперник 348 Brownish Black: ${chip(markerLab(348))}.</p>
<h2>Одна и та же полоска на разных снимках</h2>
${table(['Значок', 'Солнце', 'Комната', 'Образец: мелкий квадрат', 'Образец: уточнён по картинке'], [...SYMBOLS].map((symbol, i) => [`<b>${symbol}</b>${TRIED.includes(symbol) ? ' (есть пробы)' : ''}`, chip(sunny[i]), chip(indoor[i]), chip(rawReference[i]), chip(printed[i])]))}
<h2>Две точки: бумага и печатный чёрный</h2>
${table(['Что сравнивается', 'Только бумага, ΔE', 'Бумага и чёрный, ΔE'], twoPointRows.map(([title, before, after]) => [title, summary(before), summary(after)]))}
<p class="small">Подписи под образцами карточки для второй точки не годятся: мелкий текст на фото размыт до серого.</p>`,
);
console.log(`Прежний код: ${OLD_CODE.map((n, i) => `${SYMBOLS[i]}→${n}`).join(' ')}`);
console.log(`Нынешний подбор: ${picks.map(({ symbol, markerNumber, deltaE }) => `${symbol}→${markerNumber} (${num(deltaE ?? 0)})`).join(' ')}`);
console.log(`«2»: образец ${printed[1].map((v) => num(v, 0)).join('/')}; ${nameOf(146)} ΔE ${num(deltaE2000(printed[1], markerLab(146)))}, ${nameOf(newCode[1])} ΔE ${num(deltaE2000(printed[1], markerLab(newCode[1])))}`);
const followed = onPage.flatMap((page, i) => (page && '56789b'.includes(SYMBOLS[i]) ? [deltaE2000(page.lab, markerLab(OLD_CODE[i]))] : []));
console.log(`превью и бумага там, где красили по коду (5 6 7 8 9 b): ${followed.map((v) => num(v)).join(', ')}`);
for (const [title, before, after] of twoPointRows) console.log(`${title}: ${summary(before)} → ${summary(after)}`);
