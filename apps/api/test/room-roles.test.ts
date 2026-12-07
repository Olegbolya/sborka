import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomEventView, type RoomJournal, type RoomMessageView, type RoomStateAnswer, STATE_CACHE_MS } from '../src/rooms/room-state.service.js';
import { type RoomVotesPanel } from '../src/rooms/room-votes.service.js';
import { type RoomRolesView } from '../src/rooms/room-roles.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const messages = (events: RoomEventView[]): RoomMessageView[] => events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зина', 'Илья', 'Кира'];

describe('AC-21, CN-07 · роли в комнате на сервере', () => {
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

  const ROLES = [
    { id: 'zagovorshchik', name: 'Заговорщик', description: 'Вы знаете второго заговорщика.', secret: true, service: false, count: 2 },
    { id: 'mirnyi', name: 'Мирный', description: 'Найдите заговорщиков.', secret: true, service: false },
    { id: 'vedushchii', name: 'Ведущий', description: 'Ведёт игру.', secret: false, service: true },
  ];

  /**
   * A published game with three roles (two secret, one explicit and «служебная»), a vote, a number «очки» of each member and the rules of
   * the room: ten members gathered — the roles are dealt and each is told its own; a vote closed with a winner — their role is revealed;
   * a ballot of a conspirator gives them points «скрыто»; the ballot message says the date.
   */
  async function startRoom(withRules = true, voteRole = '') {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Заговор' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer', roles: ROLES } as never;
    doc.variables.push({ id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never);
    doc.screens[0]!.blocks.push({ id: 'golosovanie', type: 'vote', name: 'Голосование', frame: { x: 16, y: 16, w: 358, h: 300 }, props: { title: 'Кто заговорщик?', candidates: 'inGame', role: voteRole, anonymous: false, results: 'afterClose', durationMinutes: 0, allowSelf: false } } as never);
    if (withRules) {
      (doc as unknown as { rules: unknown[] }).rules.push(
        { id: 'pravilo_razdacha', name: 'Раздача ролей', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'gathered', count: 10 }, do: [{ kind: 'roles', command: 'deal', who: 'subject' }] },
        { id: 'pravilo_raskrytie', name: 'Раскрыть роль победителя', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed', outcome: 'winner' }, do: [{ kind: 'roles', command: 'reveal', who: 'subject' }] },
        { id: 'pravilo_ochki', name: 'Очки заговорщику', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteCast' }, if: { kind: 'roomMember', of: 'actor', field: 'role', op: 'eq', value: 'zagovorshchik' }, do: [{ kind: 'setVariable', variableId: 'ochki_igry', op: 'add', value: 15, note: 'тайный бонус', noteHidden: true }] },
        { id: 'pravilo_rol', name: 'Назвать роль', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteCast' }, do: [{ kind: 'sendMessage', to: 'actor', from: 'system', text: 'Ваша роль: {{моя_роль}}' }] },
        { id: 'pravilo_data', name: 'Дата прошла', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteCast' }, if: { kind: 'roomDate', op: 'after', at: '2020-01-01T00:00' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Сейчас позже 2020 года' }] },
        { id: 'pravilo_budushchee', name: 'Дата не пришла', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteCast' }, if: { kind: 'roomDate', op: 'before', at: '2020-01-01T00:00' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Сейчас раньше 2020 года' }] },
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

  const roles = async (owner: { cookie: string }, id: string, code: string) => (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/roles`).expect(200)).body as RoomRolesView;
  const openVote = async (owner: { cookie: string }, id: string, code: string) => ((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes`, { blockId: 'golosovanie' }).expect(200)).body as RoomVotesPanel).votes.at(-1)!;
  const ballot = (code: string, voteId: string, key: string, candidateId: string) => browser('post', `/rooms/${code}/votes/${voteId}/ballot`, key, { candidateId });

  it('AC-21 · раздача 2 «Заговорщиков» из 10: ровно 2, каждый видит только свою роль; чужая тайная роль не приходит ни в state, ни в журнал участника', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 10);
    const view = await roles(owner, id, code);
    const holders = view.members.filter((m) => m.roleId);
    expect(holders).toHaveLength(10);
    expect(holders.filter((m) => m.roleId === 'zagovorshchik')).toHaveLength(2);
    expect(holders.filter((m) => m.roleId === 'mirnyi')).toHaveLength(8);
    for (const p of people) {
      const own = view.members.find((m) => m.memberId === p.id)!.roleId;
      const s = await state(code, p.key);
      expect(s.roles.mine?.id).toBe(own);
      expect(s.roles.others).toEqual([]);
      const raw = JSON.stringify(s);
      // The words of the other secret role, the id of any other member's role and the ids of the roles of others are nowhere in the answer.
      const other = own === 'zagovorshchik' ? 'mirnyi' : 'zagovorshchik';
      expect(raw).not.toContain(`"id":"${other}"`);
      expect(raw).not.toContain(other === 'zagovorshchik' ? 'Вы знаете второго заговорщика' : 'Найдите заговорщиков');
      expect(raw).not.toContain('"role":"');
    }
    // The organizer's journal tells who got what; a member has no journal at all.
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(journal.events.filter((e) => e.kind === 'ROLE')).toHaveLength(10);
    await browser('get', `/rooms/${code}/journal`, people[0]!.key).expect((r) => expect([401, 403, 404]).toContain(r.status));
  });

  it('AC-21 · раскрытие после голосования: победитель голосования — его роль видна всем, остальные тайные — по-прежнему нет', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 10);
    const view = await roles(owner, id, code);
    const target = people[3]!;
    const targetRole = view.members.find((m) => m.memberId === target.id)!.roleId!;
    const vote = await openVote(owner, id, code);
    for (const p of people) if (p.id !== target.id) await ballot(code, vote.id, p.key, target.id).expect(200);
    await ballot(code, vote.id, target.key, people[0]!.id).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/votes/${vote.id}/close`).expect(200);
    const viewer = people[7]!;
    const s = await state(code, viewer.key);
    expect(s.roles.others.map((o) => o.memberId)).toEqual([target.id]);
    expect(s.roles.others[0]!.role.id).toBe(targetRole);
    const after = await roles(owner, id, code);
    expect(after.members.find((m) => m.memberId === target.id)!.revealed).toBe(true);
    expect(after.members.filter((m) => m.revealed)).toHaveLength(1);
  });

  it('AC-21, CN-07 · «Ваша роль: …» — только владельцу; условие по роли даёт скрытый бонус только заговорщику; условие по дате идёт по часам сервера', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 10);
    const view = await roles(owner, id, code);
    const plotter = people.find((p) => view.members.find((m) => m.memberId === p.id)!.roleId === 'zagovorshchik')!;
    const peaceful = people.find((p) => view.members.find((m) => m.memberId === p.id)!.roleId === 'mirnyi')!;
    const vote = await openVote(owner, id, code);
    await ballot(code, vote.id, plotter.key, peaceful.id).expect(200);
    await ballot(code, vote.id, peaceful.key, plotter.id).expect(200);
    const sp = await state(code, plotter.key);
    const sm = await state(code, peaceful.key);
    expect(messages(sp.events).filter((m) => m.text.startsWith('Ваша роль')).map((m) => m.text)).toEqual(['Ваша роль: Заговорщик']);
    expect(messages(sm.events).filter((m) => m.text.startsWith('Ваша роль')).map((m) => m.text)).toEqual(['Ваша роль: Мирный']);
    // The bonus: «+15» only to the conspirator, and the caption is hidden from members.
    expect(sp.values.members[plotter.id]?.ochki_igry ?? sp.values.mine?.ochki_igry).toBe(15);
    expect(JSON.stringify(sm)).not.toContain('тайный бонус');
    expect(JSON.stringify(sp)).not.toContain('тайный бонус');
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(JSON.stringify(journal.events)).toContain('тайный бонус');
    // The date is the server's: the later date holds, the earlier does not.
    const feed = messages(sm.events).map((m) => m.text);
    expect(feed).toContain('Сейчас позже 2020 года');
    expect(feed).not.toContain('Сейчас раньше 2020 года');
  });

  it('AC-21 · организатор: назначить роль вручную, снять, раздать заново, раскрыть всем; служебную роль случайно не раздают; чужой организатор — 404; в завершённой игре нельзя', async () => {
    const { owner, id, code } = await startRoom(false);
    const people = await crowd(code, 4);
    expect((await roles(owner, id, code)).members.every((m) => m.roleId === null)).toBe(true);
    const a = await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/assign`, { memberId: people[0]!.id, roleId: 'vedushchii' }).expect(200);
    expect((a.body as RoomRolesView).members.find((m) => m.memberId === people[0]!.id)!.roleId).toBe('vedushchii');
    // An explicit role is known to all at once.
    const s = await state(code, people[2]!.key);
    expect(s.roles.others).toEqual([{ memberId: people[0]!.id, role: { id: 'vedushchii', name: 'Ведущий', description: 'Ведёт игру.', secret: false } }]);
    const dealt = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/deal`).expect(200)).body as RoomRolesView;
    expect(dealt.members.find((m) => m.memberId === people[0]!.id)!.roleId).toBe('vedushchii');
    expect(dealt.members.filter((m) => m.roleId === 'zagovorshchik')).toHaveLength(2);
    expect(dealt.members.filter((m) => m.roleId === 'mirnyi')).toHaveLength(1);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/assign`, { memberId: people[1]!.id, roleId: 'net-takoi' }).expect(400);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/assign`, { memberId: people[1]!.id, roleId: null }).expect(200);
    const revealed = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/reveal`, { memberId: 'all' }).expect(200)).body as RoomRolesView;
    expect(revealed.members.filter((m) => m.roleId && !m.isService).every((m) => m.revealed)).toBe(true);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/reveal`, { memberId: people[1]!.id }).expect(409);
    const stranger = await login();
    await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/roles`).expect(404);
    await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/roles/deal`).expect(404);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/roles/deal`).expect(403);
  });

  it('AC-21 · голосование «только участники с ролью»: тайная роль не годится для отбора кандидатов (список видят все), явная — годится', async () => {
    const secret = await startRoom(false, 'Заговорщик');
    await crowd(secret.code, 4);
    await call(secret.owner.cookie, 'post', `/projects/${secret.id}/rooms/${secret.code}/roles/deal`).expect(200);
    const refused = await call(secret.owner.cookie, 'post', `/projects/${secret.id}/rooms/${secret.code}/votes`, { blockId: 'golosovanie' }).expect(400);
    expect(JSON.stringify(refused.body)).toContain('тайной роли');
    const open = await startRoom(false, 'Ведущий');
    const people = await crowd(open.code, 3);
    await call(open.owner.cookie, 'post', `/projects/${open.id}/rooms/${open.code}/roles/assign`, { memberId: people[0]!.id, roleId: 'vedushchii' }).expect(200);
    await call(open.owner.cookie, 'post', `/projects/${open.id}/rooms/${open.code}/roles/assign`, { memberId: people[1]!.id, roleId: 'vedushchii' }).expect(200);
    const made = (await call(open.owner.cookie, 'post', `/projects/${open.id}/rooms/${open.code}/votes`, { blockId: 'golosovanie' }).expect(200)).body as RoomVotesPanel;
    expect(made.votes.at(-1)!.candidates.map((c) => c.id).sort()).toEqual([people[0]!.id, people[1]!.id].sort());
  });
});
