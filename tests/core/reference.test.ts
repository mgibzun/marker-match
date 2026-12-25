/** Разбор цветного образца и превью маркерами (ТЗ FR-36). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LinearRgb } from '../../src/core/color.ts';
import { analyzeReference, deltaE2000, detectLegend, labToSrgb, renderPreview, srgbToLab } from '../../src/core/index.ts';
import type { Quad, RasterImage, ReferenceAnalysis, ReferenceLayout, Rgb } from '../../src/core/index.ts';
import { median } from '../../src/core/stats.ts';
import { assertFast, at, linear, loadSample, placed, render } from './helpers.ts';

const PAPER = 255;

/* ---------- Нарисованный образец ---------- */

/** Чёрные волосы, их блик, кожа, тень на ней, фон, золото, оранжевый, тёмный контур. */
const INKS: Rgb[] = [[52, 48, 44], [92, 80, 80], [196, 130, 92], [148, 84, 62], [146, 206, 192], [236, 200, 40], [214, 116, 40], [34, 62, 68]];
const [HAIR, SHINE, SKIN, SHADE, SKY, GOLD, ORANGE, LINE] = INKS.map((_, i) => i);
const [W, H] = [60, 80];
const MARGIN = 9;

const ellipse = (u: number, v: number, cu: number, cv: number, ru: number, rv: number): number => Math.hypot((u - cu) / ru, (v - cv) / rv);

/** Какая краска в точке картинки. Контур толщиной 0,6 единицы, на фото это 4–5 пикселей. */
function inkAt(u: number, v: number): number {
  const hair = ellipse(u, v, 24, 30, 17, 22);
  if (hair < 1) {
    if (Math.abs(ellipse(u, v, 24, 34, 9, 12) - 1) < 0.03) return LINE;
    if (ellipse(u, v, 24, 34, 9, 12) < 1) {
      if (ellipse(u, v, 21, 31, 2.4, 1.8) < 1) return PAPER;
      return u > 27 ? SHADE : SKIN;
    }
    return ellipse(u, v, 17, 16, 6, 5) < 1 ? SHINE : HAIR;
  }
  if (hair < 1.03) return LINE;
  if (Math.abs(u - 50 - 2 * Math.sin(v / 6)) < 0.3 && v > 8 && v < 70) return LINE;
  const ring = ellipse(u, v, 40, 63, 8, 8);
  if (ring < 1) return ring > 0.6 ? ORANGE : GOLD;
  if (u > 5 && u < 22 && v > 62 && v < 74) return PAPER;
  return SKY;
}

interface Look {
  /** Насколько квадраты полоски темнее той же краски на картинке: так телефон усиливает контраст мелочей. */
  crush?: number;
  light?: (x: number, y: number) => LinearRgb;
  /** Полоска не от этой картинки. */
  alien?: boolean;
  /** Другие краски картинки и другие цвета квадратов. */
  inks?: Rgb[];
  squares?: Rgb[];
}

const lamp = (x: number, y: number): LinearRgb => {
  const k = 0.85 - 0.00035 * x - 0.0002 * y;
  return [k, 0.97 * k, 0.88 * k];
};
const PHOTO: Quad = [{ x: 60, y: 40 }, { x: 640, y: 70 }, { x: 610, y: 820 }, { x: 40, y: 790 }];

