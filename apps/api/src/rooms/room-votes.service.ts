import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { type Db, closeRoomVote, schema } from '@blokum/db';
import { type RoomMemberInfo, type RoomState, excludeMember, percents, tallyVote, voteCandidates } from '@blokum/engine';
import { type Block, type ProjectDocument, createId, walkBlocks } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';
import { type MemberRow, type RoomRow, RoomsService } from './rooms.service.js';

type VoteRow = typeof schema.roomVotes.$inferSelect;
type VoteBlock = Extract<Block, { type: 'vote' }>;

/** One candidate of a vote as a member sees it: the votes and the percent only when the results are shown. */
export interface RoomVoteCandidateView {
  id: string;
  name: string;
  votes: number | null;
  percent: number | null;
}

/** B-28 · a vote as one member sees it (ADR-189). In an anonymous vote nobody but the organizer ever learns who voted for whom. */
export interface RoomVoteView {
  id: string;
  blockId: string;
  title: string;
  status: 'OPEN' | 'CLOSED';
  anonymous: boolean;
  /** The results (votes and percents) are in the answer: at once, or the vote is closed. */
  resultsShown: boolean;
  closesAt: string | null;
  candidates: RoomVoteCandidateView[];
  /** How many have voted — told always, the numbers by candidate only with the results. */
  voted: number;
  myVote: string | null;
  canVote: boolean;
  outcome: 'winner' | 'tie' | 'none' | null;
  winners: string[];
  /** An open vote, results shown: who voted for whom. Empty for an anonymous one. */
  ballots: Array<{ voter: string; candidate: string }>;
}

/** The organizer's line of the journal of the votes (D-23): who, for whom, when; a ballot for a service member is marked. */
export interface RoomVoteBallotView {
  voteId: string;
  at: string;
  voter: string;
  voterIsService: boolean;
  viaOrganizer: boolean;
  candidate: string;
}

export interface RoomVoteSite {
  blockId: string;
  title: string;
  anonymous: boolean;
  results: 'now' | 'afterClose';
  durationMinutes: number;
  candidates: 'inGame' | 'excluded' | 'all';
  role: string;
}

export interface RoomVotesPanel {
  sites: RoomVoteSite[];
  votes: Array<RoomVoteView & { createdAt: string; closedBy: string | null; closedAt: string | null }>;
  ballots: RoomVoteBallotView[];
}

/** AC-21 · the members for the rules; the `role` of the filter «только участники с ролью» is the name of the role the creator gave. */
const infoOf = (rows: MemberRow[], roles: ReadonlyArray<{ id: string; name: string }> = []): Array<RoomMemberInfo & { role: string | null }> =>
  rows.map((m) => ({ id: m.id, name: m.name, status: m.status as RoomMemberInfo['status'], isService: m.isService, serviceRef: m.serviceRef, role: roles.find((r) => r.id === m.role)?.name ?? null, roleRevealed: m.roleRevealed }));

const asState = (raw: unknown): RoomState => {
  const s = (raw ?? {}) as Partial<RoomState>;
  return { shared: s.shared ?? {}, members: s.members ?? {} };
};

/** The blocks «Голосование» of the document, in the order of the screens. */
export function voteBlocks(doc: ProjectDocument): VoteBlock[] {
  const out: VoteBlock[] = [];
  for (const s of doc.screens) for (const b of walkBlocks(s.blocks)) if (b.type === 'vote') out.push(b);
  return out;
}

/**
 * B-28, TR-18, AC-24 · the votes of a room (ADR-189). The organizer opens a vote from a block «Голосование» of the game, a member gives
 * one ballot (the unique index is the rule: two requests at once leave one), the vote closes by hand or by its time, and a rule that
 * waits for «Голосование закрылось» may exclude the winner. The organizer also excludes and returns a member by hand.
 */
