/**
 * Ядро цвета (ТЗ, раздел 6). Публичный интерфейс — CoreApi из types.ts, остальное внутреннее.
 *
 * Правила для всего кода в src/core и src/ai: импорты с расширением .ts, только стираемый
 * синтаксис TypeScript (без enum, namespace и свойств-параметров конструктора).
 * Тогда код запускается в Node 24 без сборки и без установленных пакетов.
 */
import * as book from './book.ts';
import * as card from './card.ts';
import * as color from './color.ts';
import * as legend from './legend.ts';
import * as match from './match.ts';
import * as measure from './measure.ts';
import * as missing from './missing.ts';
import * as names from './names.ts';
import * as preview from './preview.ts';
import * as reference from './reference.ts';
import type { CoreApi } from './types.ts';

export type * from './types.ts';

export const srgbToLab: CoreApi['srgbToLab'] = color.srgbToLab;
export const labToSrgb: CoreApi['labToSrgb'] = color.labToSrgb;
export const deltaE2000: CoreApi['deltaE2000'] = color.deltaE2000;
export const matchPercent: CoreApi['matchPercent'] = match.matchPercent;
export const defaultSymbols: CoreApi['defaultSymbols'] = match.defaultSymbols;
export const measureCard: CoreApi['measureCard'] = card.measureCard;
export const refineCardGrid: CoreApi['refineCardGrid'] = card.refineCardGrid;
export const measurePoint: CoreApi['measurePoint'] = measure.measurePoint;
export const detectLegend: CoreApi['detectLegend'] = legend.detectLegend;
export const matchLegend: CoreApi['matchLegend'] = match.matchLegend;
export const missingColors: CoreApi['missingColors'] = missing.missingColors;
export const describeColor: CoreApi['describeColor'] = names.describeColor;
export const analyzeReference: CoreApi['analyzeReference'] = reference.analyzeReference;
export const renderPreview: CoreApi['renderPreview'] = preview.renderPreview;
export const parseBookPalettes: CoreApi['parseBookPalettes'] = book.parseBookPalettes;
export const bookPalettesFile: CoreApi['bookPalettesFile'] = book.bookPalettesFile;