function sheet({ crush = 0, light = lamp, alien = false, inks = INKS, squares = inks }: Look = {}): { image: RasterImage; layout: ReferenceLayout } {
  const [fw, fh] = [W + 2 * MARGIN, H + 2 * MARGIN + 6];
  const { toPhoto, toSurface } = placed(PHOTO, fw, fh);
  const paints = inks.map(linear);
  const paint = (x: number, y: number): LinearRgb | null => {
    const [u, v] = [x - MARGIN, y - MARGIN];
    // Растр печати: мелкая рябь, период около трёх пикселей.
    const dots = 1 + 0.14 * Math.sin(u * 15) * Math.sin(v * 15);
    if (u >= 0 && v >= 0 && u <= W && v <= H) {
      if (Math.min(u, v, W - u, H - v) < 0.25) return [0.12, 0.12, 0.12];
      const ink = inkAt(u, v);
      return ink === PAPER ? null : (paints[ink].map((value) => value * dots) as LinearRgb);
    }
    const [i, d] = [Math.floor((u - 8) / 5), (u - 8) % 5];
    if (v < H + 3 || v > H + 7 || i < 0 || i >= INKS.length || d > 4) return null;
    if (Math.abs(d - 2) < 0.35 && Math.abs(v - H - 5) < 1.1) return srgbToLab(INKS[i])[0] < 55 ? [0.9, 0.9, 0.9] : [0.05, 0.05, 0.05];
    const own = alien ? linear([[250, 20, 200], [30, 30, 250], [120, 0, 120], [250, 0, 0], [200, 160, 250], [90, 0, 30], [0, 0, 120], [250, 120, 200]][i] as Rgb) : linear(squares[i]);
    return own.map((value) => Math.max(0.002, value - crush)) as LinearRgb;
  };
  const image = render({ width: 700, height: 860, light, noise: 1.5, layers: [{ toSurface, paint }] });
  const quad = (u0: number, v0: number, u1: number, v1: number): Quad => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => at(toPhoto, MARGIN + u, MARGIN + v)) as Quad;
  return { image, layout: { picture: quad(0, 0, W, H), strip: { quad: quad(8, H + 3, 8 + 5 * INKS.length - 1, H + 7), count: INKS.length } } };
}

/** Доля пикселей с верным классом: вдали от границ и отдельно у тонкого контура на фоне. */
function score({ picture: { width, height }, classes }: ReferenceAnalysis): { fills: number; line: number } {
  let [right, total] = [0, 0];
  let [seen, rows] = [0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [u, v] = [((x + 0.5) / width) * W, ((y + 0.5) / height) * H];
      const ink = inkAt(u, v);
      if (Math.min(u, v, W - u, H - v) < 1) continue;
      if ([[0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]].some(([du, dv]) => inkAt(u + du, v + dv) !== ink)) continue;
      total++;
      if (classes[y * width + x] === ink) right++;
    }
    const v = ((y + 0.5) / height) * H;
    if (v < 12 || v > 52) continue;
    rows++;
    const center = Math.round(((50 + 2 * Math.sin(v / 6)) / W) * width);
    if ([-1, 0, 1].some((d) => classes[y * width + center + d] === LINE)) seen++;
  }
  return { fills: right / total, line: seen / rows };
}

const plain = sheet();
const analysis = analyzeReference(plain.image, plain.layout);

test('образец: растр, контуры и неровный свет не мешают отнести заливки к своим квадратам', () => {
  const { picture, classes, shares, paperShare, neighbours, confident } = analysis;
  assert.equal(Math.max(picture.width, picture.height), 600);
  assert.ok(Math.abs(picture.width / picture.height - W / H) < 0.03);
  assert.equal(classes.length, picture.width * picture.height);
  const { fills, line } = score(analysis);
  assert.ok(fills > 0.98, `заливки ${fills.toFixed(3)}`);
  assert.ok(line > 0.97, `контур ${line.toFixed(3)}`);
  assert.equal(confident, true);
  assert.ok(Math.abs(shares.reduce((sum, share) => sum + share, paperShare) - 1) < 1e-9);
  assert.equal(shares.indexOf(Math.max(...shares)), SKY);
  // Кольцо граничит с серединой и фоном, волосы — только с тёмным контуром и бликом.
  assert.ok(neighbours[GOLD][ORANGE] > 0.8, `золото — оранжевый ${neighbours[GOLD][ORANGE].toFixed(2)}`);
  assert.ok(neighbours[HAIR][SKY] < 0.1 && neighbours[HAIR][LINE] > 0.6);
  for (const row of neighbours) assert.ok(row.reduce((sum, share) => sum + share, 0) <= 1 + 1e-9);
});

test('образец: выпрямленная картинка приведена к белой бумаге', () => {
  const { picture, classes } = analysis;
  const paper = Array.from(classes.keys()).filter((i) => classes[i] === PAPER);
  const level = [0, 1, 2].map((c) => median(paper.map((i) => picture.data[4 * i + c])));
  assert.ok(Math.min(...level) > 246, `бумага ${level}`);
});

