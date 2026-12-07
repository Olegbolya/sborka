import { type Condition } from '@blokum/schema';
import { zonedToUtc } from './zoned.js';

/**
 * CN-07, AC-25 · the clock of a member's passage inside a room. `now` is the time of the server (the page corrects its own clock by what
 * the server told it), so a window «по дате» does not open when the phone's clock is set forward, and the countdown is the same for
 * everybody. `deadlineAt` is the common deadline of the room, `timeZone` — the clock of the game.
 */
export interface RoomClock {
  now: () => number;
  timeZone: string;
  deadlineAt: number | null;
}

/** «Сейчас позже / раньше даты» by the clock of the game. */
export const roomDateCheck =
  (clock: Pick<RoomClock, 'now' | 'timeZone'>) =>
  (c: Extract<Condition, { kind: 'roomDate' }>): boolean => {
    const at = zonedToUtc(c.at, clock.timeZone);
    return c.op === 'after' ? clock.now() > at : clock.now() < at;
  };

/** Milliseconds left to the deadline of the room; null when the game has none. */
export const deadlineLeft = (clock: Pick<RoomClock, 'now' | 'deadlineAt'>): number | null => (clock.deadlineAt === null ? null : Math.max(0, clock.deadlineAt - clock.now()));
