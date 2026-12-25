/** Раскрашенные карточки: измерение, деление образцов на закрашенные, пустые и сомнительные, сравнение двух снимков. */
import { statSync } from 'node:fs';
import { gridHomography, outlineInk } from '../src/core/card.ts';
import { LINEAR_LUT } from '../src/core/color.ts';
import type { LinearRgb } from '../src/core/color.ts';
import { rectQuad } from '../src/core/geometry.ts';
import { deltaE2000, measureCard, refineCardGrid } from '../src/core/index.ts';
import type { CardGrid, Lab, Measurement, QualityFlag, RasterImage } from '../src/core/index.ts';
import { normalizedLabs, sampleZone } from '../src/core/measure.ts';
import { leastSquares, median, quantile } from '../src/core/stats.ts';
import { cardOf, loadPhoto, num, path } from './real-common.ts';

export const NUMBERS = Array.from({ length: 288 }, (_, i) => 112 + i);

/** Снимок карточки: name — файл в input/<folder>/ и растр в samples/raw/. */
export interface CardPhoto {
  id: string;
  title: string;
  folder: string;
  photo: string;
}
const photos = (folder: string, names: string[]): CardPhoto[] =>
  names.map((photo, i) => ({ id: `card-${i + 1}`, title: `Карточка ${i + 1}`, folder, photo }));
/** Сняты в комнате при рассеянном свете 25.12.2026: по ним собирается набор. */
export const ROOM_CARDS = photos('cards-room', ['card-1-room', 'card-a-room', 'card-b-room', 'card-c-room']);
/** Те же карточки на солнце 23.12.2026, десять образцов ещё не закрашены. Только для сравнения. */
export const SUN_CARDS = photos('cards', ['card-1-sun', 'card-a-yellow-green-blue', 'card-b-mixed', 'card-c-pink-purple']);

export type Status = 'painted' | 'empty' | 'doubt';

export interface Sample {
  number: number;
  name: string;
  cell: number;
  measured: Measurement;
  status: Status;
  /** Почему пуст или сомнителен, а у закрашенного — оговорка. */
  note?: string;
  /** ΔE2000 цвета зоны от бумаги. */
  fromPaper: number;
  /** Чернил в печатном контуре ячейки: у пустой от 1,5, под бледной краской меньше. */
  outline: number;
}

export interface Card {
  id: string;
  title: string;
  folder: string;
  photo: string;
  image: RasterImage;
  grid: CardGrid;
  shotAt: string;
  samples: Sample[];
}

/* ---------- Пустой или закрашенный: решает ядро, здесь только пояснения для отчёта ---------- */

const PAPER: Lab = [100, 0, 0];
/** Десятая часть пустой ячейки дальше от бумаги, чем это: в ней следы краски. */
const TRACES_DELTA = 3;
/** Разброс внутри зоны, при котором цвет ещё годен, но заметны блики или просветы. */
const NOTED_SPREAD = 2.4;

function describe(image: RasterImage, grid: CardGrid, cell: number, measured: Measurement): Pick<Sample, 'status' | 'note' | 'fromPaper' | 'outline'> {
  const h = gridHomography(grid);
  if (!h) throw new Error('вырожденная сетка');
  const [u, v] = [cell % grid.cols, Math.floor(cell / grid.cols)];
  const white = measured.white.map((level) => LINEAR_LUT[level]) as LinearRgb;
  const base = { fromPaper: deltaE2000(measured.lab, PAPER), outline: outlineInk(image, h, u, v, white) };
  const has = (flag: QualityFlag): boolean => measured.flags.includes(flag);
  if (has('unpainted')) {
    const inner = normalizedLabs(sampleZone(image, rectQuad(h, u - 0.36, v - 0.17, u + 0.36, v + 0.17)), white).map((lab) => deltaE2000(lab, PAPER));
    return { ...base, status: 'empty', note: quantile(inner, 0.9) > TRACES_DELTA ? 'пусто, видны слабые следы краски' : undefined };
  }
  if (has('glare')) return { ...base, status: 'doubt', note: `блик: разброс цвета внутри образца ${num(measured.spread)} ΔE, настоящий цвет не виден` };
  if (has('uneven')) return { ...base, status: 'doubt', note: `неровный цвет, разброс ${num(measured.spread)} ΔE: зона задела чужой цвет` };
  const notes = [
    measured.spread >= NOTED_SPREAD ? `неровный слой или мелкие блики, разброс ${num(measured.spread)} ΔE` : '',
    has('white-clipped') ? 'бумага рядом пересвечена' : '',
  ].filter(Boolean);
  return { ...base, status: 'painted', note: notes.join('; ') || undefined };
}