test('образец: тёмные квадраты полоски темнее картинки — волосы и блик не путаются, цвета берутся с заливок', () => {
  const dark = sheet({ crush: 0.022 });
  const found = analyzeReference(dark.image, dark.layout);
  const raw = detectLegend(dark.image, dark.layout.strip);
  const off = (legend: typeof raw, i: number): number => deltaE2000(legend.squares[i].measurement.lab, srgbToLab(INKS[i]));
  assert.ok(off(raw, HAIR) > 8, `квадрат волос ${off(raw, HAIR).toFixed(1)}`);
  assert.ok(score(found).fills > 0.97, `заливки ${score(found).fills.toFixed(3)}`);
  for (const i of [HAIR, SHINE, SKIN, SKY]) assert.ok(off(found.legend, i) < 3, `цвет ${i}: ${off(found.legend, i).toFixed(1)}`);
});

test('образец: два близких серых расходятся по своим квадратам, даже если один квадрат снят темнее', () => {
  // Цвета сковороды и двери со страницы 15. Квадрат двери темнее самой двери, и ближе к ней чужой квадрат.
  const inks = INKS.map((ink, i): Rgb => (i === GOLD ? labToSrgb([48.7, -3.5, -2]) : i === ORANGE ? labToSrgb([43.8, -8.2, -7.2]) : ink));
  const squares = inks.map((ink, i): Rgb => (i === GOLD ? labToSrgb([48, -3, -5]) : i === ORANGE ? labToSrgb([34, -5, -9]) : ink));
  const { image, layout } = sheet({ inks, squares });
  const found = analyzeReference(image, layout);
  assert.ok(score(found).fills > 0.97, `заливки ${score(found).fills.toFixed(3)}`);
  assert.ok(deltaE2000(found.legend.squares[ORANGE].measurement.lab, srgbToLab(inks[ORANGE])) < 3);
});

test('образец: неточная рамка даёт ту же картинку, чужая — confident: false', () => {
  const { image, layout } = plain;
  const moved = (dx: number, dy: number): Quad => layout.picture.map((p, i) => ({ x: p.x + dx * (i % 2 ? 1 : 0.5), y: p.y + dy })) as Quad;
  const near = analyzeReference(image, { ...layout, picture: moved(10, -9) });
  assert.equal(near.confident, true);
  assert.ok(score(near).fills > 0.97, `заливки ${score(near).fills.toFixed(3)}`);
  assert.equal(analyzeReference(image, { ...layout, picture: moved(90, 60) }).confident, false);
  const alien = sheet({ alien: true });
  assert.equal(analyzeReference(alien.image, alien.layout).confident, false);
});

/* ---------- Превью ---------- */

const MARKERS: Rgb[] = [[30, 30, 34], [150, 60, 200], [240, 180, 150], [180, 110, 90], [250, 240, 120], [90, 160, 60], [40, 90, 200], [120, 20, 30]];

test('превью: заливки ровные и своего цвета, бумага белая, контур на месте', () => {
  const { picture, classes } = analysis;
  const { width, height } = picture;
  const preview = renderPreview(analysis, MARKERS);
  assert.deepEqual([preview.width, preview.height, preview.data.length], [width, height, picture.data.length]);
  const pixel = (i: number): Rgb => [preview.data[4 * i], preview.data[4 * i + 1], preview.data[4 * i + 2]];
  let [flat, inner] = [0, 0];
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      const k = classes[i];
      if ([1, -1, width, -width, 2, -2].some((step) => classes[i + step] !== k)) continue;
      inner++;
      const want: Rgb = k === PAPER ? [255, 255, 255] : MARKERS[k];
      if (deltaE2000(srgbToLab(pixel(i)), srgbToLab(want)) < 1) flat++;
    }
  }
  assert.ok(flat / inner > 0.995, `ровных ${(flat / inner).toFixed(4)}`);
  // Поперёк контура: на линии почти чистый цвет маркера, по сторонам — фон.
  let clear = 0;
  for (let v = 14; v < 50; v++) {
    const y = Math.floor((v / H) * height);
    const x = Math.round(((50 + 2 * Math.sin(v / 6)) / W) * width);
    const best = Math.min(...[-1, 0, 1, 2].map((d) => deltaE2000(srgbToLab(pixel(y * width + x + d)), srgbToLab(MARKERS[LINE]))));
    if (best < 8 && deltaE2000(srgbToLab(pixel(y * width + x + 7)), srgbToLab(MARKERS[SKY])) < 1) clear++;
  }
  assert.ok(clear >= 34, `контур виден в ${clear} строках из 36`);
});

