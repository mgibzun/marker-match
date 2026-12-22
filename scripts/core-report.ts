/**
 * Отчёт ядра на образцах: node scripts/core-report.ts
 * Пишет out/core-report.html — самодостаточную страницу для проверки глазами.
 * Перед первым запуском: python scripts/core-make-fixtures.py
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  defaultSymbols,
  deltaE2000,
  detectLegend,
  matchLegend,
  matchPercent,
  measureCard,
  refineCardGrid,
  srgbToLab,
} from '../src/core/index.ts';
import type { CardGrid, Lab, MarkerPick, Measurement, Point, Quad, RasterImage, Rgb } from '../src/core/index.ts';
import {
  FAMILY_CHROMA,
  FAMILY_HUE,
  FAMILY_LIGHTNESS,
  HARMONY_WEIGHT,
  disagreement,
  familyLinks,
  isFlipped,
} from '../src/core/harmony.ts';
import { UNEVEN_SPREAD, UNEVEN_TAIL, WHITE_CAST_CHROMA, WHITE_CLIPPED_LEVEL, WHITE_DARK_L } from '../src/core/measure.ts';

const root = new URL('../', import.meta.url);
const PAGE = 'page-05-princesses';
const CARD = 'painted-card-1';

/** Рамка легенды: чтение снизу вверх, верх значков смотрит влево. */
const FRAME: Quad = [
  { x: 1060, y: 760 },
  { x: 1060, y: 200 },
  { x: 1120, y: 200 },
  { x: 1120, y: 760 },
];
const GRID: CardGrid = {
  rows: 6,
  cols: 12,
  corners: [
    { x: 85, y: 544 },
    { x: 886, y: 542 },
    { x: 884, y: 850 },
    { x: 82, y: 852 },
  ],
};
/** ТЗ, приложение А. UNKNOWN — номер под кляксой («Black Coffee»). */
const UNKNOWN = -1;
const NUMBERS = [
  [323, 332, 177, 250, 172, 380, 234, 345, 219, 390, 170, 203],
  [182, 169, 168, 275, 306, 188, 322, 290, 189, 366, UNKNOWN, 324],
  ...[112, 124, 136, 148].map((first) => Array.from({ length: 12 }, (_, i) => first + i)),
].flat();

function load(name: string): RasterImage {
  const base = new URL(`samples/raw/${name}`, root);
  if (!existsSync(new URL(`${base.href}.rgba`))) {
    throw new Error(`Нет samples/raw/${name}.rgba. Запустите: python scripts/core-make-fixtures.py`);
  }
  const { width, height } = JSON.parse(readFileSync(new URL(`${base.href}.json`), 'utf8')) as RasterImage;
  return { width, height, data: new Uint8Array(readFileSync(new URL(`${base.href}.rgba`))) };
}

/** Браузер сам умеет webp, поэтому исходный файл встраивается без перекодирования. */
const dataUrl = (name: string): string =>
  `data:image/webp;base64,${readFileSync(new URL(`samples/${name}.webp`, root)).toString('base64')}`;

function timed<T>(run: () => T): [T, number] {
  const start = performance.now();
  const value = run();
  return [value, performance.now() - start];
}

const page = load(PAGE);
const card = load(CARD);
const [{ grid, refined }, gridMs] = timed(() => refineCardGrid(card, GRID));
const [{ cells }, cardMs] = timed(() => measureCard(card, grid));
const [legend, legendMs] = timed(() => detectLegend(page, { quad: FRAME }));
const symbols = defaultSymbols(legend.squares.length);
const colors = legend.squares.map((s, i) => ({ symbol: symbols[i], lab: s.measurement.lab }));
const markers = cells.map((cell, i) => ({ number: NUMBERS[i], lab: cell.lab, enabled: true }));
const [harmony, matchMs] = timed(() => matchLegend(colors, markers, { mode: 'harmony' }));
const unique = matchLegend(colors, markers, { mode: 'unique' });
const nearest = matchLegend(colors, markers, { mode: 'nearest' });

