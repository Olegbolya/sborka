import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument, type Variable, createBlock } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomVariableEventView, ACTS_PER_WINDOW, STATE_MAX_BYTES, type RoomEventView, type RoomJournal, type RoomStateAnswer } from '../src/rooms/room-state.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const HIDDEN_NOTE = 'тайная причина перевода';

const room = (scope: 'shared' | 'member', extra: { public?: boolean; hidden?: boolean } = {}) => ({ scope, public: extra.public ?? false, hidden: extra.hidden ?? false });
const VARIABLES: Variable[] = [
  { id: 'balans', name: 'Бюджет', type: 'number', initial: 0, saveToAnswers: false, room: room('shared') },
  { id: 'tainaya', name: 'Тайный_счёт', type: 'number', initial: 0, saveToAnswers: false, room: room('shared', { hidden: true }) },
  { id: 'lichnyi', name: 'Мои_баллы', type: 'number', initial: 0, saveToAnswers: false, room: room('member') },
  { id: 'otkrytyi', name: 'Звёзды', type: 'number', initial: 0, saveToAnswers: false, room: room('member', { public: true }) },
  { id: 'spisokk', name: 'Список', type: 'list', initial: [], saveToAnswers: false, room: room('shared') },
  { id: 'mestnyi', name: 'Своё_в_браузере', type: 'number', initial: 0, saveToAnswers: false },
];
/** The places of the actions in the rule «pravilo_igry» (its order below). */
const AT = { plus: [0], tainaya: [1], lichnyi: [2], otkrytyi: [3], spisok: [4], mestnyi: [5] };

const onlyVariables = (events: RoomEventView[]): RoomVariableEventView[] => events.filter((e): e is RoomVariableEventView => e.kind === 'VARIABLE');

