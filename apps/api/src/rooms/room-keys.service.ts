import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { type MemberRow, type RoomRow, RoomsService } from './rooms.service.js';

/** What the organizer sees of the keys and of who may be blocked. */
export interface RoomKeysPanel {
  services: Array<{ id: string; name: string }>;
  keys: Array<{ id: string; serviceId: string; serviceName: string; holderId: string; holderName: string; issuedAt: string; revokedAt: string | null }>;
  members: Array<{ id: string; name: string; status: string; blocked: boolean }>;
}

/** A key a player holds, as that player's own page needs it. */
export interface HeldKey {
  serviceId: string;
  name: string;
}

/**
 * D-23, D-24 · the keys of the service members and the blocking of a member (ADR-193). The organizer gives a key to a player and takes it
 * back; the holder may then write in the name of the character — the journal of the organizer signs it «ключом: <holder>». The organizer
 * blocks any player, a holder too: a blocked player is shut out on the server (state, messages, entering with the same browser), and the
 * live keys of a blocked player are taken back at once. Everything here changes the room under the lock of its row and leaves a line in the
 * journal (for the organizer only).
 */
@Injectable()
export class RoomKeysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
  ) {}

  async panel(userId: string, projectId: string, code: string): Promise<RoomKeysPanel> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const members = await this.rooms.membersOf(room.id);
    const name = new Map(members.map((m) => [m.id, m.name]));
    const keys = await this.db.select().from(schema.roomKeys).where(eq(schema.roomKeys.roomId, room.id)).orderBy(schema.roomKeys.issuedAt);
    return {
      services: members.filter((m) => m.isService).map((m) => ({ id: m.id, name: m.name })),
      keys: keys.map((k) => ({ id: k.id, serviceId: k.serviceMemberId, serviceName: name.get(k.serviceMemberId) ?? '', holderId: k.holderMemberId, holderName: name.get(k.holderMemberId) ?? '', issuedAt: k.issuedAt.toISOString(), revokedAt: k.revokedAt?.toISOString() ?? null })),
      members: members.filter((m) => !m.isService).map((m) => ({ id: m.id, name: m.name, status: m.status, blocked: m.blockedAt !== null })),
    };
  }

  /** The keys `memberId` holds right now: a live key of a player who is in the game and not blocked. */
  async heldBy(room: RoomRow, me: MemberRow): Promise<HeldKey[]> {
    if (room.status !== 'ACTIVE' || me.status !== 'IN_GAME' || me.blockedAt !== null) return [];
    const rows = await this.db
      .select({ serviceId: schema.roomKeys.serviceMemberId, name: schema.roomMembers.name })
      .from(schema.roomKeys)
      .innerJoin(schema.roomMembers, eq(schema.roomMembers.id, schema.roomKeys.serviceMemberId))
      .where(and(eq(schema.roomKeys.roomId, room.id), eq(schema.roomKeys.holderMemberId, me.id), isNull(schema.roomKeys.revokedAt)));
    return rows;
  }

  /** The player may write in the name of `serviceId`: a live key, in the game, not blocked. Throws the reason otherwise. */
  async mayWriteAs(room: RoomRow, me: MemberRow, serviceId: string): Promise<{ name: string }> {
    const [service] = await this.db.select().from(schema.roomMembers).where(and(eq(schema.roomMembers.id, serviceId), eq(schema.roomMembers.roomId, room.id), eq(schema.roomMembers.isService, true)));
    if (!service) throw fail(400, 'INVALID_MEMBER', 'Такого служебного участника нет.');
    const [key] = await this.db
      .select({ id: schema.roomKeys.id })
      .from(schema.roomKeys)
      .where(and(eq(schema.roomKeys.roomId, room.id), eq(schema.roomKeys.serviceMemberId, serviceId), eq(schema.roomKeys.holderMemberId, me.id), isNull(schema.roomKeys.revokedAt)));
    if (!key || me.blockedAt !== null || me.status !== 'IN_GAME') throw fail(403, 'NO_KEY', 'У вас нет ключа этого участника — писать от его имени нельзя.');
    return { name: service.name };
  }

  /** D-24 · give the key of a service member to a player. */
  async issue(userId: string, projectId: string, code: string, body: { serviceId?: unknown; memberId?: unknown }, now = new Date()): Promise<RoomKeysPanel> {
    const room = await this.active(userId, projectId, code);
    if (typeof body.serviceId !== 'string' || typeof body.memberId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите служебного участника и игрока.');
    const { serviceId, memberId } = body;
    await this.db.transaction(async (tx) => {
      const lock = await this.lock(tx, room.id);
      const rows = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room.id));
      const service = rows.find((m) => m.id === serviceId && m.isService);
      const holder = rows.find((m) => m.id === memberId && !m.isService);
      if (!service) throw fail(400, 'INVALID_MEMBER', 'Такого служебного участника нет.');
      if (!holder) throw fail(400, 'INVALID_MEMBER', 'Ключ можно дать только игроку.');
      if (holder.blockedAt !== null || holder.status !== 'IN_GAME') throw fail(400, 'HOLDER_OUT', 'Ключ можно дать только тому, кто сейчас в игре и не заблокирован.');
      const [live] = await tx.select({ id: schema.roomKeys.id }).from(schema.roomKeys).where(and(eq(schema.roomKeys.roomId, room.id), eq(schema.roomKeys.serviceMemberId, serviceId), eq(schema.roomKeys.holderMemberId, memberId), isNull(schema.roomKeys.revokedAt)));
      if (live) throw fail(409, 'KEY_EXISTS', 'У этого игрока уже есть ключ.');
      await tx.insert(schema.roomKeys).values({ id: createId(), roomId: room.id, serviceMemberId: serviceId, holderMemberId: memberId, issuedAt: now, issuedBy: userId });
      await this.note(tx, room.id, lock.seq, { actorMemberId: serviceId, memberId, text: `Ключ служебного участника «${service.name}» выдан`, now });
    });
    return this.panel(userId, projectId, code);
  }

  /** D-24 · take the key back: from this moment the server refuses what is written with it. */
  async revoke(userId: string, projectId: string, code: string, keyId: string, now = new Date()): Promise<RoomKeysPanel> {
    const room = await this.active(userId, projectId, code);
    await this.db.transaction(async (tx) => {
      const lock = await this.lock(tx, room.id);
      const [key] = await tx.select().from(schema.roomKeys).where(and(eq(schema.roomKeys.id, String(keyId)), eq(schema.roomKeys.roomId, room.id)));
      if (!key) throw fail(404, 'NOT_FOUND', 'Такого ключа нет.');
      if (key.revokedAt) throw fail(409, 'KEY_REVOKED', 'Этот ключ уже отозван.');
      await tx.update(schema.roomKeys).set({ revokedAt: now, revokedBy: userId }).where(eq(schema.roomKeys.id, key.id));
      const [service] = await tx.select({ name: schema.roomMembers.name }).from(schema.roomMembers).where(eq(schema.roomMembers.id, key.serviceMemberId));
      await this.note(tx, room.id, lock.seq, { actorMemberId: key.serviceMemberId, memberId: key.holderMemberId, text: `Ключ служебного участника «${service?.name ?? ''}» отозван`, now });
    });
    return this.panel(userId, projectId, code);
  }

  /**
   * D-23, D-24 · close or open the entrance for a player (any, a key holder too). The live keys of a blocked player are taken back in the same
   * step; to unblock does not bring them back — the organizer gives a key again if they want it.
   */
  async block(userId: string, projectId: string, code: string, body: { memberId?: unknown; blocked?: unknown }, now = new Date()): Promise<RoomKeysPanel> {
    const room = await this.active(userId, projectId, code);
    if (typeof body.memberId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите игрока.');
    const blocked = body.blocked !== false;
    const memberId = body.memberId;
    await this.db.transaction(async (tx) => {
      const lock = await this.lock(tx, room.id);
      const [m] = await tx.select().from(schema.roomMembers).where(and(eq(schema.roomMembers.id, memberId), eq(schema.roomMembers.roomId, room.id)));
      if (!m || m.isService) throw fail(400, 'INVALID_MEMBER', 'Закрыть вход можно только игроку.');
      await tx.update(schema.roomMembers).set({ blockedAt: blocked ? now : null }).where(eq(schema.roomMembers.id, m.id));
      let seq = lock.seq;
      if (blocked) {
        const live = await tx.select().from(schema.roomKeys).where(and(eq(schema.roomKeys.roomId, room.id), eq(schema.roomKeys.holderMemberId, m.id), isNull(schema.roomKeys.revokedAt)));
        for (const k of live) {
          await tx.update(schema.roomKeys).set({ revokedAt: now, revokedBy: userId }).where(eq(schema.roomKeys.id, k.id));
          seq = await this.note(tx, room.id, seq, { actorMemberId: k.serviceMemberId, memberId: m.id, text: 'Ключ отозван: вход закрыт', now });
        }
      }
      await this.note(tx, room.id, seq, { memberId: m.id, kind: 'MEMBER_STATUS', text: blocked ? 'Вход закрыт организатором' : 'Вход снова открыт организатором', now });
    });
    return this.panel(userId, projectId, code);
  }

  // ── Inside ────────────────────────────────────────────────────────────────

  private async active(userId: string, projectId: string, code: string): Promise<RoomRow> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return room;
  }

  private async lock(tx: Parameters<Parameters<Db['transaction']>[0]>[0], roomId: string): Promise<{ seq: number }> {
    const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, roomId)).for('update');
    if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return { seq: locked.seq };
  }

  /** A line in the journal (for the organizer only); returns the new number of the room. */
  private async note(tx: Parameters<Parameters<Db['transaction']>[0]>[0], roomId: string, seq: number, e: { kind?: 'KEY' | 'MEMBER_STATUS'; actorMemberId?: string; memberId: string; text: string; now: Date }): Promise<number> {
    const next = seq + 1;
    await tx.insert(schema.roomEvents).values({ id: createId(), roomId, seq: next, kind: e.kind ?? 'KEY', actorKind: 'ORGANIZER', actorMemberId: e.actorMemberId ?? null, memberId: e.memberId, text: e.text, createdAt: e.now });
    await tx.update(schema.rooms).set({ seq: next }).where(eq(schema.rooms.id, roomId));
    return next;
  }
}
