/** Код, к которому добавляют цветной образец: несохранённый подбор или страница библиотеки. */
import { getPage, loadDraft, saveDraft, savePage } from '../../storage/db.ts';
import { loadSettings } from '../../storage/settings.ts';
import { now } from '../../storage/types.ts';
import type { LegendItem, PageCode, StoredReference } from '../../storage/types.ts';

export const DRAFT_ID = 'draft';

export interface Target {
  /** 'draft' или идентификатор страницы. */
  id: string;
  legend: LegendItem[];
  back: string;
  attach: (reference: StoredReference) => Promise<void>;
}

/** Прежний умный подбор смотрел на другую картинку: обычный возвращаем на место, а умный начнём заново. */
function withReference<T extends PageCode>(code: T, reference: StoredReference): T {
  const { smart, ...rest } = code;
  return { ...(rest as T), picks: smart?.shown ? smart.other : code.picks, reference };
}

/** null — добавлять не к чему: начинаем новый подбор. */
export async function findTarget(id: string): Promise<Target | null> {
  if (id === DRAFT_ID) {
    const draft = await loadDraft();
    if (!draft) return null;
    return {
      id,
      legend: draft.legend,
      back: '/match/result',
      attach: (reference) => saveDraft({ ...withReference(draft, reference), wantSmart: loadSettings().smartAtOnce === true }),
    };
  }
  const page = await getPage(id);
  if (!page) return null;
  return {
    id,
    legend: page.legend,
    back: `/library/page/${id}`,
    // Страницу, возможно, уже раскрашивают, поэтому маркеры в ней сами не меняются: умный подбор там по кнопке.
    attach: (reference) => savePage({ ...page, reference, updatedAt: now() }),
  };
}
