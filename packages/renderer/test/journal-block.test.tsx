import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Artboard, BlockView, DEV_THEMES, type RoomLogLine, type RoomLogState, type RoomRenderState, JOURNAL_FILTERS, lineText } from '../src/index.js';
import { block, media } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * B-29 «Журнал»: the lines of the journal of a room with a filter; the server decides who may read it — a member who may not gets nothing;
 * the editor tells what the block will show; a deleted message is only marked «удалено».
 */

const line = (key: string, over: Partial<RoomLogLine> = {}): RoomLogLine => ({ key, at: '2026-12-08T12:00:00+03:00', type: 'values', who: 'Организатор', text: '«Бюджет»: 0 → 500, за что: на старт', deleted: false, ...over });
const LINES: RoomLogLine[] = [
  line('1'),
  line('2', { type: 'entries', who: 'Аня', text: 'Аня вошёл(а) в игру' }),
  line('3', { type: 'messages', who: 'Борис', text: 'сообщение удалено', deleted: true }),
];

let hosts: Array<() => void> = [];
afterEach(() => {
  for (const u of hosts) u();
  hosts = [];
  document.body.innerHTML = '';
});

const state = (over: Partial<RoomLogState> = {}): RoomLogState => ({ allowed: true, lines: LINES, type: 'all', more: false, loading: false, problem: null, setType: () => undefined, showMore: () => undefined, ...over });

function mount(journal: RoomLogState | null, mode: 'player' | 'editor' = 'player', props: Parameters<typeof block>[1] = {}): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const room: RoomRenderState | undefined = journal ? { members: [], meId: 'chlen-anya', startedAt: '2026-12-04T14:00:00+03:00', journal } : undefined;
  act(() =>
    root.render(
      <Artboard mode={mode} tokens={DEV_THEMES.light} media={media} unit={1} {...(room ? { room } : {})}>
        <BlockView block={block('journal', props)} />
      </Artboard>,
    ),
  );
  hosts.push(() => act(() => root.unmount()));
  return host;
}

describe('B-29 · блок «Журнал»', () => {
  it('B-29 · строки журнала: время, кто, что; удалённое сообщение отмечено «удалено» и без текста', () => {
    const host = mount(state());
    const lines = [...host.querySelectorAll('[data-testid="journal-line"]')];
    expect(lines).toHaveLength(3);
    expect(lines[0]!.textContent).toContain('Организатор: «Бюджет»: 0 → 500, за что: на старт');
    // The name is not said twice when the line already starts with it.
    expect(lines[1]!.textContent).toContain('Аня вошёл(а) в игру');
    expect(lines[1]!.textContent).not.toContain('Аня: Аня');
    expect(lines[2]!.getAttribute('data-deleted')).toBe('true');
    expect(lines[2]!.textContent).toContain('сообщение удалено');
  });

  it('B-29 · фильтр по видам: нет служебного вида, выбор уходит в setType', () => {
    const setType = vi.fn();
    const host = mount(state({ setType }));
    const select = host.querySelector<HTMLSelectElement>('[data-testid="journal-filter"]')!;
    expect([...select.options].map((o) => o.value)).toEqual(['all', 'values', 'entries', 'votes', 'messages', 'stage']);
    expect(JOURNAL_FILTERS.map(([v]) => v)).not.toContain('admin');
    act(() => {
      select.value = 'entries';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(setType).toHaveBeenCalledWith('entries');
  });

  it('B-29 · участнику, которому журнал не разрешён, блок ничего не рисует и не выдаёт, что журнал есть', () => {
    const host = mount(state({ allowed: false }));
    expect(host.querySelector('[data-testid="journal-line"]')).toBeNull();
    expect(host.querySelector('[data-testid="journal-filter"]')).toBeNull();
    expect(host.querySelector('[data-testid="journal-block"]')!.getAttribute('data-allowed')).toBe('false');
    expect(host.textContent).not.toContain('Журнал');
  });

  it('B-29 · «Показать ещё» есть, только когда записей больше; пустой журнал и отказ сервера говорят по-русски', () => {
    const showMore = vi.fn();
    const more = mount(state({ more: true, showMore }));
    act(() => (more.querySelector('[data-testid="journal-more"]') as HTMLElement).click());
    expect(showMore).toHaveBeenCalledOnce();
    expect(mount(state()).querySelector('[data-testid="journal-more"]')).toBeNull();
    expect(mount(state({ lines: [] })).querySelector('[data-testid="journal-empty"]')!.textContent).toBe('Записей пока нет.');
    expect(mount(state({ problem: 'Журнал игры вам не показывают.' })).querySelector('[role="alert"]')!.textContent).toBe('Журнал игры вам не показывают.');
  });

  it('B-29 · в редакторе и вне комнаты блок рассказывает, что покажет и кто решает, кому он виден', () => {
    for (const host of [mount(null, 'editor'), mount(state(), 'editor')]) {
      expect(host.textContent).toContain('Здесь будут события игры');
      expect(host.textContent).toContain('Кто видит журнал');
      expect(host.querySelector('[data-testid="journal-line"]')).toBeNull();
    }
  });

  it('B-29 · заголовок блока — свойство title', () => {
    expect(mount(state(), 'player', { props: { title: 'Что было' } }).querySelector('.bk-journal-title')!.textContent).toBe('Что было');
  });

  it('B-29 · lineText: удалённое без текста, имя не повторяется', () => {
    expect(lineText({ who: 'Аня', text: 'секрет', deleted: true })).toBe('Аня: сообщение удалено');
    expect(lineText({ who: 'Аня', text: 'Аня вошёл(а)', deleted: false })).toBe('Аня вошёл(а)');
    expect(lineText({ who: null, text: 'Голосование началось', deleted: false })).toBe('Голосование началось');
  });
});