test('превью: null оставляет цвет образца, но без растра', () => {
  const preview = renderPreview(analysis, MARKERS.map((color, i) => (i === SKIN || i === SKY ? null : color)));
  for (const k of [SKIN, SKY]) {
    const own = Array.from(analysis.classes.keys()).filter((i) => analysis.classes[i] === k);
    const color = [0, 1, 2].map((c) => median(own.map((i) => preview.data[4 * i + c]))) as Rgb;
    assert.ok(deltaE2000(srgbToLab(color), srgbToLab(INKS[k])) < 3, `цвет ${k}: ${color}`);
  }
  const before = Uint8ClampedArray.from(analysis.picture.data);
  renderPreview(analysis, []);
  assert.deepEqual(analysis.picture.data, before);
});

/* ---------- Настоящие образцы ---------- */

/** Одна и та же картинка снята дважды, поэтому точки общие. */
const MERMAID: Record<string, [number, number][]> = {
  '3': [[402, 756], [57, 835], [690, 654], [575, 874]],
  '5': [[115, 551], [144, 772], [575, 819]],
  '6': [[57, 276], [259, 433], [489, 551], [29, 449]],
  '7': [[489, 402]],
  'k': [[172, 157], [517, 47], [948, 79], [34, 47]],
  'a': [[707, 252], [690, 79]],
  'b': [[644, 299]],
  'e': [[575, 409], [632, 677]],
  'd': [[373, 323]],
  'h': [[730, 204]],
  '.': [[345, 591], [747, 535], [345, 945], [920, 945]],
};
/** Рамки и точки размечены глазами. Точки — в тысячных долях картинки, «.» — бумага. */
const REAL: { name: string; picture: number[]; strip: number[]; symbols: string; points: Record<string, [number, number][]> }[] = [
  {
    name: 'reference-006',
    picture: [146, 163, 1326, 131, 1395, 1750, 228, 1790],
    strip: [386, 1793, 1235, 1768, 1236, 1810, 387, 1835],
    symbols: '1234567890abcdefhj',
    points: {
      '1': [[373, 235], [169, 802], [432, 383], [178, 593], [85, 895]],
      '2': [[280, 127], [25, 346], [64, 537], [47, 664], [297, 698], [85, 145]],
      '5': [[339, 864], [254, 926], [508, 914], [475, 512]],
      '6': [[525, 833], [576, 864], [339, 512], [585, 957]],
      '7': [[424, 31], [763, 957], [958, 432], [466, 784], [59, 62]],
      '8': [[847, 309], [619, 432], [847, 741], [542, 278], [678, 123]],
      '9': [[636, 648], [17, 204], [703, 407], [763, 864], [51, 963]],
      'b': [[280, 599], [593, 568], [182, 519], [373, 673], [280, 395]],
      'c': [[212, 278], [424, 710], [542, 494], [195, 364]],
      'd': [[309, 364], [407, 364], [352, 383], [551, 355]],
      'e': [[373, 333], [110, 346], [322, 469]],
      '.': [[195, 333], [254, 262]],
    },
  },
  {
    name: 'reference-example-1',
    picture: [152, 245, 1882, 277, 1988, 1532, 122, 1556],
    strip: [130, 364, 111, 1413, 61, 1413, 80, 364],
    symbols: '1234567890abcdefhk',
    points: MERMAID,
  },
  {
    name: 'reference-013',
    picture: [127, 1772, 172, 160, 1301, 111, 1330, 1758],
    strip: [237, 1789, 1212, 1773, 1212, 1817, 238, 1832],
    symbols: '1234567890abcdefhk',
    points: MERMAID,
  },
  {
    // Дверь «6» и сковорода «2» — близкие серые: их путала поправка тона.
    name: 'reference-015',
    picture: [192, 139, 1275, 104, 1315, 1664, 182, 1678],
    strip: [228, 1693, 1259, 1678, 1259, 1721, 228, 1735],
    symbols: '1234567890abcdefhjkmnpqrs',
    points: {
      '2': [[309, 91], [384, 177]],
      '6': [[942, 65], [942, 323], [730, 263], [965, 516]],
      '7': [[822, 280], [799, 355]],
      '5': [[633, 258], [852, 27]],
      'b': [[377, 355], [60, 925], [497, 215]],
      'e': [[166, 108], [724, 108]],
      'd': [[53, 602], [60, 774]],
      'c': [[286, 409]],
      'r': [[497, 742], [452, 860]],
      's': [[678, 968]],
      'q': [[384, 710]],
      '3': [[317, 172]],
    },
  },
  {
    // Картинка напечатана повёрнутой на 90°.
    name: 'reference-035',
    picture: [118, 1779, 133, 108, 1335, 92, 1340, 1784],
    strip: [151, 1796, 1277, 1801, 1276, 1845, 151, 1839],
    symbols: '1234567890abcdefghjkm',
    points: {
      'j': [[104, 363], [917, 276]],
      'k': [[667, 87], [896, 87]],
      '.': [[125, 87], [562, 334], [573, 812]],
      '0': [[562, 392]],
      '3': [[333, 812], [688, 812], [771, 537]],
      '2': [[802, 624]],
      '5': [[188, 696]],
      '6': [[89, 870], [438, 928]],
      'c': [[896, 392]],
      'g': [[42, 986], [208, 979]],
    },
  },
];
const quadOf = (v: number[]): Quad => [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];

