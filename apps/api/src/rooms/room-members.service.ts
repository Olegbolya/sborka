import { Inject, Injectable } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import { and, count, eq, gte, isNull } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { MediaService } from '../media/media.service.js';
import { SignatureError, checkSignature } from '../media/signatures.js';
import { LocalStorageService, servedKey } from '../media/storage.js';
import { DB } from '../tokens.js';
import { type MemberRow, type RoomPublicView, type RoomRow, RoomsService } from './rooms.service.js';
import { RoomRulesService } from './room-rules.service.js';

/** PL-30 · the photo of a member: at most this size, and at most so many changes an hour. */
export const AVATAR_MAX_BYTES = 10 * 1024 * 1024;
export const AVATARS_PER_HOUR = 5;
/** PL-30 · all the members of one room together change photos at most this often an hour: the quota of the organizer is not a dump. */
export const ROOM_AVATARS_PER_HOUR = 100;
/** PL-30 · a card opened again within a minute is the same look: the journal and the rules (TR-17) get one event. */
export const PROFILE_VIEW_REPEAT_MS = 60_000;
/** The looks of one member written in ten minutes at most: more is not a person looking at cards. */
export const PROFILE_VIEWS_PER_WINDOW = 60;
export const PROFILE_VIEW_WINDOW_MS = 10 * 60_000;

/** Pictures a photo may be: animated ones (APNG, GIF) and anything else are refused. */
const PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/heic', 'image/heif']);

/**
 * B-26, PL-30, PL-31 · the members of a room as cards: a member's own photo (through the usual upload of media with its checks — the file
 * is the organizer's, as the operator of the personal data of the game), the photos on the cards, the event «просмотр профиля».
 */