/* ---------- Устойчивость ---------- */

const farthest = (a: readonly Point[], b: readonly Point[]): number =>
  Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
const shift = (quad: Quad, moves: [number, number][]): Quad =>
  quad.map((p, i) => ({ x: p.x + moves[i % moves.length][0], y: p.y + moves[i % moves.length][1] })) as Quad;

const first = legend.squares[0].quad;
const last = legend.squares[legend.squares.length - 1].quad;
const exact: Quad = [first[0], last[1], last[2], first[3]];
/** Высота полоски на фото — около 22 px, половина — 11. */
const stripCases: [string, Quad, number?][] = [
  ['точно по полоске', exact],
  ['точно по полоске, count = 23', exact, 23],
  ['сдвиг на полвысоты влево', shift(exact, [[-11, 0]])],
  ['сдвиг на полвысоты вправо', shift(exact, [[11, 0]])],
  ['сдвиг на полвысоты вверх', shift(exact, [[0, -11]])],
  ['сдвиг на полвысоты вниз', shift(exact, [[0, 11]])],
  ['перекос: углы врозь на полвысоты', shift(exact, [[-11, 11], [11, -11], [11, 11], [-11, -11]])],
  ['сжата: углы внутрь на 0,4 высоты', shift(exact, [[9, -9], [9, 9], [-9, 9], [-9, -9]])],
  ['шире втрое', shift(exact, [[-22, 11], [-22, -11], [22, -11], [22, 11]])],
  ['count = 22 (неверно)', exact, 22],
  ['count = 25 (неверно)', exact, 25],
];
const stripRows = stripCases.map(([name, quad, count]) => {
  const found = detectLegend(page, { quad, count });
  const same = found.squares.length === legend.squares.length;
  return {
    name,
    count: found.squares.length,
    detected: found.detectedCount,
    confident: found.confident,
    corner: same ? Math.max(...found.squares.map((s, i) => farthest(s.quad, legend.squares[i].quad))) : null,
    deltaE: same
      ? Math.max(...found.squares.map((s, i) => deltaE2000(s.measurement.lab, legend.squares[i].measurement.lab)))
      : null,
  };
});

const STEP_X = 73;
const STEP_Y = 60;
const gridCases: [string, [number, number][]][] = [
  ['найденная сетка', [[0, 0]]],
  ['сдвиг на 40 % шага вправо', [[0.4, 0]]],
  ['сдвиг на 40 % шага влево', [[-0.4, 0]]],
  ['сдвиг на 40 % шага вниз', [[0, 0.4]]],
  ['сдвиг на 40 % шага вверх', [[0, -0.4]]],
  ['углы наружу на 40 %', [[-0.4, -0.4], [0.4, -0.4], [0.4, 0.4], [-0.4, 0.4]]],
  ['углы внутрь на 40 %', [[0.4, 0.4], [-0.4, 0.4], [-0.4, -0.4], [0.4, -0.4]]],
  ['углы вразнобой на 40 %', [[0.4, -0.4], [-0.4, -0.4], [0.4, 0.4], [-0.4, 0.4]]],
  ['сдвиг на целый столбец (вне контракта)', [[1, 0]]],
];
const gridRows = gridCases.map(([name, moves]) => {
  const corners = shift(grid.corners, moves.map(([x, y]) => [x * STEP_X, y * STEP_Y]));
  const result = refineCardGrid(card, { ...grid, corners });
  return { name, corner: farthest(result.grid.corners, grid.corners), refined: result.refined };
});

/* ---------- Страница ---------- */

const n1 = (v: number): string => v.toFixed(1).replace('.', ',').replace('-', '−');
const css = (rgb: Rgb): string => `rgb(${rgb.join(' ')})`;
const label = (number: number | null): string => (number === null ? '—' : number === UNKNOWN ? '?' : String(number));
const points = (quad: Quad): string => quad.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
const outline = (quad: Quad, kind: string): string => `<polygon class="${kind}" points="${points(quad)}"/>`;
const swatch = (rgb: Rgb, text = ''): string => `<span class="sw" style="background:${css(rgb)}">${text}</span>`;
const flags = (m: Measurement): string => (m.flags.length ? m.flags.join(', ') : '<span class="dim">нет</span>');
const yes = (ok: boolean): string => (ok ? 'да' : '<b class="warn">нет</b>');

