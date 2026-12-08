import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { ROOM_RUNS_PER_MINUTE, type RoomJobData, createDb, runMigrations, runRoomEvent, schema, sweepRoomPresence, type Db } from '@blokum/db';
import { startJobs } from '@blokum/engine';
import type { Logger } from '@blokum/observability';
import { ProjectDocument, type RuleInput, type Variable, createId } from '@blokum/schema';
import { processRoomJob, queueSink, startRoomScheduler } from '../src/rooms/schedule.js';

/*
 * TR-19, TR-17, AC-23 · the schedule of the rooms in the worker (ADR-183): «через 1 минуту» and «в 18:00:00 по Москве» fire exactly once,
 * also when the job comes again after a restart of the worker; a delayed job of BullMQ outlives the worker that was stopped before it
 * fired; rules that start each other are stopped at 100 runs a minute and the organizer gets one alarm.
 */
const BASE = process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test';
const REDIS = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/3';
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as Logger;
const MSK_18 = Date.UTC(2026, 11, 31, 15, 0, 0);
const START = new Date(Date.UTC(2026, 11, 31, 12, 0, 0));

const shared = (id: string): Variable => ({ id, name: id, type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'shared', public: false, hidden: false } });
const say = (text: string) => ({ kind: 'sendMessage' as const, to: 'feed' as const, from: 'service' as const, serviceId: 'sluzh_nol', text });

function documentOf(rules: RuleInput[], vars: Variable[] = []): ProjectDocument {
  return ProjectDocument.parse({
    schemaVersion: 1,
    variables: vars,
    rules,
    settings: { room: { enabled: true, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }], timeZone: 'Europe/Moscow' } },
    screens: [{ id: 'ekran1', name: 'Экран 1', blocks: [], rules: [] }],
  });
}

