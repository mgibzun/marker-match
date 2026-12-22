/**
 * Контракт ядра цвета (ТЗ, раздел 6). Владелец файла — штаб.
 * Сессии этот файл не меняют. Если контракт мешает, напишите об этом в отчёте.
 *
 * Все координаты — пиксели исходного изображения, начало в левом верхнем углу,
 * дробные значения допустимы. Ядро не зависит от браузера и работает в Node.
 */

export interface Point {
  x: number;
  y: number;
}

/**
 * Четырёхугольник в собственной системе объекта:
 * [начало-верх, конец-верх, конец-низ, начало-низ].
 * Для неповёрнутого объекта это левый-верхний, правый-верхний, правый-нижний, левый-нижний.
 * Фото может быть повёрнуто как угодно, поэтому порядок задаёт ориентацию объекта, а не фото.
 */
export type Quad = [Point, Point, Point, Point];

/** CIELAB, белая точка D65. */
export type Lab = [number, number, number];

/** sRGB, каждое значение 0..255. */
export type Rgb = [number, number, number];

/** Растр RGBA, 8 бит на канал, sRGB. По устройству совпадает с ImageData. */
export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** Предупреждения о качестве измерения (ТЗ 6.5). */
export type QualityFlag =
  | 'white-clipped' // бумага пересвечена
  | 'white-dark' // бумага слишком тёмная: тень или мало света
  | 'white-cast' // у бумаги сильный цветовой оттенок
  | 'uneven'; // большой разброс цвета внутри зоны

export interface Measurement {
  /** Цвет после нормировки по локальному белому. */
  lab: Lab;
  /** Тот же цвет в sRGB для плашки на экране. */
  rgb: Rgb;
  /** Локальный белый до нормировки (как в исходном фото). */
  white: Rgb;
  /** Разброс цвета внутри зоны: медианное ΔE до итогового цвета. */
  spread: number;
  flags: QualityFlag[];
  /** Зона, с которой снят цвет, в координатах фото. Нужна для наложения на экран. */
  zone: Quad;
}

/* ---------- Карточка образцов ---------- */

export interface CardGrid {
  /** Центры четырёх угловых образцов: [верх-лево, верх-право, низ-право, низ-лево]. */
  corners: Quad;
  rows: number;
  cols: number;
}

export interface CardGridRefinement {
  /** Уточнённая сетка. Если привязка не удалась — исходная сетка без изменений. */
  grid: CardGrid;
  /**
   * false — привязать сетку к пятнам краски не удалось: интерфейс просит проверить метки вручную.
   * Сетка из одной строки или одного столбца не привязывается никогда.
   */
  refined: boolean;
}

export interface CardMeasurement {
  grid: CardGrid;
  /** По строкам сверху вниз, в строке слева направо. Длина rows * cols. */
  cells: Measurement[];
}

/* ---------- Легенда страницы ---------- */

export interface LegendStrip {
  /**
   * Рамка вокруг полоски. Сторона [0]→[1] идёт вдоль полоски, первый квадрат (значок «1») у точки [0].
   * Направление ядро не проверяет: за то, с какого конца «1», отвечает вызывающая сторона (ИИ или пользователь).
   * Рамка может быть неточной: шире полоски, с бумагой и линиями рисунка по краям,
   * с ошибкой до половины высоты полоски в любую сторону.
   */
  quad: Quad;
  /** Ожидаемое число квадратов, если известно (от ИИ или от пользователя). */
  count?: number;
}

export interface LegendSquare {
  /** Точные границы квадрата в координатах фото, ориентация как у рамки. */
  quad: Quad;
  measurement: Measurement;
}

export interface LegendDetection {
  /** В порядке от точки [0] рамки к точке [1]. */
  squares: LegendSquare[];
  /** false — сегментация сомнительна: интерфейс просит проверить число квадратов. */
  confident: boolean;
  /**
   * Сколько квадратов дала сама сегментация, до приведения к LegendStrip.count.
   * Отличается от squares.length, когда полоску пришлось делить поровну.
   * 0 — полоска не найдена или найдена, но разделить её на квадраты не удалось.
   */
  detectedCount: number;
}

