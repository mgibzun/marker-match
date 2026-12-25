/**
 * База палитры из фото раскрашенных карточек, снятых в комнате: node scripts/real-build-set.ts
 * Пишет public/data/marker-set.json — набор, который приложение ставит при первом запуске, — и отчёт out/real-set-report.html.
 * Перед первым запуском: python scripts/core-make-fixtures.py
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deltaE2000, describeColor, labToSrgb } from '../src/core/index.ts';
import type { Lab, Quad } from '../src/core/index.ts';
import { normalizedLabs, paperColor, robustLab, sampleZone } from '../src/core/measure.ts';
import { median, quantile } from '../src/core/stats.ts';
import type { Backup } from '../src/storage/backup.ts';
import type { CardLayout, StoredMarker } from '../src/storage/types.ts';
import { comparePairs, loadCards, markVeiled, PAGE_PAINTS, pageTone, ROOM_CARDS, SUN_CARDS } from './real-cards.ts';
import type { Card, Sample, Status } from './real-cards.ts';
import { css, escape, figure, ink, label, loadPhoto, num, outline, path, writeReport } from './real-common.ts';

// Разбор файла — тот же, что в приложении. Его модули при загрузке смотрят на адрес страницы.
Object.assign(globalThis, { location: { search: '' } });
const { BACKUP_VERSION, parseBackup } = await import('../src/storage/backup.ts');

const SET_FILE = path('public/data/marker-set.json');
const cards = await loadCards(ROOM_CARDS);
const sunCards = await loadCards(SUN_CARDS);
cards.forEach((card, i) => {
  const pairs = card.samples.map((sample, k) => ({ sample, other: sunCards[i].samples[k] })).filter(({ sample, other }) => sample.status !== 'empty' && other.status === 'painted');
  markVeiled(comparePairs(pairs.map(({ sample }) => sample), pairs.map(({ other }) => other.measured)));
});
const tone = pageTone(cards, sunCards);
/** Цвет образца, каким он будет на странице. Пустые образцы поправка не касается: это бумага. */
const colorOf = ({ status, measured }: Sample): Lab => (status === 'empty' ? measured.lab : tone.fix(measured.lab));
const all = cards.flatMap((card) => card.samples.map((sample) => ({ card, sample })));
const having = (status: Status) => all.filter(({ sample }) => sample.status === status);

/* ---------- Набор ---------- */

const round = <T extends readonly number[]>(lab: T): T => lab.map((v) => Math.round(v * 100) / 100) as unknown as T;

const markers = having('painted')
  .map(({ card, sample }): StoredMarker => ({
    number: sample.number,
    name: sample.name,
    lab: round(colorOf(sample)),
    rgb: labToSrgb(colorOf(sample)),
    enabled: true,
    measuredAt: card.shotAt,
    source: { cardId: card.id, cell: sample.cell },
    quality: sample.measured.flags,
  }))
  .sort((a, b) => a.number - b.number);

const layouts = cards.map((card): CardLayout => ({
  id: card.id,
  title: card.title,
  rows: card.grid.rows,
  cols: card.grid.cols,
  cells: card.samples.map(({ number }) => number),
  names: card.samples.map(({ name }) => name),
  confirmed: true,
  colors: card.samples.map((sample) => ({ lab: round(colorOf(sample)), rgb: labToSrgb(colorOf(sample)), flags: sample.measured.flags })),
  measuredAt: card.shotAt,
}));

const updatedAt = cards.map(({ shotAt }) => shotAt).sort().at(-1) ?? '';
const backup: Backup = {
  app: 'marker-match',
  version: BACKUP_VERSION,
  exportedAt: new Date().toISOString(),
  set: { id: 'main', name: 'Мой набор', markers, cards: layouts, updatedAt },
  books: [],
  pages: [],
};
// exportedAt — метка версии: по новой метке приложение переустанавливает набор. Без изменений она остаётся прежней.
if (existsSync(SET_FILE)) {
  const before = parseBackup(readFileSync(SET_FILE, 'utf8'));
  if (JSON.stringify(before.set) === JSON.stringify(parseBackup(JSON.stringify(backup)).set)) backup.exportedAt = before.exportedAt;
}
const source = `${JSON.stringify(backup)}\n`;
const check = parseBackup(source);
if (check.set.markers.length !== markers.length || check.set.cards.length !== cards.length) throw new Error('Приложение прочитает набор иначе');
mkdirSync(path('public/data'), { recursive: true });
writeFileSync(SET_FILE, source);

