/**
 * Рисованный «цветной образец» для демонстрации: картинка и её полоска цветов на листе бумаги.
 * Рисунок свой: иллюстрации из книг в демонстрацию и на сайт не попадают.
 * Цвета и значки те же, что у страницы из samples/, поэтому образец подходит и к ней.
 * Для страницы выдуманной книги (demo-book.ts) он рисуется её цветами.
 */
import type { Point, Quad, Rgb } from '../core/index.ts';

const COLORS: Record<string, string> = {
  1: '#31332d', 2: '#525453', 3: '#8c93a1', 4: '#93c1d0', 5: '#416d80', 6: '#4b434c', 7: '#6b5c7a', 8: '#a53d5f',
  9: '#c36d8c', 0: '#e2b2b0', a: '#c67f6c', b: '#7a382f', c: '#6b2926', d: '#502324', e: '#855034', f: '#663527',
  g: '#34241e', h: '#4c352c', j: '#7d523b', k: '#d0b68a', m: '#a77c47', n: '#79542e', p: '#7f4c1f',
};
/** Порядок задан отдельно: ключи-цифры объект ставит по возрастанию, и «0» оказался бы первым. */
export const DEMO_SYMBOLS = [...'1234567890abcdefghjkmnp'];

export const DEMO_SIZE = { width: 1440, height: 1920 };
const PICTURE = { x: 190, y: 170, width: 1060, height: 1350 };
const STRIP = { x: 192, y: 1562, side: 38, step: 46 };

const box = (x: number, y: number, width: number, height: number): Quad => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];
export const DEMO_FRAMES = {
  picture: box(PICTURE.x, PICTURE.y, PICTURE.width, PICTURE.height),
  strip: box(STRIP.x, STRIP.y, STRIP.step * (DEMO_SYMBOLS.length - 1) + STRIP.side, STRIP.side),
};

/** legend — цвета страницы, к которой добавляют образец. Если на ней не все значки рисунка, он остаётся обычным. */
export function demoReferencePhoto(legend: readonly { symbol: string; rgb: Rgb }[] = []): Promise<Blob> {
  const own = Object.fromEntries(legend.map(({ symbol, rgb }) => [symbol, `rgb(${rgb.join(' ')})`]));
  const colors = DEMO_SYMBOLS.every((symbol) => symbol in own) ? own : COLORS;
  const canvas = document.createElement('canvas');
  canvas.width = DEMO_SIZE.width;
  canvas.height = DEMO_SIZE.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('Браузер не даёт рисовать на холсте'));
  ctx.fillStyle = '#f4f2ee';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = colors[1];
  ctx.lineWidth = 5;

  const shape = (symbol: string | null, ...points: [number, number][]): void => {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    paint(symbol);
  };
  const oval = (symbol: string | null, x: number, y: number, rx: number, ry = rx): void => {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    paint(symbol);
  };
  const paint = (symbol: string | null): void => {
    ctx.fillStyle = symbol === null ? '#f4f2ee' : colors[symbol];
    ctx.fill();
    ctx.stroke();
  };
  const hill = (symbol: string, y: number, rise: number, shift: number): void => {
    const points: [number, number][] = [[0, 1350]];
    for (let x = 0; x <= 1060; x += 20) points.push([x, y - rise * Math.sin(x / 210 + shift)]);
    shape(symbol, ...points, [1060, 1350]);
  };

  ctx.save();
  ctx.translate(PICTURE.x, PICTURE.y);
  ctx.beginPath();
  ctx.rect(0, 0, PICTURE.width, PICTURE.height);
  ctx.clip();
  shape('4', [0, 0], [1060, 0], [1060, 1350], [0, 1350]);
  oval('0', 850, 190, 95);
  oval('a', 850, 190, 58);
  for (const [x, y] of [[220, 170], [560, 110]]) {
    oval(null, x, y, 120, 42);
    oval(null, x + 50, y - 34, 70, 44);
  }
  shape('5', [0, 640], [190, 330], [330, 520], [500, 280], [760, 650], [760, 760], [0, 760]);
  shape('3', [500, 280], [560, 365], [505, 400], [452, 350]);
  shape('7', [560, 700], [800, 400], [1060, 640], [1060, 800], [560, 800]);
  shape('6', [800, 400], [900, 494], [820, 640], [740, 600]);
  hill('k', 700, 46, 0.4);
  hill('m', 860, 40, 2.1);
  hill('n', 1060, 34, 4);
  // Дом
  shape('a', [520, 690], [860, 690], [860, 980], [520, 980]);
  shape('b', [480, 700], [690, 520], [900, 700]);
  shape('c', [690, 520], [900, 700], [800, 700]);
  shape('f', [770, 520], [825, 520], [825, 640], [770, 592]);
  shape('d', [650, 810], [740, 810], [740, 980], [650, 980]);
  for (const x of [555, 775]) shape('2', [x, 760], [x + 60, 760], [x + 60, 840], [x, 840]);
  // Дерево
  shape('h', [190, 780], [250, 780], [270, 1110], [165, 1110]);
  shape('g', [228, 780], [250, 780], [270, 1110], [236, 1110]);
  oval('8', 215, 640, 165, 150);
  oval('9', 175, 600, 95, 80);
  oval('0', 150, 575, 40, 32);
  // Дорожка, забор, цветы
  shape('j', [650, 982], [742, 982], [900, 1350], [480, 1350]);
  for (let x = 20; x < 1060; x += 130) if (x < 420 || x > 860) shape('p', [x, 1130], [x + 34, 1100], [x + 68, 1130], [x + 68, 1290], [x, 1290]);
  shape('e', [0, 1180], [440, 1180], [440, 1212], [0, 1212]);
  shape('e', [880, 1180], [1060, 1180], [1060, 1212], [880, 1212]);
  oval('1', 700, 895, 9);
  ctx.restore();

  ctx.font = '600 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  DEMO_SYMBOLS.forEach((symbol, i) => {
    const x = STRIP.x + i * STRIP.step;
    ctx.fillStyle = colors[symbol];
    ctx.fillRect(x, STRIP.y, STRIP.side, STRIP.side);
    ctx.fillStyle = '#f4f2ee';
    ctx.fillText(symbol, x + STRIP.side / 2, STRIP.y + STRIP.side / 2);
  });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Рисунок не получился'))), 'image/png'));
}

/** Рамки от распознавания неточные: сдвигаем, чтобы демонстрация это показывала. */
export const rough = (quad: Quad, by: number): Quad => quad.map(({ x, y }, i): Point => ({ x: x + (i % 2 ? by : -by), y: y + by / 2 })) as Quad;
