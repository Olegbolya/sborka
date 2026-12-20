import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb, schema } from '@blokum/db';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { API_PREFIX } from '../src/app.js';
import { SessionService } from '../src/auth/session.service.js';
import { createTestDb, startTestApp, testConfig, type TestApp } from './helpers.js';

it('проверяет закрытые HTTP-маршруты выгрузки, защиту и прежнее скачивание', async () => {
  const db = await createTestDb();
  const handle = createDb(db.url);
  let app: TestApp | undefined;
  let temp: string | undefined;
  try {
    temp = await mkdtemp(join(await realpath(tmpdir()), 'export-http-'));
    const root = join(temp, 'account-exports');
    await mkdir(root, { mode: 0o700 });
    const slot = join(root, '.slot-0');
    await writeFile(slot, '', { flag: 'wx', mode: 0o600 });
    const route = `/${API_PREFIX}/auth/account/background-export`;
    const [owner, other] = await db.db.insert(schema.users).values([
      { displayName: 'Владелец' }, { displayName: 'Другой аккаунт' },
    ]).returning({ id: schema.users.id });
    app = await startTestApp({ db: handle.db, accountExportHandle: handle });
    const disabledCookie = `session=${await app.app.get(SessionService).create(owner!.id)}`;
    await request(app.http()).get(route).set('Cookie', disabledCookie).expect(404);
    const disabledProfile = await request(app.http()).get(`/${API_PREFIX}/auth/account`).set('Cookie', disabledCookie).expect(200);
    expect(disabledProfile.body).not.toHaveProperty('backgroundExportAvailable');
    await app.app.close();
    app = undefined;

    const pinned = await stat(slot, { bigint: true });
    const accountExport = { root, slotDev: String(pinned.dev), slotIno: String(pinned.ino) };
    await expect(startTestApp({ db: db.db, accountExportHandle: handle }, { accountExport }))
      .rejects.toThrow('requires the application database handle');
    app = await startTestApp({ db: handle.db, accountExportHandle: handle }, { accountExport });
    const http = request(app.http());
    const sessions = app.app.get(SessionService);
    const ownerCookie = `session=${await sessions.create(owner!.id)}`;
    const otherCookie = `session=${await sessions.create(other!.id)}`;
    const origin = testConfig.allowedOrigins[0]!;
    const enabledProfile = await http.get(`/${API_PREFIX}/auth/account`).set('Cookie', ownerCookie).expect(200);
    expect(enabledProfile.body).toHaveProperty('backgroundExportAvailable', true);

    await http.post(route).set('Origin', origin).send({ expectedReadyId: null }).expect(401);
    await http.post(route).set('Cookie', ownerCookie).send({ expectedReadyId: null }).expect(403);
    await http.post(route).set('Cookie', ownerCookie).set('Origin', origin).send({})
      .expect(400).expect('Cache-Control', 'no-store');
    expect(await db.db.select({ id: schema.accountExportJobs.id }).from(schema.accountExportJobs)).toEqual([]);

    const queued = await http.post(route).set('Cookie', ownerCookie).set('Origin', origin)
      .send({ expectedReadyId: null }).expect(202).expect('Cache-Control', 'no-store');
    const { id } = queued.body as { id: string };
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const latest = await http.get(route).set('Cookie', ownerCookie).expect(200).expect('Cache-Control', 'no-store');
    const state = latest.body as { readyId: string | null; job: { id: string } | null };
    expect(state.job?.id ?? state.readyId).toBe(id);
    await http.get(`${route}/${id}`).set('Cookie', otherCookie).expect(200).expect('Cache-Control', 'no-store')
      .expect({ readyId: null, job: null });

    await vi.waitFor(async () => {
      const status = await http.get(`${route}/${id}`).set('Cookie', ownerCookie).expect(200);
      expect(status.body).toEqual({ readyId: id, job: { id, status: 'READY' } });
    }, { timeout: 20_000, interval: 200 });
    const download = `${route}/${id}/download`;
    await http.get(download).set('Cookie', ownerCookie).expect(200).expect('Cache-Control', 'no-store')
      .expect('Content-Disposition', 'attachment; filename="blokum-export.json"');
    await http.get(download).set('Cookie', otherCookie).expect(404);
    await http.delete(`${route}/${id}`).set('Cookie', ownerCookie).expect(403);
    await http.delete(`${route}/${id}`).set('Cookie', otherCookie).set('Origin', origin).expect(404);
    await http.delete(`${route}/${id}`).set('Cookie', ownerCookie).set('Origin', origin).expect(204);
    await http.get(download).set('Cookie', ownerCookie).expect(404);
    await http.post(`/${API_PREFIX}/auth/account/export`).set('Cookie', ownerCookie).set('Origin', origin)
      .expect(200).expect('Content-Disposition', /attachment; filename="blokum-export-/);
  } finally {
    try { await app?.app.close(); } finally {
      try { await handle.close(); } finally {
        try { await db.drop(); } finally { if (temp) await rm(temp, { recursive: true, force: true }); }
      }
    }
  }
}, 30_000);
