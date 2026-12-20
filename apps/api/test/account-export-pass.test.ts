import { describe, expect, it, vi } from 'vitest';
import { makeAccountExportPass } from '../src/auth/account-export-pass.js';

describe('ограниченный проход очереди выгрузок', () => {
  it('обрабатывает уникальные ID по одному, после ошибки продолжает без повтора', async () => {
    const list = vi.fn(() => Promise.resolve(['a', 'a', 'b', 'c', 'd', 'outside'].map((id) => ({ id }))));
    const processOne = vi.fn((id: string) => {
      if (id === 'a') return Promise.reject(new Error('synthetic ambiguous commit'));
      if (id === 'b') return Promise.resolve('published' as const);
      if (id === 'c') return Promise.resolve('too-large' as const);
      return Promise.resolve('stale' as const);
    });
    const pass = makeAccountExportPass(list, processOne, 5);
    expect(await pass()).toEqual({ considered: 4, published: 1, skipped: 1, failed: 2 });
    expect(list).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledWith(5);
    expect(processOne.mock.calls).toEqual([['a'], ['b'], ['c'], ['d']]);
  });

  it('не запускает второй проход одновременно и разрешает следующий после отказа выборки', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<Array<{ id: string }>>((_, r) => { reject = r; });
    const list = vi.fn<() => Promise<Array<{ id: string }>>>()
      .mockImplementationOnce(() => pending).mockResolvedValue([]);
    const run = vi.fn(() => Promise.resolve('published' as const));
    const pass = makeAccountExportPass(list, run);
    const first = pass();
    expect(await pass()).toBeNull();
    const error = new Error('synthetic discovery failure');
    const result = expect(first).rejects.toBe(error);
    reject(error);
    await result;
    expect(await pass()).toEqual({ considered: 0, published: 0, skipped: 0, failed: 0 });
    expect(run).not.toHaveBeenCalled();
  });
});