/* ---------- Чтение и измерение ---------- */

/** Все четыре карточки. Единственный нечитаемый номер находится методом исключения. */
export async function loadCards(from: readonly CardPhoto[]): Promise<Card[]> {
  const read = await Promise.all(from.map(async (card) => ({ ...card, seen: await cardOf(card.photo) })));
  const numbers = read.flatMap(({ seen }) => seen.cells.map((cell) => cell.number));
  const known = numbers.filter((n): n is number => n !== null);
  const twice = known.filter((n, i) => known.indexOf(n) !== i);
  const foreign = known.filter((n) => !NUMBERS.includes(n));
  const missing = NUMBERS.filter((n) => !known.includes(n));
  const unread = numbers.length - known.length;
  if (twice.length || foreign.length || missing.length !== unread || unread > 1) {
    throw new Error(`Номера не сходятся: повторы ${twice}, вне диапазона ${foreign}, нет ${missing}, не прочитано ${unread}`);
  }
  const cards = read.map(({ id, title, folder, photo, seen }): Card => {
    const image = loadPhoto(photo);
    const measured = measureCard(image, seen.grid).cells;
    const samples = seen.cells.map((cell, i): Sample => ({
      number: cell.number ?? missing[0],
      name: cell.name ?? '',
      cell: i,
      measured: measured[i],
      ...describe(image, seen.grid, i, measured[i]),
    }));
    return { id, title, folder, photo, image, grid: seen.grid, shotAt: new Date(statSync(path(`input/${folder}/${photo}.jpg`)).mtimeMs).toISOString(), samples };
  });
  return cards;
}

/* ---------- Два снимка одной карточки ---------- */

/** Отклонение от общей кривой светлоты, которое уже нельзя объяснить неравномерным светом. */
const VEIL_LIFT = 10;
const NEAREST = 15;

export interface Pair {
  sample: Sample;
  /** Тот же образец на другом снимке. */
  other: Measurement;
  deltaE: number;
  /** Насколько образец светлее общей кривой. */
  lift: number;
  /** ΔE после вычитания общей кривой светлоты. */
  residual: number;
}

export interface Shots {
  pairs: Pair[];
  /** Насколько этот снимок светлее другого при такой светлоте на другом. */
  curve: (otherL: number) => number;
}

/** Сравнить образцы карточки с её другим снимком. Непарные (пустые на одном из снимков) передавать не нужно. */
export function comparePairs(samples: readonly Sample[], others: readonly Measurement[]): Shots {
  const all = samples.map((sample, i) => ({ sample, other: others[i] }));
  const steady = all.filter(({ sample, other }) => ![...sample.measured.flags, ...other.flags].includes('uneven'));
  const curve = (at: number, skip?: Sample): number => {
    const near = steady
      .filter(({ sample }) => sample !== skip)
      .map(({ sample, other }) => ({ x: other.lab[0] - at, y: sample.measured.lab[0] - other.lab[0] }))
      .sort((p, q) => Math.abs(p.x) - Math.abs(q.x))
      .slice(0, NEAREST);
    return leastSquares(near.map(({ x }) => [1, x]), near.map(({ y }) => y), near.map(() => 1))?.[0] ?? median(near.map(({ y }) => y));
  };
  const pairs = all.map(({ sample, other }): Pair => {
    const [l, a, b] = other.lab;
    const expected = l + curve(l, sample);
    return {
      sample,
      other,
      deltaE: deltaE2000(sample.measured.lab, other.lab),
      lift: sample.measured.lab[0] - expected,
      residual: deltaE2000(sample.measured.lab, [expected, a, b]),
    };
  });
  return { pairs, curve };
}

/**
 * Ровный блик по одному снимку не виден: образец просто светлее. Его выдаёт только другой снимок той
 * же карточки, поэтому флаг ставится здесь, а не в ядре.
 */
