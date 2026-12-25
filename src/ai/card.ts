/**
 * Карточка образцов: где сетка и что под образцами напечатано (ТЗ FR-25).
 *
 * Первый запрос видит всё фото и даёт центры угловых образцов, число строк и столбцов.
 * Затем карточка режется на выпрямленные увеличенные фрагменты, и подписи читаются по ним.
 * Чтобы фрагменты не разрезали подписи, сетку перед этим привязывает к краске ядро.
 */
import { refineCardGrid } from '../core/index.ts';
import type { CardGrid, Quad, RasterImage } from '../core/types.ts';
import { asArray, asBoolean, asInteger, asObject, asPoint, asString, InvalidAnswer, listSchema, objectSchema, POINT_SCHEMA } from './answer.ts';
import { isUprightConvex, quadSize, rectOnPhoto, unitToQuad } from './geometry.ts';
import { cutOut, fitSize, shrink } from './image.ts';
import type { Size } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { aborted } from './transport.ts';
import { AiError } from './types.ts';
import type { CardCellRecognition, CardRecognition } from './types.ts';

/** Номера маркеров набора (ТЗ, раздел 2). */
const MIN_NUMBER = 112;
const MAX_NUMBER = 399;
/** Обычная карточка. Если с сеткой от модели привязка не удалась, пробуем эту. */
const USUAL = { rows: 6, cols: 12 };
const MAX_LINES = 40;

/** Фрагмент — не больше стольких строк и столбцов. */
const PART_ROWS = 3;
const PART_COLS = 6;
/** Шаг столбцов на фрагменте в пикселях: подписи высотой около десятой доли шага должны читаться. */
const MIN_PITCH = 260;
const MAX_PITCH = 320;
/** Поля фрагмента в шагах сетки: подпись стоит под образцом, между 0,35 и 0,55 шага от его центра. */
const SIDE = 0.6;
const ABOVE = 0.38;
const BELOW = 0.72;
/** Добавка сверху и снизу, когда привязать сетку не удалось и она неточная. */
const LOOSE = 0.2;
const PARALLEL = 4;

export async function readCard(session: Session, photo: RasterImage): Promise<CardRecognition> {
  const seen = await locate(session, photo);
  const { grid, refined } = snap(photo, seen);
  const parts = splitGrid(grid);
  const cells = await inParallel(parts, session, (part, inner) => readPart(inner, photo, grid, part, refined));
  return { grid, cells: checkCells(stitch(grid, parts, cells)), usage: session.meter.total() };
}

/* ---------- Сетка ---------- */

const GRID_SCHEMA = objectSchema({
  cards: listSchema(
    objectSchema({
      top_left: POINT_SCHEMA,
      top_right: POINT_SCHEMA,
      bottom_right: POINT_SCHEMA,
      bottom_left: POINT_SCHEMA,
      rows: { type: 'integer' },
      cols: { type: 'integer' },
      fully_visible: { type: 'boolean' },
    }),
  ),
});

const gridPrompt = ({ width, height }: Size): string => `This photo is ${width}x${height} pixels. It shows a card with colour samples of paint markers: a regular grid of small rectangles filled with paint by hand. Under each rectangle a marker number and a colour name are printed.

The photo may be rotated by any angle. Top, bottom, left and right below refer to the card itself, the way it is held to read the printed text: the top left sample is the first one in the first row.

Report every such card you can see, or an empty list if there is none. For each card give:
- top_left, top_right, bottom_right, bottom_left: the centres of the four corner samples of the grid. Each is the centre of the painted rectangle, not of the text under it, as absolute pixel coordinates in this image (x grows to the right, y grows downwards).
- rows and cols: how many rows of samples and how many samples in one row. Usually 6 rows of 12, but count them.
- fully_visible: false if some samples are outside the photo or covered, otherwise true.`;

async function locate(session: Session, photo: RasterImage): Promise<CardGrid> {
  const sent = shrink(photo, fitSize(photo, session.limits));
  const grid = await ask(session, { images: [{ image: sent }], prompt: gridPrompt(sent), schema: GRID_SCHEMA, effort: 'medium', read: readGrid });
  if (!grid) throw new AiError('not-found', 'Карточка с образцами на фото не найдена. Снимите её целиком или расставьте метки вручную.');
  const [sx, sy] = [photo.width / sent.width, photo.height / sent.height];
  return { ...grid, corners: grid.corners.map(({ x, y }) => ({ x: x * sx, y: y * sy })) as Quad };
}

