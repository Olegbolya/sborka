import { expect, it, vi } from 'vitest';
import { makeAccountExportLoop } from '../src/auth/account-export-loop.js';
import { makeAccountExportPass } from '../src/auth/account-export-pass.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it('при остановке ждёт текущее задание, не берёт следующее и позволяет новый запуск', async () => {
  const started = deferred<void>();
  const finish = deferred<'published'>();
  const queue = [{ id: 'a' }, { id: 'b' }];
  const process = vi.fn((id: string) => {
    if (id === 'a') {
      started.resolve();
      return finish.promise.then((value) => { queue.shift(); return value; });
    }
    queue.shift();
    return Promise.resolve('published' as const);
  });
  const pass = makeAccountExportPass(() => Promise.resolve([...queue]), process);
  const a = new AbortController();
  const b = new AbortController();
  const sleep = vi.fn(() => { b.abort(); return Promise.resolve(); });
  const run = makeAccountExportLoop(pass, 1_000, sleep);
  const pending = run(a.signal);
  await started.promise;
  expect(await run(b.signal)).toBeNull();
  a.abort();
  expect(process.mock.calls).toEqual([['a']]);
  finish.resolve('published');
  expect(await pending).toEqual({ passes: 1, discoveryFailures: 0 });
  expect(process.mock.calls).toEqual([['a']]);
  expect(sleep).not.toHaveBeenCalled();

  expect(await run(b.signal)).toEqual({ passes: 1, discoveryFailures: 0 });
  expect(process.mock.calls).toEqual([['a'], ['b']]);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(1_000, b.signal);
});

it('не опрашивает очередь повторно без задержки после ошибки и отменяет ожидание', async () => {
  const cancel = new AbortController();
  const waiting = deferred<void>();
  const list = vi.fn(() => Promise.reject(new Error('synthetic discovery failure')));
  const process = vi.fn(() => Promise.resolve('published' as const));
  const pass = makeAccountExportPass(list, process);
  const loop = makeAccountExportLoop(pass, 2_000, (_ms, signal) => {
    const sleep = new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('synthetic cancellation')), { once: true });
    });
    waiting.resolve();
    return sleep;
  });
  const pending = loop(cancel.signal);
  await waiting.promise;
  expect(list).toHaveBeenCalledOnce();
  cancel.abort();
  expect(await pending).toEqual({ passes: 0, discoveryFailures: 1 });
  expect(process).not.toHaveBeenCalled();
});
