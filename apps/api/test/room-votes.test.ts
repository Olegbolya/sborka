import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomEventView, type RoomJournal, type RoomMessageView, type RoomStateAnswer, STATE_CACHE_MS } from '../src/rooms/room-state.service.js';
import { type RoomVoteView, type RoomVotesPanel } from '../src/rooms/room-votes.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const messages = (events: RoomEventView[]): RoomMessageView[] => events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зина', 'Илья', 'Кира'];

describe('B-28, TR-18, AC-24 · голосование за участника на сервере', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let phoneCounter = 0;
  let ipCounter = 0;
  const sentCodes: { phone: string; code: string }[] = [];

  const call = (cookie: string, method: 'get' | 'post' | 'put' | 'patch', url: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    return body === undefined ? r : r.send(body as object);
  };
  const browser = (method: 'get' | 'post' | 'delete', url: string, key?: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', `10.8.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7907${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    return { cookie, id: u!.id };
  }

  /**
   * A published game with a block «Голосование» (`props` over the defaults), a variable of points «очки» of each member, and the rules:
   * a vote closed with a winner excludes them and resets the points, a vote closed with nobody says so, «голос подан» counts the votes.
   */
  async function startRoom(props: Record<string, unknown> = {}, withRules = true) {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Мафия' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer', serviceMembers: [{ id: 'sluzhebnyi_nol', name: 'Ноль', avatar: null, created: '30 ноября' }] };
    doc.variables.push({ id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never);
    doc.variables.push({ id: 'golosov_schet', name: 'голосов', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'shared', public: true, hidden: false } } as never);
    doc.screens[0]!.blocks.push({
      id: 'golosovanie',
      type: 'vote',
      name: 'Голосование',
      frame: { x: 16, y: 16, w: 358, h: 300 },
      props: { title: 'Кого исключаем?', candidates: 'inGame', role: '', anonymous: true, results: 'afterClose', durationMinutes: 0, allowSelf: false, ...props },
    } as never);
    if (withRules) {
      (doc as unknown as { rules: unknown[] }).rules.push(
        { id: 'pravilo_ispolnenie', name: 'Исключение победителя', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed', outcome: 'winner' }, do: [{ kind: 'excludeMember', mode: 'exclude', who: 'subject', points: 'reset' }, { kind: 'sendMessage', to: 'feed', from: 'system', text: '{{о_ком}} исключён из игры' }] },
        { id: 'pravilo_nikto', name: 'Никто не проголосовал', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed', outcome: 'none' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Никто не проголосовал — никого не исключаем' }] },
        { id: 'pravilo_schet', name: 'Считаем голоса', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteCast' }, do: [{ kind: 'setVariable', variableId: 'golosov_schet', op: 'add', value: 1 }] },
      );
    }
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    return { owner, id: created.id, code };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id, name };
  };
  const crowd = async (code: string, n: number) => {
    const out = [];
    for (const name of NAMES.slice(0, n)) out.push(await join(code, name));
    return out;
  };
  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => (sentCodes.push({ phone, code }), Promise.resolve())) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier }, { phoneLogin: true, playLimits: { startsPerHourPerIp: 1000, answersPerMinutePerSession: 1000, roomJoinsPerHourPerIp: 1000, reportsPerHourPerIp: 1000 } });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  /**
   * The answer is kept for a second per member (PL-28): a member asked again within that second would read the old events, so the test
   * waits it out (the votes are not cached, but the messages of «Система» are).
   */
  const lastAsked = new Map<string, number>();
  const state = async (code: string, key: string) => {
    const wait = (lastAsked.get(`${code}${key}`) ?? 0) + STATE_CACHE_MS + 30 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAsked.set(`${code}${key}`, Date.now());
    return (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as RoomStateAnswer;
  };
  const panel = async (owner: { cookie: string }, id: string, code: string) => (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/votes`).expect(200)).body as RoomVotesPanel;
  const open = async (owner: { cookie: string }, id: string, code: string) => ((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'golosovanie' }).expect(200)).body as RoomVotesPanel).votes.at(-1)!;
  const ballot = (code: string, voteId: string, key: string, candidateId: string) => browser('post', `/rooms/${code}/votes/${voteId}/ballot`, key, { candidateId });
  const close = async (owner: { cookie: string }, id: string, code: string, voteId: string) => (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${voteId}/close`).expect(200)).body as RoomVotesPanel;

  it('B-28 · двойной голос: два запроса одного участника одновременно — засчитан один, второй получает «уже проголосовали»', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 3);
    const vote = await open(owner, id, code);
    const answers = await Promise.all([ballot(code, vote.id, people[0]!.key, people[1]!.id), ballot(code, vote.id, people[0]!.key, people[2]!.id), ballot(code, vote.id, people[0]!.key, people[1]!.id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(answers.find((r) => r.status === 409)!.body.error.message).toBe('Вы уже проголосовали — голос можно отдать один раз.');
    const p = await panel(owner, id, code);
    expect(p.ballots.filter((b) => b.voter === 'Аня')).toHaveLength(1);
    expect(p.votes[0]!.voted).toBe(1);
    // A second ballot later is refused as well.
    await ballot(code, vote.id, people[0]!.key, people[2]!.id).expect(409);
  });

  it('B-28 · 10 голосов: итоги скрыты до закрытия, после — проценты в сумме 100 и победитель; «Система» объявляет начало и итог; в журнале организатора — кто за кого', async () => {
    const { owner, id, code } = await startRoom({}, false);
    const people = await crowd(code, 10);
    const vote = await open(owner, id, code);
    expect(vote).toMatchObject({ title: 'Кого исключаем?', status: 'OPEN', anonymous: true, voted: 0 });
    expect(vote.candidates).toHaveLength(10);
    // Everybody votes for Борис, except Борис — he votes for Аня, and Вера for Глеб.
    for (const p of people) {
      const choice = p.name === 'Борис' ? people[0]! : p.name === 'Вера' ? people[3]! : people[1]!;
      const r = await ballot(code, vote.id, p.key, choice.id).expect(200);
      const mine = r.body as RoomVoteView;
      expect(mine).toMatchObject({ myVote: choice.id, canVote: false, resultsShown: false, status: 'OPEN' });
      expect(mine.candidates.every((c) => c.votes === null && c.percent === null)).toBe(true);
    }
    const open1 = (await state(code, people[2]!.key)).votes[0]!;
    expect(open1).toMatchObject({ voted: 10, resultsShown: false });
    expect(messages((await state(code, people[2]!.key)).events).map((m) => m.text)).toContain('Голосование началось: «Кого исключаем?».');
    await close(owner, id, code, vote.id);
    for (const p of people) {
      const v = (await state(code, p.key)).votes[0]!;
      expect(v).toMatchObject({ status: 'CLOSED', resultsShown: true, outcome: 'winner', winners: [people[1]!.id] });
      const by = new Map(v.candidates.map((c) => [c.name, c]));
      expect(by.get('Борис')).toMatchObject({ votes: 8, percent: 80 });
      expect(by.get('Аня')).toMatchObject({ votes: 1, percent: 10 });
      expect(by.get('Глеб')).toMatchObject({ votes: 1, percent: 10 });
      expect(v.candidates.reduce((n, c) => n + (c.percent ?? 0), 0)).toBe(100);
      expect(v.canVote).toBe(false);
    }
    expect(messages((await state(code, people[2]!.key)).events).map((m) => m.text)).toContain('Голосование «Кого исключаем?» закрыто: Борис — 8 из 10 (80 %).');
    const p = await panel(owner, id, code);
    expect(p.ballots).toHaveLength(10);
    expect(p.ballots.find((b) => b.voter === 'Борис')).toMatchObject({ candidate: 'Аня', viaOrganizer: false, voterIsService: false });
    expect(p.votes[0]).toMatchObject({ status: 'CLOSED', closedBy: 'organizer' });
  }, 30_000);

  it('B-28 · анонимно: в ответах для участников нигде нет, кто за кого; при «открыто» после итогов — есть', async () => {
    const { owner, id, code } = await startRoom({ results: 'now' }, false);
    const people = await crowd(code, 4);
    const vote = await open(owner, id, code);
    await ballot(code, vote.id, people[0]!.key, people[1]!.id).expect(200);
    await ballot(code, vote.id, people[2]!.key, people[1]!.id).expect(200);
    await ballot(code, vote.id, people[3]!.key, people[0]!.id).expect(200);
    await close(owner, id, code, vote.id);
    for (const p of people) {
      const answer = await state(code, p.key);
      expect(answer.votes[0]!.ballots).toEqual([]);
      const raw = JSON.stringify(answer);
      // The only ballot in the answer is the member's own choice: nobody else's id stands next to a candidate.
      for (const other of people) if (other.id !== p.id) expect(raw.includes(`"voter":"${other.name}"`)).toBe(false);
      expect(answer.votes[0]!.candidates.find((c) => c.id === people[1]!.id)).toMatchObject({ votes: 2, percent: 67 });
    }
    // The organizer sees everything.
    expect((await panel(owner, id, code)).ballots).toHaveLength(3);
    // Open voting: the ballots are shown to the members once the results are shown.
    const second = await startRoom({ anonymous: false, results: 'now' }, false);
    const crew = await crowd(second.code, 3);
    const v2 = await open(second.owner, second.id, second.code);
    await ballot(second.code, v2.id, crew[0]!.key, crew[1]!.id).expect(200);
    expect((await state(second.code, crew[2]!.key)).votes[0]!.ballots).toEqual([{ voter: 'Аня', candidate: 'Борис' }]);
  });

  it('TR-18, AC-24 · голосование закрылось с победителем → правило исключает его и обнуляет очки; исключённый видит ленту и итоги, не голосует и не играет; «голос подан» считается правилом', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 4);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'ochki_igry', memberId: people[1]!.id, value: 40, note: 'выигрыш' }).expect(200);
    const vote = await open(owner, id, code);
    for (const p of people) await ballot(code, vote.id, p.key, p.id === people[1]!.id ? people[0]!.id : people[1]!.id).expect(200);
    const before = await state(code, people[0]!.key);
    expect(before.values.shared.golosov_schet).toBe(4);
    await close(owner, id, code, vote.id);
    const excluded = await state(code, people[1]!.key);
    expect(excluded.me.status).toBe('EXCLUDED');
    expect(excluded.values).toEqual({ shared: {}, mine: {}, members: {} });
    expect(excluded.votes[0]).toMatchObject({ status: 'CLOSED', outcome: 'winner', canVote: false, resultsShown: true });
    expect(messages(excluded.events).map((m) => m.text)).toContain('Борис исключён из игры');
    await ballot(code, vote.id, people[1]!.key, people[0]!.id).expect(403);
    const j = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(j.values.members[people[1]!.id]?.ochki_igry).toBe(0);
    expect(j.events.some((e) => e.kind === 'VARIABLE' && e.memberId === people[1]!.id && e.note === 'Исключение из игры: баллы обнулены' && e.before === 40 && e.after === 0)).toBe(true);
    expect(j.events.some((e) => e.kind === 'MEMBER_STATUS' && e.text === 'Борис: Исключён из игры правилом')).toBe(true);
    // The others do not see the exclusion in the journal of the organizer, and the crowd keeps playing.
    expect((await state(code, people[0]!.key)).events.some((e) => e.kind === 'MEMBER_STATUS')).toBe(false);
    // An excluded member does not count among those who play: a new vote offers the rest only.
    // Persist a join order different from the row insertion order.
    for (const [index, person] of people.entries()) {
      await db.db.update(schema.roomMembers).set({ joinedAt: new Date(Date.UTC(2020, 0, 4 - index)) })
        .where(eq(schema.roomMembers.id, person.id));
    }
    const next = await open(owner, id, code);
    expect(next.candidates.map((c) => c.name)).toEqual(['Глеб', 'Вера', 'Аня']);
    // Return: the member plays again, points stay as they were reset.
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[1]!.id, mode: 'return' }).expect(200);
    expect((await state(code, people[1]!.key)).me.status).toBe('IN_GAME');
  });

  it('AC-24 · исключение вручную: баллы заморожены или обнулены по выбору, служебного исключить нельзя, повторное исключение — ошибка', async () => {
    const { owner, id, code } = await startRoom({}, false);
    const people = await crowd(code, 3);
    const nol = (await panel(owner, id, code)).votes;
    expect(nol).toEqual([]);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'ochki_igry', memberId: people[0]!.id, value: 15 }).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'ochki_igry', memberId: people[1]!.id, value: 25 }).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[0]!.id, mode: 'exclude', points: 'freeze' }).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[1]!.id, mode: 'exclude', points: 'reset' }).expect(200);
    const j = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(j.values.members[people[0]!.id]?.ochki_igry).toBe(15);
    expect(j.values.members[people[1]!.id]?.ochki_igry).toBe(0);
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[0]!.id, mode: 'exclude' }).expect(400)).body.error.message).toBe('«Аня» уже исключён.');
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[2]!.id, mode: 'return' }).expect(400)).body.error.message).toBe('«Вера» не исключён — возвращать некого.');
    const service = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as { list: Array<{ id: string; isService: boolean }> };
    const nolId = service.list.find((m) => m.isService)!.id;
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: nolId, mode: 'exclude' }).expect(400)).body.error.message).toBe('Служебного участника нельзя исключить.');
    // The excluded member of the player's side: no values, the game status says so.
    expect((await state(code, people[0]!.key)).me.status).toBe('EXCLUDED');
  });

  it('B-28, TR-18 · срок: голосование закрывается само, когда срок вышел; без голосов — итог «никто», правило «никто» срабатывает', async () => {
    const { owner, id, code } = await startRoom({ durationMinutes: 5 });
    const people = await crowd(code, 3);
    const vote = await open(owner, id, code);
    expect(vote.closesAt).not.toBeNull();
    expect((await state(code, people[0]!.key)).votes[0]!.status).toBe('OPEN');
    await db.db.update(schema.roomVotes).set({ closesAt: new Date(Date.now() - 1000) }).where(eq(schema.roomVotes.id, vote.id));
    await ballot(code, vote.id, people[0]!.key, people[1]!.id).expect(409);
    const closed = (await state(code, people[0]!.key)).votes[0]!;
    expect(closed).toMatchObject({ status: 'CLOSED', outcome: 'none', winners: [] });
    expect(messages((await state(code, people[0]!.key)).events).map((m) => m.text)).toEqual(expect.arrayContaining(['Голосование «Кого исключаем?» закрыто: никто не проголосовал.', 'Никто не проголосовал — никого не исключаем']));
    expect((await panel(owner, id, code)).votes[0]).toMatchObject({ closedBy: 'deadline' });
    // Closed once: a second close is a no-op, the rule did not run twice.
    await close(owner, id, code, vote.id);
    expect(messages((await state(code, people[0]!.key)).events).filter((m) => m.text === 'Никто не проголосовал — никого не исключаем')).toHaveLength(1);
  });

  it('TR-18 · ничья: итог «ничья», никто не исключён (правило «победитель» не сработало)', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 4);
    const vote = await open(owner, id, code);
    await ballot(code, vote.id, people[0]!.key, people[1]!.id).expect(200);
    await ballot(code, vote.id, people[1]!.key, people[0]!.id).expect(200);
    await close(owner, id, code, vote.id);
    const v = (await state(code, people[3]!.key)).votes[0]!;
    expect(v).toMatchObject({ outcome: 'tie' });
    expect(v.winners.sort()).toEqual([people[0]!.id, people[1]!.id].sort());
    expect(messages((await state(code, people[3]!.key)).events).map((m) => m.text)).toContain('Голосование «Кого исключаем?» закрыто: ничья — Аня, Борис по 1 (50 %).');
    for (const p of people) expect((await state(code, p.key)).me.status).toBe('IN_GAME');
  });

  it('B-28 · голос служебного участника даёт организатор, в журнале он помечен; сам за себя и не из списка голосовать нельзя; чужой организатор голосование не видит', async () => {
    const { owner, id, code } = await startRoom({}, false);
    const people = await crowd(code, 3);
    const vote = await open(owner, id, code);
    await ballot(code, vote.id, people[0]!.key, people[0]!.id).expect(400);
    await ballot(code, vote.id, people[0]!.key, 'net-takogo').expect(400);
    await ballot(code, vote.id, '', people[1]!.id).expect(403);
    const nolId = ((await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as { list: Array<{ id: string; isService: boolean }> }).list.find((m) => m.isService)!.id;
    const marked = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${vote.id}/service-ballot`, { voterId: nolId, candidateId: people[2]!.id }).expect(200)).body as RoomVotesPanel;
    expect(marked.ballots).toEqual([expect.objectContaining({ voter: 'Ноль', voterIsService: true, viaOrganizer: true, candidate: 'Вера' })]);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${vote.id}/service-ballot`, { voterId: nolId, candidateId: people[1]!.id }).expect(409);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${vote.id}/service-ballot`, { voterId: people[0]!.id, candidateId: people[1]!.id }).expect(400);
    // A second vote from the same block while the first runs is refused; a block that is not in the game, too.
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'golosovanie' }).expect(409)).body.error.message).toBe('Это голосование уже идёт — закройте его, чтобы начать новое.');
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'chuzhoi' }).expect(400);
    const stranger = await login();
    await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/votes`).expect(404);
    await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${vote.id}/close`).expect(404);
    await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[0]!.id, mode: 'exclude' }).expect(404);
  });

  it('B-28 · мало участников — голосование не начать; после конца игры — нельзя', async () => {
    const { owner, id, code } = await startRoom({}, false);
    await join(code, 'Аня');
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'golosovanie' }).expect(400)).body.error.message).toBe('Для голосования нужно хотя бы 2 участника, а подходит 1.');
    await join(code, 'Борис');
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'golosovanie' }).expect(403)).body.error.message).toBe('Игра завершена — изменить уже ничего нельзя.');
  });
});
