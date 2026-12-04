import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Artboard, BlockView, DEV_THEMES, type RoomFeedMessage, type RoomFeedState, type RoomMemberCard, type RoomRenderState, canReply, feedMessagesOf, personalTag } from '../src/index.js';
import { block, media } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * B-27 · PL-32: the block «Лента» — the chat of a room and the personal messages with the sender, the time and the answers; the own message
 * is deleted, another's is complained about; the refusal of the server is shown in Russian; «Включить уведомления» asks the browser.
 */

const card = (id: string, name: string, over: Partial<RoomMemberCard> = {}): RoomMemberCard => ({ id, name, avatarUrl: null, status: 'IN_GAME', presence: 'online', isService: false, joinedAt: '2026-12-04T14:05:00+03:00', created: null, ...over });
const anya = card('chlen-anya', 'Аня');
const boris = card('chlen-boris', 'Борис');
const vera = card('chlen-vera', 'Вера');
const nol = card('chlen-nol', 'Ноль', { isService: true });
const MEMBERS = [anya, boris, vera, nol];
const msg = (seq: number, over: Partial<RoomFeedMessage> = {}): RoomFeedMessage => ({ seq, at: new Date().toISOString(), from: { kind: 'MEMBER', memberId: boris.id, name: 'Борис' }, to: null, text: `Сообщение ${seq}`, replyTo: null, ...over });

const MESSAGES: RoomFeedMessage[] = [
  msg(1, { from: { kind: 'SERVICE', memberId: nol.id, name: 'Ноль' }, text: 'Игра начинается' }),
  msg(2, { text: 'Привет всем' }),
  msg(3, { from: { kind: 'MEMBER', memberId: anya.id, name: 'Аня' }, text: 'Привет, Борис!', replyTo: { seq: 2, name: 'Борис', text: 'Привет всем' } }),
  msg(4, { to: anya.id, text: 'Это только тебе' }),
  msg(5, { from: { kind: 'MEMBER', memberId: anya.id, name: 'Аня' }, to: vera.id, text: 'Вера, тайна', replyTo: { seq: 9, name: 'Вера', text: null } }),
];

let hosts: Array<() => void> = [];
afterEach(() => {
  for (const u of hosts) u();
  hosts = [];
  document.body.innerHTML = '';
});

function mount(feed: Partial<RoomFeedState> | null, props: Parameters<typeof block>[1] = {}, mode: 'player' | 'editor' = 'player'): { host: HTMLElement; rerender: (f: Partial<RoomFeedState>) => void } {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const b = block('feed', props);
  const draw = (f: Partial<RoomFeedState> | null) => {
    const room: RoomRenderState | undefined = f ? { members: MEMBERS, meId: anya.id, startedAt: '2026-12-04T14:00:00+03:00', feed: { messages: MESSAGES, notifications: 'granted', ...f } } : undefined;
    act(() =>
      root.render(
        <Artboard mode={mode} tokens={DEV_THEMES.light} media={media} unit={1} {...(room ? { room } : {})}>
          <BlockView block={b} />
        </Artboard>,
      ),
    );
  };
  draw(feed);
  hosts.push(() => act(() => root.unmount()));
  return { host, rerender: (f) => draw(f) };
}

const texts = (host: HTMLElement) => [...host.querySelectorAll('.bk-feed-text')].map((n) => n.textContent);
const button = (host: ParentNode, label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
/** A tap whose handler waits for the answer of the server. */
const press = (el: HTMLElement) =>
  act(async () => {
    el.click();
    await Promise.resolve();
  });
const type = (el: HTMLTextAreaElement | HTMLSelectElement, value: string) =>
  act(() => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLTextAreaElement ? 'input' : 'change', { bubbles: true }));
  });

