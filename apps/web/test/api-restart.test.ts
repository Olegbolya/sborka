import { describe, expect, it } from 'vitest';
import { API_RESTART_WAITS_MS, apiFetchPatient } from '../lib/api-client';

/** The API in turn: `down` — the port is closed (a release restarts the process), a number — the API answers with that status. */
const api = (plan: Array<'down' | number>) => {
  const calls: string[] = [];
  const call = (path: string): Promise<Response> => {
    calls.push(path);
    const step = plan.shift() ?? 200;
    if (step === 'down') return Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));
    return Promise.resolve(new Response('{}', { status: step }));
  };
  return { calls, call };
};

describe('N-03 · страница участника переживает перезапуск API при выкладке (ревью P11.7-3, В-5)', () => {
  it('N-03 · API перезапускается: запрос повторяется, страница получает ответ, а не ошибку', async () => {
    const a = api(['down', 'down', 'down', 200]);
    const waits: number[] = [];
    const res = await apiFetchPatient('/api/v1/play/abc', {}, { call: a.call, wait: (ms) => (waits.push(ms), Promise.resolve()) });
    expect(res.status).toBe(200);
    expect(a.calls).toHaveLength(4);
    expect(waits).toEqual([250, 500, 1000]);
  });

  it('N-03 · ответ API не повторяется: 404 «Недоступно» и 503 самого API возвращаются сразу', async () => {
    for (const status of [404, 503, 500]) {
      const a = api([status]);
      const res = await apiFetchPatient('/api/v1/play/abc', {}, { call: a.call, wait: () => Promise.resolve() });
      expect(res.status).toBe(status);
      expect(a.calls).toHaveLength(1);
    }
  });

  it('N-03 · API не поднялся за всё ожидание (больше 10 с): ошибка, без бесконечного ожидания', async () => {
    const a = api(Array.from({ length: 20 }, () => 'down' as const));
    const waits: number[] = [];
    await expect(apiFetchPatient('/x', {}, { call: a.call, wait: (ms) => (waits.push(ms), Promise.resolve()) })).rejects.toThrow('fetch failed');
    expect(a.calls).toHaveLength(API_RESTART_WAITS_MS.length + 1);
    expect(waits.reduce((s, w) => s + w, 0)).toBeGreaterThan(10_000);
  });
});
