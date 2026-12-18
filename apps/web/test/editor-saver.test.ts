import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, type ProjectDocument } from '@blokum/schema';
import { ApiError } from '../lib/api-browser';
import { toSaveFailure } from '../lib/editor/remote';
import {
  AUTOSAVE_DELAY_MS,
  KEEPALIVE_LIMIT_BYTES,
  RETRY_DELAY_MS,
  type DraftQueue,
  type QueuedDraft,
  type SaveFailure,
  SaveError,
  sameQueuedDraft,
  Saver,
  type SaverDeps,
  withWholeScreenHeights,
} from '../lib/editor/saver';

const doc = (title: string): ProjectDocument => createDocument({ title });

function setup(revision = 5, shared?: DraftQueue) {
  const queue = new Map<string, QueuedDraft>();
  const timers: Array<{ fn: () => void; ms: number; id: number; live: boolean }> = [];
  let online = true;
  const sent: Array<{ title: string; ifMatch: string; keepalive: boolean }> = [];
  let next: (() => Promise<number>) | null = null;
  let revCounter = revision;
  const authLost = vi.fn();
  const q: DraftQueue = {
    put: (id, d) => Promise.resolve(void queue.set(id, d)),
    remove: (id, expected) => {
      if (sameQueuedDraft(queue.get(id), expected)) queue.delete(id);
      return Promise.resolve();
    },
  };
  const deps: SaverDeps = {
    send: (_id, d, ifMatch, keepalive) => {
      sent.push({ title: d.meta.title, ifMatch, keepalive });
      return next ? next() : Promise.resolve(++revCounter);
    },
    queue: shared ?? q,
    online: () => online,
    setTimer: (fn, ms) => {
      const t = { fn, ms, id: timers.length, live: true };
      timers.push(t);
      return t.id;
    },
    clearTimer: (h) => {
      const t = timers[h as number];
      if (t) t.live = false;
    },
    onAuthLost: authLost,
  };
  const saver = new Saver('p1', deps, revision);
  const fire = async () => {
    const t = [...timers].reverse().find((x) => x.live);
    if (!t) throw new Error('нет таймера');
    t.live = false;
    t.fn();
    await vi.waitFor(() => expect(saver.state.status).not.toBe('saving'));
  };
  return {
    saver,
    queue,
    timers,
    sent,
    authLost,
    fire,
    setOnline: (v: boolean) => (online = v),
    failNext: (f: SaveFailure) => (next = () => Promise.reject(new SaveError(f))),
    okNext: () => (next = null),
  };
}

function sharedQueue() {
  const entries = new Map<string, QueuedDraft>();
  const key = (id: string, draft: QueuedDraft) => JSON.stringify([id, draft.snapshotId]);
  const queue: DraftQueue = {
    put: (id, draft) => Promise.resolve(void entries.set(key(id, draft), structuredClone(draft))),
    remove: (id, expected) => {
      const k = key(id, expected);
      if (sameQueuedDraft(entries.get(k), expected)) entries.delete(k);
      return Promise.resolve();
    },
  };
  return { queue, titles: () => [...entries.values()].map((draft) => draft.document.meta.title).sort() };
}

it('E-18 · перезагрузка при конфликте восстановленного снимка не оставляет его копий', async () => {
  const shared = sharedQueue();
  const draft = { document: doc('Старая версия'), baseRevision: 4, snapshotId: 'original' };
  await shared.queue.put('p1', draft);
  for (const accept of [false, true]) {
    const { saver, failNext } = setup(5, shared.queue);
    failNext({ kind: 'conflict', currentRevision: 5 });
    saver.restore(structuredClone(draft));
    await saver.flush();
    saver.leaving();
    expect(shared.titles()).toEqual(['Старая версия']);
    if (accept) await saver.acceptServerVersion(5);
    saver.dispose();
  }
  expect(shared.titles()).toEqual([]);
});

