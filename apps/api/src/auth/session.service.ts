import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, count, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { DB } from '../tokens.js';
import { hashIp } from './ip-hash.js';
import { NotificationsService } from '../admin/notifications.service.js';

export interface RequestUser {
  id: string;
  role: 'USER' | 'MODERATOR' | 'ADMIN';
  status: 'ACTIVE' | 'BLOCKED' | 'DELETED';
  displayName: string;
  phoneE164: string | null;
}

export interface ValidSession {
  id: string;
  user: RequestUser;
}

export interface SessionListItem {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  uaFamily: string | null;
  /** A-04 · «Chrome · Windows»; null for sessions made before it was kept. */
  device: string | null;
  isCurrent: boolean;
}

/** ASVS V3.3.2 (L1): a session ends after 14 days without use and in any case 30 days after the sign-in — then the person signs in again. */
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 14 * DAY_MS;
const SESSION_MAX_MS = 30 * DAY_MS;

/** HMAC-SHA256(IP, YYYY-MM-DD) — daily-rotating pseudonymisation per architecture §8.1. */
function parseUaFamily(ua: string): string | null {
  if (/\bChrome\//.test(ua) && !/\bEdg\//.test(ua)) return 'Chrome';
  if (/\bFirefox\//.test(ua)) return 'Firefox';
  if (/\bEdg\//.test(ua)) return 'Edge';
  if (/\bSafari\//.test(ua) && !/\bChrome\//.test(ua)) return 'Safari';
  if (/\bOPR\//.test(ua) || /\bOpera\//.test(ua)) return 'Opera';
  return null;
}

/** A-04 · the system of the device, coarse: what a person recognises in «Вход с нового устройства». */
function parseOs(ua: string): string | null {
  if (/\biPhone\b/.test(ua)) return 'iPhone';
  if (/\biPad\b/.test(ua)) return 'iPad';
  if (/\bAndroid\b/.test(ua)) return 'Android';
  if (/\bWindows\b/.test(ua)) return 'Windows';
  if (/\bCrOS\b/.test(ua)) return 'ChromeOS';
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return 'macOS';
  if (/\bLinux\b/.test(ua)) return 'Linux';
  return null;
}

/** A-04 · «Chrome · Windows»: the browser and the system, nothing finer — it names a kind of device, it does not single a person out. */
export function deviceLabel(ua: string | undefined): string {
  const text = ua ?? '';
  return `${parseUaFamily(text) ?? 'Неизвестный браузер'} · ${parseOs(text) ?? 'неизвестная система'}`;
}

/** A-04 · how far back a device is remembered: a sign-in from a device not used for half a year is told about again. */
const KNOWN_DEVICE_MS = 180 * DAY_MS;

const MOSCOW_TIME = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/**
 * ASVS V3.4.4: over HTTPS the cookie carries the `__Host-` prefix (the browser then accepts it only with `Secure`, `Path=/` and
 * no `Domain`, and sends it only to the host that set it). Without HTTPS (development, tests) the prefix cannot be used.
 */
export const SESSION_COOKIE = 'session';
export const SESSION_COOKIE_SECURE = '__Host-session';

/** Parses `Cookie` header and returns the value of the session cookie (either name). */
export function parseSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    const n = name?.trim();
    if (n === SESSION_COOKIE_SECURE || n === SESSION_COOKIE) return rest.join('=').trim() || null;
  }
  return null;
}

/** Formats a `Set-Cookie` header value for the session token (A-04). */
export function sessionCookieHeader(token: string, secure: boolean): string {
  const flags = `HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_MS / 1000}`;
  return `${secure ? SESSION_COOKIE_SECURE : SESSION_COOKIE}=${token}; ${flags}${secure ? '; Secure' : ''}`;
}

/** Clears the session cookie (used on logout); over HTTPS both the prefixed name and the old plain one. */
export function clearSessionCookieHeader(secure: boolean): string | string[] {
  const clear = (name: string) => `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
  return secure ? [clear(SESSION_COOKIE_SECURE), clear(SESSION_COOKIE)] : clear(SESSION_COOKIE);
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() private readonly notices?: NotificationsService,
  ) {}

  /** Creates a new session; returns the opaque token to set as cookie. A sign-in from a new device is told to the person (A-04). */
  async create(userId: string, opts: { ip?: string; ua?: string } = {}): Promise<string> {
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_IDLE_MS);
    const uaFamily = opts.ua ? parseUaFamily(opts.ua) : null;
    const device = deviceLabel(opts.ua);
    const isNew = await this.isNewDevice(userId, device, uaFamily, now);
    await this.db.insert(schema.sessions).values({ userId, tokenHash, expiresAt, ipHash: opts.ip ? hashIp(opts.ip) : null, uaFamily, device });
    if (isNew && this.notices) {
      // The message is an extra: a failure to write it never fails the sign-in itself.
      await this.notices
        .notify({
          userId,
          kind: 'AUTH_NEW_DEVICE',
          title: 'Вход с нового устройства',
          body: `В ваш аккаунт вошли с устройства «${device}» ${MOSCOW_TIME.format(now)} по московскому времени. Если это были не вы, завершите чужие сеансы в разделе «Аккаунт» → «Входы» и проверьте способы входа.`,
        })
        .catch(() => undefined);
    }
    return rawToken;
  }

  /**
   * A-04 · the account has been entered before, but not from this kind of device within half a year. The very first sign-in (a new
   * account) is not «a new device». Sessions made before the device was kept are compared by the browser alone.
   */
  private async isNewDevice(userId: string, device: string, uaFamily: string | null, now: Date): Promise<boolean> {
    const since = new Date(now.getTime() - KNOWN_DEVICE_MS);
    const recent = and(eq(schema.sessions.userId, userId), gt(schema.sessions.createdAt, since));
    const [any] = await this.db.select({ n: count() }).from(schema.sessions).where(recent);
    if ((any?.n ?? 0) === 0) return false;
    const sameBrowserOld = uaFamily === null ? isNull(schema.sessions.uaFamily) : eq(schema.sessions.uaFamily, uaFamily);
    const [known] = await this.db
      .select({ n: count() })
      .from(schema.sessions)
      .where(and(recent, or(eq(schema.sessions.device, device), and(isNull(schema.sessions.device), sameBrowserOld))));
    return (known?.n ?? 0) === 0;
  }

  /** Validates token from cookie; extends expiry (sliding window up to the absolute limit). Returns null if invalid. */
  async validate(token: string): Promise<ValidSession | null> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = new Date();
    const rows = await this.db
      .select({ session: schema.sessions, user: schema.users })
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .where(
        and(
          eq(schema.sessions.tokenHash, tokenHash),
          isNull(schema.sessions.revokedAt),
          gt(schema.sessions.expiresAt, now),
          gt(schema.sessions.createdAt, new Date(now.getTime() - SESSION_MAX_MS)),
          ne(schema.users.status, 'BLOCKED'),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return null;

    await this.db
      .update(schema.sessions)
      // Sliding window, but never past the absolute limit counted from the sign-in.
      .set({ lastSeenAt: now, expiresAt: new Date(Math.min(now.getTime() + SESSION_IDLE_MS, row.session.createdAt.getTime() + SESSION_MAX_MS)) })
      .where(eq(schema.sessions.id, row.session.id));

    return {
      id: row.session.id,
      user: {
        id: row.user.id,
        role: row.user.role,
        status: row.user.status,
        displayName: row.user.displayName,
        phoneE164: row.user.phoneE164,
      },
    };
  }

  /** Revokes a single session (ownership checked). */
  /** Revokes one of the user's own sessions; `false` when there is no such session of theirs (somebody else's id is the same as none). */
  async revoke(sessionId: string, userId: string): Promise<boolean> {
    const rows = await this.db
      .update(schema.sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.sessions.id, sessionId), eq(schema.sessions.userId, userId)))
      .returning({ id: schema.sessions.id });
    return rows.length > 0;
  }

  /** Revokes all active sessions for a user; optionally keeps the current one. */
  async revokeAll(userId: string, exceptSessionId?: string): Promise<void> {
    const conds = [eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt)];
    if (exceptSessionId) conds.push(ne(schema.sessions.id, exceptSessionId));
    await this.db.update(schema.sessions).set({ revokedAt: new Date() }).where(and(...conds));
  }

  /** Lists active sessions for a user with a flag marking the current one. */
  async list(userId: string, currentSessionId: string): Promise<SessionListItem[]> {
    const rows = await this.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date())))
      .orderBy(schema.sessions.lastSeenAt);
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      uaFamily: s.uaFamily,
      device: s.device,
      isCurrent: s.id === currentSessionId,
    }));
  }
}
