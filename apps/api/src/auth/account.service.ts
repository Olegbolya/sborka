import { revokeAccountExports } from './account-export-revoke.js';
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { and, desc, eq, gt, isNull, or, notInArray } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { DB, EMAIL_SENDER } from '../tokens.js';
import { type ApiConfig } from '../config.js';
import { API_CONFIG } from '../tokens.js';
import type { EmailSender } from './email-sender.js';
import { TotpService } from './totp.service.js';
import { AuditLogService } from './audit-log.service.js';
import { NotificationsService } from '../admin/notifications.service.js';

const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const DELETE_GRACE_DAYS = 30;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function generateToken(): string {
  return randomBytes(32).toString('hex');
}

export interface UserProfile {
  id: string;
  /** A-03: whether an address can be confirmed now (a mail service is connected). */
  emailAvailable: boolean;
  displayName: string;
  phoneE164: string | null;
  email: string | null;
  emailVerifiedAt: Date | null;
  role: string;
  status: string;
  createdAt: Date;
  deletedAt: Date | null;
}

export interface SessionSummary {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  ipHash: string | null;
  uaFamily: string | null;
  /** A-04 · «Chrome · Windows»; null for sessions made before it was kept. */
  device: string | null;
  isCurrent: boolean;
}

export interface ConsentSummary {
  id: string;
  kind: string;
  documentType: string | null;
  documentVersion: number | null;
  acceptedAt: Date;
  withdrawnAt: Date | null;
}

export interface ExportData {
  exportedAt: string;
  profile: UserProfile;
  authIdentities: Array<{ provider: string; createdAt: Date }>;
  sessions: SessionSummary[];
  consentHistory: ConsentSummary[];
  /** P9.8 · D-10 · ADR-131 · everything else the service keeps about the person (as the administrator's export has it). */
  projects: Array<{ id: string; title: string; status: string; createdAt: Date; publishedAt: Date | null }>;
  themes: Array<Pick<typeof schema.themes.$inferSelect, 'id' | 'name' | 'tokens' | 'coverMediaId' | 'isDefault' | 'createdAt' | 'updatedAt' | 'deletedAt'>>;
  templates: Array<Pick<typeof schema.templates.$inferSelect, 'id' | 'name' | 'category' | 'document' | 'coverMediaId' | 'sourceProjectId' | 'createdAt' | 'deletedAt'>>;
  savedElements: Array<Pick<typeof schema.savedElements.$inferSelect, 'id' | 'name' | 'fragment' | 'coverMediaId' | 'createdAt' | 'deletedAt'>>;
  fonts: Array<Pick<typeof schema.fonts.$inferSelect, 'id' | 'family' | 'displayName' | 'styles' | 'hasCyrillic' | 'license' | 'createdAt' | 'deletedAt'>>;
  orders: Array<{ id: string; kind: string; status: string; amountKop: number; createdAt: Date; paidAt: Date | null }>;
  supportQuestions: Array<{ id: string; text: string; createdAt: Date; messages: Array<{ fromSupport: boolean; text: string; createdAt: Date }> }>;
  vk: { peerId: string; linkedAt: Date } | null;
}