/* ---------- Отчёт ---------- */

const place = ({ cell }: Sample): string => `ряд ${Math.floor(cell / 12) + 1}, место ${(cell % 12) + 1}`;
const chip = (lab: Lab, text = lab.map((v) => num(v, 0)).join(' / ')): string => `<span class="chip" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${text}</span>`;
const table = (rows: typeof all): string =>
  `<table><tr><th>№</th><th>Название</th><th>Где</th><th>Цвет</th><th>Отличие от бумаги, ΔE</th><th>Чернил в контуре</th><th>Замечание</th></tr>${rows
    .map(
      ({ card, sample }) =>
        `<tr><td><b>${sample.number}</b></td><td>${escape(sample.name)}</td><td>${card.title}, ${place(sample)}</td><td>${chip(colorOf(sample))}</td><td>${num(sample.fromPaper)}</td><td>${num(sample.outline)}</td><td>${sample.note ?? ''}</td></tr>`,
    )
    .join('')}</table>`;

const KIND: Record<Status, string> = { painted: '', empty: 'bad', doubt: 'doubt' };
function cardSection(card: Card): string {
  const overlay = card.samples
    .map((sample) => {
      const { zone } = sample.measured;
      const center = { x: (zone[0].x + zone[2].x) / 2, y: (zone[0].y + zone[2].y) / 2 + 5 };
      return outline(zone, KIND[sample.status]) + label(center, String(sample.number));
    })
    .join('');
  const cells = card.samples
    .map((sample) => {
      const { status, number, name } = sample;
      const kind = status === 'painted' ? '' : ` ${status}`;
      return `<div class="cell${kind}" style="background:${css(labToSrgb(colorOf(sample)))};color:${ink(colorOf(sample))}"><b>${number}</b>${escape(name)}</div>`;
    })
    .join('');
  const whites = card.samples.map(({ measured }) => Math.max(...measured.white));
  const flagged = card.samples.filter(({ measured }) => measured.flags.length);
  const flags = flagged.map(({ number, measured }) => `${number}: ${measured.flags.join(', ')}`).join('; ');
  const spread = median(card.samples.map(({ measured }) => measured.spread));
  return `<h2>${card.title} <span class="small">${card.photo}.jpg</span></h2>
<p class="small">Бумага на фото: ${Math.min(...whites)}–${Math.max(...whites)} из 255. Обычный разброс внутри образца: ${num(spread)} ΔE. Флаги качества: ${flags || 'нет'}.</p>
${figure(card.image, overlay)}<div class="grid">${cells}</div>`;
}

/* ---------- Сравнение с прежней базой, снятой на солнце ---------- */

const sunny = new Map(sunCards.flatMap((card) => card.samples).map((sample) => [sample.number, sample]));
const kept = having('painted').flatMap(({ sample }) => {
  const old = sunny.get(sample.number);
  return old?.status === 'painted' ? [{ sample, old, raw: deltaE2000(sample.measured.lab, old.measured.lab), now: deltaE2000(colorOf(sample), old.measured.lab) }] : [];
});
const added = having('painted').filter(({ sample }) => sunny.get(sample.number)?.status !== 'painted');
const summary = (values: number[]): string => `медиана ${num(median(values))}, 90 % до ${num(quantile(values, 0.9))}, наибольшее ${num(Math.max(...values))}`;
const changed = [...kept].sort((p, q) => q.now - p.now).slice(0, 20);
const onPages = PAGE_PAINTS.map(({ number, where, lab }) => {
  const { sample } = all.find((item) => item.sample.number === number) ?? all[0];
  const old = sunny.get(number)?.measured.lab ?? lab;
  return { number, name: sample.name, where, lab, raw: sample.measured.lab, fixed: colorOf(sample), old, gaps: [sample.measured.lab, colorOf(sample), old].map((color) => deltaE2000(lab, color)) };
});
const gapOf = (k: number): number => median(onPages.map(({ gaps }) => gaps[k]));