describe('TR-19 · расписание комнат в воркере', () => {
  let db: Db;
  let close: () => Promise<void>;
  let name = '';
  let ownerId = '';
  let skip = false;
  let redisOk = false;

  beforeAll(async () => {
    try {
      name = `blokum_rs_${Date.now()}`;
      const admin = createDb(BASE, { max: 1, applicationName: 'blokum-worker-test-admin' });
      await admin.db.execute(sql.raw(`CREATE DATABASE "${name}"`));
      await admin.close();
      const url = new URL(BASE);
      url.pathname = `/${name}`;
      const handle = createDb(url.toString(), { max: 4, applicationName: 'blokum-worker-test' });
      db = handle.db;
      close = handle.close;
      await runMigrations(db);
      const [u] = await db.insert(schema.users).values({ displayName: 'Организатор' }).returning({ id: schema.users.id });
      ownerId = u!.id;
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED' || (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') skip = true;
      else throw e;
    }
    const probe = new Redis(REDIS, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
    redisOk = await probe.connect().then(
      () => true,
      () => false,
    );
    probe.disconnect();
  });
  afterAll(async () => {
    if (skip) return;
    await close();
    const admin = createDb(BASE, { max: 1, applicationName: 'blokum-worker-test-admin' });
    await admin.db.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    await admin.close();
  });

  /** A started room of a published project with these rules, «Ноль» and the given players in it. */
  async function room(doc: ProjectDocument, players: string[] = [], startedAt = START): Promise<string> {
    const projectId = createId();
    const versionId = createId();
    const roomId = createId();
    await db.insert(schema.projects).values({ id: projectId, ownerId, title: 'Тридцать дней', slug: `igra-${projectId.toLowerCase()}` });
    await db.insert(schema.projectVersions).values({ id: versionId, projectId, number: 1, document: doc as never, schemaVersion: 1, sha256: projectId, kind: 'PUBLISHED' });
    await db.insert(schema.rooms).values({ id: roomId, code: `kod${roomId}`, projectId, versionId, organizerId: ownerId, maxMembers: 50, startedAt });
    await db.insert(schema.roomMembers).values({ id: createId(), roomId, name: 'Ноль', isService: true, serviceRef: 'sluzh_nol', joinedAt: startedAt, lastSeenAt: startedAt });
    for (const p of players) await db.insert(schema.roomMembers).values({ id: createId(), roomId, name: p, keyHash: createId(), joinedAt: startedAt, lastSeenAt: startedAt });
    return roomId;
  }

  const messages = async (roomId: string) =>
    (await db.select({ text: schema.roomEvents.text, memberId: schema.roomEvents.memberId, actorKind: schema.roomEvents.actorKind }).from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, roomId), eq(schema.roomEvents.kind, 'MESSAGE'))).orderBy(schema.roomEvents.seq));

  it('TR-19 · «через 1 минуту» и «в 18:00:00 по Москве» срабатывают ровно один раз, в том числе когда задание пришло снова после перезапуска', async () => {
    if (skip) return;
    const doc = documentOf([
      { id: 'cherez_minutu', when: { kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, do: [say('Прошла минута')] },
      { id: 'v_vosemnadtsat', when: { kind: 'roomTime', mode: 'at', at: '2026-12-31T18:00:00' }, do: [say('Восемнадцать ноль-ноль')] },
    ]);
    const roomId = await room(doc, ['Аня']);
    const jobs: RoomJobData[] = startJobs(doc, 'Europe/Moscow', START.getTime()).map((j) => ({ roomId, ...j }));
    expect(jobs.map((j) => [j.ruleId, j.at])).toEqual([
      ['cherez_minutu', START.getTime() + 60_000],
      ['v_vosemnadtsat', MSK_18],
    ]);
    const put: RoomJobData[] = [];
    const sink = (more: RoomJobData[]) => {
      put.push(...more);
      return Promise.resolve();
    };
    for (const job of jobs) {
      expect(await processRoomJob(db, job, sink, new Date(job.at))).toBe(1);
      // The same job again — BullMQ hands it over once more when the worker died before acknowledging it.
      expect(await processRoomJob(db, job, sink, new Date(job.at + 5000))).toBe(0);
    }
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Прошла минута', 'Восемнадцать ноль-ноль']);
    expect((await messages(roomId)).every((m) => m.actorKind === 'SERVICE' && m.memberId === null)).toBe(true);
    // Neither is repeated: no next job.
    expect(put).toEqual([]);
  });

  it('TR-19 · «каждый день в 09:30» ставит задание на следующий день; закрытая игра правил не запускает', async () => {
    if (skip) return;
    const doc = documentOf([{ id: 'kazhdyi_den', when: { kind: 'roomTime', mode: 'daily', time: '09:30' }, do: [say('Доброе утро')] }]);
    const roomId = await room(doc);
    const [first] = startJobs(doc, 'Europe/Moscow', START.getTime()).map((j) => ({ roomId, ...j }));
    expect(first!.at).toBe(Date.UTC(2027, 0, 1, 6, 30));
    const put: RoomJobData[] = [];
    await processRoomJob(db, first!, (more) => Promise.resolve(void put.push(...more)), new Date(first!.at));
    expect(put).toEqual([{ roomId, ruleId: 'kazhdyi_den', at: Date.UTC(2027, 0, 2, 6, 30), actor: null, subject: null }]);
    await db.update(schema.rooms).set({ status: 'FINISHED' }).where(eq(schema.rooms.id, roomId));
    put.length = 0;
    expect(await processRoomJob(db, put[0] ?? { ...first!, at: Date.UTC(2027, 0, 2, 6, 30) }, (more) => Promise.resolve(void put.push(...more)), new Date(Date.UTC(2027, 0, 2, 6, 30)))).toBe(0);
    expect(put).toEqual([]);
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Доброе утро']);
  });

  it('TR-19 · отложенное задание BullMQ переживает остановку воркера и срабатывает один раз; то же задание дважды ставится один раз', async () => {
    if (skip || !redisOk) return;
    const doc = documentOf([{ id: 'cherez_minutu', when: { kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, do: [say('Прошла минута')] }]);
    const roomId = await room(doc, ['Аня'], new Date());
    const url = new URL(REDIS);
    const connection = { host: url.hostname, port: Number(url.port) || 6379, db: Number(url.pathname.slice(1)) || 0 };
    const prefix = `bktest${Date.now()}`;
    const first = startRoomScheduler({ connection, db, logger: quiet, prefix, presenceEveryMs: 60_000 });
    // The job is due in 2 s; the worker is stopped at once, before it.
    const job: RoomJobData = { roomId, ruleId: 'cherez_minutu', at: Date.now() + 2000, actor: null, subject: null };
    await queueSink(first.queue)([job, job]);
    expect(await first.queue.getDelayedCount()).toBe(1);
    await first.close();
    expect(await messages(roomId)).toEqual([]);
    // A new worker after the restart takes the job Redis kept.
    const second = startRoomScheduler({ connection, db, logger: quiet, prefix, presenceEveryMs: 60_000 });
    const deadline = Date.now() + 15_000;
    while ((await messages(roomId)).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 1500));
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Прошла минута']);
    await second.queue.obliterate({ force: true });
    await second.close();
  }, 30_000);

  it('TR-17 · защита от зацикливания: правила, запускающие друг друга, останавливаются на 100 срабатываниях в минуту, организатору — одна тревога', async () => {
    if (skip) return;
    const doc = documentOf(
      [
        { id: 'pervoe_pr', when: { kind: 'room', event: 'variableChange', variableId: 'pervaya' }, do: [{ kind: 'setVariable', variableId: 'vtoraya', op: 'add', value: 1 }] },
        { id: 'vtoroe_pr', when: { kind: 'room', event: 'variableChange', variableId: 'vtoraya' }, do: [{ kind: 'setVariable', variableId: 'pervaya', op: 'add', value: 1 }] },
        { id: 'vhod_pr', when: { kind: 'room', event: 'joined' }, do: [{ kind: 'setVariable', variableId: 'pervaya', op: 'add', value: 1 }] },
      ],
      [shared('pervaya'), shared('vtoraya')],
    );
    const roomId = await room(doc, ['Аня']);
    const now = new Date();
    const [anya] = await db.select({ id: schema.roomMembers.id }).from(schema.roomMembers).where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.name, 'Аня')));
    const out = await runRoomEvent(db, roomId, { kind: 'joined', actor: anya!.id, subject: anya!.id }, { now });
    expect(out).toMatchObject({ ran: ROOM_RUNS_PER_MINUTE, stopped: true });
    const runs = await db.select({ id: schema.roomRuleRuns.id }).from(schema.roomRuleRuns).where(eq(schema.roomRuleRuns.roomId, roomId));
    expect(runs).toHaveLength(ROOM_RUNS_PER_MINUTE);
    const alarms = () => db.select({ text: schema.roomEvents.text }).from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, roomId), eq(schema.roomEvents.kind, 'ALARM')));
    expect(await alarms()).toHaveLength(1);
    expect((await alarms())[0]!.text).toContain('похоже, они запускают друг друга по кругу');
    // Within the minute nothing more runs and the alarm is not repeated.
    const again = await runRoomEvent(db, roomId, { kind: 'joined', actor: anya!.id, subject: anya!.id }, { now: new Date(now.getTime() + 10_000) });
    expect(again).toMatchObject({ ran: 0, stopped: true });
    expect(await alarms()).toHaveLength(1);
    const [state] = await db.select({ state: schema.rooms.state }).from(schema.rooms).where(eq(schema.rooms.id, roomId));
    const values = (state!.state as { shared: Record<string, number> }).shared;
    expect((values.pervaya ?? 0) + (values.vtoraya ?? 0)).toBe(ROOM_RUNS_PER_MINUTE);
    // A minute later the rules run again.
    const later = await runRoomEvent(db, roomId, { kind: 'joined', actor: anya!.id, subject: anya!.id }, { now: new Date(now.getTime() + 61_000) });
    expect(later.ran).toBeGreaterThan(0);
  });

  it('TR-17 · PL-29 · «вышел из игры» по молчанию 2 мин — один раз до следующего опроса; «все в сети» — когда в сети все, один раз', async () => {
    if (skip) return;
    const doc = documentOf([
      { id: 'vyshel_pr', when: { kind: 'room', event: 'left' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: '{{кто}} вышел(а) из игры' }] },
      { id: 'vse_pr', when: { kind: 'room', event: 'allOnline' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Все в сети' }] },
    ]);
    // The rooms of the other tests are closed: the sweep looks at every game under way.
    await db.update(schema.rooms).set({ status: 'FINISHED' });
    const now = new Date();
    const roomId = await room(doc, ['Аня', 'Борис'], now);
    const sink = () => Promise.resolve();
    expect(await sweepRoomPresence(db, sink, now)).toBe(1);
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Все в сети']);
    expect(await sweepRoomPresence(db, sink, new Date(now.getTime() + 1000))).toBe(0);
    // Борис молчит 2 минуты: «вышел» — один раз; «все в сети» снова можно сказать, когда он вернётся.
    await db.update(schema.roomMembers).set({ lastSeenAt: new Date(now.getTime() + 125_000) }).where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.name, 'Аня')));
    const later = new Date(now.getTime() + 125_000);
    expect(await sweepRoomPresence(db, sink, later)).toBe(1);
    expect(await sweepRoomPresence(db, sink, new Date(later.getTime() + 5000))).toBe(0);
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Все в сети', 'Борис вышел(а) из игры']);
    // D-23 · the archive of entries keeps the silence once: «пропал из сети» of Борис, with no address.
    const away = await db.select().from(schema.roomEntries).where(eq(schema.roomEntries.roomId, roomId));
    expect(away.map((e) => e.kind)).toEqual(['AWAY']);
    expect(away[0]!.ipHash).toBeNull();
    await db.update(schema.roomMembers).set({ lastSeenAt: later, awayNotedAt: null }).where(eq(schema.roomMembers.roomId, roomId));
    expect(await sweepRoomPresence(db, sink, new Date(later.getTime() + 1000))).toBe(1);
    expect((await messages(roomId)).map((m) => m.text)).toEqual(['Все в сети', 'Борис вышел(а) из игры', 'Все в сети']);
  });
});
