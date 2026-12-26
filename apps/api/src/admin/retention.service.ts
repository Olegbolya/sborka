import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { RETENTION, yearsAgo } from '@blokum/schema';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { FeatureFlagsService } from './feature-flags.service.js';
import { LocalStorageService, mediaStoragePrefix, servedKey } from '../media/storage.js';
import { API_CONFIG, DB } from '../tokens.js';
import { type ApiConfig } from '../config.js';
import path from 'node:path';

const DAY_MS = 86_400_000;
const CHUNK = 500;
type RoomCounts = { photos: number; dependentRooms: number };

/** One line of the report of a run: what was destroyed, how many, on what ground. */
export interface Destroyed {
  kind: string;
  count: number;
  basis: string;
}

const chunks = <T>(items: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

/**
 * P8.8 · retention terms and destruction (05-LEGAL.md §5). Every kind of data is removed at the end of its own term; whatever is under
 * `legalHold` (a user, a project or a file) is not touched until the hold is lifted. Every removal is written to the destruction journal
 * (the confirmation of destruction by the order of Roskomnadzor № 179): what kind, how many, on what ground — never the content itself.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly storage: LocalStorageService | null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly entitlements: EntitlementsService,
    private readonly flags: FeatureFlagsService,
    @Inject(API_CONFIG) config: ApiConfig,
  ) {
    this.storage = config.mediaDir ? new LocalStorageService(config.mediaDir) : null;
  }

  /** Once an hour while the API runs (not under tests — they call `run` with the time they choose). */
  onModuleInit(): void {
    if (process.env.NODE_ENV !== 'production') return;
    this.timer = setInterval(() => void this.run().catch(() => undefined), 3_600_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async journal(limit = 200) {
    return this.db.select().from(schema.destructionLog).orderBy(desc(schema.destructionLog.createdAt)).limit(Math.min(Math.max(limit, 1), 500));
  }

  async run(now = new Date()): Promise<Destroyed[]> {
    const done: Destroyed[] = [];
    const note = (kind: string, count: number, basis: string): void => {
      if (count > 0) done.push({ kind, count, basis });
    };
    note('ROOMS_IDLE', await this.finishIdleRooms(now), `Игры комнат без действий ${RETENTION.roomIdleDays} дней завершаются сами, дальше — ${RETENTION.roomDays} дней хранения`);
    const counts: RoomCounts = { photos: 0, dependentRooms: 0 };
    note('ROOMS', await this.purgeRooms(now, counts), `Данные комнат совместной игры (имена, переписка, журнал): ${RETENTION.roomDays} дней после завершения игры`);
    note('ANSWERS', await this.purgeAnswers(now), 'Срок хранения ответов по тарифу или по выбору создателя');
    note('PROJECTS', await this.purgeProjects(now, counts), `Удалённые сборки: ${RETENTION.deletedDays} дней на восстановление`);
    note('MEDIA', await this.purgeMedia(now), `Удалённые файлы: ${RETENTION.deletedDays} дней`);
    note('ACCOUNTS', await this.purgeAccounts(now, counts), `Удалённые аккаунты: ${RETENTION.deletedDays} дней на восстановление`);
    note('ROOMS_PARENT', counts.dependentRooms, 'Данные комнат при окончательном удалении сборки или аккаунта');
    note('ROOM_PHOTOS', counts.photos, 'Фото участников игр удаляются вместе с игрой');
    note('CONSENTS', await this.purgeConsents(now), `Журнал согласий: срок согласия + ${RETENTION.consentYearsAfter} года`);
    note('ORDERS', await this.purgeOrders(now), `Заказы и платежи: ${RETENTION.ordersYears} лет`);
    note('AUDIT', await this.purgeAudit(now), `Журнал аудита: ${RETENTION.auditYears} года`);
    note('LOGINS', await this.purgeLogins(now), `Журнал входов: ${RETENTION.loginsYears} год`);
    note('ORI_META', await this.purgeCommsMeta(now), `Журнал ОРИ: сведения о передаче сообщений — ${RETENTION.oriMetaYears} года`);
    note('APPEALS', await this.purgeAppeals(now), `Жалобы, заявления правообладателей и запросы субъектов ПД: ${RETENTION.appealsYears} год после закрытия`);
    note('OTP', await this.purgeOtp(now), `Запросы кодов входа (номер телефона): ${RETENTION.otpDays} день`);
    for (const d of done) await this.db.insert(schema.destructionLog).values({ kind: d.kind, count: d.count, basis: d.basis, details: { at: now.toISOString() } });
    return done;
  }

  /**
   * D-25 · a game nobody touched for `RETENTION.roomIdleDays` days (no event, nobody came in, the organizer did not look) is finished by the
   * system, so the data of its members is never kept without an end. The last sign of life is the latest of: the start, an event of the
   * room, a poll of a member. A game of a project or an owner under a hold is not touched.
   */
  private async finishIdleRooms(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.roomIdleDays * DAY_MS);
    const rows = await this.db
      .select({ id: schema.rooms.id })
      .from(schema.rooms)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.rooms.projectId))
      .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
      .where(
        and(
          eq(schema.rooms.status, 'ACTIVE'),
          lt(schema.rooms.startedAt, cutoff),
          eq(schema.projects.legalHold, false),
          eq(schema.users.legalHold, false),
          sql`not exists (select 1 from room_events e where e.room_id = ${schema.rooms.id} and e.created_at >= ${cutoff})`,
          sql`not exists (select 1 from room_members m where m.room_id = ${schema.rooms.id} and m.last_seen_at >= ${cutoff})`,
        ),
      );
    for (const part of chunks(rows.map((r) => r.id))) {
      await this.db.update(schema.rooms).set({ status: 'FINISHED', finishedAt: now }).where(and(inArray(schema.rooms.id, part), eq(schema.rooms.status, 'ACTIVE')));
    }
    return rows.length;
  }

  /**
   * D-25 · a finished game is kept `RETENTION.roomDays` days (its names, messages, journal, votes, tasks, entries go with the room by the
   * cascade), then destroyed. The consents of its members end with it; the evidence of the consent stays (152-ФЗ ч. 3 ст. 9). A game
   * of a project or an owner under a hold is not touched.
   */
  private async purgeRooms(now: Date, counts: RoomCounts): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.roomDays * DAY_MS);
    const rows = await this.db
      .select({ id: schema.rooms.id })
      .from(schema.rooms)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.rooms.projectId))
      .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
      .where(and(eq(schema.rooms.status, 'FINISHED'), isNotNull(schema.rooms.finishedAt), lt(schema.rooms.finishedAt, cutoff), eq(schema.projects.legalHold, false), eq(schema.users.legalHold, false)));
    await this.destroyRooms(rows.map((r) => r.id), now, counts);
    return rows.length;
  }

  private async destroyRooms(ids: string[], now: Date, counts: RoomCounts): Promise<void> {
    for (const part of chunks(ids)) {
      counts.photos += await this.purgeMemberPhotos(part, now);
      const members = await this.db.select({ id: schema.roomMembers.id }).from(schema.roomMembers).where(inArray(schema.roomMembers.roomId, part));
      for (const m of chunks(members.map((x) => x.id))) {
        await this.db
          .update(schema.consentRecords)
          .set({ withdrawnAt: now })
          .where(and(eq(schema.consentRecords.subjectType, 'PARTICIPANT'), inArray(schema.consentRecords.subjectId, m), isNull(schema.consentRecords.withdrawnAt)));
      }
      await this.db.delete(schema.rooms).where(inArray(schema.rooms.id, part));
    }
  }

  /**
   * D-25 · the photo of a member lies among the media of the organizer; it goes together with the game (the file and its variants), not
   * with the account of the organizer. Photos of service members (the library) and files under a hold stay.
   */
  private async purgeMemberPhotos(roomIds: string[], now: Date): Promise<number> {
    const photos = await this.db
      .select({ id: schema.media.id, ownerId: schema.media.ownerId, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.roomMembers)
      .innerJoin(schema.media, eq(schema.media.id, schema.roomMembers.avatarMediaId))
      .where(and(inArray(schema.roomMembers.roomId, roomIds), eq(schema.roomMembers.avatarSource, 'media'), isNull(schema.roomMembers.serviceRef)));
    let count = 0;
    for (const m of photos) {
      try {
        const removed = await this.db.delete(schema.media).where(and(eq(schema.media.id, m.id), eq(schema.media.legalHold, false))).returning({ id: schema.media.id });
        if (!removed.length) {
          // Keep the file during a hold, but retain a cleanup date after the room link disappears.
          await this.db.update(schema.media).set({ deletedAt: now }).where(and(eq(schema.media.id, m.id), isNull(schema.media.deletedAt)));
          continue;
        }
      } catch {
        continue; // still referenced: stays until the reference goes
      }
      await this.removeFiles(m.ownerId, m.id, m.variants, m.storagePrefix);
      count += 1;
    }
    return count;
  }

  /** Answers and events of passages: older than the term of the plan of the owner, or than a shorter term the creator has set. */
  private async purgeAnswers(now: Date): Promise<number> {
    const rows = await this.db
      .select({ id: schema.projects.id, ownerId: schema.projects.ownerId, settings: schema.projects.settings })
      .from(schema.projects)
      .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
      .where(and(eq(schema.projects.legalHold, false), eq(schema.users.legalHold, false)));
    // P8.9: while the mode of the organizer of dissemination is on, the content of messages (the answers) is kept at least six months.
    const oriFloor = (await this.flags.isEnabled('ORI_MODE')) ? RETENTION.oriContentDays : 0;
    let total = 0;
    for (const p of rows) {
      const plan = (await this.entitlements.limitsOfProject(p.ownerId, p.id, now)).plan.limits.answersRetentionDays;
      const own = (p.settings as { answersRetentionDays?: unknown } | null)?.answersRetentionDays;
      const wanted = typeof own === 'number' && Number.isFinite(own) && own >= 1 ? Math.min(plan, Math.floor(own)) : plan;
      const days = Math.max(wanted, oriFloor);
      const cutoff = new Date(now.getTime() - days * DAY_MS);
      const old = await this.db
        .select({ id: schema.participantSessions.id })
        .from(schema.participantSessions)
        .where(and(eq(schema.participantSessions.projectId, p.id), lt(schema.participantSessions.startedAt, cutoff)));
      const ids = old.map((r) => r.id);
      for (const part of chunks(ids)) {
        // The consent of a participant ends together with his data; the three years of the journal count from here.
        await this.db
          .update(schema.consentRecords)
          .set({ withdrawnAt: now })
          .where(and(eq(schema.consentRecords.subjectType, 'PARTICIPANT'), inArray(schema.consentRecords.subjectId, part), isNull(schema.consentRecords.withdrawnAt)));
        await this.db.delete(schema.participantSessions).where(inArray(schema.participantSessions.id, part));
      }
      total += ids.length;
    }
    return total;
  }

  /** ADR-131 · complaints, claims of right holders and requests of data subjects closed more than a year ago (the Policy, §3). */
  private async purgeAppeals(now: Date): Promise<number> {
    const cutoff = yearsAgo(now, RETENTION.appealsYears);
    const a = await this.db.delete(schema.reports).where(and(isNotNull(schema.reports.resolvedAt), lt(schema.reports.resolvedAt, cutoff))).returning({ id: schema.reports.id });
    const b = await this.db.delete(schema.copyrightClaims).where(and(isNotNull(schema.copyrightClaims.resolvedAt), lt(schema.copyrightClaims.resolvedAt, cutoff))).returning({ id: schema.copyrightClaims.id });
    const c = await this.db.delete(schema.dataSubjectRequests).where(and(isNotNull(schema.dataSubjectRequests.closedAt), lt(schema.dataSubjectRequests.closedAt, cutoff))).returning({ id: schema.dataSubjectRequests.id });
    return a.length + b.length + c.length;
  }

  /** ADR-131 · requests of sign-in codes hold the phone number in the clear; a day later nobody needs them. */
  private async purgeOtp(now: Date): Promise<number> {
    const rows = await this.db.delete(schema.otpRequests).where(lt(schema.otpRequests.createdAt, new Date(now.getTime() - RETENTION.otpDays * DAY_MS))).returning({ id: schema.otpRequests.id });
    return rows.length;
  }

  /** Deleted projects: after 30 days gone for good (the passages go with them). */
  private async purgeProjects(now: Date, counts: RoomCounts): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.deletedDays * DAY_MS);
    const rows = await this.db
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
      .where(and(isNotNull(schema.projects.deletedAt), lt(schema.projects.deletedAt, cutoff), eq(schema.projects.legalHold, false), eq(schema.users.legalHold, false)));
    for (const part of chunks(rows.map((r) => r.id))) {
      const rooms = await this.db.select({ id: schema.rooms.id }).from(schema.rooms).where(inArray(schema.rooms.projectId, part));
      await this.destroyRooms(rooms.map((r) => r.id), now, counts);
      counts.dependentRooms += rooms.length;
      await this.db.delete(schema.projects).where(inArray(schema.projects.id, part));
    }
    return rows.length;
  }

  /** The files of the media removed more than 30 days ago: the rows and whatever is left on the disk. */
  private async purgeMedia(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.deletedDays * DAY_MS);
    const rows = await this.db
      .select({ id: schema.media.id, ownerId: schema.media.ownerId, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(isNotNull(schema.media.deletedAt), lt(schema.media.deletedAt, cutoff), eq(schema.media.legalHold, false)));
    let count = 0;
    for (const m of rows) {
      try {
        const removed = await this.db.delete(schema.media).where(and(eq(schema.media.id, m.id), lt(schema.media.deletedAt, cutoff), eq(schema.media.legalHold, false))).returning({ id: schema.media.id });
        if (!removed.length) continue;
      } catch {
        continue; // still referenced (a library item): stays until the reference goes
      }
      await this.removeFiles(m.ownerId, m.id, m.variants, m.storagePrefix);
      count += 1;
    }
    return count;
  }

  /** Deleted accounts: after 30 days the account, its projects, files and sign-ins are removed for good. The consent of the user ends with it. */
  private async purgeAccounts(now: Date, counts: RoomCounts): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.deletedDays * DAY_MS);
    const users = await this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(isNotNull(schema.users.deletedAt), lt(schema.users.deletedAt, cutoff), eq(schema.users.legalHold, false)));
    let count = 0;
    for (const u of users) {
      const [held] = await this.db
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.ownerId, u.id), eq(schema.projects.legalHold, true)))
        .limit(1);
      const [heldMedia] = await this.db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(and(eq(schema.media.ownerId, u.id), eq(schema.media.legalHold, true)))
        .limit(1);
      if (held || heldMedia) continue;
      // Capture the relations before cascade. A restricted account deletion must leave the rooms and consents intact.
      const removed = await this.db.transaction(async (tx) => {
        const [owner] = await tx.select({ id: schema.users.id }).from(schema.users)
          .where(and(eq(schema.users.id, u.id), lt(schema.users.deletedAt, cutoff), eq(schema.users.legalHold, false))).for('update');
        if (!owner) return null;
        const rooms = await tx.select({ id: schema.rooms.id }).from(schema.rooms)
          .innerJoin(schema.projects, eq(schema.projects.id, schema.rooms.projectId))
          .where(eq(schema.projects.ownerId, u.id));
        const photos = new Set<string>();
        for (const part of chunks(rooms.map((r) => r.id))) {
          const members = await tx.select().from(schema.roomMembers).where(inArray(schema.roomMembers.roomId, part));
          for (const m of members) if (!m.serviceRef && m.avatarSource === 'media' && m.avatarMediaId) photos.add(m.avatarMediaId);
          for (const ids of chunks(members.map((m) => m.id))) {
            await tx.update(schema.consentRecords).set({ withdrawnAt: now })
              .where(and(eq(schema.consentRecords.subjectType, 'PARTICIPANT'), inArray(schema.consentRecords.subjectId, ids), isNull(schema.consentRecords.withdrawnAt)));
          }
        }
        const files = await tx.select({ id: schema.media.id, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants }).from(schema.media).where(eq(schema.media.ownerId, u.id));
        await tx.update(schema.consentRecords).set({ withdrawnAt: now })
          .where(and(eq(schema.consentRecords.subjectType, 'USER'), eq(schema.consentRecords.subjectId, u.id), isNull(schema.consentRecords.withdrawnAt)));
        await tx.delete(schema.users).where(eq(schema.users.id, u.id));
        return { files, rooms: rooms.length, photos: files.filter((f) => photos.has(f.id)).length };
      }).catch((error: unknown) => {
        const cause = error as { code?: string; cause?: { code?: string } };
        if ((cause.cause?.code ?? cause.code) === '23503') return null;
        throw error;
      });
      if (!removed) continue;
      const { files } = removed;
      counts.dependentRooms += removed.rooms;
      counts.photos += removed.photos;
      for (const f of files) await this.removeFiles(u.id, f.id, f.variants, f.storagePrefix);
      count += 1;
    }
    return count;
  }

  /** The journal of consents: three years after the consent ended (withdrawn, or the subject deleted). */
  private async purgeConsents(now: Date): Promise<number> {
    const cutoff = yearsAgo(now, RETENTION.consentYearsAfter);
    const gone = await this.db
      .delete(schema.consentRecords)
      .where(and(isNotNull(schema.consentRecords.withdrawnAt), lt(schema.consentRecords.withdrawnAt, cutoff)))
      .returning({ id: schema.consentRecords.id });
    return gone.length;
  }

  /** The facts of message transfer: three years. They are written only while the mode is on, but once written they are kept by the term even after it is off. */
  private async purgeCommsMeta(now: Date): Promise<number> {
    const gone = await this.db
      .delete(schema.commsMetaLog)
      .where(lt(schema.commsMetaLog.createdAt, yearsAgo(now, RETENTION.oriMetaYears)))
      .returning({ id: schema.commsMetaLog.id });
    return gone.length;
  }

  /** P8.9 · for the authorized bodies: the journal of the facts of message transfer, filtered by a project or a creator. */
  async commsMeta(filter: { projectId?: string; recipientId?: string; limit?: number } = {}) {
    const where = [filter.projectId ? eq(schema.commsMetaLog.projectId, filter.projectId) : undefined, filter.recipientId ? eq(schema.commsMetaLog.recipientId, filter.recipientId) : undefined].filter((c) => c !== undefined);
    return this.db
      .select()
      .from(schema.commsMetaLog)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(schema.commsMetaLog.createdAt))
      .limit(Math.min(Math.max(filter.limit ?? 200, 1), 1000));
  }

  private async purgeOrders(now: Date): Promise<number> {
    const cutoff = yearsAgo(now, RETENTION.ordersYears);
    const gone = await this.db
      .delete(schema.orders)
      .where(lt(sql`coalesce(${schema.orders.paidAt}, ${schema.orders.createdAt})`, cutoff))
      .returning({ id: schema.orders.id });
    return gone.length;
  }

  /** The base itself refuses to drop a row younger than three years by its own clock (AD-08), so the cutoff never goes past that. */
  private async purgeAudit(now: Date): Promise<number> {
    const cutoff = new Date(Math.min(yearsAgo(now, RETENTION.auditYears).getTime(), yearsAgo(new Date(), RETENTION.auditYears).getTime()));
    const gone = await this.db
      .delete(schema.auditLog)
      .where(lt(schema.auditLog.createdAt, cutoff))
      .returning({ id: schema.auditLog.id });
    return gone.length;
  }

  /** Sign-ins: the hash of the address and the device are kept for a year; a session record older than that goes whole. */
  private async purgeLogins(now: Date): Promise<number> {
    const gone = await this.db
      .delete(schema.sessions)
      .where(lt(schema.sessions.createdAt, yearsAgo(now, RETENTION.loginsYears)))
      .returning({ id: schema.sessions.id });
    return gone.length;
  }

  private async removeFiles(ownerId: string | null, mediaId: string, variants: unknown, storagePrefix: string | null): Promise<void> {
    if (!this.storage || !ownerId) return;
    const prefix = mediaStoragePrefix(ownerId, storagePrefix);
    const keys = new Set<string>([`${prefix}/${mediaId}`, servedKey(ownerId, mediaId, variants, storagePrefix)]);
    for (const v of Object.values((variants ?? {}) as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const name = path.basename(v);
      if (name === mediaId || name.startsWith(`${mediaId}.`) || name.startsWith(`${mediaId}_`)) keys.add(`${prefix}/${name}`);
    }
    for (const key of keys) await this.storage.delete(key);
  }
}
