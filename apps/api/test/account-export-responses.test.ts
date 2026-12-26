import { expect, it, vi } from 'vitest';
import { makeAccountExportResponses } from '../src/auth/account-export-responses.js';

it('не вызывает мутации без сессии и подтверждения CSRF, не раскрывает детали отказа', async () => {
  const request = vi.fn(() => Promise.resolve({ kind: 'created' as const, job: { id: 'opaque', status: 'QUEUED' as const } }));
  const revoke = vi.fn(() => Promise.resolve(false));
  const api = makeAccountExportResponses({ request, revoke, status: () => Promise.resolve(null), read: () => Promise.resolve(null) });
  expect((await api.request(null, null, true)).status).toBe(401);
  expect((await api.request('session', null, false)).status).toBe(403);
  expect((await api.remove('session', 'opaque', false)).status).toBe(403);
  expect(request).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  expect(await api.request('session', null, true)).toEqual({
    status: 202, headers: { 'Cache-Control': 'no-store' }, body: { id: 'opaque', status: 'QUEUED' },
  });
  expect(await api.download('session', 'foreign')).toEqual(await api.download('session', 'missing'));
  expect(await api.remove('session', 'foreign', true)).toEqual(await api.remove('session', 'missing', true));
});

it('скачивает исходные байты, не кеширует и не раскрывает внутреннюю ошибку', async () => {
  const bytes = new TextEncoder().encode('{"пример":1}');
  const api = makeAccountExportResponses({
    request: () => Promise.resolve({ kind: 'conflict' as const }), revoke: () => Promise.resolve(true),
    status: () => Promise.resolve({ readyId: 'private-id', job: null }),
    read: (_token, id) => {
      if (id === 'broken') return Promise.reject(new Error('synthetic internal path and credentials'));
      return Promise.resolve(bytes);
    },
  });
  const result = await api.download('session', 'private-id');
  expect(result).toEqual({ status: 200, headers: {
    'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': 'attachment; filename="blokum-export.json"', 'X-Content-Type-Options': 'nosniff',
  }, body: bytes });
  expect(await api.download('session', 'broken')).toEqual({
    status: 503, headers: { 'Cache-Control': 'no-store' }, body: { code: 'EXPORT_UNAVAILABLE' },
  });
  expect((await api.request('session', null, true)).status).toBe(409);
  expect((await api.status('session')).headers).toEqual({ 'Cache-Control': 'no-store' });
  expect((await api.remove('session', 'private-id', true)).status).toBe(204);
});

it('явно ограничивает поля статуса и требует строгое подтверждение CSRF', async () => {
  const request = vi.fn(() => Promise.resolve({ kind: 'created' as const, job: { id: 'opaque', status: 'QUEUED' as const } }));
  const revoke = vi.fn(() => Promise.resolve(true));
  const api = makeAccountExportResponses({
    request, revoke, read: () => Promise.resolve(null),
    status: () => Promise.resolve({
      readyId: 'old', ownerId: 'not-for-response',
      job: { id: 'opaque', status: 'QUEUED' as const, path: 'not-for-response' },
    }),
  });
  const unverified = 'true' as unknown as boolean;
  expect((await api.request('session', 'old', unverified)).status).toBe(403);
  expect((await api.remove('session', 'old', unverified)).status).toBe(403);
  expect(request).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  expect(await api.status('session')).toEqual({
    status: 200, headers: { 'Cache-Control': 'no-store' },
    body: { readyId: 'old', job: { id: 'opaque', status: 'QUEUED' } },
  });
});
