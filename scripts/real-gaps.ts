/**
 * Каких оттенков не хватает в наборе, что докупить и с каких страниц начать, по всей книге:
 * node scripts/real-gaps.ts → out/gaps-report.html
 * Цвета всех 100 страниц берутся из файла иллюстратора и приведены к шкале маркеров в real-book.ts. Запросов к API нет.
 * Перед первым запуском: python -I scripts/book-palettes.py, python scripts/core-make-fixtures.py и node scripts/real-build-set.ts
 */
import { readFileSync } from 'node:fs';
import { deltaE2000, describeColor, labToSrgb, matchLegend, matchPercent, renderPreview, srgbToLab } from '../src/core/index.ts';
import type { Lab } from '../src/core/index.ts';
import { assignRows } from '../src/core/match.ts';
import { median, quantile } from '../src/core/stats.ts';
import { analyses, book, bookFile, editionCheck, fitTranslate, heldOut, inkCount, mainPairs, onPaper, pairs, shifts, shots, translate } from './real-book.ts';
import type { BookColor, Shot } from './real-book.ts';
import { PAGE_PAINTS } from './real-cards.ts';
import { css, escape, figure, ink, num, path, writeReport } from './real-common.ts';
import type { SavedSmart } from './real-common.ts';
import { byDistance, chromaOf, covers, difference, FAR, findGaps, hueOf, isDarkRed, markerLabs, markerOf, nearestIn, NOISE_FLOOR, pagesOf, set, shadeName, shopping } from './real-shades.ts';
import type { Marker } from './real-shades.ts';

/** Сколько оттенков советовать и докуда считать пользу. */
const TO_BUY = 10;
const MOST = 20;
/** Маркеры ближе этого — почти один цвет: тот же порог, что у предупреждения в приложении. */
const TWINS = 3;
/** Сколько раз книга пересчитывается со случайной ошибкой перевода. */
const TRIALS = 96;

const good = (deltaE: number): boolean => deltaE < FAR;
/** «Близкого нет» в приложении: хуже 80 %. */
const miss = (deltaE: number): boolean => matchPercent(deltaE) < 80;
const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/* ---------- Книга и нынешние маркеры ---------- */

const colors = book.flatMap((page) => page.colors);
const nearest = new Map(colors.map((color) => [color, byDistance(color.lab)[0]]));
const nearestOf = (color: BookColor): { marker: Marker; deltaE: number } => {
  const found = nearest.get(color);
  if (!found) throw new Error('Цвет не из книги');
  return found;
};
const missing = colors.filter((color) => !good(nearestOf(color).deltaE));

interface Choice {
  color: BookColor;
  /** Номер маркера, а у ещё не купленного — его номер в списке покупок со знаком минус. */
  number: number;
  lab: Lab;
  deltaE: number;
}
/** Код страницы, как его подбирает приложение: у каждого значка свой маркер, соседние оттенки сочетаются. */
function codeOf(page: readonly BookColor[], bought: readonly Lab[] = [], labs = page.map(({ lab }) => lab)): Choice[] {
  const markers = [...set.markers.map(({ number, lab }) => ({ number, lab, enabled: true })), ...bought.map((lab, i) => ({ number: 1000 + i, lab, enabled: true }))];
  const picks = matchLegend(page.map(({ symbol }, i) => ({ symbol, lab: labs[i] })), markers, { mode: 'harmony' });
  return picks.map(({ markerNumber }, i) => {
    const marker = markers.find(({ number }) => number === markerNumber);
    if (!marker) throw new Error('Маркер не подобрался');
    return { color: page[i], number: marker.number >= 1000 ? 999 - marker.number : marker.number, lab: marker.lab, deltaE: deltaE2000(page[i].lab, marker.lab) };
  });
}

/* ---------- Что, если перевод цвета ошибся ---------- */

/** Последовательность случайных чисел всегда одна. */
let seed = 7;
const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** Ошибки на отложенных страницах. Общий сдвиг несверенных снимков вычтен: это ошибка фото, а не перевода. */
const errors = heldOut.map(({ pair, predicted }): Lab => {
  const same = heldOut.filter((other) => other.pair.shot === pair.shot);
  return pair.measured.map((value, c) => value - predicted[c] - (pair.shot.anchored ? 0 : mean(same.map((other) => other.pair.measured[c] - other.predicted[c])))) as Lab;
});
const variants = [...new Set(shots.map(({ page }) => page))].map((page) => fitTranslate(pairs.filter(({ shot }) => shot.page !== page)).translate);
/** Книга, какой она могла бы быть: перевод подобран без одной из снятых страниц, и у каждой краски своя ошибка из настоящих. */
const worlds = Array.from({ length: TRIALS }, (_, trial) => {
  const by = variants[trial % variants.length];
  const error = Array.from({ length: inkCount }, () => errors[Math.floor(random() * errors.length)]);
  const known = new Map<string, Lab>();
  return book.map((page) =>
    page.colors.map((color) => {
      const key = color.photo ? `${color.ink} ${color.page}` : `${color.ink}`;
      // У белого ошибки нет: оно в файле и на фото одно и то же.
      const size = Math.min(1, (100 - color.file[0]) / 30);
      const lab = known.get(key) ?? (onPaper(color, by).map((value, c) => value + size * error[color.ink][c]) as Lab);
      known.set(key, lab);
      return lab;
    }),
  );
});

/* ---------- Чего не хватает и что докупить ---------- */

const gaps = findGaps(missing);
/** Польза считается по нескольким возможным книгам сразу: оттенок, нужный только при удачной ошибке, наверх не попадёт. */
const wishes = shopping(worlds.slice(0, variants.length).flat(), gaps.map(({ lab }) => lab), MOST).map(({ lab, gain }, i, list) => {
  const uses = missing.filter((color) => covers(lab, color.lab));
  // Два похожих оттенка в одном списке различаются по светлоте.
  const twin = list.slice(0, i).find((other) => shadeName(other.lab) === shadeName(lab));
  return { lab, gain, uses, pages: pagesOf(uses), name: `${shadeName(lab)}${!twin ? '' : lab[0] < twin.lab[0] ? ' потемнее' : ' посветлее'}` };
});
type Wish = (typeof wishes)[number];
const toBuy = wishes.slice(0, TO_BUY);
const labsToBuy = toBuy.map(({ lab }) => lab);

const codes = book.map((page) => ({ page: page.page, now: codeOf(page.colors), later: codeOf(page.colors, labsToBuy) }));
const nowAll = codes.flatMap(({ now }) => now.map(({ deltaE }) => deltaE));
const laterAll = codes.flatMap(({ later }) => later.map(({ deltaE }) => deltaE));
const nearestAll = colors.map((color) => nearestOf(color).deltaE);
const shareOf = (values: readonly number[], has = good): number => values.filter(has).length / values.length;
const useful = [5, TO_BUY, 15, MOST].map((count) => ({
  count,
  share: shareOf(count === TO_BUY ? laterAll : book.flatMap((page) => codeOf(page.colors, wishes.slice(0, count).map(({ lab }) => lab)).map(({ deltaE }) => deltaE))),
}));

