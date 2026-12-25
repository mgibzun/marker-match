/** IndexedDB без библиотек. Экраны обращаются к данным только через эти функции. */
import { isDemo } from '../app/demo.ts';
import type { BookPalettes } from '../core/index.ts';
import { cardOneLayout } from './card-one.ts';
import { now } from './types.ts';
import type { Book, Draft, MarkerSet, PageResult, ReadyMemory } from './types.ts';

/** Демонстрация живёт в своей базе и не трогает настоящие данные. */
const DB_NAME = isDemo ? 'marker-match-demo' : 'marker-match';
/** Версия 2 добавила palettes. Новые хранилища создаются рядом с прежними, данные остаются на месте. */
const DB_VERSION = 2;
const STORES = ['sets', 'books', 'pages', 'kv', 'palettes'] as const;
type StoreName = (typeof STORES)[number];

const MAIN_SET = 'main';
const DRAFT = 'draft';
const READY = 'ready';

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, name === 'kv' ? undefined : { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const forget = (): void => {
        db.close();
        opened = null;
      };
      // Safari может закрыть базу сам, когда приложение долго в фоне.
      db.onclose = forget;
      db.onversionchange = forget;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('База занята другой вкладкой'));
  }).catch((error: unknown) => {
    opened = null;
    throw error;
  });
  return opened;
}

/** Одна транзакция: либо записалось всё, либо ничего. */
async function transact<T>(
  names: StoreName[],
  mode: IDBTransactionMode,
  run: (store: (name: StoreName) => IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(names, mode);
    const request = run((name) => transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request ? request.result : (undefined as T));
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error('Запись прервана'));
  });
}

/* ---------- Набор ---------- */

const emptySet = (): MarkerSet => ({
  id: MAIN_SET,
  name: 'Мой набор',
  markers: [],
  cards: [cardOneLayout()],
  updatedAt: now(),
});

/** Набор пользователя. В V1 он один, база допускает несколько (ТЗ FR-6). */
export async function loadSet(): Promise<MarkerSet> {
  const saved = await transact<MarkerSet | undefined>(['sets'], 'readonly', (store) => store('sets').get(MAIN_SET));
  return saved ?? emptySet();
}

/** Сохранить набор после правки пользователя. */
export async function saveSet(set: MarkerSet): Promise<void> {
  const { bundled: _, ...rest } = set;
  await transact(['sets'], 'readwrite', (store) => store('sets').put({ ...rest, updatedAt: now() }));
  void navigator.storage?.persist?.().catch(() => false);
}

/** Поставить набор целиком, как есть: готовый с сайта или из файла. Библиотеку не трогает. */
export async function installSet(set: MarkerSet, ready: ReadyMemory, palettes: BookPalettes[] = []): Promise<void> {
  await transact(['sets', 'kv', 'palettes'], 'readwrite', (store) => {
    store('sets').put({ ...set, id: MAIN_SET });
    store('kv').put(ready, READY);
    for (const book of palettes) store('palettes').put(book);
  });
}

/* ---------- Готовый набор с сайта: см. ready.ts ---------- */

export async function loadReady(): Promise<ReadyMemory> {
  const saved = await transact<ReadyMemory | undefined>(['kv'], 'readonly', (store) => store('kv').get(READY));
  return saved ?? { marks: [] };
}

export async function saveReady(ready: ReadyMemory): Promise<void> {
  await transact(['kv'], 'readwrite', (store) => void store('kv').put(ready, READY));
}

/* ---------- Библиотека ---------- */

export const listBooks = async (): Promise<Book[]> => {
  const books = await transact<Book[]>(['books'], 'readonly', (store) => store('books').getAll());
  return books.sort((a, b) => a.title.localeCompare(b.title, 'ru', { numeric: true }));
};

export const listPages = async (): Promise<PageResult[]> => {
  const pages = await transact<PageResult[]>(['pages'], 'readonly', (store) => store('pages').getAll());
  return pages.sort((a, b) => a.page.localeCompare(b.page, 'ru', { numeric: true }));
};

export const getPage = (id: string): Promise<PageResult | undefined> =>
  transact(['pages'], 'readonly', (store) => store('pages').get(id));

/** Записать страницу. replaced — страница, место которой она заняла: её удаляем. */
export async function savePage(page: PageResult, book?: Book, replaced?: string): Promise<void> {
  await transact(['books', 'pages'], 'readwrite', (store) => {
    if (book) store('books').put(book);
    if (replaced) store('pages').delete(replaced);
    store('pages').put(page);
  });
  void navigator.storage?.persist?.().catch(() => false);
}

export async function saveBook(book: Book): Promise<void> {
  await transact(['books'], 'readwrite', (store) => store('books').put(book));
}

export async function deletePage(id: string): Promise<void> {
  await transact(['pages'], 'readwrite', (store) => void store('pages').delete(id));
}

/** Удаляет книгу вместе со страницами. */
export async function deleteBook(id: string): Promise<void> {
  const pages = await listPages();
  await transact(['books', 'pages'], 'readwrite', (store) => {
    store('books').delete(id);
    for (const page of pages) if (page.bookId === id) store('pages').delete(page.id);
  });
}

/* ---------- Несохранённый подбор ---------- */

export const loadDraft = (): Promise<Draft | undefined> =>
  transact(['kv'], 'readonly', (store) => store('kv').get(DRAFT));

export async function saveDraft(draft: Draft | null): Promise<void> {
  await transact(['kv'], 'readwrite', (store) => void (draft ? store('kv').put(draft, DRAFT) : store('kv').delete(DRAFT)));
}

/* ---------- Палитры книг: цвета страниц из файла (ТЗ FR-40) ---------- */

export const listPalettes = async (): Promise<BookPalettes[]> => {
  const palettes = await transact<BookPalettes[]>(['palettes'], 'readonly', (store) => store('palettes').getAll());
  return palettes.sort((a, b) => a.title.localeCompare(b.title, 'ru', { numeric: true }));
};

/** Прежние палитры с тем же id заменяются. */
export async function savePalettes(book: BookPalettes): Promise<void> {
  await transact(['palettes'], 'readwrite', (store) => void store('palettes').put(book));
  void navigator.storage?.persist?.().catch(() => false);
}

export async function deletePalettes(id: string): Promise<void> {
  await transact(['palettes'], 'readwrite', (store) => void store('palettes').delete(id));
}

/* ---------- Замена всех данных (импорт) ---------- */

/** Всё, кроме палитр, стирается. Палитры не правят руками, терять их незачем: из файла они добавляются к прежним. */
export async function replaceAll(
  data: { set: MarkerSet; books: Book[]; pages: PageResult[]; palettes?: BookPalettes[] },
  ready: ReadyMemory,
): Promise<void> {
  await transact([...STORES], 'readwrite', (store) => {
    for (const name of STORES) if (name !== 'palettes') store(name).clear();
    store('sets').put({ ...data.set, id: MAIN_SET });
    store('kv').put(ready, READY);
    for (const book of data.books) store('books').put(book);
    for (const page of data.pages) store('pages').put(page);
    for (const book of data.palettes ?? []) store('palettes').put(book);
  });
}
