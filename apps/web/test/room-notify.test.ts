import { describe, expect, it } from 'vitest';
import { badgedTitle, isNotable, notificationBody } from '../lib/play/room-notify';
import { type RoomMessage } from '../lib/play/room-sync';

const msg = (over: Partial<RoomMessage>): RoomMessage => ({ seq: 1, at: '2026-12-05T10:00:00Z', kind: 'MESSAGE', from: { kind: 'MEMBER', memberId: 'boris1', name: 'Борис' }, to: null, text: 'Привет', replyTo: null, deleted: false, ...over });

describe('PL-32 · уведомления в игре', () => {
  it('PL-32: уведомляет о личном от другого и объявлении «Системы» всем; своё и общий чат — нет', () => {
    expect(isNotable(msg({ to: 'anya01' }), 'anya01')).toBe(true);
    expect(isNotable(msg({ from: { kind: 'SYSTEM', memberId: null, name: 'Система' }, text: 'Голосование началось' }), 'anya01')).toBe(true);
    expect(isNotable(msg({ from: { kind: 'SERVICE', memberId: 'nol001', name: 'Ноль' }, to: 'anya01' }), 'anya01')).toBe(true);
    expect(isNotable(msg({}), 'anya01')).toBe(false);
    expect(isNotable(msg({ from: { kind: 'MEMBER', memberId: 'anya01', name: 'Аня' }, to: 'boris1' }), 'anya01')).toBe(false);
    expect(isNotable(msg({ to: 'vera01' }), 'anya01')).toBe(false);
  });

  it('PL-32: значок в заголовке вкладки — число непрочитанных; ноль — заголовок без значка', () => {
    expect(badgedTitle('Тридцать дней', 2)).toBe('(2) Тридцать дней');
    expect(badgedTitle('(2) Тридцать дней', 5)).toBe('(5) Тридцать дней');
    expect(badgedTitle('(5) Тридцать дней', 0)).toBe('Тридцать дней');
    expect(badgedTitle('Игра', 150)).toBe('(99+) Игра');
  });

  it('PL-32: текст системного уведомления — кто и что, длинный обрезан', () => {
    expect(notificationBody(msg({ text: 'Тебе выпал Борис' }))).toBe('Борис: Тебе выпал Борис');
    expect(notificationBody(msg({ text: 'я'.repeat(200) }))).toBe(`Борис: ${'я'.repeat(140)}…`);
  });
});
