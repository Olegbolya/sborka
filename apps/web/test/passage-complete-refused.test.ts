import { describe, expect, it } from 'vitest';
import { createBlock, createDocument, createScreen } from '@blokum/schema';
import { ApiError } from '../lib/api-browser';
import { PassageSession } from '../lib/play/passage-session';

/** Screen 1: a choice with two options (B-24 places) and «Дальше»; screen 2 is the end. */
function build() {
  const doc = createDocument();
  const question = createBlock('singleChoice');
  const next = createBlock('button');
  doc.screens[0]!.blocks.push(question, next);
  doc.screens.push(createScreen('Финал'));
  const options = (question.props as { options: Array<{ id: string }> }).options;
  return { doc, question, next, options };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('PL-24, PL-26 · сервер отказал в завершении (ревью P11.7-3, В-2)', () => {
  it('B-24 · место заняли, пока участник заканчивал: он возвращается к вопросу, ответ снят, завершение повторяется после нового выбора', async () => {
    const { doc, question, next, options } = build();
    let calls = 0;
    let refreshed = 0;
    const session = new PassageSession(doc, {
      scoring: 'server',
      hooks: {
        complete: () => {
          calls++;
          if (calls === 1) return Promise.reject(new ApiError(409, 'OPTION_TAKEN', 'Этот вариант только что заняли — выберите другой.', undefined, undefined, [options[0]!.id]));
          return Promise.resolve({ totals: { score: 0, max: 0, correct: 0, keyed: 0 }, result: null });
        },
        optionTaken: () => void refreshed++,
      },
    });
    session.store.enter(doc.screens[0]!.id);
    session.store.dispatch({ type: 'answer', questionBlockId: question.id, answer: { kind: 'choice', optionIds: [options[0]!.id] } });
    session.store.dispatch({ type: 'tap', blockId: next.id });
    session.store.dispatch({ type: 'tap', blockId: next.id });
    session.finishAgain();
    await settle();
    const snap = session.getSnapshot();
    expect(snap.message).toBe('Этот вариант только что заняли — выберите другой.');
    expect(snap.screen?.id).toBe(doc.screens[0]!.id);
    expect(snap.ended).toBe(false);
    expect(refreshed).toBe(1);
    // Другой вариант — и завершение уходит ещё раз.
    session.store.dispatch({ type: 'answer', questionBlockId: question.id, answer: { kind: 'choice', optionIds: [options[1]!.id] } });
    session.finishAgain();
    await settle();
    expect(calls).toBe(2);
    session.dispose();
  });

  it('PL-26 · сборку закрыли: участник видит настоящую причину, а не «проверьте сеть»', async () => {
    const { doc } = build();
    const session = new PassageSession(doc, { scoring: 'server', hooks: { complete: () => Promise.reject(new ApiError(404, 'NOT_FOUND', 'Сборка закрыта создателем.')) } });
    session.store.enter(doc.screens[0]!.id);
    session.finishAgain();
    await settle();
    expect(session.getSnapshot().message).toBe('Сборка закрыта создателем.');
    session.dispose();
  });
});

describe('D-17, D-21 · результат использует состояние табло из ответа сервера', () => {
  it('после завершения, в том числе повторно запрошенного, применяет актуальные ссылку и место', async () => {
    const { doc } = build();
    const totals = { score: 10, max: 10, correct: 1, keyed: 1 };
    for (const { board, boardLink } of [
      { board: null, boardLink: null },
      { board: { place: 1, total: 2 }, boardLink: { code: 'gameboard1' } },
    ]) {
      const session = new PassageSession(doc, { scoring: 'server', hooks: { complete: () => Promise.resolve({ totals, result: null, board, boardLink }) } });
      session.finishAgain();
      await settle();
      expect(session.getSnapshot()).toMatchObject({ ended: true, completing: false, boardLink });
      expect(session.textValue({ sys: 'место' })).toBe(board ? '1' : '');
      expect(session.textValue({ sys: 'всего_участников' })).toBe(board ? '2' : '');
      session.dispose();
    }
  });
});