/* ---------- Лист с 12 образцами ---------- */

/** Середины закрашенных прямоугольников, размечены глазами: [x0, y0, x1, y1]. */
const SHEET: [number, [number, number, number, number]][] = [
  [170, [235, 393, 325, 432]], [301, [440, 390, 550, 447]], [237, [680, 390, 790, 447]], [236, [930, 388, 1058, 447]],
  [379, [1207, 390, 1330, 447]], [263, [1555, 392, 1688, 466]], [166, [212, 715, 325, 800]], [334, [488, 727, 600, 808]],
  [181, [768, 725, 890, 808]], [230, [1048, 732, 1175, 815]], [291, [1342, 748, 1455, 822]], [390, [1615, 752, 1735, 820]],
];
const sheet = loadPhoto('extra-sheet-room');
const box = ([x0, y0, x1, y1]: number[]): Quad => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const onSheet = SHEET.map(([number, zone]) => {
  const [x0, y0, x1, y1] = zone;
  // Лист мятый и освещён неровно, поэтому белый — бумага вплотную сверху и по бокам. Снизу подписан номер.
  const sides = [[x0, y0 - 48, x1, y0 - 26], [x0 - 60, y0, x0 - 36, y1], [x1 + 30, y0, x1 + 54, y1]].flatMap((side) => paperColor(sampleZone(sheet, box(side))) ?? []);
  const white = [0, 1, 2].map((c) => median(sides.filter((_, i) => i % 3 === c))) as [number, number, number];
  const lab = robustLab(normalizedLabs(sampleZone(sheet, box(zone)), white));
  // Лист снят так же, как карточки, поэтому сравнивается с ними без поправки тона.
  const near = having('painted').map(({ sample }) => ({ sample, deltaE: deltaE2000(lab, sample.measured.lab) })).sort((p, q) => p.deltaE - q.deltaE);
  const own = near.find(({ sample }) => sample.number === number) ?? near[0];
  return { number, zone, lab, own, best: near[0], same: own.deltaE < 10 };
});
const sheetOverlay = onSheet.map(({ zone, same }) => outline(box(zone), same ? '' : 'bad')).join('');

const [painted, empty, doubt] = (['painted', 'empty', 'doubt'] as const).map(having);
const noted = painted.filter(({ sample }) => sample.note);
const grid = (head: string[], rows: string[][]): string =>
  `<div class="scroll"><table><tr>${head.map((cell) => `<th>${cell}</th>`).join('')}</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table></div>`;