for (const { name, picture, strip, symbols, points } of REAL) {
  const photo = loadSample(name);
  const skip = photo ? false : `нет samples/raw/${name}, запустите scripts/core-make-fixtures.py`;
  const layout: ReferenceLayout = { picture: quadOf(picture), strip: { quad: quadOf(strip), count: symbols.length } };
  const wrong = ({ picture: { width, height }, classes }: ReferenceAnalysis): string[] =>
    Object.entries(points).flatMap(([symbol, list]) =>
      list.flatMap(([u, v]) => {
        const k = classes[Math.floor((v / 1000) * height) * width + Math.floor((u / 1000) * width)];
        const got = k === PAPER ? '.' : symbols[k];
        return got === symbol ? [] : [`${symbol}→${got} (${u}, ${v})`];
      }),
    );

  test(`настоящий образец ${name}: размеченные точки попали в свои цвета`, { skip }, () => {
    assert.ok(photo);
    const found = analyzeReference(photo, layout);
    assert.equal(found.confident, true);
    assert.deepEqual(wrong(found), []);
    // Рамка от ИИ неточна: сдвиг на 1,5 % ничего не меняет.
    const shifted = analyzeReference(photo, { ...layout, picture: layout.picture.map((p) => ({ x: p.x + 18, y: p.y - 14 })) as Quad });
    assert.equal(shifted.confident, true);
    assert.ok(wrong(shifted).length <= 1, wrong(shifted).join(', '));
  });
}

const reference = loadSample('reference-006');
const finished = loadSample('page-006-finished');
/** Обычно 1,5–2 с. */
test('настоящий образец разбирается быстрее 4 секунд', { skip: reference ? false : 'нет samples/raw/reference-006' }, () => {
  assert.ok(reference);
  const { picture, strip, symbols } = REAL[0];
  assertFast(4000, () => analyzeReference(reference, { picture: quadOf(picture), strip: { quad: quadOf(strip), count: symbols.length } }));
});

test('настоящий образец: цвета полоски ближе к странице, чем её мелкие квадраты', { skip: reference && finished ? false : 'нет фото страницы 6' }, () => {
  assert.ok(reference && finished);
  const { picture, strip, symbols } = REAL[0];
  const layout: ReferenceLayout = { picture: quadOf(picture), strip: { quad: quadOf(strip), count: symbols.length } };
  const page = detectLegend(finished, { quad: quadOf([226, 1887, 1210, 1868, 1211, 1918, 227, 1938]), count: symbols.length });
  // На странице 8, 9, d, e закрашены пробами.
  const clean = [...symbols].flatMap((symbol, i) => ('89de'.includes(symbol) ? [] : [i]));
  const gap = (legend: typeof page): number => median(clean.map((i) => deltaE2000(legend.squares[i].measurement.lab, page.squares[i].measurement.lab)));
  assert.ok(gap(detectLegend(reference, layout.strip)) > 8);
  assert.ok(gap(analyzeReference(reference, layout).legend) < 5);
});