describe('B-27 · блок «Лента»', () => {
  it('B-27: вкладки «Общий чат» и «Лично (N)»: в чате — сообщения всем, в «Лично» — адресованные мне и мои личные', () => {
    const { host } = mount({});
    expect(texts(host)).toEqual(['Игра начинается', 'Привет всем', 'Привет, Борис!']);
    expect(button(host, 'Лично (2)').getAttribute('aria-selected')).toBe('false');
    click(button(host, 'Лично (2)'));
    expect(texts(host)).toEqual(['Это только тебе', 'Вера, тайна']);
    expect([...host.querySelectorAll('.bk-feed-tag')].map((n) => n.textContent)).toEqual(['лично вам', 'лично для «Вера»']);
  });

  it('B-27: отправитель и время, своё — «Вы» справа; ответ — цитата, удалённое — «сообщение удалено»', () => {
    const { host } = mount({});
    const items = [...host.querySelectorAll('.bk-feed-message')];
    expect(items.map((n) => n.querySelector('.bk-feed-from')?.textContent)).toEqual(['Ноль', 'Борис', 'Вы']);
    expect(items[2]!.getAttribute('data-mine')).toBe('true');
    expect(items[0]!.querySelector('time')?.textContent).toMatch(/^в \d\d:\d\d$/u);
    expect(items[2]!.querySelector('.bk-feed-quote')?.textContent).toBe('«Борис»: Привет всем');
    click(button(host, 'Лично (2)'));
    expect(host.querySelector('[data-seq="5"] .bk-feed-quote')?.textContent).toBe('«Вера»: сообщение удалено');
  });

  it('B-27: отправка — текст, «Кому», ответ; отказ сервера показан по-русски, текст не пропадает', async () => {
    const send = vi.fn<NonNullable<RoomFeedState['send']>>().mockResolvedValueOnce('Не так быстро: одно сообщение в 2 секунды.').mockResolvedValue(null);
    const { host } = mount({ send });
    const input = host.querySelector<HTMLTextAreaElement>('.bk-feed-input')!;
    type(input, '  Всем удачи ');
    await press(button(host, 'Отправить'));
    expect(send).toHaveBeenLastCalledWith({ text: 'Всем удачи', to: null, replyTo: null });
    expect(host.querySelector('.bk-feed-problem')?.textContent).toBe('Не так быстро: одно сообщение в 2 секунды.');
    expect(input.value).toBe('  Всем удачи ');
    await press(button(host, 'Отправить'));
    expect(input.value).toBe('');
    expect(host.querySelector('.bk-feed-problem')).toBeNull();
    // «Кому»: в списке только живые участники, кроме меня и служебных.
    const whom = host.querySelector<HTMLSelectElement>('.bk-feed-form select')!;
    expect([...whom.options].map((o) => o.textContent)).toEqual(['Всем', 'Лично: Борис', 'Лично: Вера']);
    type(whom, vera.id);
    type(input, 'Вера, привет');
    await press(button(host, 'Отправить'));
    expect(send).toHaveBeenLastCalledWith({ text: 'Вера, привет', to: vera.id, replyTo: null });
    // Ответ на сообщение в чате.
    click(button(host, 'Общий чат'));
    click(button(host.querySelector('[data-seq="2"]')!, 'Ответить'));
    expect(host.querySelector('.bk-feed-replying')?.textContent).toContain('Ответ «Борис»: Привет всем');
    type(input, 'И тебе');
    type(host.querySelector<HTMLSelectElement>('.bk-feed-form select')!, '');
    await press(button(host, 'Отправить'));
    expect(send).toHaveBeenLastCalledWith({ text: 'И тебе', to: null, replyTo: 2 });
    // Пустое не уходит.
    send.mockClear();
    await press(button(host, 'Отправить'));
    expect(send).not.toHaveBeenCalled();
    expect(host.querySelector('.bk-feed-problem')?.textContent).toBe('Напишите сообщение.');
  });

  it('B-27: ответ на личное уходит лично, «Кому» не спрашивается', async () => {
    const send = vi.fn<NonNullable<RoomFeedState['send']>>().mockResolvedValue(null);
    const { host } = mount({ send });
    click(button(host, 'Лично (2)'));
    click(button(host.querySelector('[data-seq="4"]')!, 'Ответить'));
    expect(host.querySelector('.bk-feed-form select')).toBeNull();
    type(host.querySelector<HTMLTextAreaElement>('.bk-feed-input')!, 'Понял');
    await press(button(host, 'Отправить'));
    expect(send).toHaveBeenLastCalledWith({ text: 'Понял', to: boris.id, replyTo: 4 });
  });

  it('B-27: «Удалить» — только у своих, «Пожаловаться» — у чужих сообщений участников; жалоба уходит с категорией', async () => {
    const remove = vi.fn<NonNullable<RoomFeedState['remove']>>().mockResolvedValue(null);
    const report = vi.fn<NonNullable<RoomFeedState['report']>>().mockResolvedValue(null);
    const { host } = mount({ send: vi.fn(), remove, report });
    const at = (seq: number) => host.querySelector(`[data-seq="${seq}"]`)!;
    const labels = (seq: number) => [...at(seq).querySelectorAll('button')].map((b) => b.textContent);
    expect(labels(1)).toEqual(['Ответить']);
    expect(labels(2)).toEqual(['Ответить', 'Пожаловаться']);
    expect(labels(3)).toEqual(['Ответить', 'Удалить']);
    await press(button(at(3), 'Удалить'));
    expect(remove).toHaveBeenCalledWith(3);
    expect(host.querySelector('.bk-feed-notice')?.textContent).toBe('Сообщение удалено.');
    click(button(at(2), 'Пожаловаться'));
    expect(button(at(2), 'Отправить жалобу').disabled).toBe(true);
    type(at(2).querySelector('select')!, 'B10');
    await press(button(at(2), 'Отправить жалобу'));
    expect(report).toHaveBeenCalledWith(2, 'B10');
    expect(host.querySelector('.bk-feed-notice')?.textContent).toBe('Жалоба отправлена модераторам. Спасибо!');
    expect(host.querySelector('.bk-feed-report')).toBeNull();
  });

  it('B-27: настройки — только чтение, только чат, без ответов', () => {
    const readOnly = mount({ send: vi.fn() }, { props: { allowSend: false } }).host;
    expect(readOnly.querySelector('.bk-feed-form')).toBeNull();
    expect(readOnly.querySelectorAll('.bk-feed-message button').length).toBe(0);
    const chatOnly = mount({ send: vi.fn() }, { props: { show: 'feed' } }).host;
    expect(chatOnly.querySelector('.bk-feed-tabs')).toBeNull();
    expect(chatOnly.querySelector('.bk-feed-form select')).toBeNull();
    const personalOnly = mount({ send: vi.fn() }, { props: { show: 'personal', allowReplies: false } }).host;
    expect(texts(personalOnly)).toEqual(['Это только тебе', 'Вера, тайна']);
    expect(personalOnly.querySelectorAll('.bk-feed-message button').length).toBe(0);
  });

  it('PL-32: «Включить уведомления» — пока участник не решил; после решения кнопки нет', () => {
    const enable = vi.fn();
    const { host, rerender } = mount({ notifications: 'default', enableNotifications: enable });
    click(button(host, 'Включить уведомления о новых сообщениях'));
    expect(enable).toHaveBeenCalledOnce();
    rerender({ notifications: 'granted', enableNotifications: enable });
    expect(host.querySelector('.bk-feed-notify')).toBeNull();
    rerender({ notifications: 'unsupported' });
    expect(host.querySelector('.bk-feed-notify')).toBeNull();
    expect(mount({ notifications: 'default', enableNotifications: enable }, { props: { notifications: false } }).host.querySelector('.bk-feed-notify')).toBeNull();
  });

  it('B-27: вне комнаты (редактор) — подсказка, откуда придут сообщения, без формы', () => {
    const { host } = mount(null, {}, 'editor');
    expect(host.querySelector('.bk-feed-empty')?.textContent).toBe('Здесь появятся сообщения игры, когда организатор начнёт совместную игру.');
    expect(host.querySelector('.bk-feed-form')).toBeNull();
  });

  it('B-27: чистые помощники — вкладки, подпись личного, можно ли ответить', () => {
    expect(feedMessagesOf(MESSAGES, 'feed').map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(personalTag(MESSAGES[3]!, anya.id, MEMBERS)).toBe('лично вам');
    expect(personalTag(MESSAGES[4]!, anya.id, MEMBERS)).toBe('лично для «Вера»');
    expect(personalTag(MESSAGES[1]!, anya.id, MEMBERS)).toBeNull();
    expect(personalTag(msg(7, { to: 'nobody' }), anya.id, [])).toBe('лично для «участника»');
    expect(canReply(MESSAGES[0]!, anya.id)).toBe(true);
    expect(canReply(msg(8, { from: { kind: 'SYSTEM', memberId: null, name: 'Система' }, to: anya.id }), anya.id)).toBe(false);
    expect(canReply(MESSAGES[3]!, anya.id)).toBe(true);
  });
});
