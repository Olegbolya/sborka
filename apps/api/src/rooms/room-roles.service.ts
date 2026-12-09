import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { type Db, schema, serverRng } from '@blokum/db';
import { type Rng, dealRoles } from '@blokum/engine';
import { type RoomRole, createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { RoomStateService } from './room-state.service.js';
import { type RoomRow, RoomsService } from './rooms.service.js';

/** One member as the organizer sees the roles: the role and whether everybody knows it. */
export interface RoomRoleMemberView {
  memberId: string;
  name: string;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  isService: boolean;
  roleId: string | null;
  revealed: boolean;
}

export interface RoomRolesView {
  roles: RoomRole[];
  members: RoomRoleMemberView[];
}

/**
 * AC-21 · the organizer's side of the roles (ADR-190): who holds which role, the roles dealt by chance again, a role given by hand, a
 * secret role made known. Each change is a line of the journal made by the organizer — never sent to a member; a member learns only what
 * `RoomStateService` lets them know. The deal itself is the engine's, with the randomness of the server (§7.8).
 */
@Injectable()
export class RoomRolesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly state: RoomStateService,
  ) {}

  async view(userId: string, projectId: string, code: string): Promise<RoomRolesView> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    return this.viewOf(room);
  }

  private async viewOf(room: RoomRow): Promise<RoomRolesView> {
    const doc = await this.state.doc(room.versionId);
    const rows = await this.rooms.membersOf(room.id);
    return {
      roles: doc.settings.room?.roles ?? [],
      members: rows.filter((m) => m.status !== 'LEFT' || m.role !== null).map((m) => ({ memberId: m.id, name: m.name, status: m.status as RoomRoleMemberView['status'], isService: m.isService, roleId: m.role, revealed: m.roleRevealed })),
    };
  }

  /** «Раздать роли»: dealt anew by chance among the members in the game, as the rule `Роли → раздать` would. */
  async deal(userId: string, projectId: string, code: string, now = new Date(), rng: Rng = serverRng()): Promise<RoomRolesView> {
    const room = await this.active(userId, projectId, code);
    const roles = (await this.state.doc(room.versionId)).settings.room?.roles ?? [];
    if (roles.length === 0) throw fail(400, 'NO_ROLES', 'В этой игре ещё нет ролей: добавьте их в редакторе — Логика → Прохождение → Совместная игра → Роли.');
    await this.locked(room, now, (rows) => {
      const holders = rows.map((m) => ({ id: m.id, isService: m.isService, status: m.status as 'IN_GAME' | 'LEFT' | 'EXCLUDED', role: m.role, roleRevealed: m.roleRevealed }));
      const r = dealRoles(roles, holders, rng);
      if (r.problems.length > 0 && r.assignments.length === 0) throw fail(400, 'DEAL_IMPOSSIBLE', `${r.problems.join('. ')}.`);
      const serviceIds = new Set(roles.filter((x) => x.service).map((x) => x.id));
      const dealt = new Map(r.assignments.map((a) => [a.memberId, a.role]));
      const out: Array<{ memberId: string; role: string | null; revealed: boolean; text: string }> = [];
      for (const m of rows) {
        if (m.isService || m.status !== 'IN_GAME') continue;
        if (!dealt.has(m.id)) {
          if (m.role && !serviceIds.has(m.role)) out.push({ memberId: m.id, role: null, revealed: false, text: 'роль снята' });
          continue;
        }
        const role = dealt.get(m.id) ?? null;
        out.push({ memberId: m.id, role, revealed: false, text: role ? `получил(а) роль «${roles.find((x) => x.id === role)?.name ?? ''}» при раздаче организатором` : 'остался(лась) без роли при раздаче организатором' });
      }
      return out;
    });
    return this.viewOf(room);
  }

  /** «Назначить роль»: a role to one member, or none (`roleId` null). A service member may hold a role too — the organizer decides. */
  async assign(userId: string, projectId: string, code: string, body: { memberId?: unknown; roleId?: unknown }, now = new Date()): Promise<RoomRolesView> {
    const room = await this.active(userId, projectId, code);
    const roles = (await this.state.doc(room.versionId)).settings.room?.roles ?? [];
    if (typeof body.memberId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите участника.');
    const roleId = body.roleId === null || body.roleId === undefined || body.roleId === '' ? null : body.roleId;
    if (roleId !== null && (typeof roleId !== 'string' || !roles.some((r) => r.id === roleId))) throw fail(400, 'INVALID_ROLE', 'Такой роли в этой игре нет.');
    const memberId = body.memberId;
    await this.locked(room, now, (rows) => {
      const m = rows.find((x) => x.id === memberId);
      if (!m) throw fail(404, 'NOT_FOUND', 'Такого участника в этой игре нет.');
      if (m.status === 'EXCLUDED') throw fail(409, 'EXCLUDED', 'Исключённому участнику роль не меняют — сначала верните его в игру.');
      if (m.role === roleId) return [];
      return [{ memberId, role: roleId, revealed: false, text: roleId ? `получил(а) роль «${roles.find((x) => x.id === roleId)?.name ?? ''}» от организатора` : 'роль снята организатором' }];
    });
    return this.viewOf(room);
  }

  /** «Раскрыть роль»: a secret role of one member, or of everybody who has one (`memberId` «all»), becomes known to all. */
  async reveal(userId: string, projectId: string, code: string, body: { memberId?: unknown }, now = new Date()): Promise<RoomRolesView> {
    const room = await this.active(userId, projectId, code);
    const roles = (await this.state.doc(room.versionId)).settings.room?.roles ?? [];
    if (typeof body.memberId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите участника.');
    const memberId = body.memberId;
    await this.locked(room, now, (rows) => {
      const targets = memberId === 'all' ? rows.filter((m) => m.role && !m.isService) : rows.filter((m) => m.id === memberId);
      if (memberId !== 'all' && targets.length === 0) throw fail(404, 'NOT_FOUND', 'Такого участника в этой игре нет.');
      if (memberId !== 'all' && !targets[0]!.role) throw fail(409, 'NO_ROLE', 'У этого участника нет роли — раскрывать нечего.');
      return targets.filter((m) => !m.roleRevealed).map((m) => ({ memberId: m.id, role: m.role, revealed: true, text: `роль «${roles.find((x) => x.id === m.role)?.name ?? ''}» раскрыта всем организатором` }));
    });
    return this.viewOf(room);
  }

  private async active(userId: string, projectId: string, code: string): Promise<RoomRow> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return room;
  }

  /** The change is made under the lock of the room: the members are read there, each change is written with a line of the journal. */
  private async locked(room: RoomRow, now: Date, make: (rows: Array<typeof schema.roomMembers.$inferSelect>) => Array<{ memberId: string; role: string | null; revealed: boolean; text: string }>): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const rows = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room.id));
      const changes = make(rows);
      if (changes.length === 0) return;
      let seq = locked.seq;
      const journal: Array<typeof schema.roomEvents.$inferInsert> = [];
      for (const c of changes) {
        await tx.update(schema.roomMembers).set({ role: c.role, roleRevealed: c.revealed }).where(eq(schema.roomMembers.id, c.memberId));
        seq += 1;
        journal.push({ id: createId(), roomId: room.id, seq, kind: 'ROLE', actorKind: 'ORGANIZER', memberId: c.memberId, text: c.text, createdAt: now });
      }
      await tx.insert(schema.roomEvents).values(journal);
      await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
    });
  }
}