function photo(name: string, view: [number, number, number, number], overlay: string, unit: number): string {
  return `<svg class="photo" viewBox="${view.join(' ')}" style="--u:${unit};aspect-ratio:${view[2]}/${view[3]}"><use href="#${name}"/>${overlay}</svg>`;
}

const squareOverlay =
  outline(FRAME, 'input') +
  legend.squares.map((s) => outline(s.quad, 'found') + outline(s.measurement.zone, 'zone')).join('');
const squareNames = legend.squares
  .map((s, i) => `<text class="tag" x="${s.quad[3].x + 3}" y="${(s.quad[2].y + s.quad[3].y) / 2 + 3}">${symbols[i]}</text>`)
  .join('');
const cellOverlay = outline(GRID.corners, 'input') + cells.map((c) => outline(c.zone, 'zone')).join('');

const cardTable = cells
  .map((c, i) => {
    const [l, a, b] = c.lab;
    return `<tr><td>${Math.floor(i / 12) + 1}.${(i % 12) + 1}</td><td><b>${label(NUMBERS[i])}</b></td><td>${swatch(c.rgb)}</td><td class="num">${n1(l)}</td><td class="num">${n1(a)}</td><td class="num">${n1(b)}</td><td class="num">${n1(c.spread)}</td><td>${flags(c)}</td></tr>`;
  });
const cardHead = '<tr><th>Ячейка</th><th>Номер</th><th>Цвет</th><th class="num">L</th><th class="num">a</th><th class="num">b</th><th class="num">Разброс</th><th>Флаги</th></tr>';
const mosaic = cells.map((c, i) => `<div style="background:${css(c.rgb)};color:${c.lab[0] > 60 ? '#000' : '#fff'}">${label(NUMBERS[i])}</div>`).join('');

const legendTable = legend.squares
  .map(({ measurement: m }, i) => {
    const [l, a, b] = m.lab;
    return `<tr><td><b>${symbols[i]}</b></td><td>${swatch(m.rgb)}</td><td class="num">${n1(l)}</td><td class="num">${n1(a)}</td><td class="num">${n1(b)}</td><td class="num">${n1(m.spread)}</td><td>${swatch(m.white)}</td><td>${flags(m)}</td></tr>`;
  })
  .join('');

