/** Раскрашенные карточки: измерение, деление образцов на закрашенные, пустые и сомнительные, сравнение двух снимков. */
import { statSync } from 'node:fs';
import { gridHomography } from '../src/core/card.ts';
import { LINEAR_LUT } from '../src/core/color.ts';
import type { LinearRgb } from '../src/core/color.ts';
import { rectQuad } from '../src/core/geometry.ts';
import { deltaE2000, measureCard, refineCardGrid } from '../src/core/index.ts';
import type { CardGrid, Lab, Measurement, RasterImage } from '../src/core/index.ts';
import { normalizedLabs, sampleZone } from '../src/core/measure.ts';
import { leastSquares, median, quantile } from '../src/core/stats.ts';
import { cardOf, loadPhoto, num, path } from './real-common.ts';

export const NUMBERS = Array.from({ length: 288 }, (_, i) => 112 + i);
export const CARDS = [
  { id: 'card-1', title: 'Карточка 1', photo: 'card-1-sun' },
  { id: 'card-2', title: 'Карточка 2', photo: 'card-a-yellow-green-blue' },
  { id: 'card-3', title: 'Карточка 3', photo: 'card-b-mixed' },
  { id: 'card-4', title: 'Карточка 4', photo: 'card-c-pink-purple' },
];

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
  /** Светлота печатного контура ячейки: чёрный у пустой, бледный под краской. */
  outline: number;
}

export interface Card {
  id: string;
  title: string;
  photo: string;
  image: RasterImage;
  grid: CardGrid;
  shotAt: string;
  samples: Sample[];
}

/* ---------- Пустой или закрашенный ---------- */

const PAPER: Lab = [100, 0, 0];
/** Пустые образцы отстоят от бумаги на 0,5–1,8 ΔE, самая бледная краска (259 Soft Pink) — на 3,2. */
const EMPTY_DELTA = 2.5;
/** Контур пустых ячеек — L 27–60, под самой бледной краской — от 81. */
const EMPTY_OUTLINE = 66;
/** Десятая часть пустой ячейки дальше от бумаги, чем это: в ней следы краски. */
const TRACES_DELTA = 3;
/** Разброс внутри зоны, при котором цвет ещё годен, но заметны блики или просветы. */
const NOTED_SPREAD = 2.4;

const relative = (image: RasterImage, h: Parameters<typeof rectQuad>[0], white: LinearRgb, box: [number, number, number, number]): Lab[] =>
  normalizedLabs(sampleZone(image, rectQuad(h, ...box)), white);

/** Медиана самых тёмных точек поперёк контура в 36 местах по периметру. */
function outlineLightness(image: RasterImage, grid: CardGrid, cell: number, white: LinearRgb): number {
  const h = gridHomography(grid);
  if (!h) throw new Error('вырожденная сетка');
  const [u, v] = [cell % grid.cols, Math.floor(cell / grid.cols)];
  const darkest = (box: [number, number, number, number]): number => Math.min(...relative(image, h, white, box).map(([l]) => l));
  const found: number[] = [];
  for (let k = -5; k <= 5; k++) {
    const x = u + 0.05 * k;
    found.push(darkest([x - 0.02, v - 0.33, x + 0.02, v - 0.18]), darkest([x - 0.02, v + 0.18, x + 0.02, v + 0.29]));
  }
  for (let k = -3; k <= 3; k++) {
    const y = v + 0.04 * k;
    found.push(darkest([u - 0.5, y - 0.015, u - 0.38, y + 0.015]), darkest([u + 0.38, y - 0.015, u + 0.5, y + 0.015]));
  }
  return median(found);
}

function classify(image: RasterImage, grid: CardGrid, cell: number, measured: Measurement): Pick<Sample, 'status' | 'note' | 'fromPaper' | 'outline'> {
  const white = measured.white.map((level) => LINEAR_LUT[level]) as LinearRgb;
  const fromPaper = deltaE2000(measured.lab, PAPER);
  const outline = outlineLightness(image, grid, cell, white);
  const paperLike = fromPaper < EMPTY_DELTA;
  const base = { fromPaper, outline };
  if (paperLike !== outline < EMPTY_OUTLINE && paperLike) {
    return { ...base, status: 'doubt', note: 'цвет как у бумаги, но контур перекрыт: возможно, очень бледная краска' };
  }
  if (paperLike) {
    const h = gridHomography(grid);
    if (!h) throw new Error('вырожденная сетка');
    const [u, v] = [cell % grid.cols, Math.floor(cell / grid.cols)];
    const inner = relative(image, h, white, [u - 0.36, v - 0.17, u + 0.36, v + 0.17]).map((lab) => deltaE2000(lab, PAPER));
    return { ...base, status: 'empty', note: quantile(inner, 0.9) > TRACES_DELTA ? 'пусто, видны слабые следы краски' : undefined };
  }
  if (measured.flags.includes('uneven')) {
    return { ...base, status: 'doubt', note: `блик: разброс цвета внутри образца ${num(measured.spread)} ΔE, настоящий цвет не виден` };
  }
  const notes = [
    measured.spread >= NOTED_SPREAD ? `неровный слой или мелкие блики, разброс ${num(measured.spread)} ΔE` : '',
    measured.flags.includes('white-clipped') ? 'бумага рядом пересвечена' : '',
  ].filter(Boolean);
  return { ...base, status: 'painted', note: notes.join('; ') || undefined };
}

