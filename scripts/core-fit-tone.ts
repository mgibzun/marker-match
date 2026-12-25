/**
 * Откуда взяты константы src/core/card-print.ts: node scripts/core-fit-tone.ts
 *
 * Все четыре карточки сняты дважды: на солнце и в комнате. Эталон светлоты печати — среднее по снимкам
 * на солнце: на них краски карточек сходятся с красками, лежащими на странице 6. Доля сдвига, которая
 * приходится на краску, подбирается так, чтобы один и тот же маркер на обоих снимках вышел одинаковым.
 */
import { gridHomography } from '../src/core/card.ts';
import { deltaE2000 } from '../src/core/index.ts';
import type { Lab } from '../src/core/index.ts';
import { leastSquares, median, quantile } from '../src/core/stats.ts';
import { readPrint } from '../src/core/card-print.ts';
import type { PrintLevels } from '../src/core/card-print.ts';
import { loadCards, ROOM_CARDS, SUN_CARDS } from './real-cards.ts';
import { num } from './real-common.ts';

/** Те же группы букв, что в card-print.ts. */
const GROUPS = [[1, 5], [0, 6], [3, 4], [2]];
/** Ровный блик, по которому сравнивать нельзя. */
const VEILED = [135];

const [sun, room] = [await loadCards(SUN_CARDS, 'raw'), await loadCards(ROOM_CARDS, 'raw')];
const shots = [...sun, ...room].map((card) => {
  const h = gridHomography(card.grid);
  if (!h) throw new Error('вырожденная сетка');
  return { card, print: readPrint(card.image, h), labs: card.samples.map(({ measured }) => measured.lab) };
});
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const seen = (values: (number | null)[]): number[] => values.filter((value): value is number => value !== null);

interface Fit {
  letters: number[];
  black: number;
  /** Чёрный, затем группы букв. */
  shares: number[];
}

/** Узлы снимка: светлота и отставание от эталона, без долей. */
function knotsOf({ letters, black }: PrintLevels, fit: Pick<Fit, 'letters' | 'black'>): [number, number][] {
  const groups = GROUPS.map((group): [number, number] => {
    const own = group.flatMap((k): [number, number][] => {
      const level = letters[k];
      return level === null ? [] : [[level, fit.letters[k] - level]];
    });
    return [mean(own.map(([level]) => level)), mean(own.map(([, gap]) => gap))];
  });
  return [[black ?? 0, fit.black - (black ?? 0)], ...groups];
}

/** Вклад каждого узла в поправку при светлоте l: множитель при его доле. */
function terms(l: number, knots: [number, number][]): number[] {
  const levels = [...knots.map(([level]) => level), 100];
  const out = knots.map(() => 0);
  if (l <= levels[0]) out[0] = knots[0][1];
  else {
    const k = Math.min(levels.length - 2, levels.filter((level) => l > level).length - 1);
    const t = Math.min(1, (l - levels[k]) / (levels[k + 1] - levels[k]));
    out[k] = (1 - t) * knots[k][1];
    if (k + 1 < knots.length) out[k + 1] = t * knots[k + 1][1];
  }
  return out;
}

const pairsOf = (card: number): [Lab, Lab][] =>
  sun[card].samples.flatMap((sample, i): [Lab, Lab][] =>
    sample.status === 'painted' && room[card].samples[i].status === 'painted' && !VEILED.includes(sample.number) ? [[shots[card].labs[i], shots[card + 4].labs[i]]] : [],
  );

function solve(cards: number[]): Fit {
  const lit = cards.map((card) => shots[card].print);
  const letters = Array.from({ length: 7 }, (_, k) => mean(seen(lit.map((print) => print.letters[k]))));
  const black = mean(seen(lit.map((print) => print.black)));
  const design: number[][] = [];
  const target: number[] = [];
  for (const card of cards) {
    const [bright, dim] = [knotsOf(shots[card].print, { letters, black }), knotsOf(shots[card + 4].print, { letters, black })];
    for (const [a, b] of pairsOf(card)) {
      const [p, q] = [terms(a[0], bright), terms(b[0], dim)];
      design.push(p.map((value, k) => value - q[k]));
      target.push(b[0] - a[0]);
    }
  }
  let weights = target.map(() => 1);
  let shares: number[] = [];
  for (let round = 0; round < 8; round++) {
    shares = leastSquares(design, target, weights) ?? shares;
    weights = design.map((row, i) => Math.max(0, 1 - ((target[i] - row.reduce((sum, value, k) => sum + value * shares[k], 0)) / 9) ** 2) ** 2);
  }
  return { letters, black, shares };
}

const fixed = (fit: Fit, shot: number) => {
  const knots = knotsOf(shots[shot].print, fit);
  return ([l, a, b]: Lab): Lab => [Math.min(100, l + terms(l, knots).reduce((sum, value, k) => sum + value * fit.shares[k], 0)), a, b];
};
const summary = (values: number[]): string => `медиана ${num(median(values))}, 90 % до ${num(quantile(values, 0.9))}, наибольшее ${num(Math.max(...values))}`;

for (const { card, print } of shots) console.log(`${card.photo}: чёрный ${num(print.black ?? NaN)}, буквы ${print.letters.map((level) => (level === null ? '—' : num(level))).join(' ')}`);
const cards = [0, 1, 2, 3];
const whole = solve(cards);
console.log(`\nLETTER_LEVELS = [${whole.letters.map((v) => v.toFixed(1)).join(', ')}]; BLACK_LEVEL = ${whole.black.toFixed(1)}; доли: чёрный ${whole.shares[0].toFixed(2)}, группы ${whole.shares.slice(1).map((v) => v.toFixed(2)).join(', ')}`);
const raw = cards.flatMap((card) => pairsOf(card).map(([a, b]) => deltaE2000(a, b)));
const cross = cards.flatMap((card) => {
  // Константы без проверяемой карточки: так видно, что поправка не подогнана под неё.
  const fit = solve(cards.filter((other) => other !== card));
  return pairsOf(card).map(([a, b]) => deltaE2000(fixed(fit, card)(a), fixed(fit, card + 4)(b)));
});
console.log(`Один маркер на солнце и в комнате: как есть ${summary(raw)}`);
console.log(`с поправкой, константы без проверяемой карточки: ${summary(cross)}`);
