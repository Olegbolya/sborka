import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument, type Variable, createBlock } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomStateAnswer, STATE_CACHE_MS } from '../src/rooms/room-state.service.js';
import { type RoomKeysPanel } from '../src/rooms/room-keys.service.js';
import { type RoomArchive, type RoomLogPage } from '../src/rooms/room-log.service.js';
import { SIMULTANEOUS_MS, networkGroups } from '../src/rooms/room-log.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const room = (scope: 'shared' | 'member', extra: { public?: boolean; hidden?: boolean } = {}) => ({ scope, public: extra.public ?? false, hidden: extra.hidden ?? false });
const VARIABLES: Variable[] = [
  { id: 'balans', name: 'Бюджет', type: 'number', initial: 0, saveToAnswers: false, room: room('shared') },
  { id: 'tainaya', name: 'Тайный_счёт', type: 'number', initial: 0, saveToAnswers: false, room: room('shared', { hidden: true }) },
  { id: 'lichnyi', name: 'Мои_баллы', type: 'number', initial: 0, saveToAnswers: false, room: room('member') },
];

describe('D-23 · архив событий и входов, этап игры (чистые функции)', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 12, min, 0));
  const e = (id: string, memberId: string, ipHash: string | null, min: number, kind = 'JOINED') => ({ id, memberId, kind, ipHash, at: at(min) });

  it('D-23 · одновременные входы: один адрес, разные участники, шаг не больше 10 минут; в группе — только входы', () => {
    const { groups, networkOf } = networkGroups([e('1', 'a', 'x', 0), e('2', 'b', 'x', 3), e('3', 'c', 'y', 4), e('4', 'd', 'x', 20), e('5', 'e', 'x', 29)]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ network: 1, memberIds: ['a', 'b'] });
    expect(groups[1]).toMatchObject({ network: 2, memberIds: ['d', 'e'] });
    expect(networkOf.get('1')).toBe(1);
    expect(networkOf.get('3')).toBeUndefined();
    expect(SIMULTANEOUS_MS).toBe(600_000);
  });

  it('D-23 · один и тот же участник, много раз вернувшийся с одного адреса, — не одновременный вход; выход и пропажа не считаются', () => {
    const { groups } = networkGroups([e('1', 'a', 'x', 0), e('2', 'a', 'x', 2, 'RETURNED'), e('3', 'b', 'x', 3, 'LEFT'), e('4', 'c', 'x', 4, 'AWAY'), e('5', 'd', null, 5)]);
    expect(groups).toEqual([]);
  });
});

