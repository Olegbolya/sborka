import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import ExcelJS from 'exceljs';
import { DB } from '../tokens.js';
import { fail } from '../admin/errors.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { ResponsesService } from './responses.service.js';
import { DEVICE_RU, STATUS_RU } from './response-columns.js';
import { EXPORTS_DIR } from './projects.tokens.js';

export type ExportFormat = 'csv' | 'xlsx';

/** Up to this many passages the file is built while the creator waits; a bigger export goes to the background (D-06). */
export const EXPORT_NOW_MAX = 2_000;
/** Passages read from the database at a time: memory stays flat, and no query has more parameters than PostgreSQL allows. */
const BATCH = 500;
/** A ready file is kept this long, then removed. */
const KEEP_MS = 24 * 3_600_000;

export interface ExportJob {
  id: string;
  format: ExportFormat;
  status: 'PENDING' | 'RUNNING' | 'READY' | 'FAILED';
  rows: number;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** RN-02 · the mark on a column whose values the device of the participant reported. */
export const DEVICE_NOTE = ' (посчитано на устройстве)';

const FIXED = ['Код прохождения', 'Статус', 'Начало (МСК)', 'Завершение (МСК)', 'Длительность, с', 'Устройство', 'Источник', 'Баллы', 'Результат'];

const moscow = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const when = (d: Date | null): string => (d ? moscow.format(d).replace(',', '') : '');

/**
 * D-06 · the export of answers (review P11.7-3, В-9): columns by the text of the question, values as a person reads them, status,
 * device and source in Russian, one column per «Записать в ответы» label. Passages are read in batches of 500 and written straight
 * to a file, so a project with a hundred thousand passages costs no more memory than one with a hundred. Up to 2 000 passages the
 * file is ready at once; a bigger one is built in the background and waits on the «Экспорт» tab for a day.
 */
@Injectable()
export class ExportService implements OnModuleInit, OnModuleDestroy {
  /** One background export at a time per API process: a big file does not slow down everyone else's answers. */
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly responses: ResponsesService,
    private readonly entitlements: EntitlementsService,
    @Inject(EXPORTS_DIR) private readonly dir: string,
  ) {}