/** Как часто у цвета и правда нет близкого маркера. */
const doubt = new Map(colors.map((color) => [color, 0]));
const trials = book.map(() => ({ now: [] as number[], later: [] as number[] }));
/** На скольких страницах купленный маркер попадает в код, в среднем. */
const used = labsToBuy.map(() => 0);
for (const world of worlds) {
  const rows = new Map<Lab, number[]>();
  world.forEach((labs, i) => {
    const table = labs.map((lab) => {
      const row = rows.get(lab) ?? [...markerLabs, ...labsToBuy].map((other) => deltaE2000(lab, other));
      rows.set(lab, row);
      return row;
    });
    const own = table.map((row) => row.slice(0, markerLabs.length));
    own.forEach((row, k) => {
      const color = book[i].colors[k];
      if (!good(Math.min(...row))) doubt.set(color, (doubt.get(color) ?? 0) + 1 / TRIALS);
    });
    const share = (costs: number[][], columns: number[]): number => mean(columns.map((column, k) => (good(costs[k][column]) ? 1 : 0)));
    trials[i].now.push(share(own, assignRows(own)));
    const later = assignRows(table);
    trials[i].later.push(share(table, later));
    for (const column of later) if (column >= markerLabs.length) used[column - markerLabs.length] += 1 / TRIALS;
  });
}
const sureOf = (uses: readonly BookColor[]): number => mean(uses.map((color) => doubt.get(color) ?? 0));
const sureness = (uses: readonly BookColor[]): string => (sureOf(uses) >= 0.75 ? 'уверенно' : sureOf(uses) >= 0.5 ? 'скорее всего' : 'под вопросом');

/** Место страницы — по доле хороших цветов в среднем за все пробы: простой счёт скачет из-за цветов на самой границе. */
const rating = codes
  .map((code, i) => ({ ...code, score: mean(trials[i].now) }))
  .sort((a, b) => b.score - a.score)
  .map((item, i) => ({ ...item, place: i + 1 }));
type Rated = (typeof rating)[number];
const rated = (page: number): Rated => {
  const found = rating.find((item) => item.page === page);
  if (!found) throw new Error(`Нет страницы ${page}`);
  return found;
};
/** Не советуем, хотя по счёту они среди лучших. */
const SKIP = new Map([
  [6, 'уже раскрашена'],
  [68, 'мимо попадает лицо, а на нём разница заметнее всего'],
]);
/** Первая — вручную: её видели на фото, и там известно, что лиц нет, а крупные части совпадают. */
const FIRST = 89;
const start = [rated(FIRST), ...rating.filter(({ page }) => page !== FIRST && !SKIP.has(page)).slice(0, 9)];
const last = rating.slice(-10).reverse();

/* ---------- Что значит 90 % ---------- */

const GRADES: { title: string; from: number }[] = [
  { title: '94 % и лучше', from: 94 },
  { title: '88–93 %', from: 88 },
  { title: '80–87 %', from: 80 },
  { title: 'хуже 80 %', from: -1 },
];
const spreadOf = (values: readonly number[]): number[] =>
  GRADES.map((_, k) => values.filter((value) => GRADES.findIndex(({ from }) => matchPercent(value) >= from) === k).length / values.length);
/** Медиана у набора поменьше: случайные части нынешнего. */
function smallerSet(size: number): number {
  const runs = Array.from({ length: 7 }, () => {
    const part = markerLabs.map((lab) => ({ lab, key: random() })).sort((a, b) => a.key - b.key).slice(0, size).map(({ lab }) => lab);
    return median(colors.map(({ lab }) => nearestIn(lab, part)));
  });
  return median(runs);
}
const half = smallerSet(143);
/** Вдвое больше маркеров — расстояние меньше в столько раз (в среднем по двум удвоениям). */
const perDoubling = Math.sqrt(median(nearestAll) / smallerSet(72));
const doubled = median(nearestAll) * perDoubling;
/** Сколько нужно маркеров, чтобы половина цветов совпадала на 94 % и лучше. */
const forExcellent = set.markers.length * 2 ** (Math.log(3 / median(nearestAll)) / Math.log(perDoubling));

/* ---------- Прежний совет по восьми страницам ---------- */

/** Нужен меньше чем на стольких страницах — покупать ради него не стоит. */
const RARE = 10;
const EARLIER: [hex: string, name: string][] = [
  ['#a75832', 'терракотовый'],
  ['#983932', 'тёмно-красный'],
  ['#da8036', 'оранжевый'],
  ['#f3a66e', 'персиковый для кожи'],
  ['#3e161c', 'очень тёмный бордовый'],
  ['#cc754c', 'загар'],
  ['#345132', 'тёмный зелёный'],
  ['#422c27', 'тёмный коричневый'],
  ['#ad7399', 'пыльно-лиловый'],
  ['#5d537b', 'серо-фиолетовый'],
  ['#a2bcdd', 'голубой для неба страницы 35'],
];
const earlier = EARLIER.map(([code, name]) => {
  const lab = srgbToLab([1, 3, 5].map((at) => parseInt(code.slice(at, at + 2), 16)) as [number, number, number]);
  const own = pagesOf(missing.filter((color) => covers(lab, color.lab)));
  const [twin] = labsToBuy.map((other, i) => ({ place: i + 1, deltaE: deltaE2000(other, lab) })).sort((a, b) => a.deltaE - b.deltaE);
  const now = good(twin.deltaE) ? `в новом списке № ${twin.place}` : twin.deltaE < 10 ? `похожий в новом списке — № ${twin.place}` : 'в первую десятку уже не входит';
  return { code, name, lab, pages: own, now: own.length < RARE ? '<b>можно не покупать</b>: встречается редко' : `нужен, ${now}` };
});

/* ---------- Снятые страницы ---------- */

