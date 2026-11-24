import { describe, expect, it } from 'vitest';
import { createBlock, createScreen } from '@blokum/schema';
import { neutralizeFormula } from '../src/projects/export.service.js';
import { addDocumentNames, buildColumns, columnKey, emptyNames, showValue } from '../src/projects/response-columns.js';

describe('D-04, D-06 · колонки ответов по-человечески (ревью P11.7-3, В-8, В-9)', () => {
  function names() {
    const q1 = createBlock('singleChoice');
    const q2 = createBlock('textInput');
    const q3 = createBlock('textInput');
    if (q1.type !== 'singleChoice') throw new Error('тип');
    // Вопрос в столбце называется так, как создатель назвал блок.
    q1.name = 'Любимый цвет?';
    q2.name = 'Ваш город';
    q3.name = 'Ваш город';
    const screen = createScreen('Вопросы');
    screen.blocks.push(q1, q2, q3);
    const n = emptyNames();
    addDocumentNames(n, { screens: [screen], variables: [{ id: 'ochki', name: 'Очки' }] });
    return { n, q1, q2, q3 };
  }

  it('D-04 · вопросы — по тексту и в порядке документа, затем переменные, затем значения «Записать в ответы» — каждое своим столбцом; одинаковые названия различимы', () => {
    const { n, q1, q2, q3 } = names();
    const keys = [
      columnKey({ blockId: null, variableId: null, source: 'ACTION', value: { label: 'Приз', value: 'Билет' } }),
      columnKey({ blockId: null, variableId: null, source: 'ACTION', value: { label: 'Ходы', value: 14 } }),
      `v:ochki`,
      `b:${q3.id}`,
      `b:${q1.id}`,
      `b:${q2.id}`,
      'b:udalyonnyi',
    ];
    const cols = buildColumns(keys, n);
    expect(cols.map((c) => c.title)).toEqual(['Любимый цвет?', 'Ваш город', 'Ваш город (2)', 'Вопрос удалён', 'Очки', 'Приз', 'Ходы']);
    expect(cols.filter((c) => c.deviceReported).map((c) => c.title)).toEqual(['Очки', 'Приз', 'Ходы']);
  });

  it('D-06 · значение — текстом варианта, а не номером; да/нет, свайп и согласие — словами', () => {
    const { n, q1 } = names();
    if (q1.type !== 'singleChoice') throw new Error('тип');
    const first = q1.props.options[0]!.id;
    const text = n.options.get(first)!;
    expect(text).not.toBe(first);
    expect(showValue({ kind: 'choice', optionIds: [first] }, n.options)).toBe(text);
    expect(showValue({ label: 'Приз', value: 'Билет' }, n.options)).toBe('Билет');
    expect(showValue(true, n.options)).toBe('да');
    expect(showValue({ kind: 'swipe', value: 'right' }, n.options)).toBe('вправо');
    expect(showValue({ kind: 'consent', value: false }, n.options)).toBe('не согласен');
    expect(showValue(['a', 'b'], n.options)).toBe('a, b');
  });
});

describe('ASVS V5.3 · выгрузка CSV не превращает ответ участника в формулу', () => {
  it('D-06 · ячейки с = + - @ получают апостроф, обычные числа и текст — как есть', () => {
    expect(neutralizeFormula('=HYPERLINK("http://x","нажми")')).toBe('\'=HYPERLINK("http://x","нажми")');
    expect(neutralizeFormula('+79001234567')).toBe("'+79001234567");
    expect(neutralizeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(neutralizeFormula('-5')).toBe('-5');
    expect(neutralizeFormula('3,5')).toBe('3,5');
    expect(neutralizeFormula('Казань')).toBe('Казань');
  });
});
