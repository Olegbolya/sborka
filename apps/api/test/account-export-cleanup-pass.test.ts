import { describe, expect, it, vi } from 'vitest';
import { makeAccountExportCleanupPass } from '../src/auth/account-export-cleanup-pass.js';

describe('ограниченный проход уборки выгрузок', () => {
  const first = { jobId: 'old-000000000001', generation: 1 };
  const second = { jobId: 'old-000000000001', generation: 2 };
  const tail = { jobId: 'old-000000000002', generation: 1 };

  it('после отказов продвигается дальше и повторяет их только на следующем круге', async () => {
    const list = vi.fn<(limit: number, after?: typeof first) => Promise<Array<typeof first>>>()
      .mockResolvedValueOnce([first, second])
      .mockResolvedValueOnce([tail])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([first, second]);
    const clean = vi.fn<(id: string, generation: number) => Promise<'removed' | 'protected' | 'empty'>>()
      .mockRejectedValueOnce(new Error('synthetic IO error'))
      .mockResolvedValueOnce('protected')
      .mockResolvedValueOnce('removed')
      .mockResolvedValue('empty');
    const sweep = makeAccountExportCleanupPass(list, clean, 2);
    expect(await sweep()).toEqual({ considered: 2, removed: 0, protected: 1, empty: 0, failed: 1 });
    expect(await sweep()).toMatchObject({ removed: 1 });
    expect(await sweep()).toMatchObject({ considered: 0 });
    expect(await sweep()).toMatchObject({ empty: 2 });
    expect(list.mock.calls).toEqual([[2, undefined], [2, second], [2, tail], [2, undefined]]);
    expect(clean.mock.calls).toEqual([
      [first.jobId, 1], [second.jobId, 2], [tail.jobId, 1], [first.jobId, 1], [second.jobId, 2],
    ]);
  });

  it('не пропускает необработанный хвост при остановке и не запускает параллельный проход', async () => {
    const stop = new AbortController();
    const list = vi.fn<(limit: number, after?: typeof first) => Promise<Array<typeof first>>>()
      .mockResolvedValueOnce([first, second]).mockResolvedValueOnce([second]);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const clean = vi.fn(async (): Promise<'removed'> => {
      await pending;
      return 'removed';
    });
    const sweep = makeAccountExportCleanupPass(list, clean, 2);
    const active = sweep(stop.signal);
    await vi.waitFor(() => expect(clean).toHaveBeenCalledOnce());
    expect(await sweep()).toBeNull();
    stop.abort();
    release();
    expect(await active).toMatchObject({ considered: 1, removed: 1 });
    expect(await sweep(stop.signal)).toBeNull();
    expect(await sweep()).toMatchObject({ considered: 1, removed: 1 });
    expect(list.mock.calls).toEqual([[2, undefined], [2, first]]);
  });
});
