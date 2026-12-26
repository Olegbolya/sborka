import cases from '../../../docs/AI-EVAL.json';
import { expect, it } from 'vitest';
import { searchHelp } from '../lib/landing/help-search';

it.each([
  ['Где взять QR-код?', 'share'], ['Как отправить ссылку?', 'share'],
  ['Где результаты?', 'answers'], ['Как создать сборку?', 'start'],
  ['Подать жалобу', 'complaints'], ['Сценарии', 'scenarios'], ['Уроки', 'lessons'],
])('справка · %s', (query, id) => {
  expect(searchHelp(query)[0]?.id).toBe(id);
});

it('справка · ответ из FAQ и отсутствие совпадений', () => {
  expect(searchHelp('что бесплатно')[0]?.answer).toContain('Старт');
  expect(searchHelp('как сделать')).toEqual([]);
  expect(searchHelp('астрономия')).toEqual([]);
});


it.each([...cases.support, ...cases.navigation])('справка · в первых трёх есть результат для «%s»', (query, expected) => {
  expect(searchHelp(query).map((item) => item.id || item.title)).toContain(expected);
});
