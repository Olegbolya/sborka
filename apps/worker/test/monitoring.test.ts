import { type Alert, Alerts } from '@blokum/observability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBackupWatch, startDiskWatch } from '../src/monitoring.js';

const statfsAt = (pct: () => number) => () =>
  Promise.resolve({ blocks: 1000, bfree: 1000 - pct() * 10, bavail: 1000 - pct() * 10, bsize: 4096 });

describe('контроль диска в воркере', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('проверяет сразу и по расписанию; тревога при заполнении выше 80 %', async () => {
    vi.useFakeTimers();
    let pct = 50;
    const sent: Alert[] = [];
    const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
    const logger = { info: vi.fn(), warn: vi.fn() };
    const watch = startDiskWatch({ paths: ['/srv/blokum'], alerts, logger, intervalMs: 600_000, statfs: statfsAt(() => pct) });
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(0);
    pct = 86;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe('Диск заполнен на 86 %');
    watch.stop();
  });

  it('ошибка чтения диска логируется и не роняет воркер', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const watch = startDiskWatch({
      paths: ['/x'],
      alerts: new Alerts({ channels: [] }),
      logger,
      intervalMs: 600_000,
      statfs: () => Promise.reject(new Error('нет раздела')),
    });
    await watch.check();
    expect(logger.warn).toHaveBeenCalled();
    watch.stop();
  });
});

describe('P0.6 · тревога о ночной копии базы (ревью P11.7-3, В-4)', () => {
  const make = (files: Array<{ name: string; mtimeMs: number }>, now: number) => {
    const sent: Alert[] = [];
    const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
    const watch = startBackupWatch({ dir: '/srv/blokum/backups', alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => now, list: () => Promise.resolve(files) });
    return { sent, watch };
  };
  const NOW = Date.parse('2026-11-24T12:00:00Z');

  it('P0.6 · свежая копия (сегодня ночью) — тихо; копии старше 26 часов или нет совсем — тревога', async () => {
    const fresh = make([{ name: 'blokum-20261124-032001.dump.age', mtimeMs: NOW - 9 * 3_600_000 }, { name: 'blokum-20261123-032001.dump.age', mtimeMs: NOW - 33 * 3_600_000 }], NOW);
    await fresh.watch.check();
    expect(fresh.sent).toHaveLength(0);
    fresh.watch.stop();

    const stale = make([{ name: 'blokum-20261123-032001.dump.age', mtimeMs: NOW - 33 * 3_600_000 }], NOW);
    await stale.watch.check();
    expect(stale.sent[0]?.title).toBe('Ночная копия базы не сделана');
    expect(stale.sent[0]?.details).toContain('33 ч назад');
    stale.watch.stop();

    const none = make([], NOW);
    await none.watch.check();
    expect(none.sent[0]?.details).toContain('ни одной копии нет');
    none.watch.stop();
  });

  it('P0.6 · папка копий не задана — проверка выключена', async () => {
    const sent: Alert[] = [];
    const watch = startBackupWatch({ dir: null, alerts: new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] }), logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, list: () => Promise.resolve([]) });
    await watch.check();
    expect(sent).toHaveLength(0);
    watch.stop();
  });
});
