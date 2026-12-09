import { and, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import { type RoomEvent, OUTCOME_NOTE, percents, tallyVote } from '@blokum/engine';
import { createId } from '@blokum/schema';
import { type Db } from './client.js';
import { type RoomJobSink, runRoomEvent } from './room-rules.js';
import * as schema from './schema/index.js';

/**
 * B-28, TR-18 · the end of a vote of a room (ADR-189). The organizer closes it by hand or its time comes — the worker asks every few
 * seconds, and the API also closes a vote that is due when somebody looks at it. Either way it is closed once, under the lock of the vote:
 * the ballots are counted, the outcome is kept, «Система» tells the feed, and the rules that wait for «Голосование закрылось» run.
 */

export type RoomVoteRow = typeof schema.roomVotes.$inferSelect;

/** How a closed vote is told to the feed. Names of the winners are the members' own nicknames; the counts are the same everybody sees. */
function closingText(title: string, outcome: 'winner' | 'tie' | 'none', winners: string[], names: Map<string, string>, counts: Record<string, number>, total: number): string {
  const label = (id: string) => names.get(id) ?? 'участник';
  const pct = percents(counts);
  if (outcome === 'none') return `Голосование «${title}» закрыто: ${OUTCOME_NOTE.none}.`;
  if (outcome === 'winner') {
    const id = winners[0]!;
    return `Голосование «${title}» закрыто: ${label(id)} — ${counts[id]} из ${total} (${pct[id]} %).`;
  }
  return `Голосование «${title}» закрыто: ничья — ${winners.map(label).join(', ')} по ${counts[winners[0]!]} (${pct[winners[0]!]} %).`;
}

export interface VoteClosed {
  roomId: string;
  event: RoomEvent;
}

/**
 * Closes the vote if it is still open (null if it was closed already — a second click, or the deadline and the organizer at once).
 * The lock of the vote comes first, then the lock of the room: the same order everywhere, so the two never wait for each other.
 */
export async function closeRoomVote(db: Db, voteId: string, by: 'organizer' | 'deadline', now = new Date()): Promise<VoteClosed | null> {
  const closed = await db.transaction(async (tx) => {
    const [vote] = await tx.select().from(schema.roomVotes).where(eq(schema.roomVotes.id, voteId)).for('update');
    if (!vote || vote.status !== 'OPEN') return null;
    const [room] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, vote.roomId)).for('update');
    if (!room) return null;
    const ballots = await tx.select({ candidate: schema.roomVoteBallots.candidateId }).from(schema.roomVoteBallots).where(eq(schema.roomVoteBallots.voteId, vote.id));
    const tally = tallyVote(vote.candidates, ballots);
    const members = await tx.select({ id: schema.roomMembers.id, name: schema.roomMembers.name }).from(schema.roomMembers).where(and(eq(schema.roomMembers.roomId, vote.roomId), inArray(schema.roomMembers.id, vote.candidates)));
    await tx.update(schema.roomVotes).set({ status: 'CLOSED', outcome: tally.outcome, winners: tally.winners, closedAt: now, closedBy: by }).where(eq(schema.roomVotes.id, vote.id));
    const seq = room.seq + 1;
    await tx.insert(schema.roomEvents).values({ id: createId(), roomId: vote.roomId, seq, kind: 'MESSAGE', actorKind: 'SYSTEM', topic: 'VOTE', text: closingText(vote.title, tally.outcome, tally.winners, new Map(members.map((m) => [m.id, m.name])), tally.counts, tally.total).slice(0, 1000), createdAt: now });
    await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, vote.roomId));
    const event: RoomEvent = { kind: 'voteClosed', actor: null, subject: tally.outcome === 'winner' ? tally.winners[0]! : null, outcome: tally.outcome, voteBlockId: vote.blockId };
    return { roomId: vote.roomId, event };
  });
  return closed;
}

/** The votes whose time has come are closed, and each wakes the rules of its room. Returns how many were closed. */
export async function sweepRoomVotes(db: Db, sink: RoomJobSink, now = new Date()): Promise<number> {
  const due = await db
    .select({ id: schema.roomVotes.id })
    .from(schema.roomVotes)
    .where(and(eq(schema.roomVotes.status, 'OPEN'), isNotNull(schema.roomVotes.closesAt), lte(schema.roomVotes.closesAt, now)));
  let closed = 0;
  for (const v of due) {
    const done = await closeRoomVote(db, v.id, 'deadline', now);
    if (!done) continue;
    closed += 1;
    const out = await runRoomEvent(db, done.roomId, done.event, { now });
    await sink(out.jobs);
  }
  return closed;
}