/* ---------- Подбор ---------- */

export interface MarkerColor {
  number: number;
  lab: Lab;
  /** false — маркер закончился и в подборе не участвует. */
  enabled: boolean;
}

export interface LegendColor {
  symbol: string;
  lab: Lab;
}

/**
 * harmony — каждому значку свой маркер, родственные оттенки подбираются согласованно (ТЗ FR-31):
 *   маркеры родственных значков должны различаться между собой так же, как цвета легенды
 *   (порядок «светлее — темнее» сохраняется, оттенок не уходит в сторону у одного из пары).
 *   Режим по умолчанию в интерфейсе.
 * unique — каждому значку свой маркер, минимизируется только суммарное ΔE (задача о назначениях).
 * nearest — ближайший маркер, повторы допустимы.
 */
export type MatchMode = 'harmony' | 'unique' | 'nearest';

export interface Candidate {
  markerNumber: number;
  deltaE: number;
  /**
   * Итоговая оценка кандидата, меньше — лучше. В режиме harmony это ΔE плюс штраф за несочетаемость
   * с уже выбранными маркерами родственных значков; в остальных режимах равна deltaE.
   * Кандидаты отсортированы по score.
   */
  score: number;
}

export type PickWarning =
  | 'no-close-match' // ΔE выбранного маркера больше 10
  | 'similar-to-other' // ΔE до маркера другого значка меньше 3
  | 'breaks-harmony'; // выбранный маркер плохо сочетается с маркерами родственных значков

export interface MarkerPick {
  symbol: string;
  /** null — подходящих маркеров нет (набор пуст или все отключены). */
  markerNumber: number | null;
  deltaE: number | null;
  /** Лучшие кандидаты по возрастанию ΔE, включая выбранный. */
  candidates: Candidate[];
  /** true — выбор закреплён пользователем. */
  locked: boolean;
  /** Значки родственных цветов легенды (одно семейство оттенков). Заполняется во всех режимах. */
  related: string[];
  warnings: PickWarning[];
}

export interface MatchOptions {
  mode: MatchMode;
  /** Сколько кандидатов возвращать на значок. По умолчанию 5. */
  topK?: number;
  /** Вес сочетаемости в режиме harmony. По умолчанию — константа ядра, подобранная на образцах. */
  harmonyWeight?: number;
  /**
   * Закреплённые пользователем выборы: значок → номер маркера. Остальные подбираются с их учётом.
   * Закрепление на отключённом или отсутствующем маркере не действует: значок подбирается заново, locked: false.
   * В режиме nearest закреплённый маркер может повториться у другого значка.
   */
  locked?: Record<string, number>;
}

/* ---------- Функции, которые экспортирует src/core/index.ts ---------- */

export interface CoreApi {
  srgbToLab(rgb: Rgb): Lab;
  labToSrgb(lab: Lab): Rgb;
  /** CIEDE2000. */
  deltaE2000(a: Lab, b: Lab): number;
  /** Процент совпадения для экрана: 100 − 2·ΔE, не меньше 0, целое. */
  matchPercent(deltaE: number): number;
  /** Значки по умолчанию: 1..9, 0, затем a..z без i, l, o (33 значка); дальше заглавные буквы, затем номера. */
  defaultSymbols(count: number): string[];

  /** Измерить все образцы карточки по сетке. */
  measureCard(image: RasterImage, grid: CardGrid): CardMeasurement;
  /** Уточнить примерную сетку (от ИИ или от руки): привязать центры к реальным пятнам краски. */
  refineCardGrid(image: RasterImage, approx: CardGrid): CardGridRefinement;
  /** Пипетка: измерить цвет в круге с локальным белым вокруг (ТЗ FR-5). */
  measurePoint(image: RasterImage, center: Point, radius: number): Measurement;

  /** Найти квадраты легенды внутри примерной рамки и измерить их цвета. */
  detectLegend(image: RasterImage, strip: LegendStrip): LegendDetection;

  matchLegend(legend: LegendColor[], markers: MarkerColor[], options: MatchOptions): MarkerPick[];
}