it('E-17/E-18 · сохранение в другой вкладке не удаляет офлайн-правку', async () => {
  const shared = sharedQueue();
  const first = setup(5, shared.queue);
  const second = setup(5, shared.queue);
  first.setOnline(false);
  first.saver.changed(doc('Правка первой вкладки'));
  await first.saver.flush();
  first.saver.dispose();

  second.saver.changed(doc('Правка второй вкладки'));
  await second.saver.flush();
  expect(second.saver.state).toMatchObject({ status: 'saved', revision: 6 });
  expect(shared.titles()).toEqual(['Правка первой вкладки']);
});

it('E-17 · успешный pagehide/keepalive удаляет только отправленный снимок', async () => {
  const shared = sharedQueue();
  const first = setup(5, shared.queue);
  const second = setup(5, shared.queue);
  first.setOnline(false);
  first.saver.changed(doc('Первая вкладка без сети'));
  await first.saver.flush();

  second.saver.changed(doc('Вторая вкладка при закрытии'));
  second.saver.leaving();
  await second.saver.flush();
  expect(second.sent).toEqual([{ title: 'Вторая вкладка при закрытии', ifMatch: '5', keepalive: true }]);
  expect(second.saver.state).toMatchObject({ status: 'saved', revision: 6 });
  expect(shared.titles()).toEqual(['Первая вкладка без сети']);
});

it('E-18 · 409 на pagehide сохраняет обе вкладки; «Загрузить свежую» не стирает чужую', async () => {
  const shared = sharedQueue();
  const first = setup(5, shared.queue);
  const second = setup(5, shared.queue);
  first.setOnline(false);
  first.saver.changed(doc('Первая вкладка без сети'));
  await first.saver.flush();
  second.failNext({ kind: 'conflict', currentRevision: 6 });
  second.saver.changed(doc('Вторая вкладка с конфликтом'));
  second.saver.leaving();
  await second.saver.flush();
  expect(second.saver.state).toMatchObject({ status: 'conflict', revision: 6 });
  expect(shared.titles()).toEqual(['Вторая вкладка с конфликтом', 'Первая вкладка без сети']);

  await second.saver.acceptServerVersion(6);
  expect(second.saver.state).toMatchObject({ status: 'saved', revision: 6 });
  expect(shared.titles()).toEqual(['Первая вкладка без сети']);
});

it.each([false, true])('E-18 · правка во время задержанной записи 409 переживает уход (keepalive=%s)', async (keepalive) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let conflictWrite: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => (conflictWrite = resolve));
  let calls = 0;
  let committed: QueuedDraft | undefined;
  let tail = Promise.resolve();
  const queue: DraftQueue = {
    put: (_id, draft) => {
      const block = ++calls === (keepalive ? 2 : 1);
      if (block) conflictWrite?.();
      tail = tail.then(async () => {
        if (block) await gate;
        committed = structuredClone(draft);
      });
      return tail;
    },
    remove: () => Promise.resolve(),
  };
  const first = setup(5, queue);
  first.failNext({ kind: 'conflict', currentRevision: 6 });
  first.saver.changed(doc('Первая правка'));
  if (keepalive) first.saver.leaving();
  const finished = first.saver.flush();
  await pending;

  try {
    expect(first.saver.state).toMatchObject({ status: 'conflict', revision: 6 });
    first.saver.changed(doc('Последняя принятая правка'));
    if (keepalive) {
      first.saver.leaving();
      first.saver.dispose();
    }
  } finally {
    release();
  }
  await finished;
  if (!keepalive) {
    first.saver.leaving();
    first.saver.dispose();
  }
  await tail;
  expect(first.sent).toEqual([{ title: 'Первая правка', ifMatch: '5', keepalive }]);
  expect(committed).toMatchObject({ baseRevision: 5, document: { meta: { title: 'Последняя принятая правка' } } });

  const reopened = setup(6);
  reopened.failNext({ kind: 'conflict', currentRevision: 6 });
  reopened.saver.restore(committed!);
  await reopened.saver.flush();
  expect(reopened.sent).toEqual([{ title: 'Последняя принятая правка', ifMatch: '5', keepalive: false }]);
  expect(reopened.saver.state.status).toBe('conflict');
});

