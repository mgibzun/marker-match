/** Цветной образец: из разбора ядра в хранимый вид и обратно, соответствие его цветов значкам кода. */
import { deltaE2000 } from '../../core/index.ts';
import type { RasterImage, ReferenceAnalysis, Rgb } from '../../core/index.ts';
import { packClasses, unpackClasses } from '../../storage/class-map.ts';
import type { LegendItem, PageCode, StoredReference } from '../../storage/types.ts';
import { engine } from '../photo/engine.ts';
import { encodeJpeg, readPicture } from '../photo/load.ts';

/** Длинная сторона хранимой картинки: на телефоне выглядит чётко, а места занимает немного. */
export const PICTURE_SIDE = 600;
const QUALITY = 0.75;
/** Цвет образца без такого же значка в коде можно отнести к похожему цвету, но не дальше этого. */
const SAME_COLOR = 12;

/**
 * Какому значку кода соответствует каждый цвет образца. Обычно это те же значки в том же порядке,
 * но страницу могли начать с полоски, где один квадрат прочитан иначе.
 */
export function matchSymbols(mine: readonly { symbol: string; lab: LegendItem['lab'] }[], legend: readonly LegendItem[]): (number | null)[] {
  const free = new Set(legend.keys());
  const result = mine.map(({ symbol }): number | null => {
    const index = legend.findIndex((item, i) => free.has(i) && item.symbol === symbol);
    free.delete(index);
    return index < 0 ? null : index;
  });
  mine.forEach(({ lab }, k) => {
    if (result[k] !== null) return;
    let [best, found] = [SAME_COLOR, -1];
    for (const i of free) {
      const distance = deltaE2000(lab, legend[i].lab);
      if (distance < best) [best, found] = [distance, i];
    }
    if (found < 0) return;
    result[k] = found;
    free.delete(found);
  });
  return result;
}

/** У полоски и образца одной страницы обычное расхождение около 6 ΔE, у разных страниц — от 18 (замер на фото из input/). */
const OTHER_PAGE = 13;

/** Значки на всех страницах одинаковые, поэтому чужой образец видно только по цветам. */
export function looksForeign(mine: readonly { lab: LegendItem['lab'] }[], legend: readonly LegendItem[], symbols: readonly (number | null)[]): boolean {
  const gaps = symbols.flatMap((index, k) => (index === null ? [] : [deltaE2000(mine[k].lab, legend[index].lab)])).sort((a, b) => a - b);
  return !gaps.length || gaps[Math.floor(gaps.length / 2)] > OTHER_PAGE;
}

export async function storeReference(analysis: ReferenceAnalysis, symbols: (number | null)[]): Promise<StoredReference> {
  const { picture, classes, legend, shares, confident } = analysis;
  return {
    width: picture.width,
    height: picture.height,
    picture: `data:image/jpeg;base64,${await encodeJpeg(picture, QUALITY)}`,
    classes: packClasses(classes, picture.width),
    colors: legend.squares.map(({ measurement }) => ({ lab: measurement.lab, rgb: measurement.rgb })),
    symbols,
    shares: shares.map((share) => Math.round(share * 1e5) / 1e5),
    confident,
  };
}

/** Разбор в том виде, в каком его ждёт ядро. Положение квадратов на фото уже неизвестно и для превью не нужно. */
export async function openReference(stored: StoredReference): Promise<ReferenceAnalysis> {
  const { width, height, colors, shares, confident } = stored;
  const classes = unpackClasses(stored.classes, width, height);
  if (!classes) throw new Error('Карта цветов образца повреждена');
  const nowhere = { x: 0, y: 0 };
  const quad: ReferenceAnalysis['legend']['squares'][number]['quad'] = [nowhere, nowhere, nowhere, nowhere];
  return {
    legend: {
      squares: colors.map(({ lab, rgb }) => ({ quad, measurement: { lab, rgb, white: [255, 255, 255], spread: 0, flags: [], zone: quad } })),
      confident,
      detectedCount: colors.length,
    },
    picture: await readPicture(stored.picture, width, height),
    classes,
    shares,
    paperShare: Math.max(0, 1 - shares.reduce((sum, share) => sum + share, 0)),
    neighbours: colors.map(() => colors.map(() => 0)),
    confident,
  };
}

/** Цвет маркера для каждого цвета образца. null — маркера нет, цвет остаётся как в книге. */
export const markerColors = ({ symbols }: StoredReference, { picks, palette }: Pick<PageCode, 'picks' | 'palette'>): (Rgb | null)[] =>
  symbols.map((i) => {
    const number = i === null ? null : picks[i]?.markerNumber;
    return number == null ? null : (palette[number] ?? null);
  });

export const paintWith = (analysis: ReferenceAnalysis, stored: StoredReference, code: Pick<PageCode, 'picks' | 'palette'>): Promise<RasterImage> =>
  engine.renderPreview(analysis, markerColors(stored, code));

/** Доля картинки под значком кода. */
export const shareOf = ({ symbols, shares }: StoredReference, index: number): number =>
  symbols.reduce<number>((sum, i, k) => (i === index ? sum + shares[k] : sum), 0);