interface Seen {
  page: number;
  title: string;
  verdict: 'начать' | 'можно' | 'отложить' | 'готова';
  text: string;
  /** Код, который показывает приложение по фото. */
  code: 'usual' | 'smart';
}
/** Слова — по картинкам: число не знает, что пятно на лице заметнее пятна на стене. */
const SEEN: Seen[] = [
  { page: 89, title: 'Замок в синих тонах', verdict: 'начать', code: 'usual', text: 'Прежний совет в силе. Замок почти как в книге, лиц нет. Небо «6» серее, ворота «0» и кусты «8» ярче.' },
  { page: 15, title: 'Рапунцель', verdict: 'можно', code: 'usual', text: 'Явных промахов нет, но и точных попаданий мало. Балки «e» и узоры «c» лучше оставить до покупки.' },
  { page: 13, title: 'Ариэль и Себастьян', verdict: 'можно', code: 'smart', text: 'Прежний совет ослаблен. По фото страница была одной из лучших, но почти все её цвета лежат на самой границе «хорошо», и по файлу они её не проходят. Все оттенки узнаваемы, просто точных мало.' },
  { page: 5, title: 'Страница с принцессой', verdict: 'можно', code: 'usual', text: 'Переснимать полоску больше не нужно: цвета взяты и из файла. Старый снимок был темнее книги, поэтому код в приложении по нему неточный.' },
  { page: 68, title: 'Портрет с драконом на груди', verdict: 'отложить', code: 'usual', text: 'По счёту среди лучших, но лицо «f» и тени «e» уйдут в жёлтый. Одежду и фон можно начать сейчас, лицо — после покупки персикового.' },
  { page: 35, title: 'Замок у моря', verdict: 'отложить', code: 'usual', text: 'Мешает небо «j», четверть картинки: приложение предлагает серый 173. Ближайший голубой 368 на глаз ярче и лиловее. Остальное в порядке.' },
  { page: 1, title: 'Девушка у моря', verdict: 'отложить', code: 'usual', text: 'Юбка «9», «0» и «a», красный пояс «n» и светлые места на коже «8» ждут покупки.' },
  { page: 6, title: 'Жасмин и Джинн', verdict: 'готова', code: 'usual', text: 'Уже раскрашена. По ней видно, как такие проценты выглядят на бумаге.' },
];
const seen = SEEN.map((item) => {
  const shot = [...shots].reverse().find(({ page, shares }) => page === item.page && shares) ?? shots.find(({ page }) => page === item.page);
  const page = book.find(({ page: number }) => number === item.page);
  if (!shot || !page) throw new Error(`Нет страницы ${item.page}`);
  let picks = codeOf(page.colors, [], shot.labs);
  if (item.code === 'smart') {
    // Умный подбор уже оплачен и лежит в кэше: его же код стоит в отчёте pages-13-15-35-report.
    const { picks: smart } = JSON.parse(readFileSync(path(`out/real-cache/reference-0${item.page}.smart-room-1.json`), 'utf8')) as SavedSmart;
    picks = page.colors.map((color): Choice => {
      const marker = markerOf(smart.find(({ symbol }) => symbol === color.symbol)?.markerNumber ?? 0);
      return { color, number: marker.number, lab: marker.lab, deltaE: deltaE2000(color.lab, marker.lab) };
    });
  }
  const weights = shot.shares ?? shot.labs.map(() => 1);
  /** Какая часть страницы закрыта: по площади, если есть образец, иначе по числу цветов. */
  const part = (labs: readonly Lab[], has: (deltaE: number) => boolean): number =>
    picks.reduce((sum, { lab }, i) => sum + (has(deltaE2000(lab, labs[i])) ? weights[i] : 0), 0) / weights.reduce((sum, weight) => sum + weight, 0);
  const best = page.colors.map(({ lab }) => lab);
  return { ...item, shot, picks, byPhoto: part(shot.labs, good), byBoth: part(best, good), fair: part(best, (deltaE) => !miss(deltaE)) };
});
type SeenPage = (typeof seen)[number];
/** Код снятой страницы — тот же, что в приложении. */
const readyCode = ({ page, now }: Rated): Choice[] => seen.find((item) => item.page === page)?.picks ?? now;

/* ---------- Проверка догадок ---------- */

/** Значки кожи: прочитаны на снятых страницах, а на странице 83 подписаны самим автором. */
const SKIN: [page: number, symbol: string, who: string][] = [
  [68, 'f', 'Герой страницы 68, лицо'],
  [68, 'e', 'Герой страницы 68, тени'],
  [83, '8', 'Страница 83, кожа'],
  [83, '7', 'Страница 83, тени на коже'],
  [15, 'f', 'Рапунцель, лицо'],
  [15, 'h', 'Рапунцель, тени и рука'],
  [13, 'e', 'Ариэль, лицо и рука'],
  [13, 'd', 'Ариэль, тени'],
  [6, 'c', 'Жасмин, лицо и руки'],
  [6, 'b', 'Жасмин, тени'],
  [1, '8', 'Девушка на странице 1, светлые места'],
  [1, '7', 'Девушка на странице 1, лицо'],
];
/** Краски ближе этого в файле — один и тот же тон. */
const SAME_INK = 3;
const skin = SKIN.map(([page, symbol, who]) => {
  const color = colors.find((item) => item.page === page && item.symbol === symbol);
  if (!color) throw new Error(`Нет значка ${symbol} на странице ${page}`);
  return { who, color, pages: pagesOf(colors.filter(({ file }) => covers(file, color.file, SAME_INK))) };
});
const redMarkers = set.markers.filter(({ lab }) => isDarkRed(lab)).sort((a, b) => a.lab[0] - b.lab[0]);
const redUses = colors.filter(({ lab }) => isDarkRed(lab));
const redPages = pagesOf(redUses).length;
const toNumber = (number: number): number => redUses.filter((color) => nearestOf(color).marker.number === number).length;
const lightest = colors.reduce((a, b) => (b.lab[0] > a.lab[0] ? b : a));

/* ---------- Двойники и карта набора ---------- */

const twins = set.markers.map((marker) => set.markers.filter((other) => other !== marker && deltaE2000(marker.lab, other.lab) < TWINS));
/** Кучки почти одинаковых: сначала маркер, у которого больше всего близких соседей. */
const heaps: Marker[][] = [];
{
  const free = new Set(set.markers);
  const near = new Map(set.markers.map((marker, i) => [marker, twins[i]]));
  for (;;) {
    let best: Marker[] = [];
    for (const marker of free) {
      const heap = [marker, ...(near.get(marker) ?? []).filter((other) => free.has(other))];
      if (heap.length > best.length) best = heap;
    }
    if (best.length < 2) break;
    heaps.push(best);
    for (const marker of best) free.delete(marker);
  }
}
const FAMILIES: { title: string; has: (lab: Lab) => boolean }[] = [
  { title: 'Розовые и красные', has: (lab) => hueOf(lab) >= 335 || hueOf(lab) < 38 },
  { title: 'Коричневые, оранжевые, жёлтые', has: (lab) => hueOf(lab) >= 38 && hueOf(lab) < 104 },
  { title: 'Зелёные и бирюзовые', has: (lab) => hueOf(lab) >= 104 && hueOf(lab) < 215 },
  { title: 'Синие и фиолетовые', has: (lab) => hueOf(lab) >= 215 && hueOf(lab) < 335 },
];
const families = FAMILIES.map(({ title, has }) => {
  const own = colors.filter(({ lab }) => has(lab));
  return { title, has, count: own.length, far: own.filter((color) => !good(nearestOf(color).deltaE)).length };
});

/* ---------- Отчёт ---------- */

