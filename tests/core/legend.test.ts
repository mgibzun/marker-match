import { test } from 'node:test';
import { detectLegend } from '../../src/core/index.ts';
import type { Quad } from '../../src/core/index.ts';
import { random } from './helpers.ts';
import { checkLegend, legendScene } from './legend-scene.ts';

const FRAMES: [string, Quad, number, number, number][] = [
  ['горизонтально', [{ x: 25, y: 60 }, { x: 875, y: 30 }, { x: 880, y: 165 }, { x: 20, y: 175 }], 23, 900, 220],
  ['снизу вверх', [{ x: 60, y: 780 }, { x: 40, y: 20 }, { x: 180, y: 25 }, { x: 185, y: 775 }], 20, 240, 800],
  ['вверх ногами, перспектива', [{ x: 780, y: 230 }, { x: 25, y: 170 }, { x: 40, y: 45 }, { x: 775, y: 25 }], 12, 800, 260],
  ['короткая', [{ x: 30, y: 30 }, { x: 430, y: 45 }, { x: 420, y: 210 }, { x: 40, y: 200 }], 5, 460, 240],
];

for (const [name, quad, count, width, height] of FRAMES) {
  test(`легенда ${name}: ${count} квадратов, цвета точнее 2 ΔE`, () => {
    const scene = legendScene(quad, count, width, height);
    checkLegend(detectLegend(scene.image, { quad: scene.strip }), scene, 'точная рамка');
    checkLegend(detectLegend(scene.image, { quad: scene.strip, count }), scene, 'точная рамка и число');
    const rnd = random(count);
    for (let round = 0; round < 6; round++) {
      const shifted = scene.strip.map((p) => ({
        x: p.x + (rnd() - 0.5) * scene.side,
        y: p.y + (rnd() - 0.5) * scene.side,
      })) as Quad;
      checkLegend(detectLegend(scene.image, { quad: shifted }), scene, `сдвиг ${round}`);
    }
  });
}