describe('B-29 · D-23 · журнал игры, архив организатора и этап', { timeout: 30_000 }, () => {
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
  /** A browser of a member; `ip` sets the address it comes from (default: a new one every time). */
  const browser = (method: 'get' | 'post' | 'delete', url: string, key?: string, body?: unknown, ip?: string) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', ip ?? `10.9.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7908${String(6000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    return { cookie, id: u!.id };
  }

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

  /** A published game with the block «Журнал»; `journal` is the setting «Кто видит журнал» of the game. */
  async function startGame(journal: 'organizer' | 'keys' | 'all') {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Адвент' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal, serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
    doc.variables = VARIABLES;
    const voteBlock = createBlock('vote');
    doc.screens[0]!.blocks.push(createBlock('feed', { props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: true, notifications: true } }), createBlock('journal'), voteBlock);
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    return { owner, id: created.id, code, voteId: voteBlock.id };
  }
  const join = async (code: string, name: string, ip?: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }, ip).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id, name };
  };
  const base = (id: string, code: string) => `/projects/${id}/rooms/${code}`;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const lastAsked = new Map<string, number>();
  const state = async (code: string, key: string) => {
    const gap = (lastAsked.get(`${code}${key}`) ?? 0) + STATE_CACHE_MS + 30 - Date.now();
    if (gap > 0) await wait(gap);
    lastAsked.set(`${code}${key}`, Date.now());
    return (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as RoomStateAnswer;
  };
  const archive = async (owner: { cookie: string }, id: string, code: string, query = '') => (await call(owner.cookie, 'get', `${base(id, code)}/archive${query}`).expect(200)).body as RoomArchive;
  const memberLog = (code: string, key: string, query = '') => browser('get', `/rooms/${code}/log${query}`, key);
  const nolOf = async (owner: { cookie: string }, id: string, code: string) => ((await call(owner.cookie, 'get', `${base(id, code)}/keys`).expect(200)).body as RoomKeysPanel).services[0]!;

  it('D-23 · архив входов: вход, выход, возвращение и пропажа записаны; одновременные входы с одного адреса помечены номером адреса', async () => {
    const { owner, id, code } = await startGame('organizer');
    const [anna, boris] = [await join(code, 'Аня', '10.20.0.1'), await join(code, 'Борис', '10.20.0.1')];
    const vera = await join(code, 'Вера', '10.20.0.77');
    await browser('post', `/rooms/${code}/leave`, vera.key).expect(200);
    await browser('post', `/rooms/${code}/join`, vera.key, { name: 'Вера', consent: true }, '10.20.0.88').expect(200);
    const all = await archive(owner, id, code, '?type=entries');
    const lines = all.items.map((i) => i.text);
    expect(lines).toEqual(expect.arrayContaining(['Аня вошёл(а) в игру', 'Борис вошёл(а) в игру', 'Вера вошёл(а) в игру', 'Вера вышел(ла) из игры', 'Вера вернулся(лась) в игру']));
    expect(all.items.every((i) => i.type === 'entries')).toBe(true);
    // Anna and Boris came from one address together: a group with both; Vera is alone on her addresses.
    expect(all.groups).toHaveLength(1);
    expect(all.groups[0]).toMatchObject({ network: 1, names: ['Аня', 'Борис'] });
    const marked = all.items.filter((i) => i.network !== null).map((i) => i.who);
    expect(marked.sort()).toEqual(['Аня', 'Борис']);
    // The hash of the address never leaves the server.
    expect(JSON.stringify(all)).not.toMatch(/ipHash|[0-9a-f]{16}/u);
    expect(anna.id).not.toBe(boris.id);
    // Silence: the worker's sweep notes a member who has not asked for 2 minutes.
    const { sweepRoomPresence } = await import('@blokum/db');
    await db.db.update(schema.roomMembers).set({ lastSeenAt: new Date(Date.now() - 3 * 60_000) }).where(eq(schema.roomMembers.id, anna.id));
    await sweepRoomPresence(db.db, () => Promise.resolve());
    expect((await archive(owner, id, code, '?type=entries')).items.map((i) => i.text)).toContain('Аня пропал(а) из сети — нет ответа больше двух минут');
  });

  it('D-23 · этап игры: организатор называет и снимает его, участники видят в состоянии, журнал помнит; чужой и игрок не меняют', async () => {
    const { owner, id, code } = await startGame('organizer');
    const anna = await join(code, 'Аня');
    expect((await state(code, anna.key)).stage).toBeNull();
    const set = await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: '  Знакомство  ' }).expect(200);
    expect(set.body).toMatchObject({ stage: 'Знакомство' });
    expect((await state(code, anna.key)).stage).toBe('Знакомство');
    expect(((await browser('get', `/rooms/${code}`, anna.key).expect(200)).body as { stage: string }).stage).toBe('Знакомство');
    // The same name again writes nothing new; a long name and a number are refused.
    const seq = (await state(code, anna.key)).seq;
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'Знакомство' }).expect(200);
    expect((await state(code, anna.key)).seq).toBe(seq);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'я'.repeat(41) }).expect(400);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 7 }).expect(400);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'Голосование' }).expect(200);
    const arch = await archive(owner, id, code, '?type=stage');
    expect(arch.items.map((i) => i.text)).toEqual(['Этап: «Голосование»', 'Этап: «Знакомство»']);
    expect(arch.stage.name).toBe('Голосование');
    expect(arch.stages).toEqual(['Знакомство', 'Голосование']);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: '' }).expect(200);
    expect((await state(code, anna.key)).stage).toBeNull();
    // Nobody else changes it.
    const other = await login();
    expect([403, 404]).toContain((await call(other.cookie, 'post', `${base(id, code)}/stage`, { stage: 'Чужой' })).status);
    expect([401, 403]).toContain((await request(t.http()).post(`/${API_PREFIX}${base(id, code)}/stage`).set('Cookie', anna.key).set('X-Blokum-CSRF', '1').send({ stage: 'Я' })).status);
    // A finished game keeps its last stage.
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'Финал' }).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/finish`).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'После конца' }).expect(403);
    expect((await archive(owner, id, code)).stage.name).toBe('Финал');
  });

  it('B-29 · «только организатор»: участник не открывает журнал (403), состояние не обещает его; организатор читает всё', async () => {
    const { owner, id, code } = await startGame('organizer');
    const anna = await join(code, 'Аня');
    expect((await state(code, anna.key)).logAllowed).toBe(false);
    const refused = await memberLog(code, anna.key);
    expect(refused.status).toBe(403);
    expect((refused.body as { error: { code: string } }).error.code).toBe('LOG_FORBIDDEN');
    // Not a member at all (no key, a forged key): the same refusal, nothing leaks.
    expect((await memberLog(code, undefined as never)).status).toBe(403);
    expect((await memberLog(code, 'bk_room_' + code + '=forged.key')).status).toBe(403);
    expect((await archive(owner, id, code)).items.length).toBeGreaterThan(0);
  });

  it('D-23 · служебный вид архива: открытая карточка и смена фото названы по-русски; в журнал участника они не попадают', async () => {
    const { owner, id, code } = await startGame('all');
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    await browser('post', `/rooms/${code}/profile-view`, anna.key, { memberId: boris.id }).expect(200);
    const admin = (await archive(owner, id, code, '?type=admin')).items;
    expect(admin.map((i) => `${i.who}: ${i.text}`)).toContain('Аня: открыл(а) карточку «Борис»');
    expect(admin.every((i) => i.type === 'admin')).toBe(true);
    expect(JSON.stringify(admin)).not.toMatch(/PROFILE_VIEW|AVATAR|[A-Z]{4,}/u);
    expect(JSON.stringify((await memberLog(code, boris.key).expect(200)).body)).not.toContain('карточку');
  });

  it('B-29 · IDOR: чужой организатор не открывает архив, игрок — тоже', async () => {
    const { id, code } = await startGame('all');
    const anna = await join(code, 'Аня');
    const other = await login();
    expect([403, 404]).toContain((await call(other.cookie, 'get', `${base(id, code)}/archive`)).status);
    expect([401, 403]).toContain((await request(t.http()).get(`/${API_PREFIX}${base(id, code)}/archive`).set('Cookie', anna.key).set('X-Blokum-CSRF', '1')).status);
    // A room of another project is not found through this project.
    const mine = await startGame('all');
    expect([403, 404]).toContain((await call(mine.owner.cookie, 'get', `${base(mine.id, code)}/archive`)).status);
  });

  it('B-29 · «все участники»: журнал показывает изменения (скрытое — скрыто), входы, чат и удалённое сообщение с отметкой; личное чужое не видно; фильтр по видам', async () => {
    const { owner, id, code } = await startGame('all');
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    expect((await state(code, anna.key)).logAllowed).toBe(true);
    await call(owner.cookie, 'post', `${base(id, code)}/vars`, { variableId: 'balans', value: 500, note: 'на старт' }).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/vars`, { variableId: 'tainaya', value: 99 }).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/vars`, { variableId: 'lichnyi', memberId: anna.id, value: 7 }).expect(200);
    await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Привет всем' }).expect(200);
    await wait(2100);
    const secret = (await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Лично Борису', to: boris.id }).expect(200)).body as { seq: number };
    await wait(2100);
    const gone = (await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Передумала' }).expect(200)).body as { seq: number };
    await browser('delete', `/rooms/${code}/messages/${gone.seq}`, anna.key).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/stage`, { stage: 'Обсуждение' }).expect(200);

    const asBoris = (await memberLog(code, boris.key).expect(200)).body as RoomLogPage;
    const text = asBoris.items.map((i) => i.text);
    expect(text).toContain('«Бюджет»: 0 → 500, за что: на старт');
    // A hidden value shows that it changed, never to what.
    expect(text).toContain('«Тайный_счёт»: значение скрыто');
    expect(asBoris.items.filter((i) => i.text.includes('Тайный_счёт')).every((i) => !/\d/u.test(i.text))).toBe(true);
    // Anna's own variable is Anna's business: not even the fact of its change reaches Boris.
    expect(text.some((x) => x.includes('Мои_баллы'))).toBe(false);
    expect(text).toContain('Аня вошёл(а) в игру');
    expect(asBoris.items.find((i) => i.text === 'Привет всем')).toMatchObject({ who: 'Аня', type: 'messages' });
    expect(text).toContain('Этап: «Обсуждение»');
    // The personal message was to Boris: he reads it; a deleted one is only a trace.
    expect(text).toContain('→ Борис: Лично Борису');
    const deleted = asBoris.items.find((i) => i.deleted)!;
    expect(deleted.text).toBe('сообщение удалено');
    expect(JSON.stringify(asBoris)).not.toContain('Передумала');
    expect(secret.seq).toBeGreaterThan(0);
    // The admin lines (keys, roles, blocks…) are not for members, and a member cannot ask for them.
    expect((await memberLog(code, boris.key, '?type=admin').expect(200)).body.type).toBe('all');
    // The filter.
    const entries = (await memberLog(code, boris.key, '?type=entries').expect(200)).body as RoomLogPage;
    expect(entries.items.every((i) => i.type === 'entries')).toBe(true);
    expect(entries.items.length).toBe(2);
    const values = (await memberLog(code, boris.key, '?type=values').expect(200)).body as RoomLogPage;
    expect(values.items.every((i) => i.type === 'values')).toBe(true);
    // Anna reads her own variable too.
    const asAnna = (await memberLog(code, anna.key, '?type=values').expect(200)).body as RoomLogPage;
    expect(asAnna.items.map((i) => i.text)).toContain('«Мои_баллы» (Аня): 0 → 7');
    // The organizer reads the deleted text and the hidden value.
    const org = await archive(owner, id, code);
    expect(org.items.find((i) => i.deleted)!.text).toBe('Передумала');
    expect(org.items.map((i) => i.text)).toContain('«Тайный_счёт»: 0 → 99');
    // The limit: one line more is «more».
    const one = (await memberLog(code, boris.key, '?limit=1').expect(200)).body as RoomLogPage;
    expect(one.items).toHaveLength(1);
    expect(one.more).toBe(true);
  });

  it('B-29 · «ключ служебного участника»: журнал читает только тот, у кого живой ключ; после отзыва и блокировки — нет; исключённый не читает', async () => {
    const { owner, id, code } = await startGame('keys');
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    const nol = await nolOf(owner, id, code);
    expect((await state(code, anna.key)).logAllowed).toBe(false);
    await memberLog(code, anna.key).expect(403);
    const given = (await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(200)).body as RoomKeysPanel;
    expect((await state(code, anna.key)).logAllowed).toBe(true);
    await memberLog(code, anna.key).expect(200);
    // Boris holds no key: refused, however he asks.
    await memberLog(code, boris.key).expect(403);
    // The key is taken back: the journal closes with it.
    await call(owner.cookie, 'post', `${base(id, code)}/keys/${given.keys[0]!.id}/revoke`).expect(200);
    await memberLog(code, anna.key).expect(403);
    // A key again, then the entrance is closed: nothing, the whole room is shut.
    await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(200);
    await memberLog(code, anna.key).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/member-block`, { memberId: anna.id, blocked: true }).expect(200);
    await memberLog(code, anna.key).expect(403);
  });

  it('B-29 · «все участники»: исключённый и вышедший из игры журнал не читают', async () => {
    const { owner, id, code } = await startGame('all');
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    await memberLog(code, anna.key).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/member-status`, { memberId: anna.id, mode: 'exclude' }).expect(200);
    await memberLog(code, anna.key).expect(403);
    await browser('post', `/rooms/${code}/leave`, boris.key).expect(200);
    await memberLog(code, boris.key).expect(403);
  });

  it('B-29 · голосования в журнале: начало и итог идут отдельным видом «Голосования», не смешиваясь с чатом', async () => {
    const { owner, id, code, voteId } = await startGame('all');
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Кого выберем?' }).expect(200);
    const opened = (await call(owner.cookie, 'post', `${base(id, code)}/votes`, { blockId: voteId }).expect(200)).body as { votes: Array<{ id: string }> };
    const vote = opened.votes.at(-1)!;
    await browser('post', `/rooms/${code}/votes/${vote.id}/ballot`, anna.key, { candidateId: boris.id }).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/votes/${vote.id}/close`).expect(200);
    const votes = ((await memberLog(code, anna.key, '?type=votes').expect(200)).body as RoomLogPage).items;
    expect(votes).toHaveLength(2);
    expect(votes.map((v) => v.text).join('|')).toMatch(/Голосование началось/u);
    expect(votes.map((v) => v.text).join('|')).toMatch(/Борис/u);
    expect(votes.every((v) => v.type === 'votes' && v.who === null)).toBe(true);
    const chat = ((await memberLog(code, anna.key, '?type=messages').expect(200)).body as RoomLogPage).items;
    expect(chat.map((m) => [m.who, m.text])).toEqual([['Аня', 'Кого выберем?']]);
    // Who voted for whom never reaches the journal of the members (the vote is anonymous by default).
    expect(JSON.stringify(await memberLog(code, boris.key))).not.toContain('Аня → Борис');
  });
});