@Injectable()
export class RoomMembersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly media: MediaService,
    private readonly storage: LocalStorageService,
    private readonly rules: RoomRulesService,
  ) {}

  /**
   * PL-30 · a member opened another member's card: the event «просмотр профиля» of the room (for the journal and TR-17). The same card
   * opened again within a minute, the own card, a member of another room — nothing is written.
   */
  async profileView(code: string, cookie: string | undefined, body: { memberId?: unknown }, now = new Date()): Promise<{ recorded: boolean }> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.player(room, cookie);
    const target = typeof body.memberId === 'string' ? body.memberId : '';
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(target)) throw fail(400, 'INVALID_MEMBER', 'Неверный участник.');
    const [whose] = await this.db.select({ id: schema.roomMembers.id }).from(schema.roomMembers).where(and(eq(schema.roomMembers.id, target), eq(schema.roomMembers.roomId, room.id)));
    if (!whose) throw fail(404, 'NOT_FOUND', 'Такого участника в игре нет.');
    if (target === me.id) return { recorded: false };
    const out = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена.');
      const views = and(eq(schema.roomEvents.roomId, room.id), eq(schema.roomEvents.kind, 'PROFILE_VIEW'), eq(schema.roomEvents.actorMemberId, me.id));
      const [again] = await tx.select({ n: count() }).from(schema.roomEvents).where(and(views, eq(schema.roomEvents.memberId, target), gte(schema.roomEvents.createdAt, new Date(now.getTime() - PROFILE_VIEW_REPEAT_MS))));
      if ((again?.n ?? 0) > 0) return { recorded: false };
      const [many] = await tx.select({ n: count() }).from(schema.roomEvents).where(and(views, gte(schema.roomEvents.createdAt, new Date(now.getTime() - PROFILE_VIEW_WINDOW_MS))));
      if ((many?.n ?? 0) >= PROFILE_VIEWS_PER_WINDOW) return { recorded: false };
      const seq = locked.seq + 1;
      await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
      await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'PROFILE_VIEW', actorKind: 'MEMBER', actorMemberId: me.id, memberId: target, createdAt: now });
      return { recorded: true };
    });
    // TR-17 · «открыл карточку»: who opened it did it, whose card it is — the event is about that member.
    if (out.recorded) await this.rules.fire(room.id, { kind: 'profileView', actor: me.id, subject: target }, now);
    return out;
  }

  /**
   * PL-30 · the member sets the own photo (a file) or removes it (null). The file goes through the usual upload of media: its signature,
   * the size of the tariff, the quota, then the worker — antivirus, EXIF removed, the check of the picture; until it is READY the card
   * keeps the initials. The old photo is deleted.
   */
  async setAvatar(code: string, cookie: string | undefined, file: Buffer | null, now = new Date()): Promise<RoomPublicView> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.player(room, cookie);
    // A first look refuses before the file is stored; the binding count is made again under the lock of the room below.
    await this.checkAvatarLimits(this.db, room.id, me.id, now);
    let mediaId: string | null = null;
    if (file) {
      if (file.length > AVATAR_MAX_BYTES) throw fail(413, 'FILE_TOO_LARGE', 'Фото больше 10 МБ — выберите поменьше.');
      const sign = await checkSignature(file).catch((e: unknown) => {
        if (e instanceof SignatureError) return null;
        throw e;
      });
      if (!sign || sign.kind !== 'IMAGE' || !PHOTO_MIMES.has(sign.mime)) throw fail(400, 'NOT_A_PHOTO', 'Это не фотография — выберите файл JPEG, PNG или WebP.');
      try {
        mediaId = (await this.media.uploadBuffer(room.organizerId, file)).id;
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 402) throw fail(409, 'ORGANIZER_STORAGE_FULL', 'У организатора игры закончилось место для файлов — фото сейчас не загрузить.');
        if (e instanceof HttpException && e.getStatus() === 503) throw fail(503, 'UPLOADS_OFF', 'Загрузка фото временно отключена. Попробуйте позже.');
        throw e;
      }
    }
    let old: string | null = null;
    try {
      await this.db.transaction(async (tx) => {
        const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
        if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
        const [fresh] = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, me.id));
        if (fresh?.status !== 'IN_GAME') throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё.');
        await this.checkAvatarLimits(tx, room.id, me.id, now);
        // The photo replaced is read under the lock: two uploads at once never leave a file nobody points to.
        old = fresh.avatarSource === 'media' ? fresh.avatarMediaId : null;
        const seq = locked.seq + 1;
        await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
        await tx.update(schema.roomMembers).set({ avatarMediaId: mediaId, avatarSource: mediaId ? 'media' : null, lastSeenAt: now }).where(eq(schema.roomMembers.id, me.id));
        await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'AVATAR', actorKind: 'MEMBER', actorMemberId: me.id, memberId: me.id, after: mediaId ? 'set' : 'removed', createdAt: now });
      });
    } catch (e) {
      // The new file is stored but not taken: it is deleted, not left in the organizer's media.
      if (mediaId) await this.media.delete(room.organizerId, mediaId, true).catch(() => undefined);
      throw e;
    }
    // The old photo is nobody's any more: the file and its variants are deleted, not kept in the organizer's media.
    if (old && old !== mediaId) await this.media.delete(room.organizerId, old, true).catch(() => undefined);
    return this.rooms.view(code, cookie, now);
  }

  /** PL-30 · five changes an hour for a member, a hundred for the whole room. */
  private async checkAvatarLimits(q: Pick<Db, 'select'>, roomId: string, memberId: string, now: Date): Promise<void> {
    const avatars = and(eq(schema.roomEvents.roomId, roomId), eq(schema.roomEvents.kind, 'AVATAR'), gte(schema.roomEvents.createdAt, new Date(now.getTime() - 3_600_000)));
    const [mine] = await q.select({ n: count() }).from(schema.roomEvents).where(and(avatars, eq(schema.roomEvents.actorMemberId, memberId)));
    if ((mine?.n ?? 0) >= AVATARS_PER_HOUR) throw fail(429, 'TOO_MANY_REQUESTS', 'Фото можно менять не чаще пяти раз в час. Попробуйте позже.');
    const [all] = await q.select({ n: count() }).from(schema.roomEvents).where(avatars);
    if ((all?.n ?? 0) >= ROOM_AVATARS_PER_HOUR) throw fail(429, 'TOO_MANY_REQUESTS', 'В этой игре сейчас слишком часто меняют фото. Попробуйте через час.');
  }

  /** PL-30 · the photo on a card, for a member of this room (not an excluded one). */
  async avatarForMember(code: string, cookie: string | undefined, memberId: string): Promise<{ path: string; mime: string }> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me || me.status === 'EXCLUDED') throw fail(404, 'NOT_FOUND', 'Фото нет.');
    return this.avatarFile(room, memberId);
  }

  /** PL-30 · the photo on a card for the organizer in the cabinet. */
  async avatarForOrganizer(userId: string, projectId: string, code: string, memberId: string): Promise<{ path: string; mime: string }> {
    return this.avatarFile(await this.rooms.roomOfOwner(userId, projectId, code), memberId);
  }

  private async avatarFile(room: RoomRow, memberId: string): Promise<{ path: string; mime: string }> {
    const [m] = await this.db.select().from(schema.roomMembers).where(and(eq(schema.roomMembers.id, String(memberId)), eq(schema.roomMembers.roomId, room.id)));
    if (!m?.avatarMediaId || !(await this.rooms.readyAvatars(room, [m])).has(m.id)) throw fail(404, 'NOT_FOUND', 'Фото нет.');
    if (m.avatarSource === 'library') {
      const [lib] = await this.db
        .select({ ownerId: schema.media.ownerId, id: schema.media.id, mime: schema.media.mime, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
        .from(schema.libraryItems)
        .innerJoin(schema.media, eq(schema.media.id, schema.libraryItems.mediaId))
        .where(eq(schema.libraryItems.id, m.avatarMediaId));
      if (!lib?.ownerId) throw fail(404, 'NOT_FOUND', 'Фото нет.');
      return { path: this.storage.getPath(servedKey(lib.ownerId, lib.id, lib.variants, lib.storagePrefix)), mime: lib.mime };
    }
    const [row] = await this.db
      .select({ mime: schema.media.mime, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(eq(schema.media.id, m.avatarMediaId), eq(schema.media.ownerId, room.organizerId), isNull(schema.media.deletedAt)));
    if (!row) throw fail(404, 'NOT_FOUND', 'Фото нет.');
    return { path: this.storage.getPath(servedKey(room.organizerId, m.avatarMediaId, row.variants, row.storagePrefix)), mime: row.mime };
  }

  /** A member in the game: a service member has no key, so nobody acts as it here (PL-31). */
  private async player(room: RoomRow, cookie: string | undefined): Promise<MemberRow> {
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (me.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из этой игры.');
    if (me.status !== 'IN_GAME') throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё.');
    return me;
  }
}
