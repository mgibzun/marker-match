/**
 * Насколько цвет зависит от съёмки: карточка 1 на солнце и в помещении, качество остальных фото.
 * node scripts/real-compare-shots.ts → out/real-shots-report.html
 */
import { gridHomography } from '../src/core/card.ts';
import { LINEAR_LUT, luminance } from '../src/core/color.ts';
import { rectQuad } from '../src/core/geometry.ts';
import { labToSrgb } from '../src/core/index.ts';
import type { CardGrid, Lab, Measurement, RasterImage } from '../src/core/index.ts';
import { medianLab, normalizedLabs, sampleZone } from '../src/core/measure.ts';
import { median, quantile } from '../src/core/stats.ts';
import { firstShots, loadCards, markVeiled, SUN_CARDS } from './real-cards.ts';
import type { Card, Pair } from './real-cards.ts';
import { css, escape, ink, num, writeReport } from './real-common.ts';

const cards = await loadCards(SUN_CARDS, 'raw');
const shots = firstShots(cards[0]);
markVeiled(shots);
const { image: homeImage, grid: homeGrid, pairs, curve } = shots;
const column = (pick: (pair: Pair) => number, from = pairs): number[] => from.map(pick);
const summary = (values: number[]): string =>
  `медиана ${num(median(values))}, 90-й процентиль ${num(quantile(values, 0.9))}, наибольшее ${num(Math.max(...values))}`;

/* ---------- Сдвиги ---------- */

const total = summary(column(({ deltaE }) => deltaE));
const residual = summary(column(({ residual: value }) => value));
const shifts = ['L', 'a', 'b'].map((axis, c) => {
  const values = pairs.map(({ sample, other: home }) => sample.measured.lab[c] - home.lab[c]);
  return { axis, middle: median(values), low: quantile(values, 0.1), high: quantile(values, 0.9) };
});
const LEVELS = [5, 15, 25, 35, 45, 55, 65, 75, 85, 95];
/** Остаток яркости по столбцам карточки: растёт к углу, куда бьёт солнце. */
const byColumn = Array.from({ length: 12 }, (_, col) => median(column(({ lift }) => lift, pairs.filter(({ sample }) => sample.cell % 12 === col))));

/** Самая тёмная печать заголовка: краска одна и та же, разница — только съёмка. */
function printedBlack(image: RasterImage, grid: CardGrid, white: Measurement['white']): Lab {
  const h = gridHomography(grid);
  if (!h) throw new Error('вырожденная сетка');
  const labs = normalizedLabs(sampleZone(image, rectQuad(h, 0.2, -1.6, 8.2, -0.95)), [LINEAR_LUT[white[0]], LINEAR_LUT[white[1]], LINEAR_LUT[white[2]]]);
  labs.sort((p, q) => p[0] - q[0]);
  return medianLab(labs.slice(Math.floor(0.02 * labs.length), Math.floor(0.08 * labs.length)));
}
const blacks = {
  sun: printedBlack(cards[0].image, cards[0].grid, cards[0].samples[5].measured.white)[0],
  home: printedBlack(homeImage, homeGrid, pairs[5].other.white)[0],
};

/* ---------- Качество фото ---------- */

function quality(name: string, cells: Measurement[], notes: string): string[] {
  const y = cells.map(({ white }) => luminance(LINEAR_LUT[white[0]], LINEAR_LUT[white[1]], LINEAR_LUT[white[2]]));
  // Тень с резким краем дала бы скачок белого между соседними образцами.
  const jumps = cells.flatMap((_, i) => [
    ...(i % 12 < 11 ? [Math.max(y[i] / y[i + 1], y[i + 1] / y[i])] : []),
    ...(i < 60 ? [Math.max(y[i] / y[i + 12], y[i + 12] / y[i])] : []),
  ]);
  const levels = cells.map(({ white }) => Math.max(...white));
  const flags = new Map<string, number>();
  for (const { flags: list } of cells) for (const flag of list) flags.set(flag, (flags.get(flag) ?? 0) + 1);
  return [
    name,
    `${Math.min(...levels)}–${Math.max(...levels)}`,
    `×${num(Math.max(...y) / Math.min(...y), 2)}`,
    `×${num(Math.max(...jumps), 2)}`,
    [...flags].map(([flag, count]) => `${flag}: ${count}`).join(', ') || 'нет',
    notes,
  ];
}
const remarks = ({ samples }: Card): string =>
  samples.filter(({ status, note }) => status !== 'empty' && note).map(({ number, note }) => `${number}: ${note}`).join('; ') || '—';
