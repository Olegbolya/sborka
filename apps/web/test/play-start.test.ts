import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api-browser';
import { startSession } from '../lib/play/client';

/** The answers of the server in turn: `network` drops the call, a number answers with that status, `ok` starts the passage. */
const server = (plan: Array<'ok' | 'network' | number>) => {
  const calls: string[] = [];
  const call = <T>(path: string): Promise<T> => {
    calls.push(path);
    const step = plan.shift() ?? 'ok';
    if (step === 'network') return Promise.reject(new TypeError('Failed to fetch'));
    // Ответ nginx за перезапускающимся API — без кода нашего API; отказ самого API — со своим кодом.
    if (typeof step === 'number') return Promise.reject(new ApiError(step, step === 502 || step === 504 ? 'UNKNOWN' : step === 503 ? 'TEMPORARILY_UNAVAILABLE' : 'LIMIT_REACHED', 'Ошибка'));
    return Promise.resolve({ sessionId: 'sessiya1234567890', versionId: 'v1' } as T);
  };
  return { calls, call };
};

describe('PL-11 · старт прохождения на плохой сети (ревью P11.7-3, К-2)', () => {
  it('PL-11 · обрыв сети и перезапуск сервера при старте: старт повторяется, прохождение создаётся', async () => {
    const s = server(['network', 502, 504, 'network', 'ok']);
    const waits: number[] = [];
    const res = await startSession('proekt', { proof: {} }, { call: s.call, wait: (ms) => (waits.push(ms), Promise.resolve()) });
    expect(res).toEqual({ ok: true, session: { sessionId: 'sessiya1234567890', versionId: 'v1' } });
    expect(s.calls).toHaveLength(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
  });

  it('PL-11 · отказ по существу (лимит, пароль, месячный лимит 503, много запусков 429) не повторяется и показывается сразу', async () => {
    for (const [status, code] of [[403, 'LIMIT_REACHED'], [503, 'TEMPORARILY_UNAVAILABLE'], [429, 'LIMIT_REACHED']] as const) {
      const s = server([status]);
      const res = await startSession('proekt', { proof: {} }, { call: s.call, wait: () => Promise.resolve() });
      expect(res).toEqual({ ok: false, code, message: 'Ошибка' });
      expect(s.calls).toHaveLength(1);
    }
  });

  it('PL-11 · страницу закрыли, пока ждали сеть: повторы прекращаются', async () => {
    const s = server(['network', 'network', 'network']);
    let closed = false;
    const res = await startSession('proekt', { proof: {} }, { call: s.call, wait: () => ((closed = true), Promise.resolve()), stopped: () => closed });
    expect(res.ok).toBe(false);
    expect(s.calls).toHaveLength(2);
  });

  it('TS-13 · много запусков с адреса: плеер один раз просит невидимую капчу и начинает прохождение с её токеном (ревью P11.7-3, В-6)', async () => {
    const bodies: unknown[] = [];
    let first = true;
    const call = <T>(_path: string, init: { body: unknown }): Promise<T> => {
      bodies.push(init.body);
      if (first) {
        first = false;
        return Promise.reject(new ApiError(429, 'CAPTCHA_REQUIRED', 'Подтвердите, что вы не робот.', undefined, undefined, undefined, 'klyuch'));
      }
      return Promise.resolve({ sessionId: 'sessiya1234567890', versionId: 'v1' } as T);
    };
    const asked: string[] = [];
    const res = await startSession('proekt', { proof: {} }, { call, wait: () => Promise.resolve(), captcha: (key) => (asked.push(key), Promise.resolve('token-kapchi')) });
    expect(res.ok).toBe(true);
    expect(asked).toEqual(['klyuch']);
    expect(bodies[1]).toMatchObject({ captchaToken: 'token-kapchi' });
  });

  it('TS-13 · капчу закрыли или она не загрузилась — понятный отказ, без бесконечных повторов; повторный отказ с токеном — тоже', async () => {
    const refuse = <T>(): Promise<T> => Promise.reject(new ApiError(429, 'CAPTCHA_REQUIRED', 'Подтвердите, что вы не робот.', undefined, undefined, undefined, 'klyuch'));
    const closed = await startSession('proekt', { proof: {} }, { call: refuse, wait: () => Promise.resolve(), captcha: () => Promise.resolve(null) });
    expect(closed).toEqual({ ok: false, code: 'CAPTCHA_REQUIRED', message: 'Не удалось подтвердить, что вы не робот. Обновите страницу и попробуйте ещё раз.' });
    let asked = 0;
    const again = await startSession('proekt', { proof: {} }, { call: refuse, wait: () => Promise.resolve(), captcha: () => (asked++, Promise.resolve('plokhoy')) });
    expect(again).toMatchObject({ ok: false, code: 'CAPTCHA_REQUIRED' });
    expect(asked).toBe(1);
  });
});