writeReport(
  'real-set-report',
  `Набор маркеров: ${markers.length} из ${all.length}`,
  `<p>На четырёх карточках, снятых в комнате, прочитано ${all.length} номеров: ровно диапазон 112–399, без повторов и пропусков.</p>
<p>Закрашено и измерено: <b>${painted.length}</b>. Пустых: <b>${empty.length}</b> (${empty.map(({ sample }) => `${sample.number} ${escape(sample.name)}`).join(', ')}). С бликом: <b>${doubt.length}</b>. По сравнению с прежней базой добавились ${added.length}: ${added.map(({ sample }) => sample.number).sort((p, q) => p - q).join(', ')}.</p>
<h2>Поправка светлоты</h2>
<p>На новых снимках всё, что темнее бумаги, вышло слишком тёмным: и краска, и напечатанный логотип. Телефон поднял контраст, потому что снимал белое на белом. Оттенки при этом верные. На страницах книги такого нет, поэтому светлота поправлена: ${tone.knots.map(([level, lift]) => `${level} → +${num(lift, 0)}`).join(', ')}.</p>
<p>Проверка на красках, которые уже лежат на странице 6. Отличие от страницы, медиана: новые снимки как есть <b>${num(gapOf(0))}</b>, с поправкой <b>${num(gapOf(1))}</b>, прежние снимки на солнце <b>${num(gapOf(2))}</b>.</p>
${grid(['Маркер', 'Где измерен', 'На странице', 'Новый снимок', 'ΔE', 'С поправкой', 'ΔE', 'На солнце', 'ΔE'], onPages.map(({ number, name, where, lab, raw, fixed, old, gaps }) => [`<b>${number}</b> ${escape(name)}`, where, chip(lab), chip(raw), num(gaps[0]), chip(fixed), num(gaps[1]), chip(old), num(gaps[2])]))}
<h2>Что изменилось по сравнению с базой на солнце</h2>
<p>${kept.length} маркеров есть в обеих. Разница до поправки: ${summary(kept.map(({ raw }) => raw))}. После поправки: ${summary(kept.map(({ now }) => now))}. Сильнее всего изменились:</p>
${grid(['Маркер', 'Было', 'Стало', 'ΔE'], changed.map(({ sample, old, now }) => [`<b>${sample.number}</b> ${escape(sample.name)}`, chip(old.measured.lab), chip(colorOf(sample)), num(now)]))}
<h2>Лист с 12 образцами</h2>
<p>В набор эти измерения не входят. Лист сравнивается с карточками без поправки: они сняты одинаково. Одна краска на разной бумаге расходится на 4–9 ΔE.</p>
${grid(['Номер', 'На листе', 'На карточке', 'ΔE', 'Вывод', 'Ближе всего на карточках'], onSheet.map(({ number, lab, own, best, same }) => [`<b>${number}</b> ${escape(own.sample.name)}`, `${chip(lab)} ${describeColor(lab)}`, `${chip(own.sample.measured.lab)} ${describeColor(own.sample.measured.lab)}`, `<span class="${same ? 'ok' : 'no'}">${num(own.deltaE)}</span>`, same ? 'похоже, тот же маркер' : '<b>другая краска</b>', `${chip(best.sample.measured.lab, String(best.sample.number))} ${escape(best.sample.name)}, ΔE ${num(best.deltaE)}`]))}
${figure(sheet, sheetOverlay, { x: 60, y: 260, width: 1840, height: 740 })}
${doubt.length ? `<h2>С бликом: ${doubt.length}</h2>${table(doubt)}` : ''}
<h2>Вошли с оговоркой: ${noted.length}</h2>${table(noted)}
<p class="small">На фото ниже голубая рамка — зона измерения, красная — пустой образец. В таблице цветов под фото светлота уже поправлена.</p>
${cards.map(cardSection).join('')}`,
);

const list = (rows: typeof all): string => rows.map(({ sample }) => `${sample.number} ${sample.name}`).join(', ') || 'нет';
console.log(`Набор: ${markers.length}, файл ${(source.length / 1024).toFixed(0)} КБ, метка ${backup.exportedAt}`);
console.log(`Пустые ${empty.length}: ${list(empty)}`);
console.log(`С бликом ${doubt.length}: ${list(doubt)}`);
console.log(`Добавились ${added.length}: ${list(added)}`);
console.log(`С оговоркой ${noted.length}: ${noted.map(({ sample }) => `${sample.number} (${sample.note})`).join(', ')}`);
console.log(`Поправка светлоты: ${tone.knots.map(([level, lift]) => `${level}:+${num(lift)}`).join(' ')}`);
console.log(`Отличие от красок на странице: как есть ${num(gapOf(0))}, с поправкой ${num(gapOf(1))}, на солнце ${num(gapOf(2))}`);
console.log(`Против солнца: до поправки ${summary(kept.map(({ raw }) => raw))}; после ${summary(kept.map(({ now }) => now))}; сдвиг L до поправки ${num(median(kept.map(({ sample, old }) => sample.measured.lab[0] - old.measured.lab[0])))}`);
console.log(`Сильнее всего изменились: ${changed.slice(0, 10).map(({ sample, now }) => `${sample.number} ${sample.name} ${num(now)}`).join(', ')}`);
console.log(`Лист: ${onSheet.map(({ number, own, best, same }) => `${number} ${num(own.deltaE)}${same ? '' : ` ДРУГАЯ, ближе ${best.sample.number} (${num(best.deltaE)})`}`).join(', ')}`);