const hex = (lab: Lab): string => `#${labToSrgb(lab).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const percent = (part: number): string => `${num(100 * part, 0)} %`;
const capital = (text: string): string => text[0].toUpperCase() + text.slice(1);
/** Слово после числа: 1 страница, 2 страницы, 5 страниц. */
const plural = (count: number, one: string, few: string, many: string): string => {
  const [tens, units] = [count % 100, count % 10];
  return `${count} ${units === 1 && tens !== 11 ? one : units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? few : many}`;
};
/** «На 71 странице», «на 53 страницах». */
const onPages = (count: number): string => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'странице' : 'страницах'}`;
const block = (lab: Lab, text: string, kind = ''): string => `<span class="block ${kind}" style="background:${css(labToSrgb(lab))};color:${ink(lab)}">${text}</span>`;
type Swatch = { number: number; lab: Lab };
const markerBlock = ({ number, lab }: Swatch): string => block(lab, `<b>${number}</b>`);
const pair = (need: Lab, marker: Swatch, text = 'нужен'): string => `<span class="pair">${block(need, text)}${markerBlock(marker)}</span>`;
/** Значок на цвете книги и маркер рядом. Процент подписан, только если совпадение хуже 88 %. */
const chip = ({ color, number, lab, deltaE }: Choice): string =>
  `<span class="chipcode"><span class="pair">${block(color.lab, `<b>${escape(color.symbol)}</b>`)}${block(lab, `<b>${number < 0 ? `№ ${-number}` : number}</b>`)}</span>${good(deltaE) ? '' : `<i>${matchPercent(deltaE)} %</i>`}</span>`;
const row = (cells: string[], tag = 'td'): string => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const table = (head: string[], rows: string[][]): string => `<div class="scroll"><table>${row(head, 'th')}${rows.map((cells) => row(cells)).join('')}</table></div>`;
const symbolsBy = (uses: readonly BookColor[]): string =>
  pagesOf(uses).map((page) => `<span class="where"><b>${page}</b> ${uses.filter((use) => use.page === page).map(({ symbol }) => `«${escape(symbol)}»`).join(' ')}</span>`).join(', ');
const goodCount = (picks: readonly Choice[]): number => picks.filter(({ deltaE }) => good(deltaE)).length;
const worst = (picks: readonly Choice[], count = 1): Choice[] => [...picks].sort((a, b) => b.deltaE - a.deltaE).slice(0, count);

const BAND_COLORS = ['#0e3d7e', '#2370cd', '#519ced', '#84b9f3'];
function bars(rows: [title: string, values: readonly number[]][]): string {
  const bar = ([title, values]: [string, readonly number[]]): string => {
    const parts = spreadOf(values).map((part, k) =>
      part < 0.005 ? '' : `<span title="${GRADES[k].title}: ${percent(part)}" style="flex:${part};background:${BAND_COLORS[k]};color:${k < 2 ? '#fff' : '#111'}">${part >= 0.05 ? num(100 * part, 0) : ''}</span>`,
    );
    return `<div class="bar-title">${title}</div><div class="bar">${parts.join('')}</div>`;
  };
  const legend = GRADES.map(({ title }, k) => `<span><i style="background:${BAND_COLORS[k]}"></i>${title}</span>`).join('');
  return `<div class="legend">${legend}</div><div class="bars">${rows.map(bar).join('')}</div><p class="small">Числа на полосках — сколько цветов из ста.</p>`;
}

/** Карта области: вправо ярче, вверх светлее. Кружки — маркеры, квадраты — недостающие оттенки, крупнее — на большем числе страниц. */
function map({ title, has }: (typeof families)[number]): string {
  const [width, height, left, bottom] = [560, 400, 34, 34];
  const x = (lab: Lab): number => left + (Math.min(100, chromaOf(lab)) / 100) * (width - left - 12);
  const y = (lab: Lab): number => 10 + (1 - lab[0] / 100) * (height - bottom - 10);
  const grid = [0, 20, 40, 60, 80, 100]
    .map((level) => `<line x1="${left}" x2="${width - 12}" y1="${y([level, 0, 0])}" y2="${y([level, 0, 0])}"/><text x="${left - 6}" y="${y([level, 0, 0]) + 4}" text-anchor="end">${level}</text>`)
    .join('');
  const markers = set.markers
    .filter(({ lab }) => has(lab))
    .map(({ number, name, lab }) => `<circle cx="${x(lab).toFixed(1)}" cy="${y(lab).toFixed(1)}" r="6" fill="${css(labToSrgb(lab))}"><title>${number} ${escape(name ?? '')}</title></circle>`)
    .join('');
  const needs = gaps
    .filter(({ lab }) => has(lab))
    .map(({ lab, pages }) => {
      const side = 8 + 2 * Math.sqrt(pages.length);
      return `<rect x="${(x(lab) - side / 2).toFixed(1)}" y="${(y(lab) - side / 2).toFixed(1)}" width="${side.toFixed(1)}" height="${side.toFixed(1)}" rx="2" fill="${css(labToSrgb(lab))}"><title>Нужен: ${describeColor(lab)} ${hex(lab)}, на ${onPages(pages.length)}</title></rect>`;
    })
    .join('');
  return `<figure><figcaption>${title}</figcaption><svg class="map" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}: маркеры и недостающие оттенки по яркости и светлоте"><g class="axis">${grid}<text x="${left}" y="${height - 8}">тусклые</text><text x="${width - 12}" y="${height - 8}" text-anchor="end">яркие</text></g>${markers}${needs}</svg></figure>`;
}

const startCard = (item: Rated): string => {
  const picks = readyCode(item);
  const missed = picks.filter(({ deltaE }) => miss(deltaE));
  const known = seen.find(({ page }) => page === item.page);
  const off = worst(picks, 2).map(({ color, lab, deltaE }) => `«${escape(color.symbol)}» — маркер ${difference(lab, color.lab) || 'чуть другой'} (${matchPercent(deltaE)} %)`);
  return `<article class="start"><h3>Страница ${item.page}${known ? `. ${known.title}` : ''}</h3>
<p>Хорошо совпадут ${plural(goodCount(picks), 'цвет', 'цвета', 'цветов')} из ${picks.length}. ${missed.length ? `Близкого маркера нет для ${missed.map(({ color }) => `«${escape(color.symbol)}»`).join(', ')}: пока пропустите.` : 'Явных промахов нет.'}</p>
<div class="code">${picks.map(chip).join('')}</div>
<p class="small">Дальше всего от книги: ${off.join('; ')}.${known ? ' Код по вашему фото, тот же, что в приложении.' : ''}</p></article>`;
};
const helpers = (later: readonly Choice[]): string =>
  later.flatMap(({ number }) => (number < 0 ? [-number] : [])).sort((a, b) => a - b).join(', ') || '—';