it('E-18 · позднее завершение записи не возвращает закрытый конфликт', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let tail = Promise.resolve();
  let committed: QueuedDraft | undefined;
  const queue: DraftQueue = {
    put: (_id, draft) => {
      tail = tail.then(async () => {
        await gate;
        committed = draft;
      });
      return tail;
    },
    remove: (_id, expected) => {
      tail = tail.then(() => {
        if (sameQueuedDraft(committed, expected)) committed = undefined;
      });
      return tail;
    },
  };
  const tab = setup(5, queue);
  tab.failNext({ kind: 'conflict', currentRevision: 6 });
  tab.saver.changed(doc('Локальная правка'));
  const saving = tab.saver.flush();
  let accepted: Promise<void>;
  try {
    await vi.waitFor(() => expect(tab.saver.state.status).toBe('conflict'));
    accepted = tab.saver.acceptServerVersion(6);
  } finally {
    release();
  }
  await Promise.all([saving, accepted]);
  expect(tab.saver.state).toMatchObject({ status: 'saved', revision: 6 });
  expect(committed).toBeUndefined();
});

it('E-18 · принятие серверной версии блокирует поздние правки до и после очистки', async () => {
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => (release = resolve));
  let removeStarted!: () => void;
  const removing = new Promise<void>((resolve) => (removeStarted = resolve));
  const put = vi.fn(() => Promise.resolve());
  const tab = setup(5, { put, remove: () => { removeStarted(); return cleanup; } });
  tab.failNext({ kind: 'conflict', currentRevision: 6 });
  tab.saver.changed(doc('Старый документ'));
  await tab.saver.flush();
  const generation = tab.saver.documentGeneration;
  const lateCallback = () => {
    if (tab.saver.isCurrentDocument(generation)) tab.saver.changed(doc('Старая асинхронная операция'));
  };

  const installed = vi.fn(() => expect(tab.saver.isCurrentDocument(tab.saver.documentGeneration)).toBe(false));
  const accepted = tab.saver.acceptServerVersion(6, installed);
  await removing;
  try {
    tab.saver.changed(doc('Событие из старого документа в паузе'));
    lateCallback();
    tab.saver.leaving();
    await tab.saver.flush();
    expect(put).toHaveBeenCalledTimes(1);
    expect(tab.sent).toHaveLength(1);
    expect(installed).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await accepted;
  expect(installed).toHaveBeenCalledTimes(1);
  lateCallback(); // an async template/preview operation from the discarded generation must still be ignored
  await tab.saver.flush();
  expect(put).toHaveBeenCalledTimes(1);
  expect(tab.sent).toHaveLength(1);

  expect(tab.saver.isCurrentDocument(tab.saver.documentGeneration)).toBe(true);
  tab.okNext();
  tab.saver.changed(doc('Новая правка'));
  await tab.saver.flush();
  expect(tab.sent[1]).toEqual({ title: 'Новая правка', ifMatch: '6', keepalive: false });
});

