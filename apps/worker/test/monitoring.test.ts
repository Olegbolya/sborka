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
  const make = (files: Array<{ name: string; mtimeMs: number }>, now: number, media: Array<{ name: string; mtimeMs: number }> = [{ name: 'media-20261124-035001', mtimeMs: now - 8 * 3_600_000 }]) => {
    const sent: Alert[] = [];
    const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
    const watch = startBackupWatch({ dir: '/srv/blokum/backups', alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => now, list: () => Promise.resolve(files), listMedia: () => Promise.resolve(media) });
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

  it('N-03 · В5 · свежий дамп учитывается только с двумя непустыми sidecar-файлами', async () => {
    const { mkdtemp, writeFile, rm, utimes } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(`${tmpdir()}/blokum-db-backups-`);
    const fresh = Date.now();
    const newest = `${dir}/blokum-20261205-032002.dump.age`;
    const oldest = `${dir}/blokum-20261203-032001.dump.age`;
    const counts = 'users=1\nprojects=0\nproject_versions=0\nparticipant_sessions=0\nanswers=0\nmedia=0\naudit_log=0\nmoderation_actions=0\n';
    const look = async (): Promise<Alert['details'][]> => {
      const sent: Alert[] = [];
      const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
      const watch = startBackupWatch({ dir, alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => fresh,
        listMedia: () => Promise.resolve([{ name: 'media-test', mtimeMs: fresh }]) });
      try {
        await watch.check();
        return sent.map((a) => a.details);
      } finally {
        watch.stop();
      }
    };
    try {
      await writeFile(oldest, 'old dump');
      await writeFile(`${oldest}.sha256`, 'old digest');
      await writeFile(`${oldest}.counts`, counts);
      const old = new Date(fresh - 33 * 3_600_000);
      await utimes(oldest, old, old);
      await writeFile(newest, 'new dump');
      expect(await look()).toEqual([expect.stringContaining('blokum-20261203-032001.dump.age')]);
      await writeFile(`${newest}.sha256`, 'new digest');
      expect(await look()).toEqual([expect.stringContaining('33 ч назад')]);
      await writeFile(`${newest}.counts`, '');
      expect(await look()).toEqual([expect.stringContaining('33 ч назад')]);
      await writeFile(`${newest}.counts`, counts);
      expect(await look()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('N-03 · P0.7 · копия медиа: свежий снимок — тихо; снимок старше 26 часов или ни одного — тревога (ревью P11.7-3, В-5)', async () => {
    const db = [{ name: 'blokum-20261124-032001.dump.age', mtimeMs: NOW - 9 * 3_600_000 }];
    const fresh = make(db, NOW);
    await fresh.watch.check();
    expect(fresh.sent).toHaveLength(0);
    fresh.watch.stop();

    const stale = make(db, NOW, [{ name: 'media-20261123-035001', mtimeMs: NOW - 32 * 3_600_000 }]);
    await stale.watch.check();
    expect(stale.sent.map((a) => a.title)).toEqual(['Ночная копия медиа не сделана']);
    expect(stale.sent[0]?.details).toContain('32 ч назад (media-20261123-035001)');
    stale.watch.stop();

    const none = make(db, NOW, []);
    await none.watch.check();
    expect(none.sent[0]?.details).toContain('ни одной копии нет');
    expect(none.sent[0]?.details).toContain('server-setup.sh');
    none.watch.stop();
  });

  it('N-03 · P0.7 · снимки медиа читаются с диска: недоделанный снимок без MANIFEST не считается копией', async () => {
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(`${tmpdir()}/blokum-backups-`);
    const fresh = Date.now();
    // Each look gets its own channel: one alert of a kind is not repeated within its quiet period.
    const look = async (): Promise<string[]> => {
      const sent: Alert[] = [];
      const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
      const watch = startBackupWatch({ dir, alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => fresh, list: () => Promise.resolve([{ name: 'blokum-x.dump.age', mtimeMs: fresh }]) });
      await watch.check();
      watch.stop();
      return sent.map((a) => a.title);
    };
    expect(await look()).toEqual(['Ночная копия медиа не сделана']);
    await mkdir(`${dir}/media/media-20261124-035001/files`, { recursive: true });
    expect(await look()).toEqual(['Ночная копия медиа не сделана']);
    await writeFile(`${dir}/media/media-20261124-035001/MANIFEST.sha256`, '');
    expect(await look()).toEqual([]);
  });

  it('N-03 · P0.7 · вторая копия на запасном сервере: отправлена сегодня — тихо; давно или ни разу — тревога; не настроена — тихо (ADR-185)', async () => {
    const db = [{ name: 'blokum-20261124-032001.dump.age', mtimeMs: NOW - 9 * 3_600_000 }];
    const media = [{ name: 'media-20261124-035001', mtimeMs: NOW - 8 * 3_600_000 }];
    const run = async (sentCopies: Array<{ name: string; mtimeMs: number }> | null): Promise<Alert[]> => {
      const sent: Alert[] = [];
      const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
      const watch = startBackupWatch({ dir: '/srv/blokum/backups', alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => NOW, list: () => Promise.resolve(db), listMedia: () => Promise.resolve(media), listOffsite: () => Promise.resolve(sentCopies) });
      await watch.check();
      watch.stop();
      return sent;
    };
    expect(await run(null)).toHaveLength(0);
    expect(await run([{ name: 'blokum-20261124-032001.dump.age', mtimeMs: NOW - 9 * 3_600_000 }])).toHaveLength(0);
    const stale = await run([{ name: 'blokum-20261122-032001.dump.age', mtimeMs: NOW - 57 * 3_600_000 }]);
    expect(stale.map((a) => a.title)).toEqual(['Копия базы не ушла на запасной сервер']);
    expect(stale[0]?.details).toContain('57 ч назад (blokum-20261122-032001.dump.age)');
    const never = await run([]);
    expect(never[0]?.details).toContain('ни одной копии нет');
  });

  it('N-03 · P0.7 · свежая отметка не скрывает пересылку старого или неполного дампа', async () => {
    const { mkdtemp, mkdir, writeFile, utimes, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(`${tmpdir()}/blokum-offsite-`);
    const fresh = Date.now();
    const old = 'blokum-20261204-032001.dump.age';
    const current = 'blokum-20261205-032001.dump.age';
    const look = async (): Promise<string[]> => {
      const sent: Alert[] = [];
      const alerts = new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] });
      const watch = startBackupWatch({
        dir, alerts, logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, now: () => fresh,
        listMedia: () => Promise.resolve([{ name: 'media-x', mtimeMs: fresh }]),
      });
      try {
        await watch.check();
        return sent.map((a) => `${a.title}: ${a.details}`);
      } finally { watch.stop(); }
    };
    try {
      for (const name of [old, current]) {
        for (const suffix of ['', '.sha256', '.counts']) await writeFile(`${dir}/${name}${suffix}`, 'fixture');
      }
      const stale = new Date(fresh - 33.25 * 3_600_000);
      await utimes(`${dir}/${old}`, stale, stale);
      expect(await look()).toEqual([]);
      await mkdir(`${dir}/offsite`);
      expect(await look()).toEqual([expect.stringContaining('Последняя отправленная копия — ни одной копии нет')]);
      const marker = `${dir}/offsite/last-ok`;
      await writeFile(marker, old + '\n');
      // Alert redaction may mask timestamp digits in the filename; assert the alert and age.
      expect(await look()).toEqual([expect.stringContaining('Копия базы не ушла на запасной сервер: Последняя отправленная копия — 33 ч назад')]);
      await writeFile(marker, current + '\n');
      expect(await look()).toEqual([]);
      await rm(`${dir}/${current}.counts`);
      // A stale local copy is then also reported; no external success is claimed.
      expect(await look()).toEqual(expect.arrayContaining([
        expect.stringContaining('Копия базы не ушла на запасной сервер'),
      ]));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('P0.6 · папка копий не задана — проверка выключена', async () => {
    const sent: Alert[] = [];
    const watch = startBackupWatch({ dir: null, alerts: new Alerts({ channels: [{ name: 't', send: (a) => (sent.push(a), Promise.resolve()) }] }), logger: { info: vi.fn(), warn: vi.fn() }, intervalMs: 3_600_000, list: () => Promise.resolve([]) });
    await watch.check();
    expect(sent).toHaveLength(0);
    watch.stop();
  });
});
