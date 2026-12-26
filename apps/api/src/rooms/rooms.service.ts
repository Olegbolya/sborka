import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { type ProjectDocument, compileTerms, createId, dpaAcceptedCurrent, findTerms } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { SafetyService } from '../admin/safety.service.js';
import { hashIp } from '../auth/ip-hash.js';
import { type ApiConfig } from '../config.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { PLAY_CAPTCHA, type PlayCaptcha, admitByAddress } from '../play/smart-captcha.js';
import { PlayService } from '../play/play.service.js';
import { operatorInfoProblem } from '../projects/projects.service.js';
import { buildSvg, DEFAULT_QR_STYLE, type PrintLayout, renderPdf, renderPng } from '../projects/qr-render.js';
import { API_CONFIG, DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** PL-29 · «в сети» — the page asked within these 15 s; no question for 2 min — «вышел из игры». */
export const ONLINE_MS = 15_000;
export const GONE_MS = 120_000;
/** PL-27 · a nick of 2–30 characters. */
export const NAME_MIN = 2;
export const NAME_MAX = 30;
/** The key cookie lives as long as a long game (a 30-day series and its finale). */
export const ROOM_COOKIE_MAX_AGE_S = 60 * 24 * 3600;
/** Rooms of one project listed in the cabinet. */
const ROOMS_LISTED = 50;

export type RoomStatus = 'ACTIVE' | 'FINISHED';
export type MemberStatus = 'IN_GAME' | 'LEFT' | 'EXCLUDED';
/** PL-29 · what the others see: in the game and polling, in the game but quiet, gone (no poll for 2 min, or «Покинуть игру»). */
export type Presence = 'online' | 'offline' | 'gone';

export interface RoomMemberView {
  id: string;
  name: string;
  status: MemberStatus;
  presence: Presence;
  isService: boolean;
  joinedAt: string;
  /** PL-30 · the checked photo; null — the initials (a member) or «без фото» (a service member). */
  avatarUrl: string | null;
  /** PL-31 · «создан …» of a service member as the creator wrote it; null — the moment the room began. */
  created: string | null;
}

export interface RoomSummary {
  code: string;
  status: RoomStatus;
  maxMembers: number;
  /** Members in the game now (PL-27, the live counter). */
  members: number;
  online: number;
  startedAt: string;
  finishedAt: string | null;
  /** D-23 · the stage of the game; null — none. */
  stage: string | null;
}

/** What the page `/g/{code}` gets: the counter for everybody, the list only for a member (and its own entry). */
export interface RoomPublicView {
  code: string;
  title: string;
  status: RoomStatus;
  maxMembers: number;
  members: number;
  full: boolean;
  passwordRequired?: true;
  ageRequired?: true;
  me: { id: string; name: string; status: MemberStatus } | null;
  /** When the game began: «создан …» of a service member without its own caption (PL-31). */
  startedAt: string;
  /** D-23 · the stage of the game the organizer named; null — none. */
  stage: string | null;
  list: RoomMemberView[];
}

export type RoomRow = typeof schema.rooms.$inferSelect;
export type MemberRow = typeof schema.roomMembers.$inferSelect;

/** The cookie that keeps the key of the member of one room: read only by the API of this room. */
export const roomCookieName = (code: string): string => `bk_room_${code}`;
export const roomCookiePath = (code: string): string => `/api/v1/rooms/${code}`;

const keyHash = (key: string): string => createHash('sha256').update(`room-member:${key}`).digest('hex');

/** A nick as shown: no control or invisible characters, spaces collapsed. */
export function normalizeName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function presenceOf(m: Pick<MemberRow, 'status' | 'lastSeenAt' | 'isService'>, now: Date): Presence {
  if (m.isService) return 'offline';
  if (m.status !== 'IN_GAME') return 'gone';
  const quiet = now.getTime() - m.lastSeenAt.getTime();
  if (quiet <= ONLINE_MS) return 'online';
  return quiet <= GONE_MS ? 'offline' : 'gone';
}

/**
 * PL-27, PL-29 · rooms of «Совместная игра» (§17, ADR-180). The organizer (the owner of the project) starts a room of the published
 * version; people join at `/g/{code}` with a nick and the consent, without an account, and the browser keeps a random key in an httpOnly
 * cookie (only its hash is stored). The same browser comes back as the same member. The organizer ends the game: the room is read only.
 */
@Injectable()
export class RoomsService {
  private dictionary: { at: number; terms: ReturnType<typeof compileTerms>; blocked: readonly string[] } | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly play: PlayService,
    private readonly entitlements: EntitlementsService,
    private readonly rules: RoomRulesService,
    @Optional() private readonly safety?: SafetyService,
    @Optional() @Inject(PLAY_CAPTCHA) private readonly captcha?: PlayCaptcha | null,
  ) {}

  // ── The organizer ───────────────────────────────────────────────────────

  /**
   * PL-27 · «Начать игру»: only the owner, only a published project with «Совместная игра» switched on and the details of the operator of
   * personal data filled (the nicks of members are personal data, B-20). The places: the setting of the project within the tariff.
   */
  async start(userId: string, projectId: string, now = new Date()): Promise<RoomSummary> {
    const project = await this.owned(userId, projectId);
    if (!project.publishedVersionId) throw fail(409, 'NOT_PUBLISHED', 'Сначала опубликуйте сборку — игра начинается с опубликованной версии.');
    const p = await this.play.playable(projectId);
    const room = p.doc.settings.room;
    if (!room?.enabled) throw fail(409, 'ROOM_OFF', 'В сборке не включена «Совместная игра». Включите её в редакторе (Логика → Прохождение → Совместная игра) и опубликуйте сборку снова.');
    if (!project.operatorInfo || operatorInfoProblem(project.operatorInfo) !== null) {
      throw fail(409, 'OPERATOR_INFO_REQUIRED', 'Участники игры называют себя — это персональные данные. Заполните сведения об операторе ПД на вкладке «Оператор ПД» перед началом игры.');
    }
    if (!dpaAcceptedCurrent(project.dpaAcceptedAt)) throw fail(409, 'DPA_REQUIRED', 'Примите (или примите заново — условия обновлены 9 декабря 2026 года) условия поручения обработки персональных данных на вкладке «Оператор ПД» перед началом игры.');
    if (!project.operatorAckAt) throw fail(409, 'OPERATOR_ACK_REQUIRED', 'Подтвердите на вкладке «Оператор ПД», что вы становитесь оператором персональных данных участников, — и начните игру.');
    if (!(await this.play.consentText(projectId, { room: true }))) throw fail(409, 'CONSENT_UNAVAILABLE', 'Текст согласия участника сейчас недоступен. Попробуйте позже.');
    // D-25 · the plan decides whether the game is on at all and how many games of the owner go at once.
    const allowance = await this.entitlements.roomsAllowance(project.ownerId, projectId, now);
    if (!allowance.enabled) throw fail(402, 'PLAN_LIMIT', `«Совместная игра» недоступна на тарифе «${allowance.planTitle}». Перейдите на другой тариф на странице «Тариф и оплата» — и начните игру.`);
    const limit = await this.entitlements.roomMembersLimit(project.ownerId, projectId, now);
    const maxMembers = Math.min(room.maxMembers ?? limit, limit);
    const roomId = createId();
    // PL-31 · the characters of the project are in the room from its start: in the list and the counter, nobody plays them.
    // The list keeps the creator's order (members are listed by the moment they came in): a millisecond apart, before the room began.
    const characters = room.serviceMembers ?? [];
    const service = characters.map((m, i) => ({
      id: createId(),
      roomId,
      name: m.name,
      isService: true,
      keyHash: null,
      avatarMediaId: m.avatar?.id ?? null,
      avatarSource: m.avatar?.source ?? null,
      serviceRef: m.id,
      createdNote: m.created ?? null,
      joinedAt: new Date(now.getTime() - (characters.length - i)),
      lastSeenAt: now,
    }));
    const created = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'rooms-owner:' + userId}))`);
      const [going] = await tx.select({ n: count() }).from(schema.rooms).where(and(eq(schema.rooms.organizerId, userId), eq(schema.rooms.status, 'ACTIVE')));
      if ((going?.n ?? 0) >= allowance.concurrent) throw fail(402, 'PLAN_LIMIT', `На тарифе «${allowance.planTitle}» одновременно идёт не больше ${allowance.concurrent} ${plural(allowance.concurrent, 'игры', 'игры', 'игр')}. Завершите одну из них или перейдите на другой тариф.`);
      const [row] = await tx.insert(schema.rooms).values({ id: roomId, code: this.newCode(), projectId, versionId: p.versionId, organizerId: userId, maxMembers, startedAt: now }).returning();
      const members = service.length ? await tx.insert(schema.roomMembers).values(service).returning() : [];
      return { row: row!, members };
    });
    // TR-19 · the jobs of time of the room: «в момент», «через N от начала», «каждый день».
    await this.rules.scheduleStart(roomId, p.doc, now);
    return this.summaryOf(created.row, created.members, now);
  }

  /** The rooms of a project, newest first, with their live counters. */
  async list(userId: string, projectId: string, now = new Date()): Promise<{ rooms: RoomSummary[]; enabled: boolean; published: boolean }> {
    const project = await this.owned(userId, projectId);
    const rows = await this.db.select().from(schema.rooms).where(eq(schema.rooms.projectId, projectId)).orderBy(desc(schema.rooms.startedAt)).limit(ROOMS_LISTED);
    const members = rows.length ? await this.db.select().from(schema.roomMembers).where(inArray(schema.roomMembers.roomId, rows.map((r) => r.id))) : [];
    const doc = await this.publishedDoc(project.publishedVersionId);
    return { rooms: rows.map((r) => this.summaryOf(r, members.filter((m) => m.roomId === r.id), now)), enabled: doc?.settings.room?.enabled === true, published: Boolean(project.publishedVersionId) };
  }

  /** The room for the organizer: the counter and every member with presence. A room of another project is «not found» (IDOR). */
  async detail(userId: string, projectId: string, code: string, now = new Date()): Promise<RoomSummary & { list: RoomMemberView[] }> {
    const room = await this.roomOfOwner(userId, projectId, code);
    const members = await this.membersOf(room.id);
    const ready = await this.readyAvatars(room, members);
    return { ...this.summaryOf(room, members, now), list: members.map((m) => this.memberView(m, now, ready.has(m.id) ? `/api/v1/projects/${projectId}/rooms/${room.code}/members/${m.id}/avatar?v=${m.avatarMediaId}` : null)) };
  }

  /** PL-27 · «Завершить игру»: no one joins any more, the room and its results are kept and read. */
  async finish(userId: string, projectId: string, code: string, now = new Date()): Promise<RoomSummary & { list: RoomMemberView[] }> {
    const room = await this.roomOfOwner(userId, projectId, code);
    if (room.status === 'ACTIVE') await this.db.update(schema.rooms).set({ status: 'FINISHED', finishedAt: now }).where(and(eq(schema.rooms.id, room.id), eq(schema.rooms.status, 'ACTIVE')));
    return this.detail(userId, projectId, code, now);
  }

  /** PL-27 · Q-02…Q-04 · the QR of the room's address `/g/{code}` in the formats of an access point. */
  async qr(userId: string, projectId: string, code: string, format: 'svg' | 'png' | 'pdf', opts: { size?: 1024 | 2048 | 4096; layout?: PrintLayout; point?: string } = {}): Promise<string | Buffer> {
    const room = await this.roomOfOwner(userId, projectId, code);
    // Q-06 · the QR of a place (an access point «serial-office-N») carries its code: the entries through it are counted for that point.
    const point = opts.point ? await this.pointOf(projectId, opts.point) : null;
    const url = `${this.config.webUrl}/g/${room.code}${point ? `?s=${encodeURIComponent(point.code)}` : ''}`;
    if (format === 'svg') return buildSvg(url, DEFAULT_QR_STYLE, null, true).svg;
    if (format === 'png') return renderPng(url, DEFAULT_QR_STYLE, null, opts.size ?? 1024);
    return renderPdf(await renderPng(url, DEFAULT_QR_STYLE, null, 2048), opts.layout ?? 'a4');
  }

  /** Q-06 · the access point of the project by its code; null — there is none (a stray code from a link is simply not counted). */
  private async pointOf(projectId: string, code: string): Promise<{ id: string; code: string } | null> {
    const [ap] = await this.db.select({ id: schema.accessPoints.id, code: schema.accessPoints.code }).from(schema.accessPoints).where(and(eq(schema.accessPoints.projectId, projectId), eq(schema.accessPoints.code, code)));
    return ap ?? null;
  }

  /**
   * Q-06 · a new member who came by the QR or the link of an access point is an «open» of that point (and of the project) on that day;
   * the passage of the member brings the point its «начатые» and «завершённые» (`source` of the start of the passage).
   */
  private async countEntry(projectId: string, source: unknown, now: Date): Promise<void> {
    if (typeof source !== 'string' || source === '') return;
    const ap = await this.pointOf(projectId, source);
    if (!ap) return;
    const day = now.toISOString().slice(0, 10);
    for (const accessPointId of [ap.id, '']) {
      await this.db
        .insert(schema.projectStatsDaily)
        .values({ projectId, day, accessPointId, opens: 1 })
        .onConflictDoUpdate({ target: [schema.projectStatsDaily.projectId, schema.projectStatsDaily.day, schema.projectStatsDaily.accessPointId], set: { opens: sql`${schema.projectStatsDaily.opens} + 1` } });
    }
  }

  // ── The member ──────────────────────────────────────────────────────────

  /**
   * PL-27, PL-29 · the page of the room. Everybody sees the title, the state and the counter; a member also sees the others with presence.
   * Each look of a member in an active room is its poll: it keeps the member «в сети».
   */
  async view(code: string, cookie: string | undefined, now = new Date()): Promise<RoomPublicView> {
    const room = await this.roomByCode(code);
    let me = await this.memberByCookie(room, cookie);
    if (me && room.status === 'ACTIVE' && me.status === 'IN_GAME') {
      await this.db.update(schema.roomMembers).set({ lastSeenAt: now }).where(eq(schema.roomMembers.id, me.id));
      me = { ...me, lastSeenAt: now };
    }
    return this.publicView(room, me, now);
  }

  /**
   * PL-27 · «Войти в игру». The same browser (its key) comes back as the same member, also after «Покинуть игру». A new member needs a
   * nick (2–30 characters, not caught by the stop words) and the consent (B-20); the entries from one address are limited per hour, past
   * the limit with SmartCaptcha (TS-13); the places are counted under a lock of the room, so a crowd at the QR never goes over the limit.
   */
  async join(code: string, body: { name?: unknown; consent?: unknown; captchaToken?: unknown; source?: unknown; password?: unknown; unlock?: unknown; age18?: unknown }, cookie: string | undefined, ip: string, now = new Date()): Promise<{ view: RoomPublicView; key: string | null; unlock: string | undefined }> {
    const room = await this.roomByCode(code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — войти в неё уже нельзя.');
    const unlock = await this.play.requireRoomAccess(room.projectId, body, ip);
    const known = await this.memberByCookie(room, cookie);
    if (known) {
      if (known.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из этой игры.');
      await this.db.update(schema.roomMembers).set({ status: 'IN_GAME', lastSeenAt: now, leftAt: null, awayNotedAt: null }).where(eq(schema.roomMembers.id, known.id));
      // TR-17 · «вошёл» is also a member who left by «Покинуть игру» and came back.
      if (known.status === 'LEFT') {
        // D-23 · the archive of entries keeps the return with the address of that moment.
        await this.db.insert(schema.roomEntries).values({ id: createId(), roomId: room.id, memberId: known.id, kind: 'RETURNED', ipHash: hashIp(ip, now, 64), createdAt: now });
        await this.rules.fire(room.id, { kind: 'joined', actor: known.id, subject: known.id }, now);
      }
      return { view: await this.view(code, cookie, now), key: null, unlock };
    }
    if (body.consent !== true) throw fail(400, 'CONSENT_REQUIRED', 'Отметьте согласие на обработку персональных данных — без него войти в игру нельзя.');
    const name = normalizeName(body.name);
    if (name.length < NAME_MIN || name.length > NAME_MAX) throw fail(400, 'INVALID_NAME', `Имя — от ${NAME_MIN} до ${NAME_MAX} знаков.`);
    if (!/[\p{L}\p{N}]/u.test(name)) throw fail(400, 'INVALID_NAME', 'В имени нужна хотя бы одна буква или цифра.');
    if (findTerms(name, await this.stopTerms()).length > 0) throw fail(400, 'NAME_REFUSED', 'Такое имя нельзя использовать. Выберите другое.');

    const ipHash = hashIp(ip, now, 64);
    const [recent] = await this.db.select({ n: count() }).from(schema.roomMembers).where(and(eq(schema.roomMembers.ipHash, ipHash), gte(schema.roomMembers.joinedAt, new Date(now.getTime() - 3_600_000))));
    await admitByAddress(this.captcha ?? null, { recent: recent?.n ?? 0, limit: this.config.playLimits?.roomJoinsPerHourPerIp ?? 60, token: body.captchaToken, ip, refused: 'Слишком много входов в игры с вашего адреса. Попробуйте позже.' });

    const consent = await this.consentDocument();
    const key = randomBytes(32).toString('base64url');
    const memberId = createId();
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'room:' + room.id}))`);
      const [current] = await tx.select({ status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id));
      if (current?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — войти в неё уже нельзя.');
      // A member who left keeps the place: the same browser may come back.
      const [taken] = await tx.select({ n: count() }).from(schema.roomMembers).where(and(eq(schema.roomMembers.roomId, room.id), eq(schema.roomMembers.isService, false)));
      if ((taken?.n ?? 0) >= room.maxMembers) throw fail(409, 'ROOM_FULL', `В игре уже ${room.maxMembers} ${plural(room.maxMembers, 'участник', 'участника', 'участников')} — мест больше нет.`);
      await tx.insert(schema.roomMembers).values({ id: memberId, roomId: room.id, name, keyHash: keyHash(key), ipHash, joinedAt: now, lastSeenAt: now });
      // D-23 · the archive of entries: the new member and the address they came from (a hash that changes every day, TS-13).
      await tx.insert(schema.roomEntries).values({ id: createId(), roomId: room.id, memberId, kind: 'JOINED', ipHash, createdAt: now });
      // 152-ФЗ ч. 3 ст. 9 · the evidence of the consent stays after the room is deleted (no foreign key on the subject).
      await tx.insert(schema.consentRecords).values({
        subjectType: 'PARTICIPANT',
        subjectId: memberId,
        legalDocumentId: consent?.id ?? null,
        kind: 'ROOM_MEMBER_PD',
        acceptedAt: now,
        ipHash,
        evidence: { checkboxText: ROOM_CONSENT_CHECKBOX, documentUrl: `/g/${room.code}/consent`, projectId: room.projectId, roomCode: room.code, ...(consent ? { templateVersion: consent.version } : {}) },
      });
    });
    const token = `${memberId}.${key}`;
    await this.countEntry(room.projectId, body.source, now).catch(() => undefined);
    await this.rules.fire(room.id, { kind: 'joined', actor: memberId, subject: memberId }, now);
    return { view: await this.view(code, token, now), key: token, unlock };
  }

  /** PL-29 · «Покинуть игру»: the member is «вышел из игры» at once; the same browser may come back by «Вернуться в игру». */
  async leave(code: string, cookie: string | undefined, now = new Date()): Promise<RoomPublicView> {
    const room = await this.roomByCode(code);
    const me = await this.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (room.status === 'ACTIVE' && me.status === 'IN_GAME') {
      await this.db.update(schema.roomMembers).set({ status: 'LEFT', leftAt: now }).where(eq(schema.roomMembers.id, me.id));
      await this.db.insert(schema.roomEntries).values({ id: createId(), roomId: room.id, memberId: me.id, kind: 'LEFT', ipHash: null, createdAt: now });
      await this.rules.fire(room.id, { kind: 'left', actor: me.id, subject: me.id }, now);
    }
    return this.publicView(room, await this.memberByCookie(room, cookie), now);
  }

  /** B-20 · the text of the consent a member of this room gives (the operator is the creator of the project). */
  async consent(code: string): Promise<{ title: string; version: number; markdown: string }> {
    const room = await this.roomByCode(code);
    const text = await this.play.consentText(room.projectId, { room: true });
    if (!text) throw fail(404, 'NOT_FOUND', 'Недоступно');
    return text;
  }

  // ── Inside ──────────────────────────────────────────────────────────────

  private async owned(userId: string, projectId: string) {
    const [p] = await this.db
      .select({ id: schema.projects.id, ownerId: schema.projects.ownerId, publishedVersionId: schema.projects.publishedVersionId, deletedAt: schema.projects.deletedAt, operatorInfo: schema.projects.operatorInfo, dpaAcceptedAt: schema.projects.dpaAcceptedAt, operatorAckAt: schema.projects.operatorAckAt })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId));
    // Another person's project is «not found», not «forbidden»: its existence is not told (IDOR).
    if (!p || p.deletedAt || p.ownerId !== userId) throw fail(404, 'NOT_FOUND', 'Сборка не найдена.');
    return p;
  }

  async roomOfOwner(userId: string, projectId: string, code: string): Promise<RoomRow> {
    await this.owned(userId, projectId);
    const [room] = await this.db.select().from(schema.rooms).where(and(eq(schema.rooms.code, String(code)), eq(schema.rooms.projectId, projectId)));
    if (!room) throw fail(404, 'NOT_FOUND', 'Игра не найдена.');
    return room;
  }

  async roomByCode(code: string): Promise<RoomRow> {
    if (!/^[a-z0-9]{6,20}$/.test(code)) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    const [room] = await this.db
      .select({ room: schema.rooms })
      .from(schema.rooms)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.rooms.projectId))
      .where(and(eq(schema.rooms.code, code), sql`${schema.projects.deletedAt} is null`));
    if (!room) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    return room.room;
  }

  /** The member whose key the browser holds — of this room only: a key of another room, or a forged one, is nobody. */
  async memberByCookie(room: RoomRow, cookie: string | undefined): Promise<MemberRow | null> {
    if (!cookie || cookie.length > 200) return null;
    const dot = cookie.indexOf('.');
    if (dot <= 0) return null;
    const id = cookie.slice(0, dot);
    const key = cookie.slice(dot + 1);
    const [m] = await this.db.select().from(schema.roomMembers).where(and(eq(schema.roomMembers.id, id), eq(schema.roomMembers.roomId, room.id)));
    if (!m?.keyHash) return null;
    const given = Buffer.from(keyHash(key));
    const kept = Buffer.from(m.keyHash);
    if (!(given.length === kept.length && timingSafeEqual(given, kept))) return null;
    // D-23 · the organizer closed the entrance: the browser of this member gets nothing from the room, whichever way it asks.
    if (m.blockedAt !== null) throw fail(403, 'BLOCKED', 'Организатор закрыл вам вход в эту игру.');
    return m;
  }

  async membersOf(roomId: string): Promise<MemberRow[]> {
    return this.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, roomId)).orderBy(asc(schema.roomMembers.joinedAt), asc(schema.roomMembers.id));
  }

  private async publicView(room: RoomRow, me: MemberRow | null, now: Date): Promise<RoomPublicView> {
    const [project] = await this.db.select({ title: schema.projects.title, settings: schema.projects.settings }).from(schema.projects).where(eq(schema.projects.id, room.projectId));
    const members = await this.membersOf(room.id);
    const summary = this.summaryOf(room, members, now);
    const places = members.filter((m) => !m.isService).length;
    // Only a member sees who else is here; an excluded one sees only that.
    const sees = me !== null && me.status !== 'EXCLUDED';
    const ready = sees ? await this.readyAvatars(room, members) : new Set<string>();
    return {
      code: room.code,
      title: project?.title ?? '',
      status: summary.status,
      maxMembers: room.maxMembers,
      members: summary.members,
      full: places >= room.maxMembers,
      ...(project?.settings.passwordHash ? { passwordRequired: true as const } : {}),
      ...(project?.settings.age18 === true ? { ageRequired: true as const } : {}),
      me: me ? { id: me.id, name: me.name, status: me.status as MemberStatus } : null,
      startedAt: room.startedAt.toISOString(),
      stage: room.stage,
      // B-26 · the excluded stay in the list: the block «Участники» shows them under its filter «исключённые».
      list: sees ? members.map((m) => this.memberView(m, now, ready.has(m.id) ? `/api/v1/rooms/${room.code}/members/${m.id}/avatar?v=${m.avatarMediaId}` : null)) : [],
    };
  }

  private summaryOf(room: RoomRow, members: MemberRow[], now: Date): RoomSummary {
    const inGame = members.filter((m) => m.status === 'IN_GAME');
    return {
      code: room.code,
      status: room.status as RoomStatus,
      maxMembers: room.maxMembers,
      members: inGame.length,
      online: room.status === 'ACTIVE' ? inGame.filter((m) => presenceOf(m, now) === 'online').length : 0,
      startedAt: room.startedAt.toISOString(),
      finishedAt: room.finishedAt?.toISOString() ?? null,
      stage: room.stage,
    };
  }

  private memberView(m: MemberRow, now: Date, avatarUrl: string | null): RoomMemberView {
    return { id: m.id, name: m.name, status: m.status as MemberStatus, presence: presenceOf(m, now), isService: m.isService, joinedAt: m.joinedAt.toISOString(), avatarUrl, created: m.isService ? m.createdNote : null };
  }

  /**
   * PL-30, TS-20…TS-24 · the members whose photo may be shown: the file is processed (antivirus, EXIF removed, the check of the picture)
   * and not deleted; a photo of a service member from the library — while its item is active.
   */
  async readyAvatars(room: RoomRow, members: MemberRow[]): Promise<Set<string>> {
    const own = members.filter((m) => m.avatarMediaId && m.avatarSource === 'media').map((m) => m.avatarMediaId!);
    const lib = members.filter((m) => m.avatarMediaId && m.avatarSource === 'library').map((m) => m.avatarMediaId!);
    const ok = new Set<string>();
    if (own.length) {
      const rows = await this.db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(and(inArray(schema.media.id, own), eq(schema.media.ownerId, room.organizerId), eq(schema.media.status, 'READY'), isNull(schema.media.deletedAt)));
      for (const r of rows) ok.add(r.id);
    }
    if (lib.length) {
      const rows = await this.db
        .select({ id: schema.libraryItems.id })
        .from(schema.libraryItems)
        .innerJoin(schema.media, eq(schema.media.id, schema.libraryItems.mediaId))
        .where(and(inArray(schema.libraryItems.id, lib), eq(schema.libraryItems.active, true), eq(schema.media.status, 'READY'), isNull(schema.media.deletedAt)));
      for (const r of rows) ok.add(r.id);
    }
    return new Set(members.filter((m) => m.avatarMediaId && ok.has(m.avatarMediaId)).map((m) => m.id));
  }

  private async publishedDoc(versionId: string | null): Promise<ProjectDocument | null> {
    if (!versionId) return null;
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    return (v?.document as ProjectDocument | undefined) ?? null;
  }

  private async consentDocument(): Promise<{ id: string; version: number } | null> {
    const [row] = await this.db
      .select({ id: schema.legalDocuments.id, version: schema.legalDocuments.version })
      .from(schema.legalDocuments)
      .where(eq(schema.legalDocuments.type, 'PARTICIPANT_CONSENT_TEMPLATE'))
      .orderBy(desc(schema.legalDocuments.version))
      .limit(1);
    return row ?? null;
  }

  /** P9.1 · the stop words of the admin, as for the nicks of a board (D-16); short words only as whole words. */
  private async stopTerms(): Promise<ReturnType<typeof compileTerms>> {
    return (await this.chatDictionary()).stops;
  }

  /** P9.1, B-27 · the stop words and the stop-list of sites of the admin, kept for a minute: the nicks and the messages of the rooms. */
  async chatDictionary(): Promise<{ stops: ReturnType<typeof compileTerms>; blocked: readonly string[] }> {
    const now = Date.now();
    if (this.dictionary && now - this.dictionary.at < 60_000) return { stops: this.dictionary.terms, blocked: this.dictionary.blocked };
    const dict = this.safety ? await this.safety.dictionary() : { stopTerms: [], blockedDomains: [] };
    const terms = compileTerms(dict.stopTerms.map((t) => ({ id: t.id, text: t.text, exact: t.text.replace(/[^\p{L}\p{N}]/gu, '').length <= 3 })));
    this.dictionary = { at: now, terms, blocked: dict.blockedDomains };
    return { stops: terms, blocked: dict.blockedDomains };
  }

  private newCode(): string {
    return Array.from(randomBytes(10), (x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
  }
}

/** The text of the checkbox on the page of the room, kept as the evidence of the consent. */
export const ROOM_CONSENT_CHECKBOX = 'Я согласен(на) на обработку моих персональных данных (имени в игре, сообщений, голосов и действий в игре; имя и баллы видны другим участникам и на табло игры) организатором игры';

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