const photos = [
  quality('Карточка 1, в помещении', pairs.map(({ other: home }) => home), '—'),
  ...cards.map((card) => quality(`${card.title}, солнце`, card.samples.map(({ measured }) => measured), remarks(card))),
];

/* ---------- Отчёт ---------- */

const row = (cells: string[], tag = 'td'): string => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const chip = (lab: Lab): string => `<span class="chip" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${lab.map((v) => num(v, 0)).join(' / ')}</span>`;
const worst = [...pairs].sort((p, q) => q.deltaE - p.deltaE);
writeReport(
  'real-shots-report',
  'Насколько цвет зависит от съёмки',
  `<p>Одна и та же карточка 1 снята в помещении и на улице под солнцем. По каждому из 72 маркеров сравнены измеренные цвета. Какой снимок ближе к настоящему цвету, по этим данным сказать нельзя: эталона нет.</p>
<h2>Расхождение</h2>
<table>${row(['ΔE2000 между снимками', total])}${row(['То же без общего сдвига светлоты', residual])}${shifts.map(({ axis, middle, low, high }) => row([`Сдвиг ${axis}: солнце минус помещение`, `медиана ${num(middle)}, от ${num(low)} до ${num(high)}`])).join('')}${row(['Чёрная печать заголовка, L', `в помещении ${num(blacks.home)}, на солнце ${num(blacks.sun)}`])}</table>
<h3>Насколько солнце высветляет</h3>
<div class="scroll"><table>${row(['L в помещении', ...LEVELS.map(String)], 'th')}${row(['L на солнце выше на', ...LEVELS.map((l) => num(curve(l)))])}</table>
<table>${row(['Столбец карточки', ...byColumn.map((_, i) => String(i + 1))], 'th')}${row(['Остаток L', ...byColumn.map((v) => num(v))])}</table></div>
<h2>Качество фото карточек</h2>
<div class="scroll"><table>${row(['Фото', 'Бумага, 0–255', 'Перепад света по карточке', 'Наибольший скачок между соседями', 'Флаги', 'Замечания'], 'th')}${photos.map((cells) => row(cells)).join('')}</table></div>
<h2>Все маркеры карточки 1, от худшего</h2>
<div class="scroll"><table>${row(['№', 'Название', 'Помещение', 'Солнце', 'ΔE', 'ΔE без общего сдвига'], 'th')}${worst
    .map(({ sample, other: home, deltaE, residual: rest }) => row([`<b>${sample.number}</b>`, escape(sample.name), chip(home.lab), chip(sample.measured.lab), num(deltaE), num(rest)]))
    .join('')}</table></div>`,
);
console.log(`ΔE: ${total}\nбез общего сдвига светлоты: ${residual}`);
for (const { axis, middle, low, high } of shifts) console.log(`сдвиг ${axis}: ${num(middle)} (${num(low)} … ${num(high)})`);
console.log(`чёрная печать: дом ${num(blacks.home)}, солнце ${num(blacks.sun)}`);
console.log(`кривая L: ${LEVELS.map((l) => `${l}→+${num(curve(l))}`).join('  ')}`);
console.log(`остаток L по столбцам: ${byColumn.map((v) => num(v)).join('  ')}`);
console.log(`худшие: ${worst.slice(0, 8).map(({ sample, deltaE }) => `${sample.number} ${sample.name} ${num(deltaE)}`).join(', ')}`);
console.log(`лучшие: ${worst.slice(-5).map(({ sample, deltaE }) => `${sample.number} ${sample.name} ${num(deltaE)}`).join(', ')}`);
for (const cells of photos) console.log(cells.slice(0, 5).join(' | '));
