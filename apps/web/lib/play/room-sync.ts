import { type RoomActionRef } from '@blokum/engine';
import { type RoomVoteCard } from '@blokum/renderer';
import { api, errorText, isApiError } from '../api-browser';

/** PL-28 · a member asks the room every 3 s while the tab is seen, every 15 s while it is hidden. */
export const ROOM_POLL_VISIBLE_MS = 3000;
export const ROOM_POLL_HIDDEN_MS = 15000;

/** What `GET /rooms/{код}/state` answers (apps/api/src/rooms/room-state.service.ts). */
export interface RoomStateAnswer {
  seq: number;
  status: 'ACTIVE' | 'FINISHED';
  me: { id: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED' };
  values: { shared: Record<string, unknown>; mine: Record<string, unknown>; members: Record<string, Record<string, unknown>> };
  events: RoomStateEvent[];
  truncated: boolean;
  /** B-28 · the votes of the game as this member sees them. */
  votes?: RoomVoteCard[];
  /** AC-21 · the roles this member knows: their own and the explicit or revealed ones of the others. */
  roles?: { mine: RoomRoleCard | null; others: Array<{ memberId: string; role: RoomRoleCard }> };
  /** AC-25 · the tasks of this member and the clock of the game: the time of the server and the common deadline. */
  tasks?: RoomTaskCard[];
  clock?: { now: number; deadlineAt: number | null; timeZone: string };
  /** D-22 · the table of places of the game, if the organizer switched it on. */
  scores?: RoomScores | null;
  /** D-24 · the service members this member may write for. */
  keys?: Array<{ serviceId: string; name: string }>;
  /** D-23 · the stage of the game the organizer named; null — none. */
  stage?: string | null;
  /** B-29 · the setting of the game lets this member read the journal. */
  logAllowed?: boolean;
  /** Filled by `RoomSync`: how far the clock of this device is behind the server's (ms) — add it to the device's time to get the server's. */
  skew?: number;
}

/** D-22 · the places of the game: the real names (the players know each other), the prize, whether the game is over. */
export interface RoomScores {
  title: string;
  prize: string | null;
  over: boolean;
  rows: Array<{ key: string; rank: number; name: string; value: number }>;
}

/** AC-25 · a task as the member sees it; `dueAt` is in the time of the server. */
export interface RoomTaskCard {
  id: string;
  text: string;
  dueAt: number | null;
  points: number | null;
  selfComplete: boolean;
  status: 'OPEN' | 'DONE';
  overdue: boolean;
}

/** AC-21 · a role as a member sees it. */
export interface RoomRoleCard {
  id: string;
  name: string;
  description: string;
  secret: boolean;
}

/** A change of a room variable (VR-06), a message (AC-23, B-27) or the deletion of one in the answer of `state`. */
export type RoomStateEvent =
  | { seq: number; at: string; kind: 'VARIABLE'; variableId: string; before: unknown; after: unknown; valueHidden: boolean; note: string | null; noteHidden: boolean }
  | RoomMessage
  | { seq: number; at: string; kind: 'MESSAGE_DELETED'; target: number; by: string };

/** AC-23, B-27 · a message of the game: to all (`to` null) or personal — to this member or from this member. */
export interface RoomMessage {
  seq: number;
  at: string;
  kind: 'MESSAGE';
  from: { kind: 'MEMBER' | 'ORGANIZER' | 'SERVICE' | 'SYSTEM'; memberId: string | null; name: string };
  to: string | null;
  text: string;
  replyTo: { seq: number; name: string; text: string | null } | null;
  deleted: boolean;
  /** AC-23, TPL-05 · the button under the message: the member goes to `/t/{slug}` only by pressing it. */
  link?: { slug: string; label: string };
}

export interface RoomSyncHooks {
  /** The values of the room the member may see — the shared ones and the member's own — to put in the passage. */
  values: (values: Record<string, unknown>) => void;
  /** AC-21 · the name of the own role, on every poll (empty — none). */
  role?: (name: string) => void;
  /** AC-25 · the clock of the game on every poll: how far the device is from the server, the deadline of the room, the clock of the game. */
  clock?: (clock: { skew: number; deadlineAt: number | null; timeZone: string }) => void;
  /** The state of the room and of the member: the page stops the game when it ends or the member is excluded. */
  status?: (answer: RoomStateAnswer) => void;
  /** A change was refused (too often, the game ended): the member is told why, in Russian. */
  refused?: (message: string) => void;
}

/**
 * PL-28, VR-05 · the channel of a member's passage to its room: the changes of room variables go to the server one by one (the server
 * decides the value), and the state is asked again after each of them and on the pace of the poll, from the last event seen.
 */
export class RoomSync {
  private since = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private polling: Promise<void> | null = null;
  private acts: Promise<void> = Promise.resolve();

  constructor(
    private readonly code: string,
    private readonly hooks: RoomSyncHooks,
  ) {}

  start(): void {
    this.stopped = false;
    void this.tick();
    document.addEventListener('visibilitychange', this.seen);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    document.removeEventListener('visibilitychange', this.seen);
  }

  /** A rule changed a room variable: sent in order, then the state is asked at once so the member sees the result. */
  act(ref: RoomActionRef): void {
    this.acts = this.acts.then(async () => {
      if (this.stopped) return;
      try {
        await api(`/rooms/${encodeURIComponent(this.code)}/act`, { method: 'POST', body: { ruleId: ref.ruleId, path: ref.path } });
      } catch (e) {
        if (isApiError(e)) this.hooks.refused?.(errorText(e));
        return;
      }
      await this.poll();
    });
  }

  /** Asks the state now; two asks at the same moment share one request. */
  poll(): Promise<void> {
    this.polling ??= this.ask().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private readonly seen = (): void => {
    if (document.visibilityState !== 'visible' || this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    void this.tick();
  };

  private async tick(): Promise<void> {
    await this.poll();
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), document.visibilityState === 'visible' ? ROOM_POLL_VISIBLE_MS : ROOM_POLL_HIDDEN_MS);
  }

  private async ask(): Promise<void> {
    try {
      const sent = Date.now();
      const asked = await api<RoomStateAnswer>(`/rooms/${encodeURIComponent(this.code)}/state?since=${this.since}`);
      // The server's time came somewhere between the request and the answer: the middle is the best guess, the error is half a round trip.
      const skew = asked.clock ? asked.clock.now - (sent + Date.now()) / 2 : 0;
      const answer: RoomStateAnswer = { ...asked, skew };
      if (this.stopped) return;
      if (answer.clock) this.hooks.clock?.({ skew, deadlineAt: answer.clock.deadlineAt, timeZone: answer.clock.timeZone });
      this.since = Math.max(this.since, answer.seq);
      const values = { ...answer.values.shared, ...answer.values.mine };
      if (Object.keys(values).length > 0) this.hooks.values(values);
      this.hooks.role?.(answer.roles?.mine?.name ?? '');
      this.hooks.status?.(answer);
    } catch {
      // A lost poll changes nothing: the next one asks from the same event.
    }
  }
}