@Injectable()
export class AccountService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(EMAIL_SENDER) private readonly emailSender: EmailSender | null,
    private readonly totpSvc: TotpService,
    private readonly auditLog: AuditLogService,
    @Optional() private readonly notices?: NotificationsService,
  ) {}

  /** A-03, D-10: return full user profile. */
  async getProfile(userId: string): Promise<UserProfile> {
    const rows = await this.db.select().from(schema.users).where(eq(schema.users.id, userId)).limit(1);
    const user = rows[0];
    if (!user) throw new NotFoundException();
    return {
      id: user.id,
      emailAvailable: this.emailSender !== null,
      displayName: user.displayName,
      phoneE164: user.phoneE164 ?? null,
      email: user.email ?? null,
      emailVerifiedAt: user.emailVerifiedAt ?? null,
      role: user.role,
      status: user.status,
      createdAt: user.createdAt,
      deletedAt: user.deletedAt ?? null,
    };
  }

  /** D-10: update displayName. */
  async updateDisplayName(userId: string, displayName: string): Promise<void> {
    const name = displayName.trim();
    if (!name || name.length > 100) {
      throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Имя должно быть от 1 до 100 символов' } });
    }
    await this.db.update(schema.users).set({ displayName: name }).where(eq(schema.users.id, userId));
  }

  /** A-03: request email change — sends verification link. */
  async requestEmailVerification(userId: string, email: string): Promise<void> {
    // A-03: without a mail service (owner decision pending, 00-OWNER-DECISIONS §8) the address can't be confirmed.
    if (!this.emailSender) {
      throw new ServiceUnavailableException({ error: { code: 'EMAIL_UNAVAILABLE', message: 'Почта для уведомлений появится после подключения почтового сервиса' } });
    }
    const emailNorm = email.trim().toLowerCase();
    if (!emailNorm || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
      throw new BadRequestException({ error: { code: 'INVALID_EMAIL', message: 'Некорректный email' } });
    }

    const existing = await this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.email, emailNorm), isNull(schema.users.deletedAt)))
      .limit(1);
    if (existing[0] && existing[0].id !== userId) {
      throw new ConflictException({ error: { code: 'EMAIL_TAKEN', message: 'Email уже используется' } });
    }

    const token = generateToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + EMAIL_VERIFY_TTL_MS);

    await this.db.insert(schema.emailVerificationTokens).values({
      userId,
      email: emailNorm,
      tokenHash,
      expiresAt,
    });

    const verifyUrl = `${this.config.webUrl}/auth/email/verify?token=${token}`;
    await this.emailSender.sendVerification(emailNorm, verifyUrl);
  }

  /** A-03: verify email via token from link. */
  async verifyEmail(token: string): Promise<void> {
    const tokenHash = hashToken(token);
    const rows = await this.db
      .select()
      .from(schema.emailVerificationTokens)
      .where(eq(schema.emailVerificationTokens.tokenHash, tokenHash))
      .limit(1);
    const record = rows[0];
    if (!record) throw new BadRequestException({ error: { code: 'INVALID_TOKEN', message: 'Ссылка недействительна' } });
    if (record.usedAt) throw new BadRequestException({ error: { code: 'TOKEN_USED', message: 'Ссылка уже использована' } });
    if (record.expiresAt < new Date()) throw new BadRequestException({ error: { code: 'TOKEN_EXPIRED', message: 'Ссылка истекла' } });

    const [before] = await this.db.select({ email: schema.users.email, verifiedAt: schema.users.emailVerifiedAt }).from(schema.users).where(eq(schema.users.id, record.userId));
    await this.db.transaction(async (tx) => {
      await tx
        .update(schema.emailVerificationTokens)
        .set({ usedAt: new Date() })
        .where(eq(schema.emailVerificationTokens.id, record.id));
      await tx
        .update(schema.users)
        .set({ email: record.email, emailVerifiedAt: new Date() })
        .where(eq(schema.users.id, record.userId));
    });
    // ASVS V2.2.3, V2.5.5: a change of the address used for sign-in notices is told to the person — in the cabinet and, when there
    // was a confirmed address before, to that old address too (somebody else who changed it must not do it unseen).
    const text = 'Адрес почты вашего аккаунта в Блоккере изменён. Если это были не вы, откройте «Аккаунт» → «Входы» и завершите чужие сеансы.';
    await this.notices?.notify({ userId: record.userId, kind: 'AUTH_EMAIL_CHANGED', title: 'Адрес почты изменён', body: text });
    if (before?.email && before.verifiedAt && before.email !== record.email) await this.emailSender?.sendNotice?.(before.email, 'Адрес почты изменён', text).catch(() => undefined);
  }

  /** D-10: list active sessions. */
  async getSessions(userId: string, currentTokenHash: string): Promise<SessionSummary[]> {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(schema.sessions)
      .where(
        and(
          eq(schema.sessions.userId, userId),
          isNull(schema.sessions.revokedAt),
          gt(schema.sessions.expiresAt, now),
        ),
      )
      .orderBy(desc(schema.sessions.lastSeenAt));

    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      ipHash: s.ipHash ?? null,
      uaFamily: s.uaFamily ?? null,
      device: s.device ?? null,
      isCurrent: s.tokenHash === currentTokenHash,
    }));
  }

  /** D-10: consent history including withdrawal status. */
  async getConsentHistory(userId: string): Promise<ConsentSummary[]> {
    const rows = await this.db
      .select({
        id: schema.consentRecords.id,
        kind: schema.consentRecords.kind,
        acceptedAt: schema.consentRecords.acceptedAt,
        withdrawnAt: schema.consentRecords.withdrawnAt,
        docType: schema.legalDocuments.type,
        docVersion: schema.legalDocuments.version,
      })
      .from(schema.consentRecords)
      .leftJoin(schema.legalDocuments, eq(schema.consentRecords.legalDocumentId, schema.legalDocuments.id))
      .where(and(eq(schema.consentRecords.subjectType, 'USER'), eq(schema.consentRecords.subjectId, userId)))
      .orderBy(desc(schema.consentRecords.acceptedAt));

    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      documentType: r.docType ?? null,
      documentVersion: r.docVersion ?? null,
      acceptedAt: r.acceptedAt,
      withdrawnAt: r.withdrawnAt ?? null,
    }));
  }

  /** D-10: revoke marketing consent (A-02 optional consent withdrawal). */
  async revokeMarketingConsent(userId: string): Promise<void> {
    await this.db
      .update(schema.consentRecords)
      .set({ withdrawnAt: new Date() })
      .where(
        and(
          eq(schema.consentRecords.subjectType, 'USER'),
          eq(schema.consentRecords.subjectId, userId),
          eq(schema.consentRecords.kind, 'marketing_consent'),
          isNull(schema.consentRecords.withdrawnAt),
        ),
      );
  }

  /** D-10: export all user data as a JSON object. */
  async exportData(userId: string, currentTokenHash: string): Promise<ExportData> {
    const profile = await this.getProfile(userId);
    const sessions = await this.getSessions(userId, currentTokenHash);
    const consentHistory = await this.getConsentHistory(userId);

    const identities = await this.db
      .select({ provider: schema.authIdentities.provider, createdAt: schema.authIdentities.createdAt })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, userId));

    return {
      exportedAt: new Date().toISOString(),
      profile,
      authIdentities: identities,
      sessions: sessions.map((s) => ({ ...s, isCurrent: undefined }) as unknown as SessionSummary),
      consentHistory,
      projects: await this.db
        .select({ id: schema.projects.id, title: schema.projects.title, status: schema.projects.status, createdAt: schema.projects.createdAt, publishedAt: schema.projects.publishedAt })
        .from(schema.projects)
        .where(eq(schema.projects.ownerId, userId)),
      themes: await this.db
        .select({ id: schema.themes.id, name: schema.themes.name, tokens: schema.themes.tokens, coverMediaId: schema.themes.coverMediaId,
          isDefault: schema.themes.isDefault, createdAt: schema.themes.createdAt, updatedAt: schema.themes.updatedAt, deletedAt: schema.themes.deletedAt })
        .from(schema.themes)
        .where(and(eq(schema.themes.ownerId, userId), eq(schema.themes.isSystem, false))),
      templates: await this.db
        .select({ id: schema.templates.id, name: schema.templates.name, category: schema.templates.category, document: schema.templates.document,
          coverMediaId: schema.templates.coverMediaId, sourceProjectId: schema.templates.sourceProjectId, createdAt: schema.templates.createdAt, deletedAt: schema.templates.deletedAt })
        .from(schema.templates)
        .where(and(eq(schema.templates.ownerId, userId), eq(schema.templates.isSystem, false))),
      savedElements: await this.db
        .select({ id: schema.savedElements.id, name: schema.savedElements.name, fragment: schema.savedElements.fragment,
          coverMediaId: schema.savedElements.coverMediaId, createdAt: schema.savedElements.createdAt, deletedAt: schema.savedElements.deletedAt })
        .from(schema.savedElements)
        .where(eq(schema.savedElements.ownerId, userId)),
      fonts: await this.db
        .select({ id: schema.fonts.id, family: schema.fonts.family, displayName: schema.fonts.displayName, styles: schema.fonts.styles,
          hasCyrillic: schema.fonts.hasCyrillic, license: schema.fonts.license, createdAt: schema.fonts.createdAt, deletedAt: schema.fonts.deletedAt })
        .from(schema.fonts)
        .where(eq(schema.fonts.ownerId, userId)),
      orders: await this.db
        .select({ id: schema.orders.id, kind: schema.orders.kind, status: schema.orders.status, amountKop: schema.orders.amountKop, createdAt: schema.orders.createdAt, paidAt: schema.orders.paidAt })
        .from(schema.orders)
        .where(eq(schema.orders.userId, userId)),
      supportQuestions: await Promise.all(
        (await this.db.select({ id: schema.supportQuestions.id, text: schema.supportQuestions.text, createdAt: schema.supportQuestions.createdAt }).from(schema.supportQuestions).where(eq(schema.supportQuestions.userId, userId))).map(async (q) => ({
          ...q,
          messages: (await this.db.select({ author: schema.supportMessages.author, text: schema.supportMessages.text, createdAt: schema.supportMessages.createdAt }).from(schema.supportMessages).where(eq(schema.supportMessages.questionId, q.id))).map((m) => ({ fromSupport: m.author === 'SUPPORT', text: m.text, createdAt: m.createdAt })),
        })),
      ),
      vk: ((await this.db.select({ peerId: schema.vkLinks.peerId, linkedAt: schema.vkLinks.linkedAt }).from(schema.vkLinks).where(eq(schema.vkLinks.userId, userId)))[0]) ?? null,
    };
  }

  /** A-05: soft-delete user account. Projects are closed immediately; sessions stay valid for 30-day restoration. */
  async deleteAccount(userId: string): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const [deleted] = await tx
        .update(schema.users)
        .set({ status: 'DELETED', deletedAt: now })
        .where(and(eq(schema.users.id, userId), isNull(schema.users.deletedAt)))
        .returning({ id: schema.users.id });
      if (!deleted) return;
      await revokeAccountExports(tx, userId);

      // Close all published/draft projects immediately (A-05: сборки снимаются сразу).
      await tx
        .update(schema.projects)
        .set({ status: 'CLOSED', deletedAt: now })
        .where(
          and(
            eq(schema.projects.ownerId, userId),
            isNull(schema.projects.deletedAt),
            or(eq(schema.projects.status, 'PUBLISHED'), eq(schema.projects.status, 'DRAFT')),
          ),
        );
      // Sessions are kept valid during the 30-day grace period so the user can restore without logging in again.
    });
  }

  /** A-05: restore account within 30-day grace period. */
  async restoreAccount(userId: string): Promise<void> {
    const rows = await this.db
      .select({ deletedAt: schema.users.deletedAt, status: schema.users.status })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    const user = rows[0];
    if (!user) throw new NotFoundException();
    if (user.status !== 'DELETED' || !user.deletedAt) {
      throw new ForbiddenException({ error: { code: 'NOT_DELETED', message: 'Аккаунт не удалён' } });
    }
    const deletedAt = user.deletedAt;
    const graceCutoff = new Date(deletedAt.getTime() + DELETE_GRACE_DAYS * 24 * 60 * 60 * 1000);
    if (new Date() > graceCutoff) {
      throw new ForbiddenException({ error: { code: 'GRACE_PERIOD_EXPIRED', message: 'Срок восстановления истёк' } });
    }

    await this.db.transaction(async (tx) => {
      const [restored] = await tx
        .update(schema.users)
        .set({ status: 'ACTIVE', deletedAt: null })
        .where(and(eq(schema.users.id, userId), eq(schema.users.status, 'DELETED'), eq(schema.users.deletedAt, deletedAt)))
        .returning({ id: schema.users.id });
      if (!restored) throw new ForbiddenException({ error: { code: 'NOT_DELETED', message: 'Аккаунт не удалён' } });

      await tx
        .update(schema.projects)
        .set({ status: 'DRAFT', deletedAt: null })
        // Review P11.7-1, В-3: what the moderators took down stays taken down; only what the deletion closed comes back.
        .where(and(eq(schema.projects.ownerId, userId), eq(schema.projects.status, 'CLOSED'), eq(schema.projects.deletedAt, deletedAt), notInArray(schema.projects.moderationStatus, ['FLAGGED', 'BLOCKED'])));
    });
  }

  /** AD-01: initiate TOTP setup — generates and encrypts secret, returns QR URI. */
  async setupTotp(userId: string): Promise<{ totpUri: string }> {
    const rows = await this.db.select({ phoneE164: schema.users.phoneE164, totpSecretEnc: schema.users.totpSecretEnc }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
    const user = rows[0];
    if (!user) throw new NotFoundException();
    if (user.totpSecretEnc) {
      throw new ConflictException({ error: { code: 'TOTP_ALREADY_ENABLED', message: 'Второй шаг уже настроен' } });
    }
    const secret = this.totpSvc.generateSecret();
    const encrypted = this.totpSvc.encryptSecret(secret);
    await this.db.update(schema.users).set({ totpSecretEnc: encrypted }).where(eq(schema.users.id, userId));
    const uri = this.totpSvc.totpUri(encrypted, user.phoneE164 ?? userId);
    await this.auditLog.log({ actorId: userId, action: 'TOTP_SETUP_INITIATED', targetType: 'user', targetId: userId });
    return { totpUri: uri };
  }

  /** AD-01: confirm TOTP with first code — activates 2FA and returns one-time backup codes. */
  async confirmTotp(userId: string, code: string): Promise<{ backupCodes: string[] }> {
    const rows = await this.db.select({ totpSecretEnc: schema.users.totpSecretEnc }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
    const user = rows[0];
    if (!user || !user.totpSecretEnc) {
      throw new BadRequestException({ error: { code: 'TOTP_NOT_SETUP', message: 'Сначала выполните настройку TOTP' } });
    }
    if (!this.totpSvc.verifyTotpCode(user.totpSecretEnc, code)) {
      throw new BadRequestException({ error: { code: 'INVALID_TOTP', message: 'Неверный код TOTP' } });
    }
    const pairs = this.totpSvc.generateBackupCodes();
    await this.totpSvc.storeBackupCodes(userId, pairs.map((p) => p.hash));
    await this.auditLog.log({ actorId: userId, action: 'TOTP_CONFIRMED', targetType: 'user', targetId: userId });
    await this.notices?.notify({ userId, kind: 'AUTH_TOTP_ENABLED', title: 'Включён второй шаг входа', body: 'В вашем аккаунте включён код из приложения-аутентификатора. Если это были не вы, срочно завершите чужие сеансы в разделе «Аккаунт» → «Входы».' });
    return { backupCodes: pairs.map((p) => p.code) };
  }

  /** AD-01: disable TOTP for the user (removes secret and backup codes). */
  async disableTotp(userId: string, rawCode: unknown, ip?: string): Promise<void> {
    const rows = await this.db.select({ totpSecretEnc: schema.users.totpSecretEnc, role: schema.users.role }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
    if (!rows[0]?.totpSecretEnc) {
      throw new BadRequestException({ error: { code: 'TOTP_NOT_ENABLED', message: 'Второй шаг не настроен' } });
    }
    // Review P11.7-1, В-4: a stolen session must not switch the second step off. For the staff it is required at all: a new
    // authenticator is set up only through another administrator.
    if (rows[0].role === 'ADMIN' || rows[0].role === 'MODERATOR') {
      throw new ForbiddenException({ error: { code: 'TOTP_REQUIRED_FOR_STAFF', message: 'Для администраторов и модераторов второй шаг входа обязателен. Чтобы заменить приложение, обратитесь к другому администратору.' } });
    }
    const code = typeof rawCode === 'string' ? rawCode.replace(/\s/g, '') : '';
    const ok = code !== '' && (this.totpSvc.verifyTotpCode(rows[0].totpSecretEnc, code) || (await this.totpSvc.verifyAndConsumeBackupCode(userId, code)));
    if (!ok) {
      await this.auditLog.log({ actorId: userId, action: 'TOTP_FAILED', targetType: 'user', targetId: userId, ip });
      throw new BadRequestException({ error: { code: 'INVALID_TOTP', message: 'Чтобы выключить второй шаг, введите код из приложения или резервный код.' } });
    }
    await this.totpSvc.revokeTotp(userId);
    await this.auditLog.log({ actorId: userId, action: 'TOTP_DISABLED', targetType: 'user', targetId: userId, ip });
    await this.notices?.notify({ userId, kind: 'AUTH_TOTP_DISABLED', title: 'Второй шаг входа выключен', body: 'В вашем аккаунте выключен код из приложения-аутентификатора. Если это были не вы, срочно завершите чужие сеансы в разделе «Аккаунт» → «Входы».' });
  }
}
