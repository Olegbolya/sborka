import { plainText, walkBlocks } from '@blokum/schema';

/**
 * D-04, D-06 · the columns of the answers of a project, shared by the table in the cabinet and the export file (review P11.7-3, В-8,
 * В-9): a question by its text, a saved variable by its name, a value «Записать в ответы» (AC-14) by its own label. Values are shown
 * the way a person reads them: the text of the chosen option, not its id.
 */

export interface DocumentNames {
  screens: Map<string, string>;
  blocks: Map<string, string>;
  variables: Map<string, string>;
  options: Map<string, string>;
  /** Blocks and variables in the order of the document: the columns follow it. */
  blockOrder: string[];
  variableOrder: string[];
}

export interface AnswerColumn {
  /** `b:<blockId>` · `v:<variableId>` · `l:<label>` */
  key: string;
  title: string;
  /** RN-02 · the values were worked out on the participant's device. */
  deviceReported: boolean;
}

export interface AnswerLike {
  blockId: string | null;
  variableId: string | null;
  source: string;
  value: unknown;
}

type Doc = { screens?: Array<{ id: string; name: string; blocks: Parameters<typeof walkBlocks>[0] }>; variables?: Array<{ id: string; name: string }> };

export function emptyNames(): DocumentNames {
  return { screens: new Map(), blocks: new Map(), variables: new Map(), options: new Map(), blockOrder: [], variableOrder: [] };
}

/** Adds the names of one published document; a name already known (from a newer version) stays. */
export function addDocumentNames(names: DocumentNames, document: unknown): void {
  const doc = document as Doc | undefined;
  for (const variable of doc?.variables ?? []) {
    if (!names.variables.has(variable.id)) {
      names.variables.set(variable.id, variable.name);
      names.variableOrder.push(variable.id);
    }
  }
  for (const screen of doc?.screens ?? []) {
    if (!names.screens.has(screen.id)) names.screens.set(screen.id, screen.name);
    for (const block of walkBlocks(screen.blocks)) {
      if (!names.blocks.has(block.id)) {
        const text = block.textLayer ? plainText(block.textLayer).trim() : '';
        names.blocks.set(block.id, text || block.name);
        names.blockOrder.push(block.id);
      }
      const options = (block.props as { options?: Array<{ id: string; blockId?: string }> }).options;
      for (const option of options ?? []) {
        if (names.options.has(option.id)) continue;
        const child = block.children.find((c) => c.id === option.blockId);
        names.options.set(option.id, (child?.textLayer ? plainText(child.textLayer).trim() : '') || child?.name || 'Вариант');
      }
    }
  }
}

/** The column an answer goes to. */
export function columnKey(a: AnswerLike): string {
  if (a.blockId) return `b:${a.blockId}`;
  if (a.variableId) return `v:${a.variableId}`;
  const label = (a.value as { label?: unknown } | null)?.label;
  return `l:${typeof label === 'string' ? label : 'Ответ'}`;
}

/**
 * The columns for the keys found in the answers: questions in the order of the document, then saved variables, then values with a
 * label (by the label). Two questions with the same text get «(2)», «(3)» — a file never has two columns with one title.
 */
export function buildColumns(keys: Iterable<string>, names: DocumentNames): AnswerColumn[] {
  const found = new Set(keys);
  const blockKeys = names.blockOrder.map((id) => `b:${id}`).filter((k) => found.has(k));
  const variableKeys = names.variableOrder.map((id) => `v:${id}`).filter((k) => found.has(k));
  const known = new Set([...blockKeys, ...variableKeys]);
  const rest = [...found].filter((k) => !known.has(k));
  const lost = rest.filter((k) => k.startsWith('b:') || k.startsWith('v:'));
  const labels = rest.filter((k) => k.startsWith('l:')).sort((a, b) => a.localeCompare(b, 'ru'));
  const used = new Map<string, number>();
  const titled = (base: string): string => {
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  };
  const out: AnswerColumn[] = [];
  for (const key of [...blockKeys, ...lost.filter((k) => k.startsWith('b:'))]) {
    out.push({ key, title: titled(names.blocks.get(key.slice(2)) ?? 'Вопрос удалён'), deviceReported: false });
  }
  for (const key of [...variableKeys, ...lost.filter((k) => k.startsWith('v:'))]) {
    out.push({ key, title: titled(names.variables.get(key.slice(2)) ?? 'Переменная удалена'), deviceReported: true });
  }
  for (const key of labels) out.push({ key, title: titled(key.slice(2)), deviceReported: true });
  return out;
}

/** An answer the way the creator reads it: the chosen options by their texts, a text as typed, a number as a number. */
export function showValue(value: unknown, options: Map<string, string>): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return typeof value === 'string' ? value : typeof value === 'boolean' ? (value ? 'да' : 'нет') : JSON.stringify(value);
  if (Array.isArray(value)) return value.map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : JSON.stringify(x))).join(', ');
  const v = value as { kind?: string; label?: unknown; value?: unknown; optionIds?: string[]; order?: string[]; values?: Record<string, string> };
  if (v.kind === 'choice') return (v.optionIds ?? []).map((id) => options.get(id) ?? 'Вариант').join(', ');
  if (v.kind === 'ranking') return (v.order ?? []).map((id) => options.get(id) ?? 'Вариант').join(' → ');
  if (v.kind === 'contacts') return Object.entries(v.values ?? {}).map(([k, x]) => `${k}: ${x}`).join('; ');
  if (v.kind === 'swipe') return v.value === 'right' ? 'вправо' : 'влево';
  if (v.kind === 'consent') return v.value ? 'согласен' : 'не согласен';
  if (typeof v.value === 'boolean') return v.value ? 'да' : 'нет';
  if (typeof v.value === 'string' || typeof v.value === 'number') return String(v.value);
  return JSON.stringify(value);
}

export const STATUS_RU: Record<string, string> = {
  IN_PROGRESS: 'В процессе',
  COMPLETED: 'Завершено',
  ABANDONED: 'Прервано',
  REJECTED: 'Отклонено',
};

export const DEVICE_RU: Record<string, string> = {
  PHONE: 'Телефон',
  TABLET: 'Планшет',
  DESKTOP: 'Компьютер',
  UNKNOWN: 'Не определено',
};
