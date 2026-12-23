/**
 * База палитры из фото раскрашенных карточек: node scripts/real-build-set.ts
 * Пишет public/data/marker-set.json — набор, который приложение ставит при первом запуске, — и отчёт out/real-set-report.html.
 * Перед первым запуском: python scripts/core-make-fixtures.py
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { median } from '../src/core/stats.ts';
import type { Backup } from '../src/storage/backup.ts';
import type { CardLayout, StoredMarker } from '../src/storage/types.ts';
import { loadCards } from './real-cards.ts';
import type { Card, Sample, Status } from './real-cards.ts';
import { css, escape, figure, ink, label, num, outline, path, sentRequests, writeReport } from './real-common.ts';

// Разбор файла — тот же, что в приложении. Его модули при загрузке смотрят на адрес страницы.
Object.assign(globalThis, { location: { search: '' } });
const { BACKUP_VERSION, parseBackup } = await import('../src/storage/backup.ts');

const SET_FILE = path('public/data/marker-set.json');
const cards = await loadCards();
const all = cards.flatMap((card) => card.samples.map((sample) => ({ card, sample })));
const having = (status: Status) => all.filter(({ sample }) => sample.status === status);

/* ---------- Набор ---------- */

const round = <T extends readonly number[]>(lab: T): T => lab.map((v) => Math.round(v * 100) / 100) as unknown as T;

const markers = having('painted')
  .map(({ card, sample }): StoredMarker => ({
    number: sample.number,
    name: sample.name,
    lab: round(sample.measured.lab),
    rgb: sample.measured.rgb,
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
  colors: card.samples.map(({ measured }) => ({ lab: round(measured.lab), rgb: measured.rgb, flags: measured.flags })),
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
const table = (rows: typeof all): string =>
  `<table><tr><th>№</th><th>Название</th><th>Где</th><th>Цвет</th><th>Отличие от бумаги, ΔE</th><th>Чернил в контуре</th><th>Замечание</th></tr>${rows
    .map(
      ({ card, sample }) =>
        `<tr><td><b>${sample.number}</b></td><td>${escape(sample.name)}</td><td>${card.title}, ${place(sample)}</td><td><span class="chip" style="background:${css(sample.measured.rgb)};color:${ink(sample.measured.lab)}">${sample.measured.lab.map((v) => num(v, 0)).join(' / ')}</span></td><td>${num(sample.fromPaper)}</td><td>${num(sample.outline)}</td><td>${sample.note ?? ''}</td></tr>`,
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
    .map(({ status, number, name, measured }) => {
      const kind = status === 'painted' ? '' : ` ${status}`;
      return `<div class="cell${kind}" style="background:${css(measured.rgb)};color:${ink(measured.lab)}"><b>${number}</b>${escape(name)}</div>`;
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

const [painted, empty, doubt] = (['painted', 'empty', 'doubt'] as const).map(having);
const noted = painted.filter(({ sample }) => sample.note);
const excluded = all.find(({ card, sample }) => card.id === 'card-1' && sample.cell === 22);
writeReport(
  'real-set-report',
  `Набор маркеров: ${markers.length} из ${all.length}`,
  `<p>На четырёх карточках прочитано ${all.length} номеров: ровно диапазон 112–399, без повторов и пропусков. Номер ${excluded?.sample.number} (${escape(excluded?.sample.name ?? '')}) закрыт кляксой и найден методом исключения.</p>
<p>Закрашено и измерено: <b>${painted.length}</b>. Пустых: <b>${empty.length}</b>. Сомнительных: <b>${doubt.length}</b>. Пустые и сомнительные в набор не вошли.</p>
<h2>Пустые: ${empty.length}</h2><p class="small">Цвет не отличается от бумаги (меньше 2,5 ΔE), и печатный контур остался тёмным: краска его не перекрыла.</p>${table(empty)}
<h2>Сомнительные: ${doubt.length}</h2><p class="small">Закрашены, но блик от солнца не даёт увидеть цвет. Их нужно снять заново.</p>${table(doubt)}
<h2>Вошли с оговоркой: ${noted.length}</h2>${table(noted)}
<p class="small">На фото ниже голубая рамка — зона измерения, красная — пустой образец, оранжевая — сомнительный. Запросов к API на всю задачу: ${sentRequests()}.</p>
${cards.map(cardSection).join('')}`,
);

const list = (rows: typeof all): string => rows.map(({ sample }) => `${sample.number} ${sample.name}`).join(', ');
console.log(`Набор: ${markers.length}, файл ${(source.length / 1024).toFixed(0)} КБ, метка ${backup.exportedAt}`);
console.log(`Пустые ${empty.length}: ${list(empty)}`);
console.log(`Сомнительные ${doubt.length}: ${list(doubt)}`);
console.log(`С оговоркой ${noted.length}: ${noted.map(({ sample }) => `${sample.number} (${sample.note})`).join(', ')}`);
console.log(`Метод исключения: ${excluded?.sample.name} = ${excluded?.sample.number}`);