/* ---------- Чтение и измерение ---------- */

/** Все четыре карточки. Единственный нечитаемый номер находится методом исключения. */
export async function loadCards(): Promise<Card[]> {
  const read = await Promise.all(CARDS.map(async (card) => ({ ...card, seen: await cardOf(card.photo) })));
  const numbers = read.flatMap(({ seen }) => seen.cells.map((cell) => cell.number));
  const known = numbers.filter((n): n is number => n !== null);
  const twice = known.filter((n, i) => known.indexOf(n) !== i);
  const foreign = known.filter((n) => !NUMBERS.includes(n));
  const missing = NUMBERS.filter((n) => !known.includes(n));
  const unread = numbers.length - known.length;
  if (twice.length || foreign.length || missing.length !== unread || unread > 1) {
    throw new Error(`Номера не сходятся: повторы ${twice}, вне диапазона ${foreign}, нет ${missing}, не прочитано ${unread}`);
  }
  const cards = read.map(({ id, title, photo, seen }): Card => {
    const image = loadPhoto(photo);
    const measured = measureCard(image, seen.grid).cells;
    const samples = seen.cells.map((cell, i): Sample => ({
      number: cell.number ?? missing[0],
      name: cell.name ?? '',
      cell: i,
      measured: measured[i],
      ...classify(image, seen.grid, i, measured[i]),
    }));
    return { id, title, photo, image, grid: seen.grid, shotAt: new Date(statSync(path(`input/cards/${photo}.jpg`)).mtimeMs).toISOString(), samples };
  });
  for (const { sample, lift } of compareShots(cards[0]).pairs) {
    if (sample.status !== 'painted' || Math.abs(lift) < VEIL_LIFT) continue;
    sample.status = 'doubt';
    sample.note = `ровный блик: на ${num(lift, 0)} L светлее, чем должно быть, судя по снимку без солнца`;
  }
  return cards;
}

/* ---------- Два снимка карточки 1 ---------- */

/** Отклонение от общей кривой светлоты, которое уже нельзя объяснить неравномерным светом. */
const VEIL_LIFT = 10;
const NEAREST = 15;

export interface Pair {
  sample: Sample;
  /** Снимок в помещении. */
  home: Measurement;
  deltaE: number;
  /** Насколько образец на солнце светлее общей кривой. */
  lift: number;
  /** ΔE после вычитания общей кривой светлоты. */
  residual: number;
}

export interface Shots {
  image: RasterImage;
  grid: CardGrid;
  pairs: Pair[];
  /** Насколько солнечный снимок светлее домашнего при этой светлоте дома. */
  curve: (homeL: number) => number;
}

/** Сравнить снимок карточки 1 на солнце со вчерашним снимком в помещении. */
export function compareShots(sun: Pick<Card, 'samples'>): Shots {
  const image = loadPhoto('painted-card-1');
  const corners: CardGrid['corners'] = [{ x: 85, y: 544 }, { x: 886, y: 542 }, { x: 884, y: 850 }, { x: 82, y: 852 }];
  const { grid, refined } = refineCardGrid(image, { rows: 6, cols: 12, corners });
  if (!refined) throw new Error('Сетка вчерашнего снимка не нашлась');
  const home = measureCard(image, grid).cells;
  const steady = sun.samples.filter(({ measured }) => !measured.flags.includes('uneven'));
  const curve = (at: number, skip = -1): number => {
    const near = steady
      .filter(({ cell }) => cell !== skip)
      .map(({ cell, measured }) => ({ x: home[cell].lab[0] - at, y: measured.lab[0] - home[cell].lab[0] }))
      .sort((p, q) => Math.abs(p.x) - Math.abs(q.x))
      .slice(0, NEAREST);
    return leastSquares(near.map(({ x }) => [1, x]), near.map(({ y }) => y), near.map(() => 1))?.[0] ?? median(near.map(({ y }) => y));
  };
  const pairs = sun.samples.map((sample): Pair => {
    const [l, a, b] = home[sample.cell].lab;
    const expected = l + curve(l, sample.cell);
    return {
      sample,
      home: home[sample.cell],
      deltaE: deltaE2000(sample.measured.lab, [l, a, b]),
      lift: sample.measured.lab[0] - expected,
      residual: deltaE2000(sample.measured.lab, [expected, a, b]),
    };
  });
  return { image, grid, pairs, curve };
}
