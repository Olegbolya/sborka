import { describe, expect, it } from 'vitest';
import { CHAT_MESSAGE_MAX, chatLinks, chatMessageProblem, compileTerms } from '../src/index.js';

describe('B-27 · проверка сообщения ленты: стоп-слова и ссылки — как перед публикацией', () => {
  const stops = compileTerms([{ id: 'st1', text: 'шмурдяк', exact: false }]);

  it('B-27: находит ссылки со схемой, с «www.» и без схемы; точки в тексте ссылкой не считает', () => {
    expect(chatLinks('Смотри https://ya.ru/a?b=1, а ещё www.mail.ru и blokker.ru/s/abc.')).toEqual(['https://ya.ru/a?b=1', 'https://www.mail.ru', 'https://blokker.ru/s/abc']);
    expect(chatLinks('Пиши на почту anna@studio.ru, т.е. потом. И сайт.рф!')).toEqual(['https://сайт.рф']);
    expect(chatLinks('Итог: 3.5 балла, версия 1.2.3')).toEqual([]);
  });

  it('B-27: пустое, слишком длинное, стоп-слово, сокращатель, адрес из цифр, запрещённый сайт — причина по-русски', () => {
    expect(chatMessageProblem('', stops, [])).toBe('Напишите сообщение.');
    expect(chatMessageProblem('я'.repeat(CHAT_MESSAGE_MAX + 1), stops, [])).toBe('Сообщение слишком длинное: не больше 1000 знаков.');
    expect(chatMessageProblem('я'.repeat(CHAT_MESSAGE_MAX), stops, [])).toBeNull();
    expect(chatMessageProblem('Неси ШМУРДЯК', stops, [])).toBe('Сообщение не отправлено: в нём есть слово, которое нельзя использовать в игре («шмурдяк»). Уберите его.');
    expect(chatMessageProblem('vk.cc/abc', stops, [])).toContain('сервисы сокращения ссылок');
    expect(chatMessageProblem('http://195.1.2.3/x', stops, [])).toContain('адрес из цифр');
    expect(chatMessageProblem('Иди на www.zlo.example/vhod', stops, ['zlo.example'])).toBe('Сообщение не отправлено: этот сайт в списке запрещённых (www.zlo.example/vhod).');
    expect(chatMessageProblem('Встречаемся у blokker.ru в 7', stops, ['zlo.example'])).toBeNull();
  });
});
