import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { schema } from '@blokum/db';
import { createBlock, createId, type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import { createTestDb, grantPlan, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

let phoneCounter = 0;

const binary: Parameters<request.Test['parse']>[0] = (res, callback) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

describe('D-04, D-06 · таблица ответов и выгрузка (ревью P11.7-3, В-8, В-9, М-6)', { timeout: 120_000 }, () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  const sentCodes: { phone: string; code: string }[] = [];

  const call = (cookie: string, method: 'post' | 'put' | 'get', url: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    return body === undefined ? r : r.send(body as object);
  };
  const open = (method: 'post' | 'put', url: string, body: unknown) => request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').send(body as object);

  async function login(plan: 'AUTHOR' | 'PRO' = 'PRO'): Promise<string> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7901${String(1000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    await grantPlan(db.db, plan);
    return ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
  }

  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => { sentCodes.push({ phone, code }); return Promise.resolve(); }) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  /** A project: a question «Любимый цвет?» with options «Красный» / «Синий», a text question «Ваш город», a saved variable «Очки». */
  async function project(cookie: string) {
    const created = (await call(cookie, 'post', '/projects', { title: 'Опрос' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    const color = createBlock('singleChoice');
    if (color.type !== 'singleChoice') throw new Error('тип');
    color.name = 'Любимый цвет?';
    const texts = ['Красный', 'Синий'];
    color.children.forEach((child, i) => {
      child.textLayer = { paragraphs: [{ kind: 'p', runs: [{ t: texts[i] ?? 'Другой' }] }] } as never;
    });
    const city = createBlock('textInput');
    city.name = 'Ваш город';
    doc.variables.push({ id: 'ochki_var', name: 'Очки', type: 'number', initial: 0, saveToAnswers: true } as never);
    doc.screens[0]!.blocks.push(color, city, createBlock('button'));
    await call(cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber)).expect(200);
    await call(cookie, 'post', `/projects/${created.id}/publish`).expect(200);
    const point = (await call(cookie, 'post', `/projects/${created.id}/access-points`, { label: 'Листовка у входа' }).expect(200)).body as { id: string };
    return { id: created.id, color: color.id, options: color.props.options.map((o) => o.id), city: city.id, point: point.id };
  }

  async function pass(p: Awaited<ReturnType<typeof project>>, option: number, town: string, extra: { point?: boolean; prize?: string } = {}) {
    const sid = ((await open('post', `/play/${p.id}/sessions`, {}).expect(201)).body as { sessionId: string }).sessionId;
    const answer = (blockId: string, value: unknown) => open('post', `/play/sessions/${sid}/answers`, { blockId, value, clientEventId: createId(12), clientTs: Date.now() }).expect((r) => expect(r.status).toBeLessThan(300));
    await answer(p.color, { kind: 'choice', optionIds: [p.options[option]!] });
    await answer(p.city, { kind: 'text', value: town });
    const values: object[] = [{ variableId: 'ochki_var', value: 10 }];
    if (extra.prize) values.push({ label: 'Приз', value: extra.prize });
    values.push({ label: 'Ходы', value: 7 });
    await open('post', `/play/sessions/${sid}/values`, { values, clientTs: 10_000 }).expect(200);
    if (extra.point) await db.db.update(schema.participantSessions).set({ accessPointId: p.point }).where(eq(schema.participantSessions.id, sid));
    return sid;
  }

  interface Page {
    items: Array<{ id: string; sourceLabel: string; cells: Record<string, string> }>;
    nextCursor: string | null;
    columns: Array<{ key: string; title: string; deviceReported: boolean }>;
    sources: Array<{ id: string; label: string }>;
  }

  it('D-04 · ответы и сохранённые переменные — по колонкам, значение — текстом варианта, источник — меткой точки; «Записать в ответы» с разными метками — разные колонки', async () => {
    const cookie = await login();
    const p = await project(cookie);
    const a = await pass(p, 0, 'Казань', { point: true, prize: 'Билет' });
    await pass(p, 1, 'Самара');
    const page = (await call(cookie, 'get', `/projects/${p.id}/responses`).expect(200)).body as Page;
    expect(page.columns.map((c) => c.title)).toEqual(['Любимый цвет?', 'Ваш город', 'Очки', 'Приз', 'Ходы']);
    expect(page.columns.filter((c) => c.deviceReported).map((c) => c.title)).toEqual(['Очки', 'Приз', 'Ходы']);
    expect(page.sources).toEqual(expect.arrayContaining([{ id: p.point, label: 'Листовка у входа', kind: 'LINK' }]));
    const row = page.items.find((r) => r.id === a)!;
    const cell = (title: string) => row.cells[page.columns.find((c) => c.title === title)!.key];
    expect(cell('Любимый цвет?')).toBe('Красный');
    expect(cell('Ваш город')).toBe('Казань');
    expect(cell('Очки')).toBe('10');
    expect(cell('Приз')).toBe('Билет');
    expect(cell('Ходы')).toBe('7');
    expect(row.sourceLabel).toBe('Листовка у входа');
    expect(page.items.find((r) => r.id !== a)!.sourceLabel).toBe('Прямая ссылка');
    // Карточка называет значение «Записать в ответы» его меткой.
    const detail = (await call(cookie, 'get', `/projects/${p.id}/responses/${a}`).expect(200)).body as { answers: Array<{ label: string; shown: string }> };
    expect(detail.answers.map((x) => `${x.label}=${x.shown}`)).toEqual(expect.arrayContaining(['Приз=Билет', 'Ходы=7', 'Любимый цвет?=Красный']));
  });

  it('D-04 · поиск по тексту ответа и по тексту варианта, фильтр по источнику; страницы не теряют прохождения, начатые в одну миллисекунду', async () => {
    const cookie = await login();
    const p = await project(cookie);
    const kazan = await pass(p, 0, 'Казань', { point: true });
    const samara = await pass(p, 1, 'Самара');
    const ids = async (query: string) => ((await call(cookie, 'get', `/projects/${p.id}/responses?${query}`).expect(200)).body as Page).items.map((r) => r.id);
    expect(await ids('q=казан')).toEqual([kazan]);
    expect(await ids('q=синий')).toEqual([samara]);
    expect(await ids(`q=${encodeURIComponent('100%')}`)).toEqual([]);
    expect(await ids(`source=${p.point}`)).toEqual([kazan]);
    expect(await ids('source=link')).toEqual([samara]);
    // Три прохождения с одним временем начала: по одному на страницу — все три, без повторов.
    const third = await pass(p, 0, 'Омск');
    await db.db.update(schema.participantSessions).set({ startedAt: new Date('2026-11-01T10:00:00Z') }).where(eq(schema.participantSessions.projectId, p.id));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = (await call(cookie, 'get', `/projects/${p.id}/responses?limit=1${cursor ? `&cursor=${cursor}` : ''}`).expect(200)).body as Page;
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual([kazan, samara, third].sort());
  });

  it('D-06 · CSV читается человеком: заголовки — тексты вопросов, значения — словами, статус, устройство и источник — по-русски', async () => {
    const cookie = await login();
    const p = await project(cookie);
    await pass(p, 0, 'Казань', { point: true, prize: 'Билет' });
    const res = await call(cookie, 'get', `/projects/${p.id}/responses/export.csv`).buffer(true).parse(binary).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const text = (res.body as Buffer).toString('utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const [header, row] = text.slice(1).split('\r\n');
    expect(header).toBe('Код прохождения,Статус,Начало (МСК),Завершение (МСК),"Длительность, с",Устройство,Источник,Баллы,Результат,Любимый цвет?,Ваш город,Очки (посчитано на устройстве),Приз (посчитано на устройстве),Ходы (посчитано на устройстве)');
    expect(row).toMatch(/,В процессе,\d\d\.\d\d\.\d{4} \d\d:\d\d:\d\d,,,Не определено,Листовка у входа,,,Красный,Казань,10,Билет,7$/);
    expect(text).not.toMatch(/optionIds|COMPLETED|IN_PROGRESS|PHONE|"kind"/);
  });

  it('D-06 · больше 2 000 прохождений — фоном: сразу файл не строится, задача готовит его пачками, файл скачивается; чужой не видит выгрузку', async () => {
    const cookie = await login();
    const p = await project(cookie);
    await pass(p, 1, 'Самара');
    const [one] = await db.db.select().from(schema.participantSessions).where(eq(schema.participantSessions.projectId, p.id));
    await db.db.execute(sql`INSERT INTO participant_sessions (id, project_id, version_id, status, started_at)
      SELECT 'mass' || g, ${p.id}, ${one!.versionId}, 'COMPLETED', now() - g * interval '1 second' FROM generate_series(1, 2100) g`);
    await db.db.execute(sql`INSERT INTO answers (id, session_id, block_id, source, value)
      SELECT 'ma' || g, 'mass' || g, ${p.city}, 'QUESTION', jsonb_build_object('kind', 'text', 'value', 'Город ' || g) FROM generate_series(1, 2100) g`);
    expect((await call(cookie, 'get', `/projects/${p.id}/responses/export.csv`).expect(409)).body.error.code).toBe('EXPORT_TOO_BIG');
    const job = (await call(cookie, 'post', `/projects/${p.id}/responses/exports`, { format: 'xlsx' }).expect(200)).body as { id: string; status: string };
    expect(['PENDING', 'RUNNING']).toContain(job.status);
    // Пока файл готовится, вторая выгрузка той же сборки не запускается.
    expect(((await call(cookie, 'post', `/projects/${p.id}/responses/exports`, { format: 'csv' }).expect(200)).body as { id: string }).id).toBe(job.id);
    let status = job.status;
    for (let i = 0; i < 100 && (status === 'PENDING' || status === 'RUNNING'); i++) {
      await new Promise((r) => setTimeout(r, 200));
      status = ((await call(cookie, 'get', `/projects/${p.id}/responses/exports/${job.id}`).expect(200)).body as { status: string }).status;
    }
    expect(status).toBe('READY');
    const other = await login();
    await call(other, 'get', `/projects/${p.id}/responses/exports/${job.id}/file`).expect(404);
    const file = await call(cookie, 'get', `/projects/${p.id}/responses/exports/${job.id}/file`).buffer(true).parse(binary).expect(200);
    const wb = new ExcelJS.Workbook();
    // ExcelJS types its Buffer without the generic of newer @types/node.
    await wb.xlsx.load(file.body as never);
    const ws = wb.getWorksheet('Ответы')!;
    expect(ws.rowCount).toBe(2102);
    expect(ws.getRow(1).getCell(11).value).toBe('Ваш город');
    const cities = new Set<string>();
    ws.eachRow((r, n) => { if (n > 1) cities.add(r.getCell(11).text); });
    expect(cities.has('Город 2100')).toBe(true);
    expect(cities.has('Самара')).toBe(true);
    expect(((await call(cookie, 'get', `/projects/${p.id}/responses/exports`).expect(200)).body as { jobs: Array<{ id: string; rows: number }> }).jobs[0]).toMatchObject({ id: job.id, rows: 2101 });
  });

  it('D-04 · P6.4: таблица на 10 000 прохождений открывается быстрее 1,5 с — и первая страница, и поиск', async () => {
    const cookie = await login();
    const p = await project(cookie);
    await pass(p, 0, 'Казань');
    const [one] = await db.db.select().from(schema.participantSessions).where(eq(schema.participantSessions.projectId, p.id));
    await db.db.execute(sql`INSERT INTO participant_sessions (id, project_id, version_id, status, started_at)
      SELECT 'big' || g, ${p.id}, ${one!.versionId}, 'COMPLETED', now() - g * interval '1 second' FROM generate_series(1, 10000) g`);
    await db.db.execute(sql`INSERT INTO answers (id, session_id, block_id, source, value)
      SELECT 'bc' || g, 'big' || g, ${p.city}, 'QUESTION', jsonb_build_object('kind', 'text', 'value', 'Город ' || g) FROM generate_series(1, 10000) g`);
    await db.db.execute(sql`INSERT INTO answers (id, session_id, block_id, source, value)
      SELECT 'bq' || g, 'big' || g, ${p.color}, 'QUESTION', jsonb_build_object('kind', 'choice', 'optionIds', jsonb_build_array(${p.options[1]!}::text)) FROM generate_series(1, 10000) g`);
    await db.db.execute(sql`ANALYZE answers`);
    await db.db.execute(sql`ANALYZE participant_sessions`);
    for (const query of ['limit=50', 'limit=50&q=казан', 'limit=50&q=синий']) {
      const started = performance.now();
      const page = (await call(cookie, 'get', `/projects/${p.id}/responses?${query}`).expect(200)).body as Page;
      expect(performance.now() - started, query).toBeLessThan(1500);
      expect(page.items.length).toBeGreaterThan(0);
    }
  });

  it('D-06 · М-6: тариф без XLSX — кнопки XLSX нет, а запрос получает понятный отказ, а не файл с ошибкой', async () => {
    const cookie = await login('AUTHOR');
    const p = await project(cookie);
    expect(((await call(cookie, 'get', `/projects/${p.id}/responses/exports`).expect(200)).body as { formats: string[] }).formats).toEqual(['csv']);
    const refused = await call(cookie, 'post', `/projects/${p.id}/responses/exports`, { format: 'xlsx' }).expect(402);
    expect(refused.body.error.message).toMatch(/XLSX недоступна/);
    await call(cookie, 'post', `/projects/${p.id}/responses/exports`, { format: 'pdf' }).expect(400);
  });
});
