import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type BlockInput, type ProjectDocument, createBlock } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomEventView, type RoomJournal, type RoomMessageDeletedView, type RoomMessageView, type RoomStateAnswer } from '../src/rooms/room-state.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const messages = (events: RoomEventView[]): RoomMessageView[] => events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');

describe('B-27 · лента комнаты: общий чат, личные сообщения, ответы, удаление, жалобы', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let phoneCounter = 0;
  let ipCounter = 0;
  const sentCodes: { phone: string; code: string }[] = [];
  let clock = Date.parse('2026-12-10T10:00:00Z');

  const call = (cookie: string, method: 'get' | 'post' | 'put' | 'patch', url: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    return body === undefined ? r : r.send(body as object);
  };
  const browser = (method: 'get' | 'post' | 'delete', url: string, key?: string, body?: unknown, ip?: string) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', ip ?? `10.9.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(role: 'USER' | 'MODERATOR' = 'USER'): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7906${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    if (role !== 'USER') await db.db.update(schema.users).set({ role }).where(eq(schema.users.id, u!.id));
    return { cookie, id: u!.id };
  }

  /** A published game with the room on and the block «Лента» with the given settings. */
  async function startRoom(feed: Partial<Extract<BlockInput, { type: 'feed' }>['props']> = {}) {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Тридцать дней' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 20, journal: 'organizer' };
    doc.screens[0]!.blocks.push(createBlock('feed', { props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: true, notifications: true, ...feed } }));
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
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id };
  };
  const send = (code: string, key: string, body: { text: string; to?: string; replyTo?: number }) => {
    clock += 2500;
    vi.setSystemTime(clock);
    return browser('post', `/rooms/${code}/messages`, key, body);
  };
  const state = async (code: string, key: string, since = 0) => (await browser('get', `/rooms/${code}/state?since=${since}`, key).expect(200)).body as RoomStateAnswer;

  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => (sentCodes.push({ phone, code }), Promise.resolve())) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier }, { phoneLogin: true, playLimits: { startsPerHourPerIp: 1000, answersPerMinutePerSession: 1000, roomJoinsPerHourPerIp: 1000, reportsPerHourPerIp: 1000 } });
      // Словари сервер держит минуту: они должны быть в базе до первой комнаты.
      await db.db.insert(schema.safetyTerms).values([
        { kind: 'STOP', term: 'шмурдяк', category: 'B', weight: 60 },
        { kind: 'DOMAIN', term: 'zloy-sait.example' },
      ]);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(clock);
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    vi.useRealTimers();
    await t?.app.close();
    await db?.drop();
  });

  it('B-27 · сообщение в ленту видят все; личное — только адресат, автор и организатор', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    const vera = await join(code, 'Вера');
    const all = (await send(code, anna.key, { text: '  Всем привет!  ' }).expect(200)).body as RoomMessageView;
    expect(all).toMatchObject({ kind: 'MESSAGE', from: { kind: 'MEMBER', memberId: anna.id, name: 'Аня' }, to: null, text: 'Всем привет!', replyTo: null, deleted: false });
    await send(code, anna.key, { text: 'Борис, это только тебе', to: boris.id }).expect(200);

    for (const who of [anna, boris, vera]) expect(messages((await state(code, who.key)).events).map((m) => m.text)).toContain('Всем привет!');
    expect(messages((await state(code, boris.key)).events).find((m) => m.to === boris.id)).toMatchObject({ text: 'Борис, это только тебе', from: { name: 'Аня' } });
    expect(messages((await state(code, anna.key)).events).some((m) => m.text === 'Борис, это только тебе')).toBe(true);
    expect(JSON.stringify(await state(code, vera.key))).not.toContain('только тебе');
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(messages(journal.events).map((m) => [m.from.name, m.to, m.text])).toEqual([
      ['Аня', null, 'Всем привет!'],
      ['Аня', boris.id, 'Борис, это только тебе'],
    ]);
  });

  it('B-27 · ответ цитирует сообщение; ответ на личное уходит лично, а не в ленту', async () => {
    const { code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    const vera = await join(code, 'Вера');
    const first = (await send(code, anna.key, { text: 'Кто за Бориса?' }).expect(200)).body as RoomMessageView;
    const reply = (await send(code, vera.key, { text: 'Я за', replyTo: first.seq }).expect(200)).body as RoomMessageView;
    expect(reply).toMatchObject({ to: null, replyTo: { seq: first.seq, name: 'Аня', text: 'Кто за Бориса?' } });
    const secret = (await send(code, anna.key, { text: 'Тайный план', to: boris.id }).expect(200)).body as RoomMessageView;
    // Борис отвечает на личное, «всем» в запросе не важно: ответ идёт только Ане.
    const back = (await send(code, boris.key, { text: 'Согласен', replyTo: secret.seq }).expect(200)).body as RoomMessageView;
    expect(back).toMatchObject({ to: anna.id, replyTo: { text: 'Тайный план' } });
    expect(JSON.stringify(await state(code, vera.key))).not.toContain('Тайный план');
    // Вера не видит личное — и ответить на него не может.
    await send(code, vera.key, { text: 'Подслушала', replyTo: secret.seq }).expect(404);
  });

  it('B-27 · удалённое сообщение пропадает у участников, у организатора — «удалено»; чужое удалить нельзя', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    const msg = (await send(code, anna.key, { text: 'Ой, не туда' }).expect(200)).body as RoomMessageView;
    await browser('delete', `/rooms/${code}/messages/${msg.seq}`, boris.key).expect(404);
    const before = await state(code, boris.key);
    expect(messages(before.events).map((m) => m.text)).toEqual(['Ой, не туда']);
    await browser('delete', `/rooms/${code}/messages/${msg.seq}`, anna.key).expect(200);
    // Тот, кто уже видел сообщение, узнаёт об удалении следующим опросом.
    const after = await state(code, boris.key, before.seq);
    expect(after.events).toEqual([expect.objectContaining({ kind: 'MESSAGE_DELETED', target: msg.seq, by: 'Аня' }) as RoomMessageDeletedView]);
    // Ответ state держится в кэше секунду: тот, кто спросит позже, удалённого не получит.
    clock += 1500;
    vi.setSystemTime(clock);
    expect(JSON.stringify(await state(code, boris.key))).not.toContain('Ой, не туда');
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(messages(journal.events)).toEqual([expect.objectContaining({ text: 'Ой, не туда', deleted: true })]);
    expect(journal.events.find((e) => e.kind === 'MESSAGE_DELETED')).toMatchObject({ target: msg.seq, by: 'Аня' });
  });

  it('B-27 · стоп-слово, запрещённая ссылка, длина и частота — отказ с причиной по-русски', async () => {
    const { code } = await startRoom();
    const anna = await join(code, 'Аня');
    const stop = await send(code, anna.key, { text: 'Несите шмурдяк!' }).expect(422);
    expect(stop.body.error).toMatchObject({ code: 'MESSAGE_REFUSED', message: 'Сообщение не отправлено: в нём есть слово, которое нельзя использовать в игре («шмурдяк»). Уберите его.' });
    expect((await send(code, anna.key, { text: 'Смотри zloy-sait.example/vhod' }).expect(422)).body.error.message).toBe('Сообщение не отправлено: этот сайт в списке запрещённых (zloy-sait.example/vhod).');
    expect((await send(code, anna.key, { text: 'Короче: https://clck.ru/abc' }).expect(422)).body.error.message).toContain('сервисы сокращения ссылок');
    expect((await send(code, anna.key, { text: 'я'.repeat(1001) }).expect(422)).body.error.message).toBe('Сообщение слишком длинное: не больше 1000 знаков.');
    expect((await send(code, anna.key, { text: '   ' }).expect(422)).body.error.message).toBe('Напишите сообщение.');
    await send(code, anna.key, { text: 'я'.repeat(1000) }).expect(200);
    // Второе сообщение быстрее чем через 2 с — отказ; через 2 с — можно.
    await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Ещё раз' }).expect(429);
    clock += 1000;
    vi.setSystemTime(clock);
    const fast = await browser('post', `/rooms/${code}/messages`, anna.key, { text: 'Ещё раз' }).expect(429);
    expect(fast.body.error.message).toBe('Не так быстро: одно сообщение в 2 секунды.');
    await send(code, anna.key, { text: 'Ещё раз' }).expect(200);
    expect(messages((await state(code, anna.key)).events).map((m) => m.text)).not.toContain('Несите шмурдяк!');
  });

  it('B-27 · настройки блока: без «писать» — только чтение, без «лично» — только всем, без ответов — без цитат', async () => {
    const closed = await startRoom({ allowSend: false });
    const a = await join(closed.code, 'Аня');
    expect((await send(closed.code, a.key, { text: 'Привет' }).expect(403)).body.error.message).toBe('В этой игре участники не пишут сообщения.');
    const open = await startRoom({ allowPersonal: false, allowReplies: false });
    const anna = await join(open.code, 'Аня');
    const boris = await join(open.code, 'Борис');
    expect((await send(open.code, anna.key, { text: 'Лично', to: boris.id }).expect(403)).body.error.message).toBe('В этой игре нельзя писать лично — только всем.');
    const m = (await send(open.code, anna.key, { text: 'Всем' }).expect(200)).body as RoomMessageView;
    expect((await send(open.code, boris.key, { text: 'Ответ', replyTo: m.seq }).expect(403)).body.error.message).toBe('В этой игре нельзя отвечать на сообщения.');
    // Себе и несуществующему — нельзя.
    const open2 = await startRoom();
    const v = await join(open2.code, 'Вера');
    await send(open2.code, v.key, { text: 'Себе', to: v.id }).expect(400);
  });

  it('B-27 · «Пожаловаться» → жалоба в очереди модерации с текстом сообщения; на своё — нельзя; повтор не плодит жалоб', async () => {
    const { id, code } = await startRoom();
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    const msg = (await send(code, anna.key, { text: 'Скинь код из СМС' }).expect(200)).body as RoomMessageView;
    await browser('post', `/rooms/${code}/messages/${msg.seq}/report`, anna.key, { category: 'A2' }).expect(400);
    await browser('post', `/rooms/${code}/messages/${msg.seq}/report`, boris.key, { category: 'нет такой' }).expect(422);
    const first = (await browser('post', `/rooms/${code}/messages/${msg.seq}/report`, boris.key, { category: 'B10' }, '10.20.0.1').expect(200)).body as { id: string; priority: string };
    const again = (await browser('post', `/rooms/${code}/messages/${msg.seq}/report`, boris.key, { category: 'B10' }, '10.20.0.1').expect(200)).body as { id: string };
    expect(again.id).toBe(first.id);
    expect(first.priority).toBe('P2');

    const moderator = await login('MODERATOR');
    const queue = (await call(moderator.cookie, 'get', '/admin/queue').expect(200)).body as Array<{ id: string; projectId: string; roomMessage: boolean }>;
    expect(queue.find((r) => r.id === first.id)).toMatchObject({ projectId: id, roomMessage: true });
    const detail = (await call(moderator.cookie, 'get', `/admin/cases/${first.id}`).expect(200)).body as { report: { text: string }; roomMessage: { roomCode: string; author: string; to: string | null; text: string; deleted: boolean } };
    expect(detail.roomMessage).toMatchObject({ roomCode: code, author: 'Аня', to: null, text: 'Скинь код из СМС', deleted: false });
    expect(detail.report.text).toContain('Сообщение: «Скинь код из СМС»');
    expect(detail.report.text).toMatch(/Автор: «Аня», всем, 10 декабря 2026 г\. в 13:\d\d \(МСК\)\./u);
    // Жалоба на сообщение участника не закрывает сборку создателя.
    const [project] = await db.db.select({ status: schema.projects.status }).from(schema.projects).where(eq(schema.projects.id, id));
    expect(project?.status).toBe('PUBLISHED');
  });

  it('TR-17 · «сообщение в ленте» запускает правило комнаты; личное — нет', async () => {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Эхо' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 20, journal: 'organizer' };
    doc.screens[0]!.blocks.push(createBlock('feed'));
    doc.rules = [{ id: 'eho_pravilo', enabled: true, once: false, priority: 50, when: { kind: 'room', event: 'message' }, do: [{ kind: 'sendMessage', to: 'actor', from: 'system', text: '{{кто}}, сообщение принято' }] }];
    await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber)).expect(200);
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/publish`).expect(200);
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    const anna = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    await send(code, anna.key, { text: 'Привет всем' }).expect(200);
    await send(code, anna.key, { text: 'Привет, Борис', to: boris.id }).expect(200);
    const seen = messages((await state(code, anna.key)).events).filter((m) => m.from.kind === 'SYSTEM');
    expect(seen.map((m) => [m.to, m.text])).toEqual([[anna.id, 'Аня, сообщение принято']]);
  });
});