export function markVeiled({ pairs }: Shots): void {
  for (const { sample, lift } of pairs) {
    if (sample.status !== 'painted' || lift < VEIL_LIFT) continue;
    sample.measured.flags.push('glare');
    sample.status = 'doubt';
    sample.note = `ровный блик: на ${num(lift, 0)} L светлее, чем должно быть, судя по другому снимку`;
  }
}

/** Карточка 1 на солнце и её самый первый снимок в комнате, где она занимает лишь часть кадра. */
export function firstShots(sun: Pick<Card, 'samples'>): Shots & { image: RasterImage; grid: CardGrid } {
  const image = loadPhoto('painted-card-1');
  const corners: CardGrid['corners'] = [{ x: 85, y: 544 }, { x: 886, y: 542 }, { x: 884, y: 850 }, { x: 82, y: 852 }];
  const { grid, refined } = refineCardGrid(image, { rows: 6, cols: 12, corners });
  if (!refined) throw new Error('Сетка первого снимка не нашлась');
  return { image, grid, ...comparePairs(sun.samples, measureCard(image, grid).cells) };
}

/* ---------- Тон снимка ---------- */

/**
 * Краски, номер которых на странице 6 известен, измеренные прямо на странице: готовая страница в
 * комнате (scripts/real-reference-006.ts) и частично раскрашенная на солнце (scripts/real-match-pages.ts).
 */
export const PAGE_PAINTS: { number: number; where: string; lab: Lab }[] = [
  { number: 349, where: 'готовая страница', lab: [49, -27, -4] },
  { number: 397, where: 'готовая страница', lab: [65, -23, 15] },
  { number: 351, where: 'готовая страница', lab: [74, -25, 17] },
  { number: 120, where: 'готовая страница', lab: [50, -7, -13] },
  { number: 376, where: 'готовая страница', lab: [34, 2, -31] },
  { number: 148, where: 'готовая страница', lab: [43, 18, 29] },
  { number: 334, where: 'готовая страница', lab: [68, 12, 34] },
  { number: 344, where: 'страница на солнце', lab: [45, -8, -12] },
  { number: 334, where: 'страница на солнце', lab: [65, 12, 32] },
  { number: 148, where: 'страница на солнце', lab: [39, 18, 22] },
];

/** Чёрная краска на готовой странице светлее, чем на снимке карточки, примерно на столько L. На солнце её высветлял блик. */
const BLACK_LIFT = 5;
const TONE_KNOTS = [30, 40, 50, 60, 70, 80, 90];
const TONE_NEAREST = 41;

export interface Tone {
  /** Светлота на снимке карточки → прибавка. */
  knots: [level: number, lift: number][];
  fix: (lab: Lab) => Lab;
}

/**
 * Карточки сняты в комнате на белом покрывале, и телефон поднял контраст: всё темнее бумаги вышло
 * темнее ещё на 5–13 L, и краска, и напечатанный логотип. Оттенок при этом не изменился. На страницах
 * книги такого нет, поэтому без поправки подбор давал бы слишком светлые маркеры.
 * Поправка — сглаженная разница с теми же карточками на солнце: они сходятся со страницами.
 */
export function pageTone(room: readonly Card[], sun: readonly Card[]): Tone {
  const before = new Map(sun.flatMap((card) => card.samples).map((sample) => [sample.number, sample]));
  const pairs = room.flatMap((card) => card.samples).flatMap((sample) => {
    const other = before.get(sample.number);
    return sample.status === 'painted' && other?.status === 'painted' ? [[sample.measured.lab[0], other.measured.lab[0]]] : [];
  });
  const lift = (level: number): number => {
    const near = [...pairs].sort((p, q) => Math.abs(p[0] - level) - Math.abs(q[0] - level)).slice(0, TONE_NEAREST);
    return median(near.map(([now, then]) => then - now));
  };
  const knots: Tone['knots'] = [[0, BLACK_LIFT], ...TONE_KNOTS.map((level): [number, number] => [level, lift(level)]), [100, 0]];
  const fix = ([l, a, b]: Lab): Lab => {
    const k = Math.max(1, knots.findIndex(([level]) => l <= level));
    const [[from, low], [to, high]] = [knots[k - 1], knots[k]];
    return [Math.min(100, l + low + ((l - from) / (to - from)) * (high - low)), a, b];
  };
  return { knots, fix };
}
