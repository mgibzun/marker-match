/** Преобразования цвета: sRGB ↔ линейный RGB ↔ XYZ (D65) ↔ CIELAB, CIEDE2000. */
import type { Lab, Rgb } from './types.ts';

/** Линейный RGB, 1 — максимум канала. Значения больше 1 допустимы: пиксель ярче бумаги. */
export type LinearRgb = [number, number, number];
export type Xyz = [number, number, number];

/** sRGB (линейный) → XYZ, D65. */
const M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
] as const;

/** Белая точка — сумма строк матрицы, поэтому белый даёт ровно Lab (100, 0, 0). */
const WHITE: Xyz = [
  M[0][0] + M[0][1] + M[0][2],
  M[1][0] + M[1][1] + M[1][2],
  M[2][0] + M[2][1] + M[2][2],
];

/** Обратная матрица считается, а не задаётся числами: иначе туда-обратно копится ошибка округления. */
const INV = invert3(M);

const EPSILON = 216 / 24389;
const KAPPA = 24389 / 27;

function invert3(m: readonly (readonly number[])[]): number[][] {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

/** Канал sRGB 0..255 → линейный 0..1. */
export function toLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Линейный канал → sRGB 0..255 без округления и обрезки сверху. */
export function fromLinear(value: number): number {
  const v = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return v * 255;
}

/** Таблица линейных значений для 8-битных каналов. */
export const LINEAR_LUT: Float64Array = Float64Array.from({ length: 256 }, (_, i) => toLinear(i));

export function linearToXyz(r: number, g: number, b: number): Xyz {
  return [
    M[0][0] * r + M[0][1] * g + M[0][2] * b,
    M[1][0] * r + M[1][1] * g + M[1][2] * b,
    M[2][0] * r + M[2][1] * g + M[2][2] * b,
  ];
}

export function xyzToLinear(xyz: Xyz): LinearRgb {
  const [x, y, z] = xyz;
  return [
    INV[0][0] * x + INV[0][1] * y + INV[0][2] * z,
    INV[1][0] * x + INV[1][1] * y + INV[1][2] * z,
    INV[2][0] * x + INV[2][1] * y + INV[2][2] * z,
  ];
}

function labCurve(t: number): number {
  return t > EPSILON ? Math.cbrt(t) : (KAPPA * t + 16) / 116;
}

function labCurveInverse(f: number): number {
  const cube = f * f * f;
  return cube > EPSILON ? cube : (116 * f - 16) / KAPPA;
}

export function xyzToLab(xyz: Xyz): Lab {
  const fx = labCurve(xyz[0] / WHITE[0]);
  const fy = labCurve(xyz[1] / WHITE[1]);
  const fz = labCurve(xyz[2] / WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToXyz(lab: Lab): Xyz {
  const fy = (lab[0] + 16) / 116;
  const fx = fy + lab[1] / 500;
  const fz = fy - lab[2] / 200;
  return [labCurveInverse(fx) * WHITE[0], labCurveInverse(fy) * WHITE[1], labCurveInverse(fz) * WHITE[2]];
}

export function linearToLab(r: number, g: number, b: number): Lab {
  return xyzToLab(linearToXyz(r, g, b));
}

/** Относительная яркость Y линейного цвета, белый — 1. */
export function luminance(r: number, g: number, b: number): number {
  return M[1][0] * r + M[1][1] * g + M[1][2] * b;
}

export function srgbToLab(rgb: Rgb): Lab {
  return linearToLab(toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2]));
}

/**
 * Lab → sRGB. Цвета вне охвата sRGB обрезаются поканально.
 * Каналы целые, чтобы их можно было без оглядки записать в CSS или hex.
 */
export function labToSrgb(lab: Lab): Rgb {
  const [r, g, b] = xyzToLinear(labToXyz(lab));
  return linearToRgb8(r, g, b);
}

export function linearToRgb8(r: number, g: number, b: number): Rgb {
  return [toByte(r), toByte(g), toByte(b)];
}

function toByte(linear: number): number {
  return Math.round(Math.min(255, Math.max(0, fromLinear(linear))));
}

/** Евклидово расстояние в Lab. Быстрое, годится для поиска границ, но не для сравнения цветов. */
export function deltaE76(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const RAD = Math.PI / 180;
const POW25_7 = 25 ** 7;

/** CIEDE2000 при kL = kC = kH = 1 (Sharma, Wu, Dalal, 2005). */
export function deltaE2000(a: Lab, b: Lab): number {
  const [l1, a1, b1] = a;
  const [l2, a2, b2] = b;
  const cMean7 = ((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cMean7 / (cMean7 + POW25_7)));
  const ap1 = (1 + g) * a1;
  const ap2 = (1 + g) * a2;
  const c1 = Math.hypot(ap1, b1);
  const c2 = Math.hypot(ap2, b2);
  const h1 = hueDegrees(ap1, b1);
  const h2 = hueDegrees(ap2, b2);

  const dL = l2 - l1;
  const dC = c2 - c1;
  let dh = 0;
  if (c1 * c2 !== 0) {
    dh = h2 - h1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * RAD);

  const lMean = (l1 + l2) / 2;
  const cMean = (c1 + c2) / 2;
  let hMean = h1 + h2;
  if (c1 * c2 !== 0) {
    if (Math.abs(h1 - h2) <= 180) hMean /= 2;
    else hMean = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  }

  const t =
    1 -
    0.17 * Math.cos((hMean - 30) * RAD) +
    0.24 * Math.cos(2 * hMean * RAD) +
    0.32 * Math.cos((3 * hMean + 6) * RAD) -
    0.2 * Math.cos((4 * hMean - 63) * RAD);
  const dTheta = 30 * Math.exp(-(((hMean - 275) / 25) ** 2));
  const cm7 = cMean ** 7;
  const rC = 2 * Math.sqrt(cm7 / (cm7 + POW25_7));
  const l50 = (lMean - 50) ** 2;
  const sL = 1 + (0.015 * l50) / Math.sqrt(20 + l50);
  const sC = 1 + 0.045 * cMean;
  const sH = 1 + 0.015 * cMean * t;
  const rT = -Math.sin(2 * dTheta * RAD) * rC;

  const tL = dL / sL;
  const tC = dC / sC;
  const tH = dH / sH;
  return Math.sqrt(Math.max(0, tL * tL + tC * tC + tH * tH + rT * tC * tH));
}

function hueDegrees(a: number, b: number): number {
  if (a === 0 && b === 0) return 0;
  const h = Math.atan2(b, a) / RAD;
  return h < 0 ? h + 360 : h;
}