const lastRow = ({ page, now, later }: Rated): string[] => [
  `<b>${page}</b>`,
  `${goodCount(now)} из ${now.length}`,
  `<div class="code">${worst(now, 3).map(chip).join('')}</div>`,
  `${goodCount(later)} из ${later.length}`,
  helpers(later),
];
const pageRow = ({ page, now, later, place, score }: Rated): string[] => {
  const [{ color, number, lab, deltaE }] = worst(now);
  return [
    `<b>${page}</b>`,
    String(place),
    String(now.length),
    `${goodCount(now)} <span class="small">(${percent(goodCount(now) / now.length)})</span>`,
    percent(score),
    `<span class="pair">${block(color.lab, `<b>${escape(color.symbol)}</b>`)}${block(lab, `<b>${number}</b>`)}</span> ${matchPercent(deltaE)} %`,
    `${goodCount(later)}`,
    helpers(later),
  ];
};
const seenRow = (item: SeenPage): string[] => {
  const [low, high] = [Math.min(item.byPhoto, item.byBoth), Math.max(item.byPhoto, item.byBoth)];
  const range = percent(low) === percent(high) ? percent(low) : `${num(100 * low, 0)}–${percent(high)}`;
  return [
    `<b>${item.page}</b><br>${item.title}`,
    `<span class="verdict ${{ начать: 'ok', можно: 'warn', отложить: 'no', готова: '' }[item.verdict]}">${item.verdict}</span>`,
    `<b>${range}</b> ${item.shot.shares ? 'площади' : 'цветов'}<br><span class="small">не хуже 80 %: ${percent(item.fair)}<br>место среди ста: ${rated(item.page).place}</span>`,
    item.text,
  ];
};
const picturesOf = ({ page, title, picks }: SeenPage): string => {
  const analysis = analyses.get(page);
  if (!analysis) return '';
  return `<h3>Страница ${page}. ${title}</h3><div class="code">${picks.map(chip).join('')}</div><div class="two"><div>${figure(analysis.picture, '')}<p class="small">В книге</p></div><div>${figure(renderPreview(analysis, picks.map(({ lab }) => labToSrgb(lab))), '')}<p class="small">Нынешними маркерами</p></div></div>`;
};

const buyCard = ({ lab, uses, pages, name }: Wish, i: number): string => {
  const [first, second] = byDistance(lab);
  return `<article class="buy"><div class="sides">${block(lab, `<b>${hex(lab)}</b>нужен`, 'big')}${block(first.marker.lab, `<b>${first.marker.number}</b>есть`, 'big')}</div>
<h3>${i + 1}. ${capital(name)}, не хватает на ${onPages(pages.length)}</h3>
<p>Ближайший ${first.marker.number} ${escape(first.marker.name ?? '')} — ${matchPercent(first.deltaE)} %: ${difference(first.marker.lab, lab) || 'почти такой'}. Следующий ${second.marker.number} — ${matchPercent(second.deltaE)} %.</p>
<p>Пригодится примерно на ${onPages(Math.round(used[i]))} из ста.${sureOf(uses) < 0.5 ? ` Сначала попробуйте ${first.marker.number}: если он подходит, оттенок всё равно нужен там, где таких цветов на странице несколько.` : ''}</p>
<details><summary>На каких страницах и значках</summary><p class="pagelist">${symbolsBy(uses)}</p></details></article>`;
};
const gapRow = ({ lab, uses, pages }: (typeof gaps)[number], i: number): string[] => {
  const { marker, deltaE } = byDistance(lab)[0];
  const bought = toBuy.findIndex((wish) => covers(wish.lab, lab));
  return [
    String(i + 1),
    pair(lab, marker),
    `${shadeName(lab)}<br><span class="small">${hex(lab)}</span>`,
    String(pages.length),
    `<span class="pagelist">${pages.join(', ')}</span>`,
    `${marker.number}: ${difference(marker.lab, lab) || 'почти такой'}<br><span class="small">${matchPercent(deltaE)} %</span>`,
    `${sureness(uses)}${bought < 0 ? '' : `<br><b>№ ${bought + 1}</b>`}`,
  ];
};
const GAP_HEAD = ['', 'Нужен и есть', 'Какой цвет', 'Страниц', 'Какие страницы', 'Ближайший маркер', 'Нехватка и покупка'];

const shotError = (shot: Shot): number[] => pairs.filter((item) => item.shot === shot).map(({ file, measured }) => deltaE2000(translate(file), measured));
const six = shots.filter(({ page }) => page === 6);
const twice = (a: Shot, b: Shot): number[] => pairs.filter((item) => item.shot === a).flatMap(({ symbol, measured }) => pairs.filter((item) => item.shot === b && item.symbol === symbol).map((other) => deltaE2000(measured, other.measured)));
const direct = mainPairs.map(({ file, measured }) => deltaE2000(file, measured));
const blind = heldOut.map(({ deltaE }) => deltaE);
/** Чем обернётся ошибка: маркер выбран по предсказанному цвету, а разница посчитана с цветом на фото. */
const chosenBy = (labs: readonly Lab[]): number[] => labs.map((lab, i) => deltaE2000(byDistance(lab)[0].marker.lab, mainPairs[i].measured));
const paints = PAGE_PAINTS.map(({ number, lab }) => deltaE2000(lab, markerOf(number).lab));
const errorRow = ([title, values]: [string, number[]]): string[] => [title, String(values.length), num(median(values)), `${matchPercent(median(values))} %`, num(quantile(values, 0.9))];
/** Где фото и файл расходятся сильнее всего, без общего сдвига снимка. */
const disputes = pairs
  .map((item) => {
    const shift = shifts.get(item.shot) ?? [0, 0, 0];
    const photo = item.measured.map((value, c) => value - (shift[c] * (100 - item.file[0])) / 50) as Lab;
    return { ...item, expected: translate(item.file), photo, deltaE: deltaE2000(photo, translate(item.file)) };
  })
  .sort((a, b) => b.deltaE - a.deltaE)
  .slice(0, 8);
const tilt = (shot: Shot): string => {
  const own = pairs.filter((item) => item.shot === shot);
  const light = mean(own.map(({ file, measured }) => measured[0] - translate(file)[0]));
  return Math.abs(light) < 2 ? 'такой же' : `${light < 0 ? 'темнее' : 'светлее'} на ${num(Math.abs(light), 0)}`;
};

const smartLast = seen.find(({ page }) => page === 13);
if (!smartLast) throw new Error('Нет страницы 13');
const paleSkin = set.markers.filter(({ lab }) => lab[0] >= 86 && hueOf(lab) >= 30 && hueOf(lab) < 85 && chromaOf(lab) >= 7 && chromaOf(lab) <= 42);
const skinPages = pagesOf(skin.flatMap(({ color }) => colors.filter(({ file }) => covers(file, color.file, SAME_INK)))).length;
const kept = earlier.slice(0, TO_BUY).filter(({ pages }) => pages.length >= RARE);
const [warm, cool] = [[families[0], families[1]], [families[2], families[3]]].map((list) => list.reduce((sum, { far }) => sum + far, 0) / list.reduce((sum, { count }) => sum + count, 0));
const simNow = mean(trials.map(({ now }) => mean(now)));
const simLater = mean(trials.map(({ later }) => mean(later)));
const pageList = (items: readonly Rated[]): string => items.map(({ page }) => page).join(', ');
const boughtChips = toBuy.map(({ lab, pages, name }, i) => block(lab, `<b>${hex(lab)}</b>${i + 1}. ${name}<br>${plural(pages.length, 'страница', 'страницы', 'страниц')}`, 'chip-buy')).join('');

