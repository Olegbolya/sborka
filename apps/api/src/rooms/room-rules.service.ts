import { Inject, Injectable } from '@nestjs/common';
import { type Db, type RoomJobSink, runRoomEvent } from '@blokum/db';
import { type RoomEvent, roomDeadlineAt, startJobs, zonedToUtc } from '@blokum/engine';
import type { Logger } from '@blokum/observability';
import type { ProjectDocument } from '@blokum/schema';
import { DB, LOGGER, ROOM_SCHEDULE } from '../tokens.js';

/**
 * TR-17, TR-19 · the API's side of the rules of a room (ADR-183): the events it sees wake the rules on the server, and a started room
 * gets its jobs of time. A rule that fails does not fail the request of the member: it is logged, and what a rule could not do is in the
 * organizer's journal.
 */
@Injectable()
export class RoomRulesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ROOM_SCHEDULE) private readonly sink: RoomJobSink,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** An event of the room: its rules run, «через N от события» goes to the schedule. */
  async fire(roomId: string, event: RoomEvent, now = new Date()): Promise<void> {
    try {
      const out = await runRoomEvent(this.db, roomId, event, { now });
      await this.sink(out.jobs);
    } catch (err) {
      this.logger.error({ err, roomId, event: event.kind }, 'Правила комнаты не выполнились');
    }
  }

  /** TR-19 · the jobs of a room from its start: «в момент», «через N от начала», the first «каждый день». */
  async scheduleStart(roomId: string, doc: ProjectDocument, startedAt: Date): Promise<void> {
    const timeZone = doc.settings.room?.timeZone ?? 'Europe/Moscow';
    // AC-25 · «в срок комнаты»: the rules that wait for the deadline of the room are set on its moment.
    const deadlineAt = roomDeadlineAt(doc.settings.room?.deadline, timeZone, startedAt.getTime(), zonedToUtc);
    const jobs = startJobs(doc, timeZone, startedAt.getTime(), deadlineAt).map((j) => ({ roomId, ...j }));
    try {
      await this.sink(jobs);
    } catch (err) {
      this.logger.error({ err, roomId }, 'Не удалось поставить расписание комнаты');
    }
  }
}