describe('E-17 · автосохранение', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('E-17 · через 1 секунду после изменения: «Сохраняю…» → «Сохранено», версия растёт, очередь пуста', async () => {
    s.saver.changed(doc('A'));
    expect(s.saver.state.text).toBe('Сохраняю…');
    expect(s.timers.at(-1)!.ms).toBe(AUTOSAVE_DELAY_MS);
    await s.fire();
    expect(s.saver.state).toMatchObject({ status: 'saved', text: 'Сохранено', revision: 6 });
    expect(s.sent).toEqual([{ title: 'A', ifMatch: '5', keepalive: false }]);
    expect(s.queue.size).toBe(0);
  });

  it('E-17 · серия правок — один запрос с последним документом (таймер сбрасывается)', async () => {
    s.saver.changed(doc('A'));
    s.saver.changed(doc('B'));
    s.saver.changed(doc('C'));
    expect(s.timers.filter((t) => t.live)).toHaveLength(1);
    await s.fire();
    expect(s.sent.map((x) => x.title)).toEqual(['C']);
  });

  it('E-17 · правка во время отправки уходит следующим запросом на новой версии', async () => {
    let release!: (n: number) => void;
    const gate = new Promise<number>((r) => (release = r));
    let first = true;
    const original = s.saver;
    // First request hangs until released; the second goes through.
    (original as unknown as { deps: SaverDeps }).deps.send = (_i, d, m) => {
      s.sent.push({ title: d.meta.title, ifMatch: m, keepalive: false });
      if (first) {
        first = false;
        return gate;
      }
      return Promise.resolve(7);
    };
    original.changed(doc('A'));
    const flushing = original.flush();
    original.changed(doc('B'));
    release(6);
    await flushing;
    await vi.waitFor(() => expect(original.state.status).toBe('saved'));
    expect(s.sent.map((x) => [x.title, x.ifMatch])).toEqual([
      ['A', '5'],
      ['B', '6'],
    ]);
    expect(original.state.revision).toBe(7);
  });

  it('E-17 · flush отправляет сразу, не дожидаясь таймера; без изменений ничего не шлёт', async () => {
    await s.saver.flush();
    expect(s.sent).toHaveLength(0);
    s.saver.changed(doc('A'));
    await s.saver.flush();
    expect(s.sent).toHaveLength(1);
    expect(s.saver.state.status).toBe('saved');
  });

  it('E-17 · нет сети: правки в очереди, «Нет сети — изменения сохранятся», после возврата сети всё отправлено', async () => {
    s.setOnline(false);
    s.saver.changed(doc('A'));
    s.saver.changed(doc('B'));
    await s.fire();
    expect(s.saver.state).toMatchObject({ status: 'offline', text: 'Нет сети — изменения сохранятся' });
    expect(s.sent).toHaveLength(0);
    expect(s.queue.get('p1')).toMatchObject({ baseRevision: 5 });
    expect(s.queue.get('p1')!.document.meta.title).toBe('B');
    expect(s.timers.at(-1)!.ms).toBe(RETRY_DELAY_MS);

    s.setOnline(true);
    s.saver.networkBack();
    await s.fire();
    expect(s.saver.state.status).toBe('saved');
    expect(s.sent.map((x) => x.title)).toEqual(['B']);
    expect(s.queue.size).toBe(0);
  });

  it('E-17 · запрос не дошёл (сеть пропала посреди работы): очередь и повтор', async () => {
    s.failNext({ kind: 'network' });
    s.saver.changed(doc('A'));
    await s.fire();
    expect(s.saver.state.status).toBe('offline');
    expect(s.queue.get('p1')!.document.meta.title).toBe('A');
    s.okNext();
    await s.fire(); // the retry timer
    expect(s.saver.state.status).toBe('saved');
    expect(s.queue.size).toBe(0);
  });

  it('E-17 · события сети: networkLost показывает офлайн, только если есть несохранённое', () => {
    s.saver.networkLost();
    expect(s.saver.state.status).toBe('saved');
    s.saver.changed(doc('A'));
    s.saver.networkLost();
    expect(s.saver.state.status).toBe('offline');
    s.saver.networkBack();
    expect(s.saver.state.status).toBe('saving');
  });

  it('E-17 · сервер отклонил документ: понятная ошибка, повторная правка пробует снова', async () => {
    s.failNext({ kind: 'rejected', message: 'слишком большая' });
    s.saver.changed(doc('A'));
    await s.fire();
    expect(s.saver.state).toMatchObject({ status: 'error', text: 'Не удалось сохранить: слишком большая' });
    s.okNext();
    s.saver.changed(doc('B'));
    await s.fire();
    expect(s.saver.state.status).toBe('saved');
  });

  it('E-17 · сеанс закончился: правки в очереди на устройстве, редактор уведомлён', async () => {
    s.failNext({ kind: 'auth' });
    s.saver.changed(doc('A'));
    await s.fire();
    expect(s.authLost).toHaveBeenCalled();
    expect(s.saver.state.status).toBe('error');
    expect(s.queue.get('p1')!.document.meta.title).toBe('A');
  });

  it('E-17 · уход со страницы: очередь + запрос keepalive, если документ небольшой', () => {
    s.saver.changed(doc('A'));
    s.saver.leaving();
    expect(s.queue.get('p1')).toBeDefined();
    expect(s.sent).toEqual([{ title: 'A', ifMatch: '5', keepalive: true }]);
  });

  it('E-17 · уход со страницы: большой документ — только очередь; без изменений — ничего; офлайн — только очередь', () => {
    const big = doc('Большой');
    big.meta.description = 'я'.repeat(400);
    for (let i = 0; i < KEEPALIVE_LIMIT_BYTES / 50; i++) big.variables.push({ id: `v${i}`, name: `Переменная ${i}`, type: 'text', initial: 'я'.repeat(100), saveToAnswers: false } as never);
    s.saver.leaving();
    expect(s.queue.size).toBe(0);
    s.saver.changed(big);
    s.saver.leaving();
    expect(s.queue.size).toBe(1);
    expect(s.sent).toHaveLength(0);
    s.queue.clear();
    s.saver.changed(doc('мал'));
    s.setOnline(false);
    s.saver.leaving();
    expect(s.queue.size).toBe(1);
    expect(s.sent).toHaveLength(0);
  });

  it('E-17 · E-18 · вкладку скрыли сразу после правки и вернулись: «Сохранено», ложного конфликта нет (ревью P11.7-2, В-1)', async () => {
    // Сервер как настоящий: устаревшая версия — 409.
    let server = 5;
    const sent: string[] = [];
    const timers: Array<{ fn: () => void; live: boolean }> = [];
    const saver = new Saver(
      'p1',
      {
        send: (_id, _d, ifMatch) => {
          sent.push(ifMatch);
          if (ifMatch !== '*' && Number(ifMatch) !== server) return Promise.reject(new SaveError({ kind: 'conflict', currentRevision: server }));
          return Promise.resolve(++server);
        },
        queue: { put: () => Promise.resolve(), remove: () => Promise.resolve() },
        online: () => true,
        setTimer: (fn) => timers.push({ fn, live: true }) - 1,
        clearTimer: (h) => void (timers[h as number]!.live = false),
        onAuthLost: () => undefined,
      },
      5,
    );
    saver.changed(doc('Правка'));
    saver.leaving();
    // Таймер автосохранения не должен отправить ту же версию второй раз.
    for (const t of timers.filter((x) => x.live)) t.fn();
    await vi.waitFor(() => expect(saver.state.status).toBe('saved'));
    expect(sent).toEqual(['5']);
    expect(saver.state.revision).toBe(6);
    // Следующая правка уходит на новой версии.
    saver.changed(doc('Ещё правка'));
    for (const t of timers.filter((x) => x.live)) t.fn();
    await vi.waitFor(() => expect(sent).toEqual(['5', '6']));
    await vi.waitFor(() => expect(saver.state.status).toBe('saved'));
  });

  it('E-17 · dispose гасит таймер и подписки', () => {
    const seen = vi.fn();
    s.saver.subscribe(seen);
    s.saver.changed(doc('A'));
    s.saver.dispose();
    expect(s.timers.at(-1)!.live).toBe(false);
    s.saver.changed(doc('B'));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('E-17 · несохранённое из очереди после перезагрузки уходит на своей базовой версии', async () => {
    s.saver.restore({ document: doc('Из очереди'), baseRevision: 5 });
    await s.fire();
    expect(s.sent).toEqual([{ title: 'Из очереди', ifMatch: '5', keepalive: false }]);
    expect(s.saver.state.status).toBe('saved');
  });
});

describe('E-18 · конфликт двух вкладок', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
    s.failNext({ kind: 'conflict', currentRevision: 9 });
  });

  it('E-18 · устаревшая запись: статус «конфликт», свои правки остаются на устройстве, автосохранение стоит', async () => {
    s.saver.changed(doc('Моя'));
    await s.fire();
    expect(s.saver.state).toMatchObject({ status: 'conflict', revision: 9 });
    expect(s.queue.get('p1')!.document.meta.title).toBe('Моя');
    const before = s.sent.length;
    s.saver.changed(doc('Ещё правка'));
    await s.saver.flush();
    expect(s.sent).toHaveLength(before);
    expect(s.saver.state.status).toBe('conflict');
  });

  it('E-18 «Перезаписать»: уходит самая новая правка с If-Match: *, статус «Сохранено»', async () => {
    s.saver.changed(doc('Моя'));
    await s.fire();
    s.okNext();
    s.saver.changed(doc('Ещё правка'));
    await s.saver.overwriteServer();
    expect(s.sent.at(-1)).toEqual({ title: 'Ещё правка', ifMatch: '*', keepalive: false });
    expect(s.saver.state.status).toBe('saved');
    expect(s.queue.size).toBe(0);
    s.saver.changed(doc('Дальше'));
    await s.fire();
    expect(s.sent.at(-1)!.ifMatch).toBe(String(s.saver.state.revision - 1));
  });

  it('E-18 «Загрузить свежую»: локальные правки забыты, очередь пуста, версия — серверная', async () => {
    s.saver.changed(doc('Моя'));
    await s.fire();
    await s.saver.acceptServerVersion(9);
    expect(s.saver.state).toMatchObject({ status: 'saved', revision: 9 });
    expect(s.queue.size).toBe(0);
    s.okNext();
    await s.saver.flush();
    expect(s.sent).toHaveLength(1); // nothing new was sent
    s.saver.changed(doc('Следующая'));
    await s.fire();
    expect(s.sent.at(-1)!.ifMatch).toBe('9');
  });

  it('E-18 · overwriteServer вне конфликта ничего не делает', async () => {
    const t = setup();
    await t.saver.overwriteServer();
    expect(t.sent).toHaveLength(0);
  });
});

