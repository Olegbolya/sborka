import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadRequestException, HttpException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { and, eq, gt, isNull, lt, lte, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { type Db, schema } from '@blokum/db';
import type { ApiConfig } from '../config.js';
import { API_CONFIG, DB } from '../tokens.js';
import { AuditLogService } from './audit-log.service.js';
import type { RequestUser } from './session.service.js';
import { SessionService } from './session.service.js';
import { TotpService } from './totp.service.js';

/** AD-01 · name of the cookie that carries the half-finished sign-in of an administrator or moderator. */
export const MFA_COOKIE = 'bk_mfa';
const PENDING_TTL_MS = 10 * 60 * 1000;
const TRIES = 5;

interface Pending {
  /** A challenge is shared by all requests carrying this pending cookie. */
  id: string;
  /** The user. */
  u: string;
  /** Expiry, ms. */
  e: number;
  /** A secret being enrolled (encrypted); absent when the user already has the second factor. */
  s?: string;
}

export interface MfaStart {
  mode: 'verify' | 'enrol';
  /** Only when enrolling: the address of the code for an authenticator, its picture, and the secret for typing in. */
  totpUri?: string;
  qrSvg?: string;
  secret?: string;
  /** A new pending sign-in when the secret was just made (the cookie is renewed). */
  pending: string;
}

/**
 * AD-01 · the second factor of the sign-in through VK ID / Яндекс ID. An administrator or a moderator gets no session from
 * the provider alone: the callback leaves a signed pending sign-in (cookie, ten minutes) and the person enters the code of the
 * authenticator. The first time there is no secret yet: it is made here, shown once, and kept only after the first right code
 * (so an abandoned setup leaves nothing locked).
 */
@Injectable()
export class AdminMfaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly totp: TotpService,
    private readonly sessions: SessionService,
    private readonly audit: AuditLogService,
  ) {}

  required(user: Pick<RequestUser, 'role'>): boolean {
    return user.role === 'ADMIN' || user.role === 'MODERATOR';
  }

  private key(): Buffer {
    return createHmac('sha256', Buffer.from(this.config.totpSecretKey, 'hex')).update('admin-mfa-pending').digest();
  }

  private seal(p: Pending): string {
    const body = Buffer.from(JSON.stringify(p)).toString('base64url');
    return `${body}.${createHmac('sha256', this.key()).update(body).digest('base64url')}`;
  }

  private open(token: string | undefined): Pending {
    if (!token) throw this.expired();
    const [body, sig] = token.split('.');
    if (!body || !sig) throw this.expired();
    const expected = createHmac('sha256', this.key()).update(body).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw this.expired();
    let p: Pending;
    try {
      p = JSON.parse(Buffer.from(body, 'base64url').toString()) as Pending;
    } catch {
      throw this.expired();
    }
    if (!p || typeof p.id !== 'string' || typeof p.u !== 'string' || typeof p.e !== 'number' || p.e < Date.now()) throw this.expired();
    return p;
  }

  /** The pending sign-in of a user who has passed the provider. */
  async begin(userId: string): Promise<string> {
    const now = new Date();
    const pending = { id: randomUUID(), u: userId, e: now.getTime() + PENDING_TTL_MS };
    await this.db.delete(schema.adminMfaChallenges).where(lte(schema.adminMfaChallenges.expiresAt, now));
    await this.db.insert(schema.adminMfaChallenges).values({ id: pending.id, userId, expiresAt: new Date(pending.e) });
    return this.seal(pending);
  }

  private expired(): UnauthorizedException {
    return new UnauthorizedException({ error: { code: 'MFA_EXPIRED', message: 'Вход устарел. Начните вход заново.' } });
  }

  private activeChallenge(p: Pending) {
    return and(eq(schema.adminMfaChallenges.id, p.id), eq(schema.adminMfaChallenges.userId, p.u),
      isNull(schema.adminMfaChallenges.consumedAt), gt(schema.adminMfaChallenges.expiresAt, new Date()));
  }

  async start(token: string | undefined): Promise<MfaStart> {
    const p = this.open(token);
    const [row] = await this.db.select({ totpSecretEnc: schema.users.totpSecretEnc, displayName: schema.users.displayName })
      .from(schema.adminMfaChallenges).innerJoin(schema.users, eq(schema.users.id, schema.adminMfaChallenges.userId))
      .where(and(this.activeChallenge(p), eq(schema.users.status, 'ACTIVE')));
    if (!row) throw this.expired();
    if (row.totpSecretEnc) return { mode: 'verify', pending: this.seal({ id: p.id, u: p.u, e: p.e }) };
    const enc = p.s ?? this.totp.encryptSecret(this.totp.generateSecret());
    const totpUri = this.totp.totpUri(enc, row.displayName || p.u);
    const secret = new URL(totpUri).searchParams.get('secret') ?? '';
    return { mode: 'enrol', totpUri, qrSvg: await QRCode.toString(totpUri, { type: 'svg', margin: 1 }), secret, pending: this.seal({ ...p, s: enc }) };
  }

  private async spend(p: Pending): Promise<void> {
    const [attempt] = await this.db.update(schema.adminMfaChallenges)
      .set({ attempts: sql`${schema.adminMfaChallenges.attempts} + 1` })
      .where(and(this.activeChallenge(p), lt(schema.adminMfaChallenges.attempts, TRIES)))
      .returning({ id: schema.adminMfaChallenges.id });
    if (attempt) return;
    const [pending] = await this.db.select({ id: schema.adminMfaChallenges.id }).from(schema.adminMfaChallenges).where(this.activeChallenge(p));
    if (!pending) throw this.expired();
    throw new HttpException({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'Слишком много попыток. Начните вход заново.' } }, 429);
  }

  /** A successful challenge and its authenticator time step can only be used once. */
  async verify(token: string | undefined, rawCode: unknown, ip: string, ua: string): Promise<{ token: string; user: RequestUser; backupCodes?: string[] }> {
    const p = this.open(token);
    const code = typeof rawCode === 'string' ? rawCode.replace(/\s/g, '') : '';
    if (code === '') throw new BadRequestException({ error: { code: 'INVALID_TOTP', message: 'Введите код из приложения.' } });
    await this.spend(p);
    const result = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(schema.users).where(eq(schema.users.id, p.u)).for('update');
      if (!row || row.status !== 'ACTIVE' || !this.required(row)) throw this.expired();
      const [pending] = await tx.select({ id: schema.adminMfaChallenges.id }).from(schema.adminMfaChallenges).where(this.activeChallenge(p)).for('update');
      if (!pending) throw this.expired();

      const enrol = !row.totpSecretEnc;
      const secret = row.totpSecretEnc ?? p.s;
      if (!secret) throw new BadRequestException({ error: { code: 'TOTP_NOT_SETUP', message: 'Сначала настройте приложение-аутентификатор.' } });
      const step = this.totp.totpStep(secret, code);
      const usedBackup = !enrol && step === null && await this.totp.verifyAndConsumeBackupCode(row.id, code, tx);
      if (!usedBackup && (step === null || (!enrol && row.lastAdminTotpStep !== null && step <= row.lastAdminTotpStep))) return null;

      let backupCodes: string[] | undefined;
      if (enrol) {
        const pairs = this.totp.generateBackupCodes();
        await this.totp.storeBackupCodes(row.id, pairs.map((pair) => pair.hash), tx);
        backupCodes = pairs.map((pair) => pair.code);
      }
      if (step !== null) await tx.update(schema.users)
        .set({ lastAdminTotpStep: step, ...(enrol ? { totpSecretEnc: secret } : {}) })
        .where(eq(schema.users.id, row.id));
      await tx.update(schema.adminMfaChallenges).set({ consumedAt: new Date() }).where(eq(schema.adminMfaChallenges.id, p.id));
      return { row, backupCodes, usedBackup };
    });
    if (!result) {
      await this.audit.log({ actorId: p.u, action: 'TOTP_FAILED', targetType: 'user', targetId: p.u, ip });
      throw new BadRequestException({ error: { code: 'INVALID_TOTP', message: 'Неверный код или этот код уже использован. Проверьте время на телефоне и введите новый код.' } });
    }
    const { row, backupCodes, usedBackup } = result;
    if (backupCodes) await this.audit.log({ actorId: row.id, action: 'TOTP_CONFIRMED', targetType: 'user', targetId: row.id, ip });
    await this.audit.log({ actorId: row.id, action: usedBackup ? 'TOTP_LOGIN_BACKUP' : 'TOTP_LOGIN', targetType: 'user', targetId: row.id, ip });
    const session = await this.sessions.create(row.id, { ip, ua });
    return { token: session, user: { id: row.id, role: row.role, status: row.status, displayName: row.displayName, phoneE164: row.phoneE164 }, ...(backupCodes ? { backupCodes } : {}) };
  }
}
