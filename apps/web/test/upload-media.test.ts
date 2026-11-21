import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadMedia } from '../lib/api-browser';

/* P4.1 · ADR-133 · большой файл уходит частями по 8 МБ (nginx принимает до 25 МБ за запрос), маленький — одним запросом. */
describe('P4.1 · загрузка файла в медиатеку', () => {
  afterEach(() => vi.unstubAllGlobals());

  const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));

  it('B-04 · P4.1 · файл 25 МБ (видео): начало загрузки с размером, четыре части по 8 МБ и меньше, завершение; ход загрузки доходит до 1', async () => {
    const calls: Array<{ url: string; method: string; size: number }> = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      const body = init.body;
      calls.push({ url, method: init.method ?? 'GET', size: body instanceof Blob ? body.size : typeof body === 'string' ? body.length : 0 });
      if (url.endsWith('/media/sessions')) return ok({ sessionId: 'sessiya_1' });
      if (url.endsWith('/complete')) return ok({ id: 'fajl_1' });
      return ok({ received: 0 });
    }));
    const progress: number[] = [];
    const file = new Blob([new Uint8Array(25 * 1024 * 1024)]);
    const made = await uploadMedia<{ id: string }>(file, 'video.mp4', (p) => progress.push(p));
    expect(made).toEqual({ id: 'fajl_1' });
    expect(calls.map((c) => `${c.method} ${c.url.replace(/^.*\/api\/v1/, '')}`)).toEqual([
      'POST /media/sessions',
      'PUT /media/sessions/sessiya_1',
      'PUT /media/sessions/sessiya_1',
      'PUT /media/sessions/sessiya_1',
      'PUT /media/sessions/sessiya_1',
      'POST /media/sessions/sessiya_1/complete',
    ]);
    expect(JSON.parse((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).body as string)).toEqual({ totalBytes: 25 * 1024 * 1024 });
    expect(calls.slice(1, 5).map((c) => c.size)).toEqual([8, 8, 8, 1].map((m) => m * 1024 * 1024));
    expect(progress.at(-1)).toBe(1);
  });

  it('P4.1 · файл до 20 МБ — один запрос с формой', async () => {
    const fetchMock = vi.fn(() => ok({ id: 'fajl_2' }));
    vi.stubGlobal('fetch', fetchMock);
    await uploadMedia(new Blob([new Uint8Array(1024)]), 'foto.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body).toBeInstanceOf(FormData);
  });
});