/** null — карточки на фото нет. */
function readGrid(answer: unknown, size: Size): CardGrid | null {
  const cards = asArray(asObject(answer, 'ответ').cards, 'cards').map((value) => {
    const fields = asObject(value, 'card');
    const corners: Quad = [
      asPoint(fields.top_left, 'top_left', size),
      asPoint(fields.top_right, 'top_right', size),
      asPoint(fields.bottom_right, 'bottom_right', size),
      asPoint(fields.bottom_left, 'bottom_left', size),
    ];
    if (!isUprightConvex(corners)) throw new InvalidAnswer('углы сетки перепутаны');
    return {
      corners,
      // Сетку из одной строки или столбца не выпрямить: четыре угла совпадают попарно.
      rows: asInteger(fields.rows, 'rows', 2, MAX_LINES),
      cols: asInteger(fields.cols, 'cols', 2, MAX_LINES),
      whole: asBoolean(fields.fully_visible, 'fully_visible'),
    };
  });
  const rank = (c: (typeof cards)[number]): number => c.rows * c.cols + (c.whole ? MAX_LINES ** 2 : 0);
  const found = cards.sort((a, b) => rank(b) - rank(a))[0];
  return found ? { corners: found.corners, rows: found.rows, cols: found.cols } : null;
}

/** Привязка к пятнам краски. Заодно ловит ошибку модели в счёте строк и столбцов. */
function snap(photo: RasterImage, seen: CardGrid): { grid: CardGrid; refined: boolean } {
  const own = refineCardGrid(photo, seen);
  if (own.refined || (seen.rows === USUAL.rows && seen.cols === USUAL.cols)) return own;
  const usual = refineCardGrid(photo, { ...USUAL, corners: seen.corners });
  return usual.refined ? usual : own;
}

/* ---------- Чтение по фрагментам ---------- */

