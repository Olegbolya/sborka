import { createHash, timingSafeEqual } from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface OAuthStateData {
  provider: string;
  codeVerifier: string;
  redirectUri: string;
  /** A-06 · the flow binds one more way in to this signed-in account instead of signing in. */
  linkUserId?: string;
  /** A-06 · an offer to join this other account into `linkUserId` (kept under the key `merge:<token>`). */
  mergeFromUserId?: string;
}

export interface OAuthStateStore {
  save(state: string, data: OAuthStateData): Promise<void>;
  get(state: string): Promise<OAuthStateData | null>;
  delete(state: string): Promise<void>;
}

/** In-process store for OAuth states. Suitable for single-instance dev/test. */
export class InMemoryOAuthStateStore implements OAuthStateStore {
  private readonly states = new Map<string, { data: OAuthStateData; expiresAt: number }>();

  save(state: string, data: OAuthStateData): Promise<void> {
    this.states.set(state, { data, expiresAt: Date.now() + STATE_TTL_MS });
    this.evictExpired();
    return Promise.resolve();
  }

  get(state: string): Promise<OAuthStateData | null> {
    const entry = this.states.get(state);
    if (!entry || entry.expiresAt < Date.now()) {
      this.states.delete(state);
      return Promise.resolve(null);
    }
    return Promise.resolve(entry.data);
  }

  delete(state: string): Promise<void> {
    this.states.delete(state);
    return Promise.resolve();
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.states) {
      if (v.expiresAt < now) this.states.delete(k);
    }
  }
}

/**
 * A-01, A-06 · the state of a sign-in or a binding belongs to the browser that started it. The state is kept on the server and, the
 * same value, in this cookie; the callback is accepted only from the browser that has it. Without the cookie a callback address made
 * by somebody else (with his own state) would sign the victim in to the stranger's account or bind the victim's VK / Яндекс account
 * to it (finding К-1 of the review P11.2).
 */
export const OAUTH_STATE_COOKIE = 'bk_oauth';
const OAUTH_COOKIE_PATH = '/api/v1/auth/oauth';

/** `Set-Cookie` for the state of a flow (ten minutes, like the state itself); an empty value clears it. */
export function oauthStateCookie(state: string, secure: boolean): string {
  return `${OAUTH_STATE_COOKIE}=${state}; Path=${OAUTH_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${state ? STATE_TTL_MS / 1000 : 0}${secure ? '; Secure' : ''}`;
}

/** The state written into the address of the provider. */
export function stateOfAuthUrl(url: string): string {
  return new URL(url).searchParams.get('state') ?? '';
}

/** Whether the state of the callback is the one of this browser (compared in constant time). */
export function stateBelongsToBrowser(cookieValue: string | undefined, state: string): boolean {
  if (!cookieValue || !state) return false;
  const a = createHash('sha256').update(cookieValue).digest();
  const b = createHash('sha256').update(state).digest();
  return timingSafeEqual(a, b);
}