writeReport(
  'gaps-report',
  'Каких оттенков не хватает и с каких страниц начать',
  `<style>
.verdict{display:inline-block;padding:2px 8px;border-radius:5px;font-weight:600;border:1px solid rgba(0,0,0,.12)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px;max-width:760px}.two .photo{margin:0;max-height:60vh}
.block{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;min-width:58px;min-height:40px;padding:4px 6px;border-radius:6px;font-size:13px;line-height:1.25;text-align:center;box-sizing:border-box}
.block b{font-size:15px}.pair{display:inline-flex}.pair .block:first-child{border-radius:6px 0 0 6px}.pair .block:last-child{border-radius:0 6px 6px 0}
.code{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}.chipcode{display:inline-flex;flex-direction:column;align-items:center}.chipcode i{font-style:normal;font-size:12px;color:#8a4b00}
.chipcode .block{min-width:32px;min-height:34px}.chipcode .block:last-child{min-width:42px}
.chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:14px 0}.chip-buy{min-height:74px}
.starts{display:grid;grid-template-columns:repeat(auto-fill,minmax(480px,1fr));gap:8px 30px}.start h3{margin:14px 0 2px}.start p{margin:4px 0}
.buys{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:26px 22px}.buy h3{margin:10px 0 4px}.buy p{margin:5px 0}
.sides{display:flex}.sides .big{flex:1;min-height:92px;border-radius:8px 0 0 8px}.sides .big:last-child{border-radius:0 8px 8px 0}
.block.inline{display:inline-block;min-height:0;min-width:0;padding:0 6px}.seen td:nth-child(3){min-width:170px}
.pagelist{font-size:13px;color:#555}.where{white-space:nowrap}td .pagelist{display:block;min-width:220px;max-width:420px}summary{cursor:pointer}
.bars{display:grid;grid-template-columns:minmax(150px,300px) 1fr;gap:8px 14px;align-items:center;margin:12px 0}.bar{display:flex;gap:2px;height:30px}
.bar span{display:flex;align-items:center;justify-content:center;font-weight:600;font-size:13px;border-radius:3px;min-width:3px}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px}.legend i{display:inline-block;width:13px;height:13px;border-radius:3px;margin-right:6px;vertical-align:-2px}
.maps{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:18px 22px}.maps figure{margin:0}.maps figcaption{font-weight:600}
.map{width:100%;display:block}.map circle{stroke:rgba(0,0,0,.28);stroke-width:1}.map rect{stroke:#111;stroke-width:2.5}.map .axis line{stroke:#e6e6e6}.map .axis text{font-size:12px;fill:#666}
.heap{display:inline-flex;gap:2px;margin:0 14px 10px 0}p,li{max-width:80ch}td .pair{white-space:nowrap}
.hundred .block{min-width:32px;min-height:26px;padding:1px 5px}.hundred .block:last-child{min-width:42px}.hundred td{vertical-align:middle;white-space:nowrap}.hundred th{vertical-align:bottom}
@media(max-width:700px){.starts,.maps,.bars{grid-template-columns:1fr}.hundred td,.hundred th{padding:3px 5px;font-size:13px}.hundred th:nth-child(3),.hundred td:nth-child(3),.hundred th:nth-child(8),.hundred td:nth-child(8),.hundred .small,.seen tr:first-child{display:none}
.seen table,.seen tbody,.seen tr,.seen td{display:block;border:0;min-width:0!important;padding:3px 0}.seen tr{border-top:1px solid #ddd;padding:12px 0}}</style>
<h2>Коротко</h2>
<p>Нашёлся файл иллюстратора с цветами всех ${book.length} страниц книги, ${colors.length} цветов. Издание то же, что у вас. Поэтому теперь здесь вся книга, а не восемь снятых страниц.</p>
<ul>
<li><b>Начать можно сегодня:</b> страницы ${pageList(start)}. Готовые коды для них ниже.</li>
<li><b>Отложить до покупки:</b> страницы ${pageList(last)}.</li>
<li><b>Дыра в наборе одна, но большая: тёплые средние тона.</b> Среди красных, оранжевых и коричневых цветов книги близкого маркера нет у ${percent(warm)}, среди зелёных, синих и фиолетовых — у ${percent(cool)}.</li>
<li><b>${TO_BUY} маркеров закроют половину этой дыры.</b> Сейчас хорошо совпадает ${percent(shareOf(nowAll))} цветов книги, с покупкой будет ${percent(shareOf(laterAll))}. ${kept.length} из ${TO_BUY} прежних советов подтвердились.</li>
<li><b>90 % — это нормально.</b> Для ${set.markers.length} маркеров это почти предел: удвоенный набор из случайных цветов дал бы ${matchPercent(doubled)} %.</li>
</ul>
<div class="chips">${boughtChips}</div>
<p class="small">Экран показывает цвет не так, как бумага. По плашке и коду # ищите похожий маркер, а перед покупкой нескольких штук сделайте мазок и сравните его с квадратом в книге.</p>

<h2>С каких страниц начать</h2>
<p>Десять страниц, которые нынешний набор закрывает хорошо. Страница ${FIRST} стоит первой, потому что её мы видели на фото: лиц на ней нет, крупные части совпадают. Остальные девять — лучшие по счёту среди всей книги. На каждой плашке слева значок на цвете книги, справа номер маркера. Процент подписан там, где совпадение хуже 88 %.</p>
<p><b>Чего этот список не знает.</b> В файле есть только цвета, без рисунка. Сколько места занимает каждый цвет и куда он попал, на лицо или на стену, неизвестно. «15 из 20» — это пятнадцать цветов, а не три четверти картинки. Если неточный цвет оказался на лице или на большом фоне, лучше взять другую страницу.</p>
<div class="starts">${start.map(startCard).join('')}</div>
<p>По счёту высоко стоят, но в список не вошли: ${[...SKIP].map(([page, why]) => `страница ${page} (${why})`).join(', ')}.</p>
<p class="small">Коды посчитаны по файлу, без фото. Перед большими участками сделайте пробу на квадратике полоски. Если снять полоску в приложении, код может немного отличаться: он учтёт ваш экземпляр книги.</p>
<h3>Отложить до покупки</h3>
<p>Десять страниц, где точных цветов меньше всего. Последний столбец — какие номера из списка покупок им нужны.</p>
${table(['Страница', 'Хорошо сейчас', 'Самые далёкие цвета', 'Хорошо с покупкой', 'Помогут №'], last.map(lastRow))}
<h3>Страницы, которые вы снимали</h3>
<p>Про них известно больше: виден рисунок, а для 6, 13, 15 и 35 и площадь каждого цвета. Первое и второе число — оценка по одному фото и по фото вместе с файлом. Чем они дальше друг от друга, тем больше цветов лежит на самой границе «хорошо».</p>
<div class="seen">${table(['Страница', 'Совет', 'Совпадёт хорошо', 'Что важно'], seen.map(seenRow))}</div>
<details><summary>Коды и картинки страниц 13 и 15, те же, что раньше</summary>${seen.filter(({ page }) => page === 13 || page === 15).map(picturesOf).join('')}</details>

<h2>Что докупить</h2>
<p>Порядок — по пользе для всей книги: первый оттенок улучшает её сильнее всего, каждый следующий добавляет к уже выбранным. Слева нужный цвет, справа лучший из имеющихся. Число страниц — где такого цвета сейчас не хватает.</p>
<div class="buys">${toBuy.map(buyCard).join('')}</div>
<h3>Сколько покупать</h3>
${table(['Купить', 'Хорошо совпадёт цветов книги'], [['ничего', percent(shareOf(nowAll))], ...useful.map(({ count, share }) => [`первые ${count}`, percent(share)])])}
<p>Дальше десяти каждый маркер добавляет всё меньше. Следующие по пользе: ${wishes.slice(TO_BUY, TO_BUY + 5).map(({ lab, pages, name }) => `${block(lab, hex(lab), 'inline')} ${name} (${plural(pages.length, 'страница', 'страницы', 'страниц')})`).join(', ')}.</p>
<h3>Что изменилось против прежнего списка</h3>
<p>Прежний список был составлен по восьми страницам. Вся книга подтвердила ${kept.length} оттенков из ${TO_BUY}. Номера в списке теперь другие.</p>
${table(
    ['Прежний оттенок', 'Не хватает на страницах', 'Теперь'],
    earlier.map(({ code, name, lab, pages, now }) => [`${block(lab, code, 'inline')} ${name}`, String(pages.length), now]),
  )}

<h2>Все недостающие оттенки</h2>
<p>У ${plural(missing.length, 'цвета', 'цветов', 'цветов')} из ${colors.length} нет маркера с совпадением 88 % и выше. Похожие цвета объединены: один маркер закрыл бы всю группу. Сначала те, что нужны на большем числе страниц. Каждый цвет посчитан в одной группе, поэтому страниц здесь бывает меньше, чем в списке покупок.</p>
${table(GAP_HEAD, gaps.slice(0, 20).map(gapRow))}
<details><summary>Остальные группы, ${gaps.length - 20}</summary>${table(GAP_HEAD, gaps.slice(20).map((gap, i) => gapRow(gap, i + 20)))}</details>
<p class="small">«Уверенно» — маркера не хватает, даже если перевод цвета из файла ошибся. «Скорее всего» — не хватает чаще, чем хватает. «Под вопросом» — нынешний маркер может и подойти: сначала попробуйте его.</p>

<h2>Все страницы книги</h2>
<p>«Хорошо» — сколько цветов совпадает на 88 % и лучше, если считать как есть. Этот счёт скачет: 87 % уже не проходит, хотя от 88 % его не отличить. Поэтому место страницы посчитано по столбцу «С учётом ошибки»: сколько цветов из ста совпадут хорошо в среднем, если перевод цвета немного ошибся. Соседние места ничего не значат: надёжно отличаются только верх списка и его низ.</p>
<div class="hundred">${table(['Стр.', 'Место', 'Цветов', 'Хорошо', 'С учётом ошибки', 'Худший цвет', 'С покупкой', 'Помогут №'], [...rating].sort((a, b) => a.page - b.page).map(pageRow))}</div>

<h2>Что значит 90 %</h2>
<p>Посчитаны все ${colors.length} цветов книги. «Самый близкий маркер» — лучшее, что есть в наборе. «Как в приложении» — после того как каждому значку достался свой маркер и соседние оттенки подобраны вместе, поэтому проценты чуть ниже.</p>
${bars([
    [`Самый близкий маркер, обычно ${matchPercent(median(nearestAll))} %`, nearestAll],
    [`Как в приложении, обычно ${matchPercent(median(nowAll))} %`, nowAll],
    [`Как в приложении, если докупить ${TO_BUY}`, laterAll],
  ])}
<p><b>Почему не 100 %.</b> Книга напечатана любыми оттенками, а маркеров ${set.markers.length}. Нужный цвет почти всегда попадает между двумя маркерами. Если оставить случайную половину набора, обычное совпадение падает до ${matchPercent(half)} %. Если набор удвоить, оно вырастет только до ${matchPercent(doubled)} %. Чтобы половина цветов совпадала на 94 % и лучше, понадобилось бы примерно ${num(Math.round(forExcellent / 100) * 100, 0)} маркеров.</p>

<h2>Проверка догадок</h2>
<h3>Тёмно-красный: да, не хватает</h3>
<p>Тёмно-красные, бордовые и кирпичные цвета есть на ${onPages(redPages)} из ста. Настоящих тёмно-красных маркеров почти нет: для ${toNumber(142)} цветов ближайший — 142 Barn Red, для ${toNumber(322)} — 322 Old Red, который заметно светлее. На одной странице таких цветов часто два-три, а маркер достаётся только одному. Поэтому в списке покупок сразу несколько красных.</p>
<p>${redMarkers.map((marker) => markerBlock(marker)).join(' ')}</p>
<p class="small">Все тёмно-красные и бордовые маркеры набора, от тёмных к светлым.</p>
<h3>Белый: книге он не нужен</h3>
<p>Среди ${colors.length} цветов книги белого нет ни одного. Самый светлый — ${describeColor(lightest.lab)} на странице ${lightest.page}. Значит, белые места на рисунках, если они есть, остаются просто бумагой, и искать другой белый маркер ради этой книги незачем. Белый пригодится для бликов поверх краски, но там важна укрывистость, а её по фото не измерить.</p>
<h3>Телесные: да, но средние, а не светлые</h3>
<p>Тона кожи известны точно на шести страницах. Те же или почти те же краски стоят на ${onPages(skinPages)} книги, хотя там это может быть и дерево, и волосы.</p>
${table(['Кто', 'Нужен и есть', 'Какой цвет', 'Совпадение', 'Чем отличается маркер', 'Такая краска на страницах'], skin.map(({ who, color, pages }) => {
    const { marker, deltaE } = nearestOf(color);
    return [who, pair(color.lab, marker), describeColor(color.lab), `${matchPercent(deltaE)} %`, deltaE <= NOISE_FLOOR ? 'почти одинаковы' : difference(marker.lab, color.lab) || 'близок', String(pages.length)];
  }))}
<p>Не хватает персикового потемнее и загара. Бледных телесных и бежевых уже ${paleSkin.length}, больше их не нужно. Набор телесных стоит брать, только если на фото набора видны средние тона, похожие на персиковый и оранжево-коричневые из списка покупок.</p>

<h2>Карта набора</h2>
<p>Кружки — ваши маркеры. Квадраты с чёрной рамкой — оттенки, которых не хватает: чем крупнее, тем на большем числе страниц. Чем выше, тем светлее, чем правее, тем ярче.</p>
<div class="maps">${families.map(map).join('')}</div>
${table(['Область', 'Цветов в книге', 'Без близкого маркера'], families.map(({ title, count, far }) => [title, String(count), `${far} (${percent(far / count)})`]))}
<h3>Чего уже много</h3>
<p>У ${twins.filter((list) => list.length).length} маркеров из ${set.markers.length} есть почти точный двойник. Если один из них высох, берите соседа, новый не нужен.</p>
<details><summary>Кучки и пары</summary><p>${heaps.map((heap) => `<span class="heap">${heap.map(markerBlock).join('')}</span>`).join('')}</p></details>

<h2>Откуда цвета и насколько им верить</h2>
<h3>Издание то же</h3>
<p>Файл сделан для французского издания, у вас американское. На всех восьми снятых страницах значки и их порядок совпали с файлом полностью. В файле страницы с 1 по ${book.length} без пропусков, ${inkCount} разных красок. На каждой странице первый цвет — чёрный.</p>
${table(['Страница', 'Снимок', 'Значков в файле', 'Совпали', 'Снимок против книги', 'Обычное отличие'], editionCheck.map(({ shot, inFile, same }) => [String(shot.page), shot.title, String(inFile.length), same ? 'все' : '<b>нет</b>', tilt(shot), num(median(shotError(shot)))]))}
<p class="small">«Темнее на 4» — весь снимок темнее, чем должна быть книга, на четыре единицы светлоты из ста. Код в приложении по такому снимку выйдет чуть темнее нужного.</p>
<h3>Перевод цвета из файла</h3>
<p>Цвета в файле — макет для типографии (${escape(bookFile.colorSpace)}). На бумаге они темнее, тусклее и чуть желтее. Поэтому сравнивать маркеры прямо с файлом нельзя. Перевод подобран по снятым страницам и проверен на тех, которых он не видел.</p>
${table(
    ['Что с чем сравнили', 'Пар', 'Обычное отличие', 'Совпадение', 'У девяти из десяти не больше'],
    (
      [
        ['Файл напрямую и фото', direct],
        ['Файл после перевода и фото, на незнакомой странице', blind],
        ['Одна страница, снятая дважды: солнце и комната', twice(six[0], six[1])],
        ['Одна страница: полоска и цветной образец', twice(six[0], six[2])],
        ['Краска на странице и тот же маркер на карточке', paints],
      ] as [string, number[]][]
    ).map(errorRow),
  )}
<p>После перевода файл отличается от фото почти так же, как два фото одной страницы друг от друга. Если выбрать маркер по переводу, он окажется в ${num(median(chosenBy(heldOut.map(({ predicted }) => predicted))))} от цвета на фото, а если прямо по файлу — в ${num(median(chosenBy(mainPairs.map(({ file }) => file))))}. Лучшее возможное — ${num(median(mainPairs.map(({ measured }) => byDistance(measured)[0].deltaE)))}.</p>
<h3>Где фото и файл спорят сильнее всего</h3>
${table(['Где', 'По файлу и на фото', 'Отличие'], disputes.map(({ shot, symbol, expected, photo, deltaE }) => [`стр. ${shot.page} «${escape(symbol)}», ${shot.title}`, `<span class="pair">${block(expected, 'файл')}${block(photo, 'фото')}</span>`, num(deltaE)]))}
<p class="small">Общий сдвиг снимка здесь уже убран. Больше всего спорят почти чёрные цвета и старый снимок страницы 5.</p>

<h2>Чему здесь можно верить</h2>
<ul>
<li><b>Твёрдо:</b> издание то же, список цветов полный. Не хватает тёплых средних тонов: это видно и по фото, и по файлу.</li>
<li><b>Почти твёрдо:</b> список покупок. Если перевод немного ошибся, доля хороших цветов всё равно растёт, с ${percent(simNow)} до ${percent(simLater)}. Точный оттенок может сдвинуться, поэтому сверяйте мазок с книгой, а не с экраном.</li>
<li><b>Приблизительно:</b> места страниц. Лучшая и худшая отличаются на ${num(100 * (rating[0].score - rating[rating.length - 1].score), 0)} цветов из ста, а ошибка у каждой — около ${num(100 * mean(trials.map(({ now }) => Math.sqrt(mean(now.map((value) => (value - mean(now)) ** 2))))), 0)}.</li>
<li><b>Неизвестно:</b> площадь и место цвета на рисунке, кроме страниц 6, 13, 15 и 35. И продаются ли такие оттенки поштучно.</li>
</ul>`,
);