describe('E-17/E-18 · разбор ответов сервера', () => {
  it('409 REVISION_CONFLICT → конфликт с текущей версией; 401 → вход; 5xx и обрыв → сеть; остальное → отказ', () => {
    expect(toSaveFailure(new ApiError(409, 'REVISION_CONFLICT', 'м', 12))).toEqual({ kind: 'conflict', currentRevision: 12 });
    expect(toSaveFailure(new ApiError(409, 'REVISION_CONFLICT', 'м'))).toEqual({ kind: 'conflict', currentRevision: 0 });
    expect(toSaveFailure(new ApiError(401, 'X', 'м'))).toEqual({ kind: 'auth' });
    expect(toSaveFailure(new ApiError(502, 'X', 'м'))).toEqual({ kind: 'network' });
    expect(toSaveFailure(new TypeError('Failed to fetch'))).toEqual({ kind: 'network' });
    expect(toSaveFailure(new ApiError(400, 'INVALID_DOCUMENT', 'Сборка не прошла проверку'))).toEqual({ kind: 'rejected', message: 'Сборка не прошла проверку' });
  });
});

describe('E-17 · дробная высота экрана не уходит на сервер', () => {
  it('E-17: 583,1 округляется до 583, целая высота и сам документ не копируются', () => {
    const d = doc('Высота');
    const fractional = { ...d, screens: d.screens.map((s) => ({ ...s, height: 583.1 })) };
    expect(withWholeScreenHeights(fractional).screens[0]!.height).toBe(583);
    expect(withWholeScreenHeights(d)).toBe(d);
  });
});
