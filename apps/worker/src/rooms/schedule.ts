import { Queue, Worker, type RedisOptions } from 'bullmq';
import { eq } from 'drizzle-orm';
import { type Db, ROOM_SCHEDULE_JOB, ROOM_SCHEDULE_QUEUE, type RoomJobData, type RoomJobSink, roomJobId, runRoomEvent, schema, sweepRoomPresence, sweepRoomVotes } from '@blokum/db';
import { nextJob } from '@blokum/engine';
import type { Logger } from '@blokum/observability';
import type { ProjectDocument } from '@blokum/schema';

/**
 * TR-19 · the schedule of the rooms (ADR-183). A job of time is a delayed job of BullMQ: Redis keeps it, so it fires after a restart of
 * the worker and with no page open. Its id is the room, the rule and the moment, so the same job is put once; the run itself is written
 * with the same key, so a job that came twice (a crash between the run and its acknowledgement) runs once.
 */

const PRESENCE_EVERY_MS = 5_000;

/** Puts jobs of time in the queue: each at its moment, a past one at once. */
export function queueSink(queue: Queue<RoomJobData>, now: () => number = Date.now): RoomJobSink {
  return async (jobs) => {
    for (const job of jobs) {
      await queue.add(ROOM_SCHEDULE_JOB, job, { jobId: roomJobId(job), delay: Math.max(0, job.at - now()), attempts: 5, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000, removeOnFail: 1000 });
    }
  };
}

/** One job of time: the rule runs for the room once per moment; «каждый день» puts the job of the next day. */
export async function processRoomJob(db: Db, data: RoomJobData, sink: RoomJobSink, now = new Date()): Promise<number> {
  const out = await runRoomEvent(db, data.roomId, { kind: 'time', actor: data.actor, subject: data.subject, ruleId: data.ruleId }, { now, at: data.at });
  const [room] = await db.select({ status: schema.rooms.status, versionId: schema.rooms.versionId }).from(schema.rooms).where(eq(schema.rooms.id, data.roomId));
  const jobs = [...out.jobs];
  if (room?.status === 'ACTIVE') {
    const [v] = await db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, room.versionId));
    const doc = v?.document as unknown as ProjectDocument | undefined;
    const next = doc ? nextJob(doc, doc.settings.room?.timeZone ?? 'Europe/Moscow', data) : null;
    if (next) jobs.push({ roomId: data.roomId, ...next });
  }
  await sink(jobs);
  return out.ran;
}

export interface RoomSchedulerOptions {
  connection: RedisOptions;
  db: Db;
  logger: Logger;
  /** Tests give their own prefix of keys. */
  prefix?: string;
  presenceEveryMs?: number;
}

export interface RoomScheduler {
  queue: Queue<RoomJobData>;
  worker: Worker<RoomJobData>;
  close(): Promise<void>;
}

/** The worker of the jobs of time and the watch of presence («вышел», «все в сети») of the rooms. */
export function startRoomScheduler(opts: RoomSchedulerOptions): RoomScheduler {
  const prefix = opts.prefix ?? 'bk';
  const queue = new Queue<RoomJobData>(ROOM_SCHEDULE_QUEUE, { connection: opts.connection, prefix });
  const sink = queueSink(queue);
  const worker = new Worker<RoomJobData>(
    ROOM_SCHEDULE_QUEUE,
    async (job) => {
      if (job.name !== ROOM_SCHEDULE_JOB) return;
      await processRoomJob(opts.db, job.data, sink);
    },
    { connection: opts.connection, prefix, concurrency: 4 },
  );
  worker.on('failed', (job, err) => opts.logger.error({ err, jobId: job?.id }, 'Задание расписания комнаты упало'));
  let sweeping = false;
  const timer = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    // B-28 · the votes whose time has come are closed here too (TR-18), after who is online.
    sweepRoomPresence(opts.db, sink)
      .then(() => sweepRoomVotes(opts.db, sink))
      .catch((err: unknown) => opts.logger.error({ err }, 'Не удалось проверить, кто в сети и какие голосования закрыть'))
      .finally(() => (sweeping = false));
  }, opts.presenceEveryMs ?? PRESENCE_EVERY_MS);
  timer.unref();
  return {
    queue,
    worker,
    close: async () => {
      clearInterval(timer);
      await worker.close();
      await queue.close();
    },
  };
}