/* ---------- Сводка ---------- */

const line = (values: readonly number[]): string => `медиана ${num(median(values))} (${matchPercent(median(values))} %), ${spreadOf(values).map((part, k) => `${GRADES[k].title}: ${percent(part)}`).join(', ')}`;
console.log(`Страниц ${book.length}, цветов ${colors.length}, красок ${inkCount}; издание: ${editionCheck.every(({ same }) => same) ? 'значки совпали на всех снимках' : 'ЕСТЬ РАСХОЖДЕНИЯ'}`);
console.log(`Перевод: напрямую ${num(median(direct))} / ${num(quantile(direct, 0.9))}, на отложенных ${num(median(blind))} / ${num(quantile(blind, 0.9))}, максимум ${num(Math.max(...blind))}; повтор съёмки ${num(median(twice(six[0], six[1])))} и ${num(median(twice(six[0], six[2])))}`);
console.log(`Сдвиги снимков: ${shots.map((shot) => `${shot.page} ${tilt(shot)}`).join(', ')}`);
console.log(`Ближайший: ${line(nearestAll)}\nКак в приложении: ${line(nowAll)}\nС покупкой: ${line(laterAll)}\nС ошибкой перевода: ${percent(simNow)} → ${percent(simLater)}`);
console.log(`Набор: половина ${num(half)}, весь ${num(median(nearestAll))}, удвоение → ${num(doubled)}, для 94 % нужно ${num(forExcellent, 0)}`);
console.log(`Без близкого ${missing.length}, групп ${gaps.length}; тёплые ${percent(warm)}, холодные ${percent(cool)}; польза ${useful.map(({ count, share }) => `${count}: ${percent(share)}`).join(', ')}`);
wishes.forEach(({ lab, gain, uses, pages, name }, i) => console.log(`${i + 1}. ${hex(lab)} ${name} ${lab.map((v) => num(v, 0)).join('/')}, выигрыш ${num(gain, 0)}, страниц ${pages.length}, ${sureness(uses)} ${num(sureOf(uses), 2)}, ближайший ${byDistance(lab)[0].marker.number} ${num(byDistance(lab)[0].deltaE)}`));
console.log(`Пригодятся на страницах: ${used.map((count) => num(count, 0)).join(', ')}`);
console.log(`Прежние: ${earlier.map(({ code, pages, now }) => `${code} ${pages.length} стр. ${now}`).join(', ')}`);
const brief = ({ page, now, later, score, place }: Rated): string => `${place}) ${page}: ${goodCount(now)}/${now.length} → ${goodCount(later)}, ${percent(score)}, промахов ${now.filter(({ deltaE }) => miss(deltaE)).length}`;
console.log(`Начать:\n${start.map(brief).join('\n')}\nОтложить:\n${last.map(brief).join('\n')}`);
console.log(`Снятые: ${seen.map(({ page, byPhoto, byBoth, fair }) => `${page} место ${rated(page).place}, фото ${percent(byPhoto)}, вместе ${percent(byBoth)}, ≥80 % ${percent(fair)}`).join('; ')}`);
