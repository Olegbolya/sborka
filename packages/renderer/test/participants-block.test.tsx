import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Artboard, BlockView, DEV_THEMES, type RoomMemberCard, type RoomRenderState, avatarHue, filterMembers, initialsOf, joinedText, memberStatusText, momentText } from '../src/index.js';
import { block, media, render } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * B-26 · PL-29 · PL-30 · PL-31: the block «Участники» — the cards of a room with the live counter, «в сети», the grey cards of service
 * members, the filter «все / в игре / исключённые» and the card of a member (a photo or the initials, «вход …» / «создан …»).
 */

const NOW = new Date('2026-12-04T15:00:00+03:00');
const card = (over: Partial<RoomMemberCard> & Pick<RoomMemberCard, 'id' | 'name'>): RoomMemberCard => ({ avatarUrl: null, status: 'IN_GAME', presence: 'online', isService: false, joinedAt: '2026-12-04T14:05:00+03:00', created: null, ...over });

const anya = card({ id: 'chlen-anya', name: 'Аня Смирнова' });
const boris = card({ id: 'chlen-boris', name: 'Борис', presence: 'offline', avatarUrl: '/api/v1/rooms/kod/members/chlen-boris/avatar?v=1' });
const vera = card({ id: 'chlen-vera', name: 'Вера', status: 'LEFT', presence: 'gone' });
const gleb = card({ id: 'chlen-gleb', name: 'Глеб', status: 'EXCLUDED', presence: 'gone' });
const nol = card({ id: 'chlen-nol', name: 'Ноль', isService: true, presence: 'offline', created: '30 ноября' });
const MEMBERS = [anya, boris, vera, gleb, nol];

let hosts: Array<{ host: HTMLElement; unmount: () => void }> = [];
afterEach(() => {
  for (const h of hosts) h.unmount();
  hosts = [];
  document.body.innerHTML = '';
});

function mount(room: RoomRenderState | undefined, props: Parameters<typeof block>[1] = {}): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const b = block('participants', props);
  act(() =>
    root.render(
      <Artboard mode="player" tokens={DEV_THEMES.light} media={media} unit={1} {...(room ? { room } : {})}>
        <BlockView block={b} />
      </Artboard>,
    ),
  );
  const h = { host, unmount: () => act(() => root.unmount()) };
  hosts.push(h);
  return host;
}

const names = (host: HTMLElement) => [...host.querySelectorAll('.bk-member-name')].map((n) => n.textContent);
const room = (over: Partial<RoomRenderState> = {}): RoomRenderState => ({ members: MEMBERS, meId: anya.id, startedAt: '2026-12-04T14:00:00+03:00', ...over });

