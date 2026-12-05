import { Injectable, Inject } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { type Db, schema, serverRng } from '@blokum/db';
import { type RoomChange, type RoomState, type Rng, drawSites, roomValue, runDraw, swapPairs } from '@blokum/engine';
import { createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';
import { RoomStateService } from './room-state.service.js';
import { type MemberRow, type RoomRow, RoomsService } from './rooms.service.js';

/** One draw of the game as the organizer sees it: the variable, the rule it is in, and who drew whom now. */
export interface RoomDrawView {
  variableId: string;
  variableName: string;
  ruleName: string | null;
  pairs: Array<{ memberId: string; name: string; pair: string }>;
}

const asState = (raw: unknown): RoomState => {
  const s = (raw ?? {}) as Partial<RoomState>;
  return { shared: s.shared ?? {}, members: s.members ?? {} };
};

const asDrawMembers = (rows: MemberRow[]) => rows.map((m) => ({ id: m.id, name: m.name, status: m.status as 'IN_GAME' | 'LEFT' | 'EXCLUDED', isService: m.isService }));

/**
 * AC-22 · the organizer's side of «Жеребьёвка пар» (ADR-187): the pairs of every draw of the game, a draw made again by hand, and an
 * exchange of the pairs of two members. Each change is a line of the journal made by the organizer — who, when, was → became — and the
 * members whose pair changed get «Тебе выпал …» personally. The draw itself is the engine's, with the randomness of the server (§7.8).
 */
@Injectable()
export class RoomDrawService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly state: RoomStateService,
    private readonly rules: RoomRulesService,
  ) {}

  /** The draws of the game with the pairs of the members in it. */
  async draws(userId: string, projectId: string, code: string): Promise<{ draws: RoomDrawView[] }> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const doc = await this.state.doc(room.versionId);
    const [fresh] = await this.db.select({ state: schema.rooms.state }).from(schema.rooms).where(eq(schema.rooms.id, room.id));
    const state = asState(fresh?.state);
    const members = (await this.rooms.membersOf(room.id)).filter((m) => !m.isService && m.status === 'IN_GAME');
    const draws: RoomDrawView[] = [];
    for (const site of drawSites(doc)) {
      const def = doc.variables.find((v) => v.id === site.action.variableId);
      if (def?.room?.scope !== 'member') continue;
      draws.push({ variableId: def.id, variableName: def.name, ruleName: site.ruleName, pairs: members.map((m) => ({ memberId: m.id, name: m.name, pair: String(roomValue(def, state, m.id)) })) });
    }
    return { draws };
  }

  /** AC-22 · «Провести жеребьёвку заново»: the draw of the variable is made again, as its rule would make it. */
  async redraw(userId: string, projectId: string, code: string, body: { variableId?: unknown }, now = new Date(), rng: Rng = serverRng()): Promise<{ draws: RoomDrawView[] }> {
    const room = await this.active(userId, projectId, code);
    const doc = await this.state.doc(room.versionId);
    const site = drawSites(doc).find((s) => s.action.variableId === body.variableId);
    if (!site) throw fail(400, 'INVALID_VARIABLE', 'В этой игре нет такой жеребьёвки.');
    const changes = await this.locked(room, (state, members) => {
      const r = runDraw({ variables: doc.variables, action: site.action, state, members, rng });
      if (r.problems.length > 0) throw fail(400, 'DRAW_IMPOSSIBLE', `${r.problems.join('. ')}.`);
      return { state: r.state, changes: r.changes, messages: r.messages, ruleId: site.ruleId };
    }, now);
    await this.fire(room.id, changes, now);
    return this.draws(userId, projectId, code);
  }

  /** AC-22 · «Поменять пары»: A gets B's pair and B gets A's; nobody may end up drawing themselves. */
  async swap(userId: string, projectId: string, code: string, body: { variableId?: unknown; a?: unknown; b?: unknown }, now = new Date()): Promise<{ draws: RoomDrawView[] }> {
    const room = await this.active(userId, projectId, code);
    const doc = await this.state.doc(room.versionId);
    const site = drawSites(doc).find((s) => s.action.variableId === body.variableId);
    if (!site) throw fail(400, 'INVALID_VARIABLE', 'В этой игре нет такой жеребьёвки.');
    if (typeof body.a !== 'string' || typeof body.b !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите двух участников.');
    const a = body.a;
    const b = body.b;
    const changes = await this.locked(room, (state, members) => {
      const playing = members.filter((m) => !m.isService && m.status === 'IN_GAME');
      const r = swapPairs({ variables: doc.variables, variableId: site.action.variableId, state, members: playing, a, b, notify: site.action.notify, text: site.action.text });
      if (!r.ok) throw fail(400, 'SWAP_IMPOSSIBLE', `${r.error}.`);
      return { state: r.state, changes: r.changes, messages: r.messages, ruleId: null };
    }, now);
    await this.fire(room.id, changes, now);
    return this.draws(userId, projectId, code);
  }

  private async active(userId: string, projectId: string, code: string): Promise<RoomRow> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return room;
  }

  /**
   * The change is made under the lock of the room: the state and the members are read there, the result is written with the journal —
   * each change by the organizer, each «Тебе выпал …» from «Система» to that member.
   */
  private async locked(
    room: RoomRow,
    make: (state: RoomState, members: ReturnType<typeof asDrawMembers>) => { state: RoomState; changes: RoomChange[]; messages: Array<{ to: string; text: string }>; ruleId: string | null },
    now: Date,
  ): Promise<RoomChange[]> {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ state: schema.rooms.state, seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const rows = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room.id));
      const r = make(asState(locked.state), asDrawMembers(rows));
      let seq = locked.seq;
      const journal: Array<typeof schema.roomEvents.$inferInsert> = [];
      for (const c of r.changes) {
        seq += 1;
        journal.push({ id: createId(), roomId: room.id, seq, kind: 'VARIABLE', actorKind: 'ORGANIZER', ruleId: r.ruleId, variableId: c.variableId, memberId: c.memberId, before: c.before, after: c.after, note: c.note, noteHidden: c.noteHidden, createdAt: now });
      }
      for (const m of r.messages) {
        seq += 1;
        journal.push({ id: createId(), roomId: room.id, seq, kind: 'MESSAGE', actorKind: 'SYSTEM', ruleId: r.ruleId, memberId: m.to, text: m.text, createdAt: now });
      }
      if (journal.length > 0) {
        await tx.insert(schema.roomEvents).values(journal);
        await tx.update(schema.rooms).set({ state: r.state, seq }).where(eq(schema.rooms.id, room.id));
      }
      return r.changes;
    });
  }

  /** Each changed pair is «Изменилась переменная» for the rules of the room, as a change by a rule would be. */
  private async fire(roomId: string, changes: RoomChange[], now: Date): Promise<void> {
    for (const c of changes) await this.rules.fire(roomId, { kind: 'variableChange', actor: null, subject: c.memberId, variableId: c.variableId }, now);
  }
}
