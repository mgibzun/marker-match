/** Устойчивая статистика и сглаживание. */

/** Квантиль с линейной интерполяцией. Массив не меняется. Пустой вход даёт NaN. */
export function quantile(values: ArrayLike<number>, q: number): number {
  const sorted = Float64Array.from(values).sort();
  return sortedQuantile(sorted, q);
}

export function sortedQuantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = Math.min(1, Math.max(0, q)) * (n - 1);
  const low = Math.floor(pos);
  const high = Math.min(n - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (pos - low);
}

export function median(values: ArrayLike<number>): number {
  return quantile(values, 0.5);
}

export function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value;
}

/** Решение системы A·x = b методом Гаусса с выбором ведущего элемента. null — матрица вырождена. */
export function solveLinear(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (!(Math.abs(a[pivot][col]) > 1e-12)) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / a[col][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k++) a[row][k] -= factor * a[col][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = a[row][n];
    for (let k = row + 1; k < n; k++) sum -= a[row][k] * x[k];
    x[row] = sum / a[row][row];
  }
  return x;
}

/** Взвешенный МНК: строки design, цель target, веса weights. */
export function leastSquares(design: number[][], target: number[], weights: ArrayLike<number>): number[] | null {
  const n = design[0]?.length ?? 0;
  if (n === 0) return null;
  const ata = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const atb = new Array<number>(n).fill(0);
  for (let i = 0; i < design.length; i++) {
    const w = weights[i];
    if (!(w > 0)) continue;
    const row = design[i];
    for (let j = 0; j < n; j++) {
      atb[j] += w * row[j] * target[i];
      for (let k = 0; k < n; k++) ata[j][k] += w * row[j] * row[k];
    }
  }
  return solveLinear(ata, atb);
}

/** Веса Тьюки по остаткам: выбросы дальше ~4.7 сигм получают ноль. floor — нижняя граница масштаба. */
export function tukeyWeights(residuals: ArrayLike<number>, valid: ArrayLike<number>, floor: number): Float64Array {
  const abs: number[] = [];
  for (let i = 0; i < residuals.length; i++) if (valid[i] > 0) abs.push(Math.abs(residuals[i]));
  const scale = Math.max(floor, 1.4826 * (abs.length ? median(abs) : 0)) * 4.685;
  return Float64Array.from({ length: residuals.length }, (_, i) => {
    if (!(valid[i] > 0)) return 0;
    const u = residuals[i] / scale;
    return Math.abs(u) >= 1 ? 0 : (1 - u * u) ** 2;
  });
}

/**
 * Локальная линейная регрессия (LOESS) по точкам на плоскости с устойчивыми весами.
 * В отличие от простого усреднения соседей не смещает значения на краях при наклоне освещения.
 * floor — уровень шума: отклонения меньше него выбросами не считаются.
 */
export function smoothScattered(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  values: ArrayLike<number>,
  radius: number,
  floor: number,
): Float64Array {
  const n = values.length;
  const valid = Float64Array.from({ length: n }, (_, i) => (Number.isFinite(values[i]) ? 1 : 0));
  let robust = valid;
  let fitted = new Float64Array(n);
  for (let iteration = 0; iteration < 3; iteration++) {
    fitted = Float64Array.from({ length: n }, (_, i) => localFit(xs, ys, values, robust, xs[i], ys[i], radius));
    const residuals = Float64Array.from({ length: n }, (_, i) => values[i] - fitted[i]);
    robust = tukeyWeights(residuals, valid, floor);
  }
  return fitted;
}

/** Значение локальной плоскости в точке (x, y). Радиус растёт, пока точек не хватит. */
export function localFit(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
  x: number,
  y: number,
  radius: number,
): number {
  const n = values.length;
  for (let r = radius, attempt = 0; attempt < 8; r *= 1.7, attempt++) {
    const design: number[][] = [];
    const target: number[] = [];
    const w: number[] = [];
    let sum = 0;
    let sumW = 0;
    for (let i = 0; i < n; i++) {
      if (!(weights[i] > 0)) continue;
      const dx = (xs[i] - x) / r;
      const dy = (ys[i] - y) / r;
      const d = Math.hypot(dx, dy);
      if (d >= 1) continue;
      const weight = weights[i] * (1 - d ** 3) ** 3;
      design.push([1, dx, dy]);
      target.push(values[i]);
      w.push(weight);
      sum += weight * values[i];
      sumW += weight;
    }
    if (design.length < 3 && attempt < 7) continue;
    if (sumW === 0) return NaN;
    // Слабая регуляризация наклона: спасает, когда все точки лежат на одной прямой.
    design.push([0, 1, 0], [0, 0, 1]);
    target.push(0, 0);
    w.push(sumW * 1e-6, sumW * 1e-6);
    const solution = leastSquares(design, target, w);
    return solution ? solution[0] : sum / sumW;
  }
  return NaN;
}

/** Устойчивая гладкая кривая по точкам (LOESS). Нулевой вес — точки нет. За краями — линейно. */
export function robustCurve(
  xs: ArrayLike<number>,
  values: ArrayLike<number>,
  valid: ArrayLike<number>,
  radius: number,
  floor: number,
): (x: number) => number {
  const zeros = new Float64Array(xs.length);
  let weights: ArrayLike<number> = valid;
  for (let iteration = 0; iteration < 3; iteration++) {
    const residuals = Float64Array.from(values, (v, i) =>
      valid[i] > 0 ? v - localFit(xs, zeros, values, weights, xs[i], 0, radius) : 0,
    );
    weights = tukeyWeights(residuals, valid, floor);
  }
  return (x) => localFit(xs, zeros, values, weights, x, 0, radius);
}