  /** An export that was being built when the API stopped will not finish: it is marked failed, so the creator can start it again. */
  onModuleInit(): void {
    // Not awaited: the API starts even while the database is away (the health check then says so).
    void Promise.resolve()
      .then(() =>
        this.db
          .update(schema.responseExports)
          .set({ status: 'FAILED', error: 'Выгрузку прервал перезапуск сервера. Запустите её снова.', finishedAt: new Date() })
          .where(inArray(schema.responseExports.status, ['PENDING', 'RUNNING'])),
      )
      .catch(() => undefined);
    if (process.env.NODE_ENV !== 'production') return;
    this.timer = setInterval(() => void this.removeOld().catch(() => undefined), 3_600_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 04-TARIFFS §2: «Экспорт ответов» — нет / CSV / CSV + XLSX. */
  async assertFormat(userId: string, projectId: string, format: ExportFormat): Promise<void> {
    const { plan } = await this.entitlements.limitsOfProject(userId, projectId);
    if (!plan.limits.exportFormats.includes(format)) throw fail(402, 'PLAN_LIMIT', `Выгрузка ответов в ${format.toUpperCase()} недоступна на тарифе «${plan.title}».`);
  }

  /** The formats the plan of the project allows: the tab shows only those buttons (review P11.7-3, М-6). */
  async formats(userId: string, projectId: string): Promise<{ formats: ExportFormat[]; jobs: ExportJob[] }> {
    await this.responses.assertProjectOwner(userId, projectId);
    const { plan } = await this.entitlements.limitsOfProject(userId, projectId);
    const jobs = await this.db
      .select()
      .from(schema.responseExports)
      .where(and(eq(schema.responseExports.projectId, projectId), eq(schema.responseExports.userId, userId)))
      .orderBy(desc(schema.responseExports.createdAt))
      .limit(5);
    return { formats: (['csv', 'xlsx'] as const).filter((f) => plan.limits.exportFormats.includes(f)), jobs: jobs.map(toJob) };
  }

  /** Builds the file right away when it is small; returns its path. A big one is refused with a hint to start it in the background. */
  async buildNow(userId: string, projectId: string, format: ExportFormat): Promise<string> {
    await this.responses.assertProjectOwner(userId, projectId);
    await this.assertFormat(userId, projectId, format);
    if ((await this.responses.countRows(projectId)) > EXPORT_NOW_MAX) throw fail(409, 'EXPORT_TOO_BIG', 'Ответов много: запустите выгрузку на вкладке «Экспорт», файл подготовится в фоне.');
    const file = join(this.dir, `now-${projectId}-${Date.now()}-${Math.random().toString(36).slice(2)}.${format}`);
    await this.write(projectId, format, file);
    return file;
  }

  /** Starts an export: a small one is ready in the answer, a big one is queued. An export of this project already going is returned. */
  async start(userId: string, projectId: string, raw: unknown): Promise<ExportJob> {
    await this.responses.assertProjectOwner(userId, projectId);
    if (raw !== 'csv' && raw !== 'xlsx') throw fail(400, 'INVALID_FORMAT', 'Формат выгрузки — CSV или XLSX');
    const format: ExportFormat = raw;
    await this.assertFormat(userId, projectId, format);
    const [going] = await this.db
      .select()
      .from(schema.responseExports)
      .where(and(eq(schema.responseExports.projectId, projectId), inArray(schema.responseExports.status, ['PENDING', 'RUNNING'])))
      .limit(1);
    if (going) return toJob(going);
    const [job] = await this.db.insert(schema.responseExports).values({ projectId, userId, format }).returning();
    if ((await this.responses.countRows(projectId)) <= EXPORT_NOW_MAX) {
      await this.run(job!.id);
    } else {
      this.chain = this.chain.then(() => this.run(job!.id)).catch(() => undefined);
    }
    return this.job(userId, projectId, job!.id);
  }

  async job(userId: string, projectId: string, id: string): Promise<ExportJob> {
    const [row] = await this.db
      .select()
      .from(schema.responseExports)
      .where(and(eq(schema.responseExports.id, id), eq(schema.responseExports.projectId, projectId), eq(schema.responseExports.userId, userId)));
    if (!row) throw fail(404, 'NOT_FOUND', 'Выгрузка не найдена');
    return toJob(row);
  }

  /** The path of a ready file and the name it is downloaded under. */
  async fileOf(userId: string, projectId: string, id: string): Promise<{ path: string; name: string }> {
    const job = await this.job(userId, projectId, id);
    if (job.status !== 'READY') throw fail(409, 'EXPORT_NOT_READY', 'Файл ещё не готов');
    const path = this.pathOf(id, job.format);
    if (!(await stat(path).catch(() => null)) || Date.now() - (job.finishedAt?.getTime() ?? 0) > KEEP_MS) throw fail(410, 'EXPORT_EXPIRED', 'Файл уже удалён: он хранится сутки. Запустите выгрузку снова.');
    return { path, name: `otvety-${projectId}.${job.format}` };
  }

  /** Files and records of exports older than a day are removed (hourly in production). */
  async removeOld(now = Date.now()): Promise<void> {
    const old = await this.db.delete(schema.responseExports).where(lt(schema.responseExports.createdAt, new Date(now - KEEP_MS))).returning();
    for (const row of old) await rm(this.pathOf(row.id, row.format as ExportFormat), { force: true });
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (name.startsWith('now-')) {
        const info = await stat(join(this.dir, name)).catch(() => null);
        if (info && now - info.mtimeMs > 3_600_000) await rm(join(this.dir, name), { force: true });
      }
    }
  }

  private pathOf(id: string, format: ExportFormat): string {
    return join(this.dir, `${id}.${format}`);
  }

  private async run(id: string): Promise<void> {
    const [row] = await this.db.update(schema.responseExports).set({ status: 'RUNNING' }).where(eq(schema.responseExports.id, id)).returning();
    if (!row) return;
    try {
      const rows = await this.write(row.projectId, row.format as ExportFormat, this.pathOf(id, row.format as ExportFormat));
      await this.db.update(schema.responseExports).set({ status: 'READY', rows, finishedAt: new Date() }).where(eq(schema.responseExports.id, id));
    } catch {
      await rm(this.pathOf(id, row.format as ExportFormat), { force: true });
      await this.db.update(schema.responseExports).set({ status: 'FAILED', error: 'Не удалось собрать файл. Попробуйте ещё раз.', finishedAt: new Date() }).where(eq(schema.responseExports.id, id));
    }
  }

  /** Writes the whole file batch by batch; returns the number of passages in it. */
  private async write(projectId: string, format: ExportFormat, file: string): Promise<number> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const names = await this.responses.namesOfProject(projectId);
    const [columns, sources] = await Promise.all([this.responses.columnsOfProject(projectId, names), this.responses.sourcesOf(projectId)]);
    const header = [...FIXED, ...columns.map((c) => c.title + (c.deviceReported ? DEVICE_NOTE : ''))];
    const sink = format === 'csv' ? csvSink(file) : xlsxSink(file);
    let count = 0;
    try {
      await sink.add(header);
      let cursor: string | undefined;
      do {
        const page = await this.responses.rowsPage(projectId, { cursor }, BATCH, names, sources);
        for (const r of page.items) {
          await sink.add([
            r.id,
            STATUS_RU[r.status] ?? r.status,
            when(r.startedAt),
            when(r.completedAt),
            r.durationMs === null ? '' : String(Math.round(r.durationMs / 1000)),
            DEVICE_RU[r.deviceType] ?? r.deviceType,
            r.sourceLabel,
            r.score === null ? '' : String(r.score),
            r.resultKey ?? '',
            ...columns.map((c) => r.cells[c.key] ?? ''),
          ]);
          count++;
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      await sink.close();
    } catch (e) {
      await sink.close().catch(() => undefined);
      await rm(file, { force: true });
      throw e;
    }
    return count;
  }
}

function toJob(row: typeof schema.responseExports.$inferSelect): ExportJob {
  return { id: row.id, format: row.format as ExportFormat, status: row.status as ExportJob['status'], rows: row.rows, error: row.error, createdAt: row.createdAt, finishedAt: row.finishedAt };
}

interface Sink {
  add(cells: string[]): Promise<void>;
  close(): Promise<void>;
}

/** CSV in UTF-8 with BOM (Excel opens it in Russian), rows end with CRLF. */
function csvSink(file: string): Sink {
  const out = createWriteStream(file, { mode: 0o600 });
  out.write('﻿');
  let first = true;
  return {
    async add(cells) {
      const line = (first ? '' : '\r\n') + cells.map(csvEscape).join(',');
      first = false;
      if (!out.write(line)) await once(out, 'drain');
    },
    async close() {
      out.end();
      await once(out, 'finish');
    },
  };
}

/** XLSX written by the streaming writer of ExcelJS: rows go to the file as they come. Numbers stay numbers. */
function xlsxSink(file: string): Sink {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: false, useSharedStrings: false });
  const ws = wb.addWorksheet('Ответы');
  let first = true;
  return {
    add(cells) {
      ws.addRow(first ? cells : cells.map(xlsxCell)).commit();
      first = false;
      return Promise.resolve();
    },
    async close() {
      ws.commit();
      await wb.commit();
    },
  };
}

/** A cell of XLSX is text or a number, never a formula: the text needs no apostrophe there. */
function xlsxCell(val: string): string | number {
  return /^-?\d{1,15}$/.test(val) ? Number(val) : val;
}

/**
 * ASVS V5.3 · CWE-1236 · a cell that starts with = + - @ (or a tab / carriage return) is read by Excel and LibreOffice as a formula: a
 * participant could type `=HYPERLINK(…)` and it would run on the creator's computer. Such a cell gets a leading apostrophe — the
 * spreadsheet shows the text as typed. Plain numbers like «-5» stay numbers.
 */
export function neutralizeFormula(val: string): string {
  if (/^-?\d+([.,]\d+)?$/.test(val)) return val;
  return /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
}

function csvEscape(raw: string): string {
  const val = neutralizeFormula(raw);
  if (val.includes(',') || val.includes('"') || val.includes('\n') || val.includes('\r')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}
