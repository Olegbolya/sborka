import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { schema } from '@blokum/db';
import request from 'supertest';
import { expect, it } from 'vitest';
import { API_PREFIX } from '../src/app.js';
import { writeAccountExportReply } from '../src/auth/account-export-http.js';
import { requestAccountExport } from '../src/auth/account-export-request.js';
import { makeAccountExportResponses } from '../src/auth/account-export-responses.js';
import { getAccountExportStatus } from '../src/auth/account-export-status.js';
import { parseSessionCookie, SessionService } from '../src/auth/session.service.js';
import { createTestDb, startTestApp, testConfig, type TestApp } from './helpers.js';

it('проверяет сессию, CSRF и владельца на тестовом HTTP-маршруте выгрузки', async () => {
  const db = await createTestDb();
  let app: TestApp | undefined;
  try {
    const policy = makeAccountExportResponses({
      request: (token, expected) => requestAccountExport(db, token, expected),
      status: (token, id) => getAccountExportStatus(db, token, id),
      read: () => Promise.resolve(null),
      revoke: () => Promise.resolve(false),
    });

    // This controller exists only here. The real application installs the
    // global guards before reaching it, just as on the existing account route.
    @Controller('auth/account/export-test-only')
    class FixtureController {
      @Post()
      async enqueue(@Req() req: Request, @Res() res: Response): Promise<void> {
        writeAccountExportReply(res, await policy.request(parseSessionCookie(req.headers.cookie), null, true));
      }

      @Get(':id')
      async state(@Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
        writeAccountExportReply(res, await policy.status(parseSessionCookie(req.headers.cookie), id));
      }
    }

    app = await startTestApp({ db: db.db, extraControllers: [FixtureController] });
    const http = request(app.http());
    const route = `/${API_PREFIX}/auth/account/export-test-only`;
    const [owner, other] = await db.db.insert(schema.users).values([
      { displayName: 'Владелец' }, { displayName: 'Другой аккаунт' },
    ]).returning({ id: schema.users.id });
    const sessions = app.app.get(SessionService);
    const ownerCookie = `session=${await sessions.create(owner!.id)}`;
    const otherCookie = `session=${await sessions.create(other!.id)}`;
    const origin = testConfig.allowedOrigins[0]!;

    await http.post(route).set('Origin', origin).expect(401);
    await http.post(route).set('Cookie', ownerCookie).expect(403);
    expect(await db.db.select({ id: schema.accountExportJobs.id }).from(schema.accountExportJobs)).toEqual([]);

    const queued = await http.post(route).set('Cookie', ownerCookie).set('Origin', origin)
      .expect(202).expect('Cache-Control', 'no-store');
    const { id } = queued.body as { id: string };
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    await http.get(`${route}/${id}`).set('Cookie', ownerCookie).expect(200).expect('Cache-Control', 'no-store')
      .expect({ readyId: null, job: { id, status: 'QUEUED' } });
    await http.get(`${route}/${id}`).set('Cookie', otherCookie).expect(200).expect('Cache-Control', 'no-store')
      .expect({ readyId: null, job: null });

    await http.post(`/${API_PREFIX}/auth/account/export`).set('Cookie', ownerCookie).set('Origin', origin)
      .expect(200).expect('Content-Disposition', /attachment; filename="blokum-export-/);
  } finally {
    try { await app?.app.close(); } finally { await db.drop(); }
  }
});
