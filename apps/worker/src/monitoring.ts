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

type Copy = { name: string; mtimeMs: number };

const newestOf = (files: Copy[]): Copy | null => files.reduce<Copy | null>((a, f) => (a && a.mtimeMs >= f.mtimeMs ? a : f), null);

/**
 * Review P11.7-3, В-4 · `02-ARCHITECTURE.md` §9: the administrator hears when the nightly copy of the database was not made — the cron
 * job of `infra/backup.sh` itself only writes to its log. Once an hour we look for the newest dump with both nonempty sidecar files.
 * P0.7 (N-03, review P11.7-3 В-5) · the same for the nightly copy of the media (`infra/backup-media.sh`): the newest finished
 * snapshot `BACKUP_DIR/media/media-*` (the one with its MANIFEST.sha256).
 * ADR-185 · the second copy on the owner's spare server: `infra/backup-offsite.sh` marks every sent copy in
 * `BACKUP_DIR/offsite/last-ok`. No `offsite` folder — the spare server is not set up, nothing to watch.
 */
export function startBackupWatch(opts: {
  dir: string | null;
  alerts: Alerts;
  logger: Pick<Logger, 'info' | 'warn'>;
  intervalMs: number;
  now?: () => number;
  list?: (dir: string) => Promise<Copy[]>;
  listMedia?: (dir: string) => Promise<Copy[]>;
  /** `null` — the spare server is not set up; `[]` — set up, but not a single copy was sent. */
  listOffsite?: (dir: string) => Promise<Copy[] | null>;
}): { check(): Promise<void>; stop(): void } {
  const now = opts.now ?? Date.now;
  const list =
    opts.list ??
    (async (dir: string) => {
      const { readdir, stat } = await import('node:fs/promises');
      const names = (await readdir(dir)).filter((n) => /^blokum-.*\.dump\.age$/.test(n));
      const done = await Promise.all(names.map(async (name) => {
        const path = `${dir}/${name}`;
        try {
          const [dump, checksum, counts] = await Promise.all([stat(path), stat(`${path}.sha256`), stat(`${path}.counts`)]);
          if (![dump, checksum, counts].every((file) => file.isFile() && file.size > 0)) return null;
          return { name, mtimeMs: dump.mtimeMs };
        } catch (e) {
          // A writer or retention job may publish or remove the set during this scan.
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw e;
        }
      }));
      return done.filter((c): c is Copy => c !== null);
    });
  const listMedia =
    opts.listMedia ??
    (async (dir: string) => {
      const { readdir, stat } = await import('node:fs/promises');
      let names: string[];
      try {
        names = (await readdir(`${dir}/media`)).filter((n) => /^media-\d{8}-\d{6}$/.test(n));
      } catch (e) {
        // No folder yet — not a single copy of the media was made.
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
      const done = await Promise.all(
        names.map(async (name) => {
          try {
            return { name, mtimeMs: (await stat(`${dir}/media/${name}/MANIFEST.sha256`)).mtimeMs };
          } catch {
            return null;
          }
        }),
      );
      return done.filter((c): c is Copy => c !== null);
    });
  const listOffsite = async (dir: string, complete: Copy[]): Promise<Copy[] | null> => {
    const { readFile, stat } = await import('node:fs/promises');
    try {
      await stat(`${dir}/offsite`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    try {
      const file = `${dir}/offsite/last-ok`;
      const [st, name] = await Promise.all([stat(file), readFile(file, 'utf8')]);
      // A successful retry updates last-ok, not the age of the encrypted
      // dump. Match the already scanned complete set, never a path from the marker.
      const sent = complete.find((copy) => copy.name === name.trim());
      return sent ? [{ name: sent.name, mtimeMs: Math.min(sent.mtimeMs, st.mtimeMs) }] : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  };
  const late = (files: Copy[]): string | null => {
    const newest = newestOf(files);
    const age = newest ? now() - newest.mtimeMs : Infinity;
    if (age <= BACKUP_MAX_AGE_MS) return null;
    return Number.isFinite(age) ? `${Math.round(age / 3_600_000)} ч назад (${newest!.name})` : 'ни одной копии нет';
  };
  const check = async (): Promise<void> => {
    if (!opts.dir) return;
    try {
      const complete = await list(opts.dir);
      const db = late(complete);
      if (db) await opts.alerts.raise('backup-missing', 'Ночная копия базы не сделана', `Последняя копия — ${db}. Журнал: ~/logs/backup.log на сервере.`, 'critical');
      const media = late(await listMedia(opts.dir));
      if (media)
        await opts.alerts.raise(
          'backup-media-missing',
          'Ночная копия медиа не сделана',
          `Последняя копия — ${media}. Журнал: ~/logs/backup.log на сервере. Если копий нет совсем — один раз запустить на сервере sudo bash /home/deploy/blokum/setup/infra/server-setup.sh (ставит rsync и задание копии медиа).`,
          'critical',
        );
      const sent = opts.listOffsite ? await opts.listOffsite(opts.dir) : await listOffsite(opts.dir, complete);
      const offsite = sent && late(sent);
      if (offsite)
        await opts.alerts.raise(
          'backup-offsite-missing',
          'Копия базы не ушла на запасной сервер',
          `Последняя отправленная копия — ${offsite}. Журнал: ~/logs/backup.log на сервере. Проверить приём: Actions → «Запасной сервер для копий» → режим check.`,
          'critical',
        );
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