describe('B-26 · блок «Участники»', () => {
  it('B-26: живой счётчик — в игре и служебные, «в сети» — только живые участники', () => {
    const host = mount(room());
    // In the game: Аня, Борис and the service «Ноль»; Вера left, Глеб is excluded.
    expect(host.querySelector('.bk-participants-count')?.textContent).toBe('3 участника · в сети 1');
  });

  it('B-26: карточки появляются по мере входа — новый участник виден после нового списка', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const b = block('participants');
    const draw = (members: RoomMemberCard[]) =>
      act(() =>
        root.render(
          <Artboard mode="player" tokens={DEV_THEMES.light} media={media} unit={1} room={room({ members })}>
            <BlockView block={b} />
          </Artboard>,
        ),
      );
    draw([nol]);
    expect(names(host)).toEqual(['Ноль']);
    draw([nol, anya]);
    expect(names(host)).toEqual(['Ноль', 'Аня Смирнова']);
    expect(host.querySelector('.bk-participants-count')?.textContent).toBe('2 участника · в сети 1');
    act(() => root.unmount());
  });

  it('B-26: фильтр «все / в игре / исключённые» — начальный из свойств, участник переключает', () => {
    const host = mount(room(), { props: { filter: 'inGame' } });
    expect(names(host)).toEqual(['Аня Смирнова', 'Борис', 'Ноль']);
    const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.bk-participants-filter button')].find((b) => b.textContent === label)!;
    expect(button('В игре').getAttribute('aria-pressed')).toBe('true');
    act(() => button('Исключённые').click());
    expect(names(host)).toEqual(['Глеб']);
    act(() => button('Все').click());
    expect(names(host)).toEqual(['Аня Смирнова', 'Борис', 'Вера', 'Глеб', 'Ноль']);
  });

  it('B-26: фильтр, счётчик и служебные участники выключаются свойствами блока; раскладка списком', () => {
    const host = mount(room(), { props: { showFilter: false, showCounter: false, showService: false, layout: 'list' } });
    expect(host.querySelector('.bk-participants-filter')).toBeNull();
    expect(host.querySelector('.bk-participants-count')).toBeNull();
    expect(names(host)).not.toContain('Ноль');
    expect(host.querySelector('.bk-participants-list')?.getAttribute('data-layout')).toBe('list');
  });

  it('PL-31: служебный участник — серая карточка без фото, «служебный участник»', () => {
    const host = mount(room());
    const service = host.querySelector<HTMLElement>('[data-member-id="chlen-nol"]')!;
    expect(service.dataset.service).toBe('true');
    expect(service.getAttribute('style')).toContain('grayscale(1)');
    expect(service.querySelector('img')).toBeNull();
    expect(service.querySelector('.bk-member-initials')?.textContent).toBe('Н');
    expect(service.querySelector('.bk-member-status')?.textContent).toBe('служебный участник');
    // A member without a photo — a coloured circle with the initials; with a photo — the photo.
    expect(host.querySelector('[data-member-id="chlen-anya"] .bk-member-initials')?.textContent).toBe('АС');
    // Each member has a colour of its own, the same on every phone.
    expect(avatarHue('chlen-anya')).not.toBe(avatarHue('chlen-vera'));
    const colour = (id: string) => /background: ([^;]+)/.exec(host.querySelector(`[data-member-id="${id}"] .bk-member-initials`)?.getAttribute('style') ?? '')?.[1];
    expect(colour('chlen-anya')).toMatch(/^rgb\(/);
    expect(colour('chlen-anya')).not.toBe(colour('chlen-vera'));
    expect(colour('chlen-anya')).not.toBe(colour('chlen-nol'));
    expect(host.querySelector('[data-member-id="chlen-boris"] img')?.getAttribute('src')).toBe(boris.avatarUrl);
  });

  it('PL-29: «в сети» — зелёная точка и подпись; вышедший и исключённый — бледнее', () => {
    const host = mount(room());
    expect(host.querySelector('[data-member-id="chlen-anya"] .bk-member-online')).not.toBeNull();
    expect(host.querySelector('[data-member-id="chlen-boris"] .bk-member-online')).toBeNull();
    expect(host.querySelector('[data-member-id="chlen-boris"] .bk-member-status')?.textContent).toBe('не в сети');
    expect(host.querySelector('[data-member-id="chlen-vera"] .bk-member-status')?.textContent).toBe('вышел из игры');
    expect(host.querySelector('[data-member-id="chlen-gleb"] .bk-member-status')?.textContent).toBe('исключён из игры');
    expect(host.querySelector('[data-member-id="chlen-gleb"]')?.getAttribute('style')).toContain('opacity: 0.6');
  });

  it('PL-30: нажатие открывает карточку; чужая карточка — событие «просмотр профиля», своя — нет', () => {
    const openCard = vi.fn();
    const host = mount(room({ openCard }));
    act(() => host.querySelector<HTMLButtonElement>('[data-member-id="chlen-boris"]')!.click());
    const dialog = document.querySelector('.bk-member-dialog')!;
    expect(dialog.getAttribute('aria-label')).toBe('Карточка участника «Борис»');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(boris.avatarUrl);
    expect(dialog.querySelector('.bk-member-dialog-time')?.textContent).toMatch(/^вход (в |4 декабря в )\d\d:\d\d$/);
    expect(openCard).toHaveBeenCalledWith('chlen-boris');
    act(() => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Закрыть')!.click());
    expect(document.querySelector('.bk-member-dialog')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[data-member-id="chlen-anya"]')!.click());
    expect(openCard).toHaveBeenCalledTimes(1);
  });

  it('PL-30: на своей карточке — «Загрузить фото»; файл уходит на загрузку, отказ показывается по-русски', async () => {
    const changeAvatar = vi.fn().mockResolvedValueOnce('Это не фотография — выберите JPEG, PNG или WebP.').mockResolvedValueOnce(null);
    const host = mount(room({ changeAvatar }));
    act(() => host.querySelector<HTMLButtonElement>('[data-member-id="chlen-anya"]')!.click());
    const input = document.querySelector<HTMLInputElement>('.bk-member-dialog input[type="file"]')!;
    expect(input.closest('label')?.textContent).toContain('Загрузить фото');
    const file = new File([new Uint8Array([1, 2, 3])], 'ya.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(changeAvatar).toHaveBeenCalledWith(file);
    expect(document.querySelector('.bk-member-dialog [role="status"]')?.textContent).toBe('Это не фотография — выберите JPEG, PNG или WebP.');
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('.bk-member-dialog [role="status"]')?.textContent).toBe('Фото загружено. Оно появится у всех после проверки.');
  });

  it('PL-30: на чужой карточке загрузки фото нет; на своей с фото — «Убрать фото»', async () => {
    const changeAvatar = vi.fn().mockResolvedValue(null);
    const host = mount(room({ changeAvatar, meId: boris.id }));
    act(() => host.querySelector<HTMLButtonElement>('[data-member-id="chlen-anya"]')!.click());
    expect(document.querySelector('.bk-member-dialog input[type="file"]')).toBeNull();
    act(() => [...document.querySelectorAll<HTMLButtonElement>('.bk-member-dialog button')].find((b) => b.textContent === 'Закрыть')!.click());
    act(() => host.querySelector<HTMLButtonElement>('[data-member-id="chlen-boris"]')!.click());
    const remove = [...document.querySelectorAll<HTMLButtonElement>('.bk-member-dialog button')].find((b) => b.textContent === 'Убрать фото')!;
    await act(async () => {
      remove.click();
      await Promise.resolve();
    });
    expect(changeAvatar).toHaveBeenCalledWith(null);
  });

  it('PL-31: карточка служебного участника — «создан …» из настроек, иначе — время начала игры', () => {
    expect(joinedText(nol, '2026-12-04T14:00:00+03:00', NOW)).toBe('создан 30 ноября');
    expect(joinedText({ ...nol, created: null }, '2026-12-04T14:00:00+03:00', NOW)).toMatch(/^создан (в |4 декабря в )\d\d:\d\d$/);
    expect(momentText('2026-12-01T09:30:00+03:00', NOW)).toMatch(/^\d декабря в \d\d:\d\d$/);
  });

  it('B-26: вне комнаты (редактор, одиночное прохождение) блок говорит, откуда возьмутся карточки; кнопки фильтра неактивны', () => {
    const host = render(<BlockView block={block('participants')} />);
    expect(host.querySelector('.bk-participants-empty')?.textContent).toBe('Здесь появятся карточки участников, когда организатор начнёт совместную игру.');
    expect(host.querySelector('.bk-participants-count')?.textContent).toBe('0 участников');
    expect([...host.querySelectorAll('.bk-participants-filter button')].every((b) => b.hasAttribute('disabled'))).toBe(true);
  });

  it('B-26: подписи и фильтр — чистые функции', () => {
    expect(initialsOf('  «Ноль» ')).toBe('Н');
    expect(initialsOf('анна мария сергеевна')).toBe('АМ');
    expect(memberStatusText(anya)).toBe('в сети');
    expect(filterMembers(MEMBERS, 'inGame', false).map((m) => m.id)).toEqual(['chlen-anya', 'chlen-boris']);
  });
});