const WARNINGS = {
  'no-close-match': 'близкого нет',
  'similar-to-other': 'похож на маркер другого значка',
  'breaks-harmony': 'не сочетается с семейством',
};
const rgbOf = (number: number): Rgb => cells[NUMBERS.indexOf(number)].rgb;
function matchTable(picks: MarkerPick[]): string {
  const rows = picks.map((pick, i) => {
    if (pick.markerNumber === null || pick.deltaE === null) return `<tr><td>${pick.symbol}</td><td colspan="7">нет маркера</td></tr>`;
    const list = pick.candidates
      .map((c) => `<span class="cand${c.markerNumber === pick.markerNumber ? ' on' : ''}">${swatch(rgbOf(c.markerNumber))}${label(c.markerNumber)} <span class="dim">${n1(c.deltaE)}${c.score === c.deltaE ? '' : ` / ${n1(c.score)}`}</span></span>`)
      .join('');
    return `<tr><td><b>${pick.symbol}</b></td><td class="pair">${swatch(legend.squares[i].measurement.rgb)}${swatch(rgbOf(pick.markerNumber))}</td><td><b>${label(pick.markerNumber)}</b></td><td class="num">${n1(pick.deltaE)}</td><td class="num">${matchPercent(pick.deltaE)} %</td><td>${list}</td><td>${pick.warnings.map((w) => WARNINGS[w]).join(', ')}</td></tr>`;
  });
  return `<table><thead><tr><th>Значок</th><th>Легенда → маркер</th><th>Номер</th><th class="num">ΔE</th><th class="num">%</th><th>Кандидаты: ΔE / оценка</th><th>Предупреждения</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}
const sum = (picks: MarkerPick[]): string => n1(picks.reduce((acc, p) => acc + (p.deltaE ?? 0), 0));

/* ---------- Сочетаемость ---------- */

const links = familyLinks(colors.map((c) => c.lab));
const markerLab = (picks: MarkerPick[], i: number): Lab => cells[NUMBERS.indexOf(picks[i].markerNumber ?? 0)].lab;
const markerRgb = (picks: MarkerPick[], i: number): Rgb => rgbOf(picks[i].markerNumber ?? 0);
const legendRgb = (i: number): Rgb => legend.squares[i].measurement.rgb;
const gap = (picks: MarkerPick[], i: number): number => disagreement(links[i], markerLab(picks, i), (k) => markerLab(picks, k));
const flippedPairs = (picks: MarkerPick[]): string[] =>
  links.flatMap((list, i) =>
    list
      .filter((link) => link.order > 0 && isFlipped(link, markerLab(picks, i), markerLab(picks, link.to)))
      .map((link) => `${symbols[i]}–${symbols[link.to]}`),
  );
const meanGap = (picks: MarkerPick[]): number => {
  const tied = picks.map((_, i) => i).filter((i) => links[i].length);
  return tied.reduce((acc, i) => acc + gap(picks, i), 0) / tied.length;
};
const changed = (i: number): boolean => harmony[i].markerNumber !== unique[i].markerNumber;

/** Три ряда плашек: легенда, unique, harmony. Столбцы — значки из list. */
function strips(list: number[], size: string, numbers: boolean): string {
  const row = (name: string, rgb: (i: number) => Rgb, text: (i: number) => string, mark: (i: number) => boolean): string =>
    `<span class="dim">${name}</span>${list
      .map((i) => `<i class="${mark(i) ? 'mark' : ''}" style="background:${css(rgb(i))};color:${srgbToLab(rgb(i))[0] > 60 ? '#000' : '#fff'}">${text(i)}</i>`)
      .join('')}`;
  const none = (): boolean => false;
  return `<div class="strips ${size}" style="--n:${list.length}">${row('легенда', legendRgb, (i) => symbols[i], none)}${row('разные', (i) => markerRgb(unique, i), (i) => (numbers ? label(unique[i].markerNumber) : ''), none)}${row('сочетаемость', (i) => markerRgb(harmony, i), (i) => (numbers ? label(harmony[i].markerNumber) : ''), changed)}</div>`;
}

const familyTable = links
  .map((list, i) => {
    const family = [i, ...list.map((link) => link.to)].sort((p, q) => colors[q].lab[0] - colors[p].lab[0]);
    const paid = (harmony[i].deltaE ?? 0) - (unique[i].deltaE ?? 0);
    return `<tr><td><b>${symbols[i]}</b></td><td>${list.map((link) => symbols[link.to]).join(' ') || '<span class="dim">нет</span>'}</td><td>${strips(family, 'small', false)}</td><td>${label(unique[i].markerNumber)} <span class="dim">${n1(unique[i].deltaE ?? 0)}</span></td><td>${changed(i) ? `<b>${label(harmony[i].markerNumber)}</b>` : label(harmony[i].markerNumber)} <span class="dim">${n1(harmony[i].deltaE ?? 0)}</span></td><td class="num">${changed(i) ? (paid >= 0 ? '+' : '') + n1(paid) : ''}</td><td class="num">${n1(gap(unique, i))} → ${n1(gap(harmony, i))}</td></tr>`;
  })
  .join('');
const darkest = cells.reduce((best, c, i) => (c.lab[0] < cells[best].lab[0] ? i : best), 0);

const html = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>marker-match: отчёт ядра цвета</title>
<style>
:root{color-scheme:light}
body{font:15px/1.5 system-ui,"Segoe UI",sans-serif;color:#1c1c1c;background:#fff;margin:0 auto;padding:32px 24px 80px;max-width:1240px}
h1{font-size:28px;margin:0 0 8px}h2{font-size:21px;margin:48px 0 8px}h3{font-size:16px;margin:28px 0 8px}
p{max-width:75ch;margin:6px 0 12px}.dim{color:#707070}.warn{color:#b00020}
table{border-collapse:collapse;font-size:14px}th,td{padding:4px 10px 4px 0;text-align:left;border-bottom:1px solid #e4e4e4;vertical-align:middle}
th{font-weight:600;color:#555}.num{text-align:right;font-variant-numeric:tabular-nums}
.sw{display:inline-block;width:44px;height:22px;vertical-align:middle;box-shadow:inset 0 0 0 1px #0002}
.pair{white-space:nowrap}.pair .sw{width:56px;height:28px}
.cand{display:inline-block;white-space:nowrap;margin-right:12px}.cand .sw{width:18px;height:18px;margin-right:4px}.cand.on{font-weight:700}
.cols{display:flex;flex-wrap:wrap;gap:12px 40px;align-items:flex-start}.scroll{overflow-x:auto}
.photo{display:block;width:100%;background:#eee}
.photo polygon{fill:none;stroke-width:calc(var(--u)*1px)}
.found{stroke:#00c2ff}.zone{stroke:#fff}.input{stroke:#ff2fd0;stroke-dasharray:6 4}
.key{display:inline-block;width:18px;height:0;border-top:3px solid;vertical-align:middle;margin:0 6px 0 14px}
.tag{font:700 9px system-ui;fill:#b00020}
.strips{display:grid;grid-template-columns:max-content repeat(var(--n),var(--w));gap:2px 0;align-items:center;font-size:12px}
.strips.big{--w:44px;margin:12px 0 20px}.strips.small{--w:24px;font-size:11px}
.strips .dim{padding-right:10px}.strips i{font-style:normal;text-align:center;height:34px;line-height:34px}
.strips.small i{height:17px;line-height:17px}.strips i.mark{box-shadow:inset 0 -3px 0 #00a0e0}
.mosaic{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;font-size:13px}.mosaic div{padding:14px 0;text-align:center}
</style></head><body>
<svg width="0" height="0" style="position:absolute"><defs>
<image id="${PAGE}" href="${dataUrl(PAGE)}" width="${page.width}" height="${page.height}"/>
<image id="${CARD}" href="${dataUrl(CARD)}" width="${card.width}" height="${card.height}"/>
</defs></svg>
<h1>Отчёт ядра цвета</h1>
<p>Найдено квадратов легенды: <b>${legend.squares.length}</b>, уверенно: ${yes(legend.confident)}. Сетка карточки привязана: ${yes(refined)}. Измерено образцов карточки: <b>${cells.length}</b>, самый тёмный: <b>${label(NUMBERS[darkest])}</b> (L ${n1(cells[darkest].lab[0])}).
Время: сетка ${gridMs.toFixed(0)} мс, карточка ${cardMs.toFixed(0)} мс, легенда ${legendMs.toFixed(0)} мс, подбор ${matchMs.toFixed(0)} мс.</p>
<p>На фото:<span class="key" style="color:#ff2fd0"></span>вход (примерная рамка или сетка)<span class="key" style="color:#00c2ff"></span>найденный квадрат<span class="key" style="color:#bbb"></span>зона, с которой снят цвет (белый контур)</p>

<h2>Страница: легенда</h2>
<div class="cols">
<div style="flex:0 1 230px">${photo(PAGE, [1050, 195, 100, 575], squareOverlay + squareNames, 0.7)}</div>
<div style="flex:1 1 420px" class="scroll"><table><thead><tr><th>Значок</th><th>Цвет</th><th class="num">L</th><th class="num">a</th><th class="num">b</th><th class="num">Разброс</th><th>Бумага</th><th>Флаги</th></tr></thead><tbody>${legendTable}</tbody></table></div>
</div>
<h3>Фото целиком</h3>
${photo(PAGE, [0, 0, page.width, page.height], squareOverlay, 1.2)}

<h2>Карточка: 72 образца</h2>
<p>Пунктир — ориентиры из задания. Привязка сдвинула правый нижний угол примерно на ${farthest(grid.corners, GRID.corners).toFixed(0)} px, остальные почти не тронула.</p>
${photo(CARD, [25, 505, 915, 400], cellOverlay, 1.2)}
<h3>Измеренные цвета в раскладке карточки</h3>
<div class="mosaic">${mosaic}</div>
<h3>Таблица</h3>
<div class="cols scroll">${[0, 36].map((from) => `<table><thead>${cardHead}</thead><tbody>${cardTable.slice(from, from + 36).join('')}</tbody></table>`).join('')}</div>
<h3>Фото целиком</h3>
<div style="max-width:640px">${photo(CARD, [0, 0, card.width, card.height], cellOverlay, 1.2)}</div>

<h2>Сочетаемость оттенков</h2>
<p>Цвета родственные, если близки сразу по светлоте, оттенку и насыщенности. Пределы, когда остальное совпадает: светлота ${FAMILY_LIGHTNESS}, угол оттенка ${FAMILY_HUE}°, насыщенность ${FAMILY_CHROMA}. У серых угол оттенка не считается, важна только близость цветов. Вес сочетаемости ${n1(HARMONY_WEIGHT)}.</p>
<table><thead><tr><th>Режим</th><th class="num">Сумма ΔE</th><th class="num">Наибольшая ΔE</th><th class="num">Среднее расхождение с семейством</th><th>Перевёрнуто «светлее — темнее»</th></tr></thead><tbody>
${([['Разные маркеры', unique], ['Сочетаемость', harmony]] as [string, MarkerPick[]][]).map(([name, picks]) => `<tr><td>${name}</td><td class="num">${sum(picks)}</td><td class="num">${n1(Math.max(...picks.map((p) => p.deltaE ?? 0)))}</td><td class="num">${n1(meanGap(picks))}</td><td>${flippedPairs(picks).join(', ') || 'нет'}</td></tr>`).join('')}
</tbody></table>
<div class="scroll">${strips(symbols.map((_, i) => i), 'big', true)}</div>
<p>Синяя черта снизу — маркер, который сочетаемость заменила. В таблице каждая строка — значок и все его родственные от светлого к тёмному. «Расхождение» — насколько разности маркеров в среднем отличаются от разностей в легенде, меньше — лучше.</p>
<div class="scroll"><table><thead><tr><th>Значок</th><th>Связан с</th><th>Семейство</th><th>Разные, ΔE</th><th>Сочетаемость, ΔE</th><th class="num">Плата, ΔE</th><th class="num">Расхождение</th></tr></thead><tbody>${familyTable}</tbody></table></div>

<h2>Подбор по 72 маркерам карточки</h2>
<p>Это четверть набора, поэтому часть цветов заведомо без близкого маркера. Номер «?» — «Black Coffee», закрыт кляксой.</p>
<h3>Сочетаемость оттенков (режим по умолчанию), сумма ΔE ${sum(harmony)}</h3>
<div class="scroll">${matchTable(harmony)}</div>
<h3>Разные маркеры, сумма ΔE ${sum(unique)}</h3>
<div class="scroll">${matchTable(unique)}</div>
<h3>Ближайший, сумма ΔE ${sum(nearest)}</h3>
<div class="scroll">${matchTable(nearest)}</div>

<h2>Устойчивость к неточному входу</h2>
<p>Отклонения считаются от результата выше: наибольший сдвиг угла квадрата и наибольшая разница измеренного цвета.</p>
<div class="cols">
<div><h3>Рамка легенды</h3><table><thead><tr><th>Вход</th><th class="num">Квадратов</th><th class="num">Видит само ядро</th><th>Уверенно</th><th class="num">Сдвиг, px</th><th class="num">ΔE</th></tr></thead><tbody>
${stripRows.map((r) => `<tr><td>${r.name}</td><td class="num">${r.count}</td><td class="num">${r.detected}</td><td>${yes(r.confident)}</td><td class="num">${r.corner === null ? '—' : n1(r.corner)}</td><td class="num">${r.deltaE === null ? '—' : n1(r.deltaE)}</td></tr>`).join('')}
</tbody></table></div>
<div><h3>Сетка карточки</h3><table><thead><tr><th>Вход</th><th class="num">Сдвиг угла, px</th><th>Итог</th></tr></thead><tbody>
${gridRows.map((r) => `<tr><td>${r.name}</td><td class="num">${n1(r.corner)}</td><td>${r.refined ? 'привязана' : 'не привязана, возвращена исходная'}</td></tr>`).join('')}
</tbody></table></div>
</div>

<h2>Пороги флагов качества</h2>
<table><tbody>
<tr><td>white-clipped</td><td>канал белого в sRGB от ${WHITE_CLIPPED_LEVEL}</td></tr>
<tr><td>white-dark</td><td>L* бумаги ниже ${WHITE_DARK_L} (на образцах от ${n1(whiteRange()[0])} до ${n1(whiteRange()[1])})</td></tr>
<tr><td>white-cast</td><td>насыщенность C* бумаги больше ${WHITE_CAST_CHROMA} (на образцах до ${n1(whiteRange()[2])})</td></tr>
<tr><td>uneven</td><td>медианный разброс больше ${n1(UNEVEN_SPREAD)} (на образцах до ${n1(maxSpread())}) или 85-й процентиль больше ${UNEVEN_TAIL}</td></tr>
</tbody></table>
</body></html>
`;

function everything(): Measurement[] {
  return [...cells, ...legend.squares.map((s) => s.measurement)];
}
function whiteRange(): [number, number, number] {
  const labs = everything().map((m) => srgbToLab(m.white));
  return [Math.min(...labs.map((p) => p[0])), Math.max(...labs.map((p) => p[0])), Math.max(...labs.map((p) => Math.hypot(p[1], p[2])))];
}
function maxSpread(): number {
  return Math.max(...everything().map((m) => m.spread));
}

mkdirSync(new URL('out/', root), { recursive: true });
const target = new URL('out/core-report.html', root);
writeFileSync(target, html);

console.log(`легенда: ${legend.squares.length} квадратов, confident: ${legend.confident}, ${legendMs.toFixed(0)} мс`);
console.log(`карточка: ${cells.length} образцов, самый тёмный ${label(NUMBERS[darkest])}, refined: ${refined}, сетка ${gridMs.toFixed(0)} мс, измерение ${cardMs.toFixed(0)} мс`);
console.log('углы сетки:', grid.corners.map((p) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`).join(' '));
for (const r of stripRows) console.log(`  рамка: ${r.name}: ${r.count}, detectedCount ${r.detected}, confident ${r.confident}, сдвиг ${r.corner?.toFixed(1) ?? '—'} px, ΔE ${r.deltaE?.toFixed(1) ?? '—'}`);
for (const r of gridRows) console.log(`  сетка: ${r.name}: сдвиг ${r.corner.toFixed(1)} px${r.refined ? '' : ', refined: false'}`);
console.log('флаги:', everything().flatMap((m) => m.flags).join(', ') || 'нет');
console.log(`сочетаемость: ΔE ${sum(unique)} → ${sum(harmony)}, расхождение ${n1(meanGap(unique))} → ${n1(meanGap(harmony))}, перевёрнуто: ${flippedPairs(unique).join(' ')} → ${flippedPairs(harmony).join(' ') || 'нет'}`);
for (const [i, p] of harmony.entries()) if (changed(i)) console.log(`  ${p.symbol}: ${label(unique[i].markerNumber)} (${n1(unique[i].deltaE ?? 0)}) → ${label(p.markerNumber)} (${n1(p.deltaE ?? 0)})`);
console.log('готово: out/core-report.html');