/** Прямоугольная часть сетки. Строки и столбцы с нуля. */
export interface GridPart {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

export function splitGrid({ rows, cols }: { rows: number; cols: number }): GridPart[] {
  const down = split(rows, PART_ROWS);
  const across = split(cols, PART_COLS);
  return down.flatMap(([row, r]) => across.map(([col, c]) => ({ row, col, rows: r, cols: c })));
}

/** Делит count на почти равные куски не длиннее max: [начало, длина]. */
function split(count: number, max: number): [number, number][] {
  const pieces = Math.ceil(count / max);
  const edge = (i: number): number => Math.round((i * count) / pieces);
  return Array.from({ length: pieces }, (_, i) => [edge(i), edge(i + 1) - edge(i)]);
}

const PART_SCHEMA = objectSchema({
  cells: listSchema(
    objectSchema({
      row: { type: 'integer' },
      col: { type: 'integer' },
      number: { type: ['integer', 'null'] },
      name: { type: ['string', 'null'] },
      // Короткое обязательное поле в конце: после длинной строки список может оборваться на первом элементе.
      unsure: { type: 'boolean' },
    }),
  ),
});

const partPrompt = ({ rows, cols }: GridPart): string => `This is an enlarged cut-out from a photo of a card with paint marker samples. It shows ${rows} rows with ${cols} painted rectangles in each. Under every rectangle two lines are printed: the marker number (three digits, from ${MIN_NUMBER} to ${MAX_NUMBER}) and the English colour name.

Return all ${rows * cols} samples, row by row from the top, and from left to right within a row:
- row: 1 to ${rows}, counted from the top.
- col: 1 to ${cols}, counted from the left.
- number: the number printed under this rectangle, or null if it cannot be read.
- name: the colour name printed under the number, spelled exactly as printed, including misprints, or null if it cannot be read.
- unsure: true if the print is blurred or partly covered with paint, or if you hesitated about a digit, otherwise false.

Read each number from its own print. Do not work out a hidden number from its neighbours: return null instead. Text cut off by the edge of the image belongs to other samples, leave it out.`;

/** Подписи одного фрагмента по строкам, длина part.rows * part.cols. null — модель ячейку пропустила. */
type PartCells = (CardCellRecognition | null)[];

async function readPart(session: Session, photo: RasterImage, grid: CardGrid, part: GridPart, refined: boolean): Promise<PartCells> {
  const loose = refined ? 0 : LOOSE;
  const map = unitToQuad(grid.corners);
  const region = rectOnPhoto(
    (col, row) => map(col / (grid.cols - 1), row / (grid.rows - 1)),
    part.col - SIDE,
    part.row - ABOVE - loose,
    part.col + part.cols - 1 + SIDE,
    part.row + part.rows - 1 + BELOW + loose,
  );
  const source = quadSize(region);
  const pitch = source.width / (part.cols - 1 + 2 * SIDE);
  const zoom = Math.min(Math.max(pitch, MIN_PITCH), MAX_PITCH) / pitch;
  const wanted = { width: Math.round(source.width * zoom), height: Math.round(source.height * zoom) };
  const image = cutOut(photo, region, fitSize(wanted, session.limits));
  return ask(session, { images: [{ image }], prompt: partPrompt(part), schema: PART_SCHEMA, effort: 'low', read: (answer) => readCells(answer, part) });
}

function readCells(answer: unknown, { rows, cols }: GridPart): PartCells {
  const cells: PartCells = new Array(rows * cols).fill(null);
  for (const value of asArray(asObject(answer, 'ответ').cells, 'cells')) {
    const fields = asObject(value, 'cell');
    const row = asInteger(fields.row, 'row', 1, rows);
    const col = asInteger(fields.col, 'col', 1, cols);
    const index = (row - 1) * cols + col - 1;
    if (cells[index]) throw new InvalidAnswer(`ячейка ${row}:${col} встретилась дважды`);
    cells[index] = {
      number: fields.number === null ? null : asInteger(fields.number, 'number', 0, 9999),
      name: fields.name === null ? null : asString(fields.name, 'name') || null,
      unsure: asBoolean(fields.unsure, 'unsure'),
    };
  }
  const missing = cells.filter((cell) => !cell).length;
  // Одну-две пропущенные ячейки впишет пользователь, а полупустой ответ лучше запросить заново.
  if (missing * 2 > cells.length) throw new InvalidAnswer(`не хватает ${missing} ячеек из ${cells.length}`);
  return cells;
}

/** Собирает карточку из фрагментов. Непрочитанные ячейки остаются пустыми. */
export function stitch(grid: { rows: number; cols: number }, parts: GridPart[], read: PartCells[]): CardCellRecognition[] {
  const cells = Array.from({ length: grid.rows * grid.cols }, (): CardCellRecognition => ({ number: null, name: null, unsure: true }));
  parts.forEach((part, p) => {
    read[p].forEach((cell, i) => {
      if (!cell) return;
      const row = part.row + Math.floor(i / part.cols);
      const col = part.col + (i % part.cols);
      cells[row * grid.cols + col] = cell;
    });
  });
  return cells;
}

/** Проверка правдоподобия (ТЗ FR-28): номер есть, он из набора и не повторяется. Значения не меняет. */
export function checkCells(cells: CardCellRecognition[]): CardCellRecognition[] {
  const count = new Map<number, number>();
  for (const { number } of cells) if (number !== null) count.set(number, (count.get(number) ?? 0) + 1);
  return cells.map((cell) => {
    const { number } = cell;
    const plausible = number !== null && number >= MIN_NUMBER && number <= MAX_NUMBER && count.get(number) === 1;
    return { ...cell, unsure: cell.unsure || !plausible };
  });
}

/**
 * Читает фрагменты, не больше PARALLEL одновременно.
 * Неудача с одним фрагментом (отказ, негодный ответ) оставляет его ячейки пустыми с пометкой unsure:
 * остальные уже прочитаны и оплачены. Ошибка связи, ключа или лимита останавливает всю операцию.
 */
async function inParallel(
  parts: GridPart[],
  session: Session,
  read: (part: GridPart, session: Session) => Promise<PartCells>,
): Promise<PartCells[]> {
  const { signal } = session;
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const inner = { ...session, signal: controller.signal };

  const results: PartCells[] = [];
  const failures: AiError[] = [];
  let fatal: { error: unknown } | null = null;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < parts.length && !controller.signal.aborted) {
      const index = next++;
      try {
        results[index] = await read(parts[index], inner);
      } catch (error) {
        if (error instanceof AiError && (error.kind === 'bad-output' || error.kind === 'refusal')) {
          failures.push(error);
          results[index] = [];
        } else {
          fatal ??= { error };
          cancel();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, worker));
  signal?.removeEventListener('abort', cancel);

  if (signal?.aborted) throw aborted();
  if (fatal) throw (fatal as { error: unknown }).error;
  if (failures.length === parts.length) throw failures[0];
  return results;
}