describe('PL-28 · VR-05 · VR-06 · общее состояние комнаты: переменные, журнал, что видит каждый', () => {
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
  const browser = (method: 'get' | 'post', url: string, key?: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', `10.7.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7905${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const me = (await call(cookie, 'get', '/auth/account').expect(200)).body as { id: string };
    return { cookie, id: me.id };
  }

  /** A published project with the room on, the variables of the room, a question with the key and the rule «pravilo_igry». */
  async function startRoom() {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Тридцать дней' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 20, journal: 'organizer' };
    doc.variables = VARIABLES;
    const q = createBlock('singleChoice');
    (q.props as { options: Array<{ correct: boolean; score: number }> }).options[0]!.correct = true;
    (q.props as { options: Array<{ correct: boolean; score: number }> }).options[0]!.score = 7;
    doc.screens[0]!.blocks.push(q);
    doc.rules = [
      {
        id: 'pravilo_igry',
        enabled: true,
        once: false,
        priority: 50,
        when: { kind: 'screen', phase: 'show' },
        do: [
          { kind: 'setVariable', variableId: 'balans', op: 'add', value: 1, note: 'за ход' },
          { kind: 'setVariable', variableId: 'tainaya', op: 'add', value: 15, note: HIDDEN_NOTE, noteHidden: true },
          { kind: 'setVariable', variableId: 'lichnyi', op: 'add', value: 5 },
          { kind: 'setVariable', variableId: 'otkrytyi', op: 'add', value: 2 },
          { kind: 'setVariable', variableId: 'spisokk', op: 'append', value: 'ш'.repeat(190) },
          { kind: 'setVariable', variableId: 'mestnyi', op: 'add', value: 1 },
        ],
      },
    ];
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    return { owner, id: created.id, code, doc };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id };
  };
  const act = (code: string, key: string, path: number[]) => browser('post', `/rooms/${code}/act`, key, { ruleId: 'pravilo_igry', path });
  const state = async (code: string, key: string, since = 0) => (await browser('get', `/rooms/${code}/state?since=${since}`, key).expect(200)).body as RoomStateAnswer;

  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => (sentCodes.push({ phone, code }), Promise.resolve())) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier }, { phoneLogin: true, playLimits: { startsPerHourPerIp: 1000, answersPerMinutePerSession: 1000, roomJoinsPerHourPerIp: 1000 } });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  it('VR-05 · 10 одновременных «+1» к общей переменной от 10 участников дают ровно +10; журнал «было → стало» без пропусков', async () => {
    const { owner, id, code } = await startRoom();
    const members = await Promise.all(['Аня', 'Борис', 'Вера', 'Глеб', 'Даша', 'Егор', 'Женя', 'Зоя', 'Илья', 'Катя'].map((n) => join(code, n)));
    const results = await Promise.all(members.map((m) => act(code, m.key, AT.plus)));
    for (const r of results) expect(r.status).toBe(200);
    expect(new Set(results.map((r) => (r.body as { seq: number }).seq))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    const seen = await state(code, members[0]!.key);
    expect(seen.values.shared.balans).toBe(10);
    expect(seen.seq).toBe(10);

    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(onlyVariables(journal.events).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    onlyVariables(journal.events).forEach((e, i) => expect(e).toMatchObject({ kind: 'VARIABLE', variableId: 'balans', memberId: null, before: i, after: i + 1, note: 'за ход', actor: { kind: 'MEMBER' } }));
    // Кто: каждый из десяти — по одному разу, с именем.
    expect(new Set(onlyVariables(journal.events).map((e) => e.actor.name))).toEqual(new Set(['Аня', 'Борис', 'Вера', 'Глеб', 'Даша', 'Егор', 'Женя', 'Зоя', 'Илья', 'Катя']));
    const [row] = await db.db.select({ state: schema.rooms.state, seq: schema.rooms.seq }).from(schema.rooms).where(eq(schema.rooms.code, code));
    expect(row).toMatchObject({ seq: 10, state: { shared: { balans: 10 } } });
  });

  it('PL-28 · утечка: в ответах state нет чужих тайных значений, скрытых подписей и ключа ответов; организатор видит всё', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    for (const path of [AT.tainaya, AT.lichnyi, AT.otkrytyi, AT.plus]) await act(code, anna.key, path).expect(200);

    const forBoris = await state(code, boris.key);
    const text = JSON.stringify(forBoris);
    expect(text).not.toContain(HIDDEN_NOTE);
    expect(forBoris.values.shared).toEqual({ balans: 1, spisokk: [] });
    expect(forBoris.values.shared).not.toHaveProperty('tainaya');
    expect(forBoris.values.mine).toEqual({ lichnyi: 0, otkrytyi: 0 });
    expect(forBoris.values.members).toEqual({ [anna.id]: { otkrytyi: 2 } });
    // «+15, за что: скрыто»: изменение тайного счёта видно как событие без значения и без подписи; чужие личные баллы — не видны вовсе.
    const hidden = onlyVariables(forBoris.events).find((e) => e.variableId === 'tainaya')!;
    expect(hidden).toMatchObject({ before: null, after: null, valueHidden: true, note: null, noteHidden: true, actor: { kind: 'MEMBER', name: 'Аня' } });
    expect(onlyVariables(forBoris.events).some((e) => e.variableId === 'lichnyi')).toBe(false);
    expect(text).not.toMatch(/"correct"|"score"|"resultTags"|"weight"/);

    const forAnna = await state(code, anna.key);
    expect(forAnna.values.mine).toEqual({ lichnyi: 5, otkrytyi: 2 });
    expect(onlyVariables(forAnna.events).find((e) => e.variableId === 'lichnyi')).toMatchObject({ before: 0, after: 5, memberId: anna.id });
    expect(JSON.stringify(forAnna)).not.toContain(HIDDEN_NOTE);
    expect(forAnna.values.shared).not.toHaveProperty('tainaya');

    // Сборка комнаты для участника — без ключа ответов и без скрытой подписи.
    const play = (await browser('get', `/rooms/${code}/play`, anna.key).expect(200)).body as { document: ProjectDocument; versionId: string };
    const doc = JSON.stringify(play.document);
    expect(doc).not.toContain(HIDDEN_NOTE);
    expect(doc).not.toMatch(/"correct":true|"score":7/);
    expect(play.document.variables.find((v) => v.id === 'tainaya')?.initial).toBe(0);

    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(journal.values.shared).toMatchObject({ balans: 1, tainaya: 15 });
    expect(journal.values.members[anna.id]).toEqual({ lichnyi: 5, otkrytyi: 2 });
    expect(onlyVariables(journal.events).find((e) => e.variableId === 'tainaya')).toMatchObject({ before: 0, after: 15, note: HIDDEN_NOTE, noteHidden: true, valueHidden: false });
    expect(journal.variables.map((v) => v.id)).toEqual(['balans', 'tainaya', 'lichnyi', 'otkrytyi', 'spisokk']);
  });

  it('PL-28 · since: только изменения после события; ответ — приватный, на 1 с одинаковый; не участник и чужой ключ — 403', async () => {
    const { code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    await act(code, anna.key, AT.plus).expect(200);
    const first = await browser('get', `/rooms/${code}/state?since=0`, boris.key).expect(200);
    expect(first.headers['cache-control']).toBe('private, max-age=1');
    const seq = (first.body as RoomStateAnswer).seq;
    const nothing = await state(code, boris.key, seq);
    expect(nothing).toMatchObject({ seq, events: [], values: { shared: {}, mine: {}, members: {} } });
    await act(code, anna.key, AT.otkrytyi).expect(200);
    await act(code, anna.key, AT.plus).expect(200);
    // В пределах секунды тот же вопрос получает тот же ответ (кэш на 1 с), через секунду — изменения.
    expect((await state(code, boris.key, seq)).events).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const next = await state(code, boris.key, seq);
    expect(onlyVariables(next.events).map((e) => [e.variableId, e.after])).toEqual([
      ['otkrytyi', 2],
      ['balans', 2],
    ]);
    expect(next.values).toEqual({ shared: { balans: 2 }, mine: {}, members: { [anna.id]: { otkrytyi: 2 } } });

    expect((await browser('get', `/rooms/${code}/state`).expect(403)).body.error.code).toBe('NOT_A_MEMBER');
    expect((await browser('get', `/rooms/${code}/state`, `bk_room_${code}=${anna.id}.forged-key`).expect(403)).body.error.code).toBe('NOT_A_MEMBER');
    expect((await browser('post', `/rooms/${code}/act`, undefined, { ruleId: 'pravilo_igry', path: AT.plus }).expect(403)).body.error.code).toBe('NOT_A_MEMBER');
  });

  it('VR-05 · браузер не задаёт значение: только действие из сборки, только переменная комнаты; вышедший и завершённая игра — отказ', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    expect((await act(code, anna.key, AT.mestnyi).expect(400)).body.error).toMatchObject({ code: 'ROOM_ACTION_REFUSED', message: 'Это не переменная комнаты' });
    expect((await act(code, anna.key, [42]).expect(400)).body.error.code).toBe('ROOM_ACTION_REFUSED');
    expect((await browser('post', `/rooms/${code}/act`, anna.key, { ruleId: 'pravilo_igry', path: 'много' }).expect(400)).body.error.code).toBe('INVALID_ACTION');
    expect((await browser('post', `/rooms/${code}/act`, anna.key, { ruleId: 'pravilo_igry', path: [0], value: 1000000, variableId: 'balans' }).expect(200)).body.change).toMatchObject({ before: 0, after: 1 });

    await browser('post', `/rooms/${code}/leave`, anna.key).expect(200);
    expect((await act(code, anna.key, AT.plus).expect(403)).body.error.code).toBe('NOT_IN_GAME');
    await browser('post', `/rooms/${code}/join`, anna.key, {}).expect(200);
    await act(code, anna.key, AT.plus).expect(200);

    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    expect((await act(code, anna.key, AT.plus).expect(403)).body.error.code).toBe('ROOM_FINISHED');
    // Итоги остаются: завершённая комната читается.
    expect((await state(code, anna.key)).values.shared.balans).toBe(2);
  });

  it(`VR-05 · не чаще ${ACTS_PER_WINDOW} изменений за 10 с от участника — дальше понятный отказ`, async () => {
    const { code } = await startRoom();
    const anna = await join(code, 'Аня');
    for (let i = 0; i < ACTS_PER_WINDOW; i++) await act(code, anna.key, AT.plus).expect(200);
    expect((await act(code, anna.key, AT.plus).expect(429)).body.error).toMatchObject({ code: 'TOO_MANY_REQUESTS', message: 'Слишком часто — подождите несколько секунд.' });
  });

  it(`PL-28 · ответ state не больше ${STATE_MAX_BYTES / 1000} КБ: старые события отбрасываются, значения остаются целыми`, async () => {
    const { code } = await startRoom();
    const people = await Promise.all(['Аня', 'Борис', 'Вера'].map((n) => join(code, n)));
    // 36 строк по 190 «ш» (380 байт): значение списка ≈ 14 КБ, последнее событие («было → стало») ≈ 27 КБ — все 36 событий не помещаются.
    for (const p of people) for (let i = 0; i < 12; i++) await act(code, p.key, AT.spisok).expect(200);
    const res = await browser('get', `/rooms/${code}/state?since=0`, people[0]!.key).expect(200);
    const body = res.body as RoomStateAnswer;
    expect(Buffer.byteLength(res.text)).toBeLessThanOrEqual(STATE_MAX_BYTES + 1000);
    expect(body.truncated).toBe(true);
    expect((body.values.shared.spisokk as string[]).length).toBe(36);
    expect(body.events.length).toBeGreaterThan(0);
    expect(body.events.at(-1)!.seq).toBe(36);
    expect(body.events.length).toBeLessThan(36);
  });

  it('VR-06 · организатор меняет значение вручную — в журнале «организатор, было → стало»; чужой организатор — 404', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    const set = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'balans', value: 500, note: 'стартовый бюджет' }).expect(200)).body as RoomEventView;
    expect(set).toMatchObject({ kind: 'VARIABLE', variableId: 'balans', before: 0, after: 500, note: 'стартовый бюджет', actor: { kind: 'ORGANIZER', memberId: null } });
    const own = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'lichnyi', memberId: anna.id, value: 3 }).expect(200)).body as RoomEventView;
    expect(own).toMatchObject({ memberId: anna.id, before: 0, after: 3 });
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'lichnyi', value: 3 }).expect(400)).body.error.code).toBe('INVALID_MEMBER');
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'balans', value: 'много' }).expect(400)).body.error.code).toBe('INVALID_VALUE');
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'mestnyi', value: 1 }).expect(400)).body.error.code).toBe('INVALID_VARIABLE');

    const seen = await state(code, anna.key);
    expect(seen.values).toMatchObject({ shared: { balans: 500 }, mine: { lichnyi: 3 } });
    expect(onlyVariables(seen.events).map((e) => e.actor.kind)).toEqual(['ORGANIZER', 'ORGANIZER']);

    const stranger = await login();
    expect((await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(404)).body.error.code).toBe('NOT_FOUND');
    expect((await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'balans', value: 1 }).expect(404)).body.error.code).toBe('NOT_FOUND');
  });

  it('PL-28 · прохождение в комнате идёт по версии, с которой началась игра, даже после новой публикации', async () => {
    const { owner, id, code, doc } = await startRoom();
    const anna = await join(code, 'Аня');
    const before = (await browser('get', `/rooms/${code}/play`, anna.key).expect(200)).body as { versionId: string };
    const draft = (await call(owner.cookie, 'get', `/projects/${id}`).expect(200)).body as { draftVersionNumber: number };
    await call(owner.cookie, 'put', `/projects/${id}/draft`, { document: { ...doc, meta: { ...doc.meta, title: 'Новая версия' } } }).set('If-Match', String(draft.draftVersionNumber)).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/publish`).expect(200);
    expect(((await browser('get', `/rooms/${code}/play`, anna.key).expect(200)).body as { versionId: string }).versionId).toBe(before.versionId);
    const inRoom = (await browser('post', `/play/${id}/sessions`, undefined, { room: code }).expect(201)).body as { versionId: string };
    expect(inRoom.versionId).toBe(before.versionId);
    const outside = (await browser('post', `/play/${id}/sessions`, undefined, {}).expect(201)).body as { versionId: string };
    expect(outside.versionId).not.toBe(before.versionId);
    expect((await browser('post', `/play/${id}/sessions`, undefined, { room: 'netakoikomnaty' }).expect(403)).body.error.code).toBe('ROOM_FINISHED');
  });
});