@Injectable()
export class RoomVotesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly rules: RoomRulesService,
  ) {}

  // ── Members ───────────────────────────────────────────────────────────────

  /** B-28 · a member votes: one ballot, for a candidate of the vote, not for themselves unless the block lets them. */
  async cast(code: string, cookie: string | undefined, voteId: string, body: { candidateId?: unknown }, now = new Date()): Promise<RoomVoteView> {
    const room = await this.rooms.roomByCode(code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — голосовать уже нельзя.');
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (me.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из игры — вы видите итоги, но не голосуете.');
    if (me.status !== 'IN_GAME' || me.isService) throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё, чтобы голосовать.');
    if (typeof body.candidateId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите, за кого голосуете.');
    await this.ballot(room, voteId, me.id, body.candidateId, false, now);
    // TR-17 · «голос подан» is about the member who voted, never about whom.
    const vote = await this.vote(room, voteId);
    await this.rules.fire(room.id, { kind: 'voteCast', actor: me.id, subject: me.id, voteBlockId: vote.blockId }, now);
    return (await this.viewsFor(room, { kind: 'member', id: me.id, status: 'IN_GAME' }, now)).find((v) => v.id === voteId)!;
  }

  /** The votes of the game as one member sees them; a vote whose time has come is closed first. */
  async viewsFor(room: RoomRow, viewer: { kind: 'member'; id: string; status: MemberRow['status'] }, now = new Date()): Promise<RoomVoteView[]> {
    const all = () => this.db.select().from(schema.roomVotes).where(eq(schema.roomVotes.roomId, room.id)).orderBy(asc(schema.roomVotes.createdAt));
    let votes = await all();
    if (votes.length === 0) return [];
    // A vote whose time has come is closed when somebody looks, so the results do not wait for the worker.
    const due = votes.filter((v) => v.status === 'OPEN' && v.closesAt && v.closesAt.getTime() <= now.getTime());
    for (const v of due) await this.finish(v.id, 'deadline', now);
    if (due.length > 0) votes = await all();
    const names = new Map((await this.rooms.membersOf(room.id)).map((m) => [m.id, m.name]));
    const out: RoomVoteView[] = [];
    for (const v of votes) out.push(await this.view(v, names, viewer));
    return out;
  }

  // ── Organizer ─────────────────────────────────────────────────────────────

  /** D-23 · the blocks of votes of the game, the votes made from them and the journal of the ballots. */
  async panel(userId: string, projectId: string, code: string, now = new Date()): Promise<RoomVotesPanel> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    await this.closeDue(room.id, now);
    const doc = await this.doc(room.versionId);
    const members = await this.rooms.membersOf(room.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const service = new Set(members.filter((m) => m.isService).map((m) => m.id));
    const votes = await this.db.select().from(schema.roomVotes).where(eq(schema.roomVotes.roomId, room.id)).orderBy(asc(schema.roomVotes.createdAt));
    const views: RoomVotesPanel['votes'] = [];
    for (const v of votes) views.push({ ...(await this.view(v, names, { kind: 'organizer' })), createdAt: v.createdAt.toISOString(), closedBy: v.closedBy, closedAt: v.closedAt?.toISOString() ?? null });
    const rows = votes.length === 0 ? [] : await this.db.select({ b: schema.roomVoteBallots }).from(schema.roomVoteBallots).innerJoin(schema.roomVotes, eq(schema.roomVotes.id, schema.roomVoteBallots.voteId)).where(eq(schema.roomVotes.roomId, room.id)).orderBy(desc(schema.roomVoteBallots.createdAt));
    return {
      sites: voteBlocks(doc).map((b) => ({ blockId: b.id, title: b.props.title, anonymous: b.props.anonymous, results: b.props.results, durationMinutes: b.props.durationMinutes, candidates: b.props.candidates, role: b.props.role })),
      votes: views,
      ballots: rows.map(({ b }) => ({ voteId: b.voteId, at: b.createdAt.toISOString(), voter: names.get(b.voterId) ?? 'участник', voterIsService: service.has(b.voterId), viaOrganizer: b.viaOrganizer, candidate: names.get(b.candidateId) ?? 'участник' })),
    };
  }

  /** B-28 · «Начать голосование»: the candidates are fixed now by the filter of the block; «Система» tells the feed. */
  async open(userId: string, projectId: string, code: string, body: { blockId?: unknown }, now = new Date()): Promise<RoomVotesPanel> {
    const room = await this.active(userId, projectId, code);
    const doc = await this.doc(room.versionId);
    const block = voteBlocks(doc).find((b) => b.id === body.blockId);
    if (!block) throw fail(400, 'INVALID_BLOCK', 'В этой игре нет такого блока «Голосование».');
    const p = block.props;
    await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — начать голосование уже нельзя.');
      const [open] = await tx.select({ id: schema.roomVotes.id }).from(schema.roomVotes).where(and(eq(schema.roomVotes.roomId, room.id), eq(schema.roomVotes.blockId, block.id), eq(schema.roomVotes.status, 'OPEN')));
      if (open) throw fail(409, 'VOTE_OPEN', 'Это голосование уже идёт — закройте его, чтобы начать новое.');
      const members = schema.roomMembers;
      const rows = await tx.select().from(members).where(eq(members.roomId, room.id))
        .orderBy(asc(members.joinedAt), asc(members.id));
      // AC-21 · the list of candidates is seen by everybody: a filter by a secret role would tell who holds it, so it is refused.
      const wanted = p.role.trim().toLocaleLowerCase('ru-RU');
      const named = wanted === '' ? undefined : (doc.settings.room?.roles ?? []).find((r) => r.name.toLocaleLowerCase('ru-RU') === wanted);
      if (named?.secret) throw fail(400, 'SECRET_ROLE', `Кандидатов нельзя отбирать по тайной роли «${named.name}»: список кандидатов увидят все и узнают, у кого она. Сделайте роль явной или не отбирайте по ней.`);
      const candidates = voteCandidates(infoOf(rows, doc.settings.room?.roles), { candidates: p.candidates, role: p.role });
      if (candidates.length < 2) throw fail(400, 'FEW_CANDIDATES', `Для голосования нужно хотя бы 2 участника, а подходит ${candidates.length}.`);
      await tx.insert(schema.roomVotes).values({ id: createId(), roomId: room.id, blockId: block.id, title: p.title, anonymous: p.anonymous, results: p.results, allowSelf: p.allowSelf, candidates, closesAt: p.durationMinutes > 0 ? new Date(now.getTime() + p.durationMinutes * 60_000) : null, createdAt: now });
      const seq = locked.seq + 1;
      await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'MESSAGE', actorKind: 'SYSTEM', topic: 'VOTE', text: `Голосование началось: «${p.title}».`.slice(0, 1000), createdAt: now });
      await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
    });
    return this.panel(userId, projectId, code, now);
  }

  /** D-23 · «Закрыть голосование»: counted at once; the rules of «Голосование закрылось» run. */
  async close(userId: string, projectId: string, code: string, voteId: string, now = new Date()): Promise<RoomVotesPanel> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    await this.vote(room, voteId);
    await this.finish(voteId, 'organizer', now);
    return this.panel(userId, projectId, code, now);
  }

  /** PL-31, D-23 · the organizer gives the ballot of a service member; the journal marks it. */
  async castForService(userId: string, projectId: string, code: string, voteId: string, body: { voterId?: unknown; candidateId?: unknown }, now = new Date()): Promise<RoomVotesPanel> {
    const room = await this.active(userId, projectId, code);
    const members = await this.rooms.membersOf(room.id);
    const voter = members.find((m) => m.id === body.voterId && m.isService);
    if (!voter) throw fail(400, 'INVALID_MEMBER', 'Выберите служебного участника, от имени которого голос.');
    if (typeof body.candidateId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите, за кого голос.');
    await this.ballot(room, voteId, voter.id, body.candidateId, true, now);
    return this.panel(userId, projectId, code, now);
  }

  /** AC-24, D-23 · «Исключить» / «Вернуть» by hand: the same change as the action of a rule, written by the organizer. */
  async setStatus(userId: string, projectId: string, code: string, body: { memberId?: unknown; mode?: unknown; points?: unknown }, now = new Date()): Promise<{ status: 'EXCLUDED' | 'IN_GAME' }> {
    const room = await this.active(userId, projectId, code);
    const mode = body.mode === 'return' ? 'return' : body.mode === 'exclude' ? 'exclude' : null;
    if (!mode || typeof body.memberId !== 'string') throw fail(400, 'INVALID_MEMBER', 'Выберите участника и действие.');
    const points = body.points === 'reset' ? 'reset' : 'freeze';
    const doc = await this.doc(room.versionId);
    const targetId = body.memberId;
    const changes = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ state: schema.rooms.state, seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const rows = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room.id));
      const r = excludeMember({ variables: doc.variables, state: asState(locked.state), members: infoOf(rows), targetId, mode, points });
      if (!r.ok) throw fail(400, 'STATUS_IMPOSSIBLE', `${r.error}.`);
      await tx.update(schema.roomMembers).set({ status: r.status, leftAt: null }).where(and(eq(schema.roomMembers.id, targetId), eq(schema.roomMembers.roomId, room.id)));
      let seq = locked.seq;
      const journal: Array<typeof schema.roomEvents.$inferInsert> = [];
      for (const c of r.changes) {
        seq += 1;
        journal.push({ id: createId(), roomId: room.id, seq, kind: 'VARIABLE', actorKind: 'ORGANIZER', variableId: c.variableId, memberId: c.memberId, before: c.before, after: c.after, note: c.note, noteHidden: c.noteHidden, createdAt: now });
      }
      seq += 1;
      journal.push({ id: createId(), roomId: room.id, seq, kind: 'MEMBER_STATUS', actorKind: 'ORGANIZER', memberId: targetId, text: r.status === 'EXCLUDED' ? 'Исключён из игры организатором' : 'Возвращён в игру организатором', createdAt: now });
      await tx.insert(schema.roomEvents).values(journal);
      await tx.update(schema.rooms).set({ state: r.state, seq }).where(eq(schema.rooms.id, room.id));
      return { status: r.status, changes: r.changes };
    });
    for (const c of changes.changes) await this.rules.fire(room.id, { kind: 'variableChange', actor: null, subject: c.memberId, variableId: c.variableId }, now);
    return { status: changes.status };
  }

  // ── Inside ────────────────────────────────────────────────────────────────

  /** The document of the version the room plays (versions never change). */
  private async doc(versionId: string): Promise<ProjectDocument> {
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    if (!v) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    return v.document as unknown as ProjectDocument;
  }

  private async active(userId: string, projectId: string, code: string): Promise<RoomRow> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return room;
  }

  private async vote(room: RoomRow, voteId: string): Promise<VoteRow> {
    const [v] = await this.db.select().from(schema.roomVotes).where(and(eq(schema.roomVotes.id, String(voteId)), eq(schema.roomVotes.roomId, room.id)));
    if (!v) throw fail(404, 'NOT_FOUND', 'Такого голосования нет.');
    return v;
  }

  /** One ballot. The vote is locked while the ballot is written, so a closing cannot slip between the check and the insert. */
  private async ballot(room: RoomRow, voteId: string, voterId: string, candidateId: string, viaOrganizer: boolean, now: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(schema.roomVotes).where(and(eq(schema.roomVotes.id, String(voteId)), eq(schema.roomVotes.roomId, room.id))).for('update');
      if (!v) throw fail(404, 'NOT_FOUND', 'Такого голосования нет.');
      if (v.status !== 'OPEN' || (v.closesAt && v.closesAt.getTime() <= now.getTime())) throw fail(409, 'VOTE_CLOSED', 'Голосование закрыто.');
      if (!v.candidates.includes(candidateId)) throw fail(400, 'INVALID_CANDIDATE', 'Этого участника нет в списке голосования.');
      if (candidateId === voterId && !v.allowSelf) throw fail(400, 'SELF_VOTE', 'За себя голосовать нельзя.');
      const inserted = await tx.insert(schema.roomVoteBallots).values({ id: createId(), voteId: v.id, voterId, candidateId, viaOrganizer, createdAt: now }).onConflictDoNothing().returning({ id: schema.roomVoteBallots.id });
      if (inserted.length === 0) throw fail(409, 'ALREADY_VOTED', 'Вы уже проголосовали — голос можно отдать один раз.');
    });
  }

  /** Closes a vote and wakes the rules that wait for it. */
  private async finish(voteId: string, by: 'organizer' | 'deadline', now: Date): Promise<void> {
    const done = await closeRoomVote(this.db, voteId, by, now);
    if (done) await this.rules.fire(done.roomId, done.event, now);
  }

  /** The votes of the room whose time has come: closed when somebody looks, so the results do not wait for the worker. */
  private async closeDue(roomId: string, now: Date): Promise<void> {
    const open = await this.db.select({ id: schema.roomVotes.id, closesAt: schema.roomVotes.closesAt }).from(schema.roomVotes).where(and(eq(schema.roomVotes.roomId, roomId), eq(schema.roomVotes.status, 'OPEN')));
    for (const v of open) if (v.closesAt && v.closesAt.getTime() <= now.getTime()) await this.finish(v.id, 'deadline', now);
  }

  private async view(v: VoteRow, names: Map<string, string>, viewer: { kind: 'organizer' } | { kind: 'member'; id: string; status: MemberRow['status'] }): Promise<RoomVoteView> {
    const ballots = await this.db.select({ voter: schema.roomVoteBallots.voterId, candidate: schema.roomVoteBallots.candidateId }).from(schema.roomVoteBallots).where(eq(schema.roomVoteBallots.voteId, v.id));
    const closed = v.status === 'CLOSED';
    const shown = viewer.kind === 'organizer' || closed || v.results === 'now';
    const tally = tallyVote(v.candidates, ballots);
    const pct = percents(tally.counts);
    const mine = viewer.kind === 'member' ? (ballots.find((b) => b.voter === viewer.id)?.candidate ?? null) : null;
    const label = (id: string) => names.get(id) ?? 'участник';
    return {
      id: v.id,
      blockId: v.blockId,
      title: v.title,
      status: closed ? 'CLOSED' : 'OPEN',
      anonymous: v.anonymous,
      resultsShown: shown,
      closesAt: v.closesAt?.toISOString() ?? null,
      candidates: v.candidates.map((id) => ({ id, name: label(id), votes: shown ? (tally.counts[id] ?? 0) : null, percent: shown ? (pct[id] ?? 0) : null })),
      voted: ballots.length,
      myVote: mine,
      canVote: viewer.kind === 'member' && viewer.status === 'IN_GAME' && !closed && mine === null,
      outcome: closed ? ((v.outcome as RoomVoteView['outcome']) ?? null) : null,
      winners: closed ? (v.winners ?? []) : [],
      // A member never gets the ballots of an anonymous vote — not while it is open, not after it closed.
      ballots: !v.anonymous && viewer.kind === 'member' && shown ? ballots.map((b) => ({ voter: label(b.voter), candidate: label(b.candidate) })) : [],
    };
  }
}
