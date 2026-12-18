import { api, isApiError } from '../api-browser';
import { type PlayView } from './api';
import { askCaptcha } from './smart-captcha';

/** What the browser keeps for the tab: the proof of the password and the confirmation of age (PL-08, PL-09). */
export interface Proof {
  unlock?: string;
  age18?: boolean;
}

const proofKey = (slug: string) => `bk:play:${slug}`;

export function readProof(slug: string): Proof {
  try {
    return JSON.parse(window.sessionStorage.getItem(proofKey(slug)) ?? '{}') as Proof;
  } catch {
    return {};
  }
}

export function saveProof(slug: string, proof: Proof): void {
  try {
    window.sessionStorage.setItem(proofKey(slug), JSON.stringify(proof));
  } catch {
    // The tab does not keep it (private mode): the participant is asked again on reload.
  }
}

/**
 * PL-10 · the token of this device: a random value kept by the browser, never computed from its properties (TS-12).
 * Without storage there is none and «одна попытка» cannot be told.
 */
export function deviceToken(): string | null {
  try {
    const key = 'bk:device';
    let token = window.localStorage.getItem(key);
    if (!token) {
      token = crypto.randomUUID();
      window.localStorage.setItem(key, token);
    }
    return token;
  } catch {
    return null;
  }
}

export const proofHeaders = (proof: Proof): Record<string, string> => ({ ...(proof.unlock ? { 'x-play-unlock': proof.unlock } : {}), ...(proof.age18 ? { 'x-play-age': '1' } : {}) });

export const fetchView = (slug: string, proof: Proof): Promise<PlayView> => api(`/play/${encodeURIComponent(slug)}`, { headers: proofHeaders(proof) });

export const enter = (slug: string, body: { password?: string; age18?: boolean }): Promise<PlayView & { unlock?: string }> => api(`/play/${encodeURIComponent(slug)}/enter`, { method: 'POST', body });

export interface Started {
  sessionId: string;
  versionId: string;
}

/** Pauses between attempts to start; the last one repeats. */
const START_DELAYS = [1000, 2000, 4000, 8000, 15_000];

/**
 * A failure that passes by itself: no network, or nginx answers for an API that is restarting (a deploy) — 502/503/504 without an
 * answer of our API. A refusal our API gives on purpose (the monthly limit «Временно недоступно» is 503, too many starts is 429) carries
 * its code and is shown at once.
 */
const transient = (e: unknown): boolean => !isApiError(e) || (e.code === 'UNKNOWN' && (e.status >= 500 || e.status === 408));

export interface StartOptions {
  /** Waits before the next attempt; ends early when the network is back. Replaced in tests. */
  wait?: (ms: number) => Promise<void>;
  /** The page is gone: stop trying. */
  stopped?: () => boolean;
  call?: <T>(path: string, init: { method: 'POST'; body: unknown }) => Promise<T>;
  /** TS-13 · asks the invisible captcha with the key the API gave; `null` — not passed. Replaced in tests. */
  captcha?: (siteKey: string) => Promise<string | null>;
}

/** Waits `ms`, or less if the browser reports that the network is back. */
export function waitOrOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener('online', done);
  });
}

/**
 * PL-11 · the start of a passage; a refusal comes back as a state to show, not as a crash. A lost network or a restarting server is
 * not a refusal: the start is tried again until it works (review P11.7-3, К-2 — a dropped first request used to leave the passage
 * without a session, and every answer of the participant was lost).
 */
export async function startSession(projectId: string, body: { source?: string | null; proof: Proof; room?: string }, opts: StartOptions = {}): Promise<{ ok: true; session: Started } | { ok: false; code: string; message: string }> {
  const wait = opts.wait ?? waitOrOnline;
  const call = opts.call ?? (<T>(path: string, init: { method: 'POST'; body: unknown }) => api<T>(path, init));
  const token = deviceToken();
  const payload: Record<string, unknown> = { ...(token ? { deviceToken: token } : {}), ...(body.source ? { source: body.source } : {}), ...(body.proof.unlock ? { unlock: body.proof.unlock } : {}), ...(body.proof.age18 ? { age18: true } : {}), ...(body.room ? { room: body.room } : {}) };
  for (let attempt = 0; ; attempt++) {
    try {
      const session = await call<Started>(`/play/${encodeURIComponent(projectId)}/sessions`, { method: 'POST', body: payload });
      return { ok: true, session };
    } catch (e) {
      // TS-13 · too many starts from this address: the captcha is asked once, and the start is sent again with its token.
      if (isApiError(e) && e.code === 'CAPTCHA_REQUIRED' && e.captchaKey && !payload.captchaToken) {
        const solved = await (opts.captcha ?? askCaptcha)(e.captchaKey);
        if (solved) {
          payload.captchaToken = solved;
          continue;
        }
        return { ok: false, code: e.code, message: 'Не удалось подтвердить, что вы не робот. Обновите страницу и попробуйте ещё раз.' };
      }
      if (!transient(e) && isApiError(e)) return { ok: false, code: e.code, message: e.message };
      if (opts.stopped?.()) return { ok: false, code: 'STOPPED', message: '' };
      await wait(START_DELAYS[Math.min(attempt, START_DELAYS.length - 1)]!);
    }
  }
}
