/** Модель данных (ТЗ, раздел 9). Всё это лежит в IndexedDB и в файле резервной копии. */
import type { Lab, MatchMode, PickWarning, QualityFlag, Rgb } from '../core/index.ts';

/** Номера на колпачках (ТЗ, раздел 2, предположение). Номер вне диапазона — повод перепроверить, не ошибка. */
export const NUMBER_MIN = 112;
export const NUMBER_MAX = 399;
/**
 * Маркеры набора, которые не работают. Список есть только здесь: в «ещё не измерено» и «не хватает» они не входят,
 * а их образцы на карточках по умолчанию пропускаются. Появился новый такой маркер — уберите номер отсюда.
 */
export const BROKEN_NUMBERS: readonly number[] = [287, 359];
/** Сколько рабочих маркеров в наборе пользователя. */
export const SET_SIZE = NUMBER_MAX - NUMBER_MIN + 1 - BROKEN_NUMBERS.length;

export interface StoredMarker {
  number: number;
  name?: string;
  lab: Lab;
  rgb: Rgb;
  enabled: boolean;
  /** ISO-дата. */
  measuredAt: string;
  /** Образец на карточке, с которого снят цвет. Нет — маркер измерен отдельно. */
  source?: { cardId: string; cell: number };
  quality?: QualityFlag[];
  /**
   * Светлота выровнена по печати карточки, как в готовом наборе. Нет признака — измерен без поправки:
   * прежней версией приложения, со снимка без заголовка карточки или отдельно от неё.
   */
  toned?: boolean;
}

export interface CellColor {
  lab: Lab;
  rgb: Rgb;
  flags: QualityFlag[];
  /** То же, что у StoredMarker. */
  toned?: boolean;
}

export interface CardLayout {
  id: string;
  title: string;
  rows: number;
  cols: number;
  /**
   * Номера маркеров по строкам сверху вниз, слева направо. null — номер неизвестен или образец закрашен
   * не тем маркером: тогда название в names остаётся, а сам маркер измерен отдельно (apartMarker в cards.ts).
   */
  cells: (number | null)[];
  names?: (string | null)[];
  /** Номера проверены: при пересъёмке их не нужно вводить или распознавать снова. */
  confirmed: boolean;
  /** Цвета последней съёмки, включая ячейки без номера. */
  colors?: CellColor[];
  measuredAt?: string;
}

export interface MarkerSet {
  id: string;
  name: string;
  markers: StoredMarker[];
  cards: CardLayout[];
  updatedAt: string;
  /** Метка набора, поставленного вместе с сайтом. Исчезает при первой правке пользователя. */
  bundled?: string;
}

/** Что устройство помнит о готовом наборе с сайта. В резервную копию не попадает. */
export interface ReadyMemory {
  /** Метка версии, о которой человек уже решил: загрузил её или отложил. */
  settled?: string;
  /** Подписи маркеров и карточек, взятых из готового набора: по ним видно, что измерил сам человек. */
  marks: string[];
  /**
   * Приложение уже проверило, нет ли в наборе неверных и невыровненных цветов. Нет признака — settled записан
   * версией, которая их не различала, и о таких цветах человек ещё не решал.
   */
  checked?: boolean;
}

export interface LegendItem {
  symbol: string;
  lab: Lab;
  rgb: Rgb;
  quality?: QualityFlag[];
}

export interface StoredPick {
  markerNumber: number | null;
  deltaE: number | null;
  candidates: { markerNumber: number; deltaE: number }[];
  /** Выбор закреплён пользователем. */
  locked: boolean;
  /** Порядковые номера родственных значков в легенде. */
  related: number[];
  /** Порядковые номера значков, чей маркер почти не отличается от этого. */
  similar: number[];
  warnings: PickWarning[];
}

/**
 * Цветной образец страницы (ТЗ FR-36): уменьшенная картинка и карта её цветов.
 * Этого хватает, чтобы перекрасить превью после любой замены маркера без исходного фото.
 */
export interface StoredReference {
  width: number;
  height: number;
  /** Выпрямленная картинка, JPEG в виде data:. */
  picture: string;
  /** Номер цвета полоски образца для каждого пикселя, сжато: class-map.ts. */
  classes: string;
  /** Цвета полоски образца. На них указывает classes. */
  colors: { lab: Lab; rgb: Rgb }[];
  /** Порядковый номер значка в коде страницы для каждого цвета образца. null — такого значка в коде нет. */
  symbols: (number | null)[];
  /** Доля площади картинки под каждым цветом образца. */
  shares: number[];
  /** false — картинка разобрана неуверенно. */
  confident: boolean;
}

/** Умный подбор (ТЗ FR-37) рядом с обычным: между ними можно переключаться. */
export interface SmartMatch {
  /** true — в коде сейчас стоят маркеры умного подбора, false — обычного. */
  shown: boolean;
  /** Тот вариант, который сейчас не показан. */
  other: StoredPick[];
  /** Что выбрал умный подбор и почему. Причина пустая, если маркер тот же, что в обычном. */
  chosen: { markerNumber: number; reason: string }[];
  /** Общий комментарий к картинке. */
  note: string | null;
}

/** Страница в файле палитр: название книги и номер, как в файле. Книга библиотеки может называться иначе. */
export interface BookSource {
  title: string;
  page: number;
}

/** Готовый код: цвета страницы и выбранные маркеры. */
export interface PageCode {
  legend: LegendItem[];
  mode: MatchMode;
  /** Столько же, сколько значков, в том же порядке. */
  picks: StoredPick[];
  /** Цвета всех маркеров, упомянутых в picks: код читается, даже если набор потом изменился. */
  palette: Record<string, Rgb>;
  /** Полоска с фото, маленький JPEG в виде data:. */
  thumbnail?: string;
  reference?: StoredReference;
  smart?: SmartMatch;
  /** Цвета взяты из файла палитр книги, а не сняты (ТЗ FR-39, FR-41): откуда именно. */
  fromBook?: BookSource;
}

export interface PageResult extends PageCode {
  id: string;
  bookId: string;
  page: string;
  createdAt: string;
  updatedAt: string;
}

/** Последний подбор, ещё не сохранённый в библиотеку. */
export interface Draft extends PageCode {
  createdAt: string;
  /** Экран результата сам начнёт умный подбор: так включено в настройках, и его ещё не запускали. */
  wantSmart?: boolean;
}

export interface Book {
  id: string;
  title: string;
  createdAt: string;
}

/** Случайный идентификатор. crypto.randomUUID доступен только по https, а в локальной сети — http. */
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const now = (): string => new Date().toISOString();
