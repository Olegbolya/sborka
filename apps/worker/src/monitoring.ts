import { type Alerts, type Logger, type StatFs, checkDisks } from '@blokum/observability';

/**
 * Periodic free-space check of the data and system partitions (alert above 80 %, docs/02-ARCHITECTURE.md §9).
 * Runs once immediately, then every `intervalMs`. Errors are logged, never thrown.
 */
export function startDiskWatch(opts: {
  paths: string[];
  alerts: Alerts;
  logger: Pick<Logger, 'info' | 'warn'>;
  intervalMs: number;
  statfs?: StatFs;
}): { check(): Promise<void>; stop(): void } {
  const check = async (): Promise<void> => {
    try {
      const results = await checkDisks(opts.paths, opts.alerts, { statfs: opts.statfs });
      opts.logger.info({ disks: results }, 'проверка диска');
    } catch (e) {
      opts.logger.warn({ err: e }, 'Не удалось проверить место на диске');
    }
  };
  const timer = setInterval(() => void check(), opts.intervalMs);
  timer.unref();
  void check();
  return { check, stop: () => clearInterval(timer) };
}

/** Review P11.7-3, В-4 · the nightly copy (03:20) older than this is a missing copy: a day and two hours for a slow night. */
export const BACKUP_MAX_AGE_MS = 26 * 3_600_000;

/**
 * Review P11.7-3, В-4 · `02-ARCHITECTURE.md` §9: the administrator hears when the nightly copy of the database was not made — the cron
 * job of `infra/backup.sh` itself only writes to its log. The newest `blokum-*.dump.age` in `BACKUP_DIR` is looked at once an hour.
 */
export function startBackupWatch(opts: {
  dir: string | null;
  alerts: Alerts;
  logger: Pick<Logger, 'info' | 'warn'>;
  intervalMs: number;
  now?: () => number;
  list?: (dir: string) => Promise<Array<{ name: string; mtimeMs: number }>>;
}): { check(): Promise<void>; stop(): void } {
  const now = opts.now ?? Date.now;
  const list =
    opts.list ??
    (async (dir: string) => {
      const { readdir, stat } = await import('node:fs/promises');
      const names = (await readdir(dir)).filter((n) => /^blokum-.*\.dump\.age$/.test(n));
      return Promise.all(names.map(async (name) => ({ name, mtimeMs: (await stat(`${dir}/${name}`)).mtimeMs })));
    });
  const check = async (): Promise<void> => {
    if (!opts.dir) return;
    try {
      const files = await list(opts.dir);
      const newest = files.reduce<{ name: string; mtimeMs: number } | null>((a, f) => (a && a.mtimeMs >= f.mtimeMs ? a : f), null);
      const age = newest ? now() - newest.mtimeMs : Infinity;
      if (age > BACKUP_MAX_AGE_MS) {
        const hours = Number.isFinite(age) ? `${Math.round(age / 3_600_000)} ч назад (${newest!.name})` : 'ни одной копии нет';
        await opts.alerts.raise('backup-missing', 'Ночная копия базы не сделана', `Последняя копия — ${hours}. Журнал: ~/logs/backup.log на сервере.`, 'critical');
      }
    } catch (e) {
      opts.logger.warn({ err: e }, 'Не удалось проверить резервные копии');
      await opts.alerts.raise('backup-unreadable', 'Не удалось проверить резервные копии', `Папка ${opts.dir} не читается.`, 'warning');
    }
  };
  const timer = setInterval(() => void check(), opts.intervalMs);
  timer.unref();
  void check();
  return { check, stop: () => clearInterval(timer) };
}
