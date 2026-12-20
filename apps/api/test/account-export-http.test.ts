import { createServer } from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { writeAccountExportReply } from '../src/auth/account-export-http.js';
import { makeAccountExportResponses } from '../src/auth/account-export-responses.js';

describe('HTTP-представление фоновой выгрузки без подключения маршрутов приложения', () => {
  const payload = '{ "пример": 1 }\n';
  const policy = makeAccountExportResponses({
    request: () => Promise.resolve({ kind: 'conflict' }),
    status: () => Promise.resolve({ readyId: 'private-id', job: null }),
    read: (_token, id) => Promise.resolve(id === 'private-id' ? new TextEncoder().encode(payload) : null),
    revoke: () => Promise.resolve(true),
  });

  it('передаёт файл без пересериализации, кеширования и ETag', async () => {
    const reply = await policy.download('session', 'private-id');
    const result = await request(createServer((_req, res) => writeAccountExportReply(res, reply))).get('/').expect(200)
      .expect('Content-Type', 'application/json; charset=utf-8')
      .expect('Content-Disposition', 'attachment; filename="blokum-export.json"')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Cache-Control', 'no-store');
    expect(result.text).toBe(payload);
    expect(result.headers.etag).toBeUndefined();
  });

  it('различает JSON-ответ и ответы без тела', async () => {
    const state = await policy.status('session');
    await request(createServer((_req, res) => writeAccountExportReply(res, state))).get('/').expect(200)
      .expect('Cache-Control', 'no-store').expect('Content-Type', 'application/json; charset=utf-8')
      .expect({ readyId: 'private-id', job: null });

    const revoked = await policy.remove('session', 'private-id', true);
    await request(createServer((_req, res) => writeAccountExportReply(res, revoked))).delete('/').expect(204)
      .expect('Cache-Control', 'no-store').expect('');

    const missing = await policy.download('session', 'missing');
    await request(createServer((_req, res) => writeAccountExportReply(res, missing))).get('/').expect(404)
      .expect('Cache-Control', 'no-store').expect('');
  });
});
