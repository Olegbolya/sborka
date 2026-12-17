import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { reads } from '../src/projects/qr-render.js';
import { GONE_MS, ONLINE_MS, normalizeName } from '../src/rooms/rooms.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

interface RoomView {
  code: string;
  title: string;
  status: 'ACTIVE' | 'FINISHED';
  maxMembers: number;
  members: number;
  full: boolean;
  me: { id: string; name: string; status: string } | null;
  list: Array<{ id: string; name: string; status: string; presence: string }>;
}
interface Summary {
  code: string;
  status: string;
  maxMembers: number;
  members: number;
  online: number;
  list?: Array<{ id: string; name: string; status: string; presence: string }>;
}

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };

describe('PL-27 · PL-29 · комната «Совместной игры»: запуск, вход по ссылке, сессия участника, завершение', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let phoneCounter = 0;
  const sentCodes: { phone: string; code: string }[] = [];

  const call = (cookie: string, method: 'get' | 'post' | 'put' | 'patch', url: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    return body === undefined ? r : r.send(body as object);
  };
  /** A browser of a participant: no account, only the cookie of the room (if it has one). */
  let ipCounter = 0;
  /** Every browser comes from its own address unless a test asks for one: the limit of joins per address (TS-13) has its own test. */
  const browser = (method: 'get' | 'post', url: string, key?: string, body?: unknown, ip = `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', ip);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string | undefined => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))?.split(';')[0];

  async function login(): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7904${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const me = (await call(cookie, 'get', '/auth/account').expect(200)).body as { id: string };
    return { cookie, id: me.id };
  }

  /** A published project; `room` — the setting «Совместная игра»; `operator` — the details of the operator of personal data filled. */
  async function project(o: { room?: ProjectDocument['settings']['room'] | null; operator?: boolean; owner?: { cookie: string; id: string } } = {}) {
    const owner = o.owner ?? (await login());
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Тридцать дней' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    if (o.room !== null) doc.settings.room = o.room ?? { enabled: true, maxMembers: 10, journal: 'organizer' };
    await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber)).expect(200);
    if (o.operator !== false) {
      await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
      await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
      await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    }
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    return { owner, id: created.id };
  }

  async function startRoom(o: Parameters<typeof project>[0] = {}) {
    const p = await project(o);
    const room = (await call(p.owner.cookie, 'post', `/projects/${p.id}/rooms`).expect(201)).body as Summary;
    return { ...p, code: room.code, room };
  }

  const join = async (code: string, name: string, opts: { key?: string; ip?: string; consent?: boolean } = {}) => {
    const res = await browser('post', `/rooms/${code}/join`, opts.key, { name, consent: opts.consent ?? true }, opts.ip);
    return { res, key: keyOf(res) ?? opts.key, view: res.body as RoomView };
  };

  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => (sentCodes.push({ phone, code }), Promise.resolve())) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier }, { phoneLogin: true, playLimits: { startsPerHourPerIp: 1000, answersPerMinutePerSession: 1000, roomJoinsPerHourPerIp: 12 } });
      // P9.1 · стоп-слово словаря админки (словарь читается раз в минуту — заводим до первого входа).
      await db.db.insert(schema.safetyTerms).values({ kind: 'STOP', term: 'негодяй', category: 'A', weight: 90, active: true });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  it('PL-27 · «Начать игру» — только опубликованная сборка с включённой «Совместной игрой» и заполненным оператором ПД', async () => {
    const off = await project({ room: null });
    expect((await call(off.owner.cookie, 'post', `/projects/${off.id}/rooms`).expect(409)).body.error.code).toBe('ROOM_OFF');
    const noOperator = await project({ operator: false });
    expect((await call(noOperator.owner.cookie, 'post', `/projects/${noOperator.id}/rooms`).expect(409)).body.error.code).toBe('OPERATOR_INFO_REQUIRED');

    const owner = await login();
    const draft = (await call(owner.cookie, 'post', '/projects', { title: 'Черновик' }).expect(200)).body as { id: string };
    expect((await call(owner.cookie, 'post', `/projects/${draft.id}/rooms`).expect(409)).body.error.code).toBe('NOT_PUBLISHED');

    const { owner: o, id, code, room } = await startRoom();
    expect(code).toMatch(/^[a-z0-9]{10}$/);
    expect(room).toMatchObject({ status: 'ACTIVE', maxMembers: 10, members: 0 });
    const listed = (await call(o.cookie, 'get', `/projects/${id}/rooms`).expect(200)).body as { rooms: Summary[]; enabled: boolean; published: boolean };
    expect(listed).toMatchObject({ enabled: true, published: true });
    expect(listed.rooms.map((r) => r.code)).toEqual([code]);
    const page = (await browser('get', `/rooms/${code}`).expect(200)).body as RoomView;
    expect(page).toMatchObject({ code, title: 'Тридцать дней', status: 'ACTIVE', members: 0, full: false, me: null, list: [] });
  });

  it('PL-27 · десять человек входят по ссылке — у организатора счётчик 10; одиннадцатый при лимите 10 получает понятный отказ', async () => {
    const { owner, id, code } = await startRoom();
    const names = ['Аня', 'Борис', 'Вера', 'Глеб', 'Даша', 'Егор', 'Женя', 'Зоя', 'Илья', 'Катя'];
    const joined = await Promise.all(names.map((n) => join(code, n)));
    for (const j of joined) expect(j.res.status).toBe(200);
    expect(new Set(joined.map((j) => j.view.me!.id)).size).toBe(10);
    const detail = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as Summary;
    expect(detail).toMatchObject({ members: 10, online: 10 });
    expect(detail.list!.map((m) => m.name).sort()).toEqual([...names].sort());

    const eleventh = await join(code, 'Лена');
    expect(eleventh.res.status).toBe(409);
    expect(eleventh.res.body.error).toEqual({ code: 'ROOM_FULL', message: 'В игре уже 10 участников — мест больше нет.' });
    expect(eleventh.key).toBeUndefined();
    expect(((await browser('get', `/rooms/${code}`).expect(200)).body as RoomView).full).toBe(true);
  });

  it('PL-08 · PL-09 · вход в защищённую комнату и загрузка её сборки требуют пароль и подтверждение возраста', async () => {
    const { owner, id, code } = await startRoom();
    const path = `/rooms/${code}`;
    const prior = await join(code, 'Старый участник');
    expect(prior.res.status).toBe(200);
    await call(owner.cookie, 'patch', `/projects/${id}/access-settings`, { password: 'секрет комнаты', age18: true }).expect(200);
    expect((await browser('get', path).expect(200)).body).toMatchObject({ passwordRequired: true, ageRequired: true });
    await browser('get', `${path}/play`, prior.key).expect(403);

    const guest = { name: 'Участник', consent: true, password: 'секрет комнаты' };
    await browser('post', `${path}/join`, undefined, { ...guest, password: undefined }).expect(403);
    await browser('post', `${path}/join`, undefined, guest).expect(403);
    const entered = await browser('post', `${path}/join`, undefined, { ...guest, age18: true }).expect(200);
    const unlock = (entered.body as { unlock: string }).unlock;
    const key = keyOf(entered);
    expect(unlock).toBeTruthy();
    expect(key).toBeTruthy();
    await browser('get', `${path}/play`, key).set('X-Play-Unlock', unlock).expect(403);
    const open = await browser('get', `${path}/play`, key).set('X-Play-Unlock', unlock).set('X-Play-Age', '1').expect(200);
    expect(open.body).toMatchObject({ state: 'ok', projectId: id, mediaKey: expect.any(String) });
    await browser('post', `/play/${id}/sessions`, key, { room: code, unlock, age18: true }).expect(201);
  });

  it('D-25 · параллельный запуск игр учитывает общий лимит организатора', async () => {
    const { owner, id } = await project();
    const path = `/projects/${id}/rooms`;
    const runs = await Promise.all([call(owner.cookie, 'post', path), call(owner.cookie, 'post', path)]);
    expect(runs.map((run) => run.status).sort()).toEqual([201, 402]);
    const listed = (await call(owner.cookie, 'get', path).expect(200)).body as { rooms: Summary[] };
    expect(listed.rooms).toHaveLength(1);
  });

  it('PL-27 · толпа у QR не переполняет комнату: 14 одновременных входов при лимите 10 — ровно 10 участников', async () => {
    const { code } = await startRoom();
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => join(code, `Игрок ${i + 1}`)));
    expect(results.filter((r) => r.res.status === 200)).toHaveLength(10);
    expect(results.filter((r) => r.res.status === 409)).toHaveLength(4);
    const [room] = await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, code));
    expect(await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room!.id))).toHaveLength(10);
  });

  it('PL-27 · тот же браузер после перезагрузки — тот же участник; другой браузер с тем же именем — новый участник', async () => {
    const { code } = await startRoom();
    const first = await join(code, 'Ноль');
    expect(first.key).toMatch(new RegExp(`^bk_room_${code}=`));
    const cookie = first.res.headers['set-cookie'] as unknown as string[];
    expect(cookie.find((c) => c.startsWith('bk_room_'))).toMatch(new RegExp(`; Path=/api/v1/rooms/${code}; HttpOnly; SameSite=Lax; Max-Age=\\d+`));

    // Перезагрузка: страница спрашивает комнату с тем же ключом — тот же участник, нового не появилось.
    const again = (await browser('get', `/rooms/${code}`, first.key).expect(200)).body as RoomView;
    expect(again.me).toEqual(first.view.me);
    const rejoin = await join(code, 'Другое имя', { key: first.key });
    expect(rejoin.res.status).toBe(200);
    expect(rejoin.view.me).toEqual(first.view.me);

    const other = await join(code, 'Ноль');
    expect(other.res.status).toBe(200);
    expect(other.view.me!.id).not.toBe(first.view.me!.id);
    expect(other.view.members).toBe(2);
    // В базе — только хэш ключа, не сам ключ.
    const rows = await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, first.view.me!.id));
    const secret = first.key!.split('=')[1]!.split('.')[1]!;
    expect(rows[0]!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(secret);
    // Поддельный ключ с id участника — никто.
    expect(((await browser('get', `/rooms/${code}`, `bk_room_${code}=${first.view.me!.id}.forged-key`).expect(200)).body as RoomView).me).toBeNull();
  });

  it('PL-27 · B-20 · имя от 2 до 30 знаков без стоп-слов и согласие обязательны; согласие записано как доказательство', async () => {
    const { code } = await startRoom();
    expect((await join(code, 'Аня', { consent: false })).res.body.error.code).toBe('CONSENT_REQUIRED');
    expect((await join(code, 'Я')).res.body.error).toEqual({ code: 'INVALID_NAME', message: 'Имя — от 2 до 30 знаков.' });
    expect((await join(code, 'а'.repeat(31))).res.status).toBe(400);
    expect((await join(code, '!!!')).res.body.error.code).toBe('INVALID_NAME');
    const refused = await join(code, 'Главный Негодяй');
    expect(refused.res.status).toBe(400);
    expect(refused.res.body.error.code).toBe('NAME_REFUSED');
    expect(normalizeName('  Анна​   Мария\n ')).toBe('Анна Мария');

    const ok = await join(code, '  Анна   Мария ');
    expect(ok.view.me!.name).toBe('Анна Мария');
    const [record] = await db.db.select().from(schema.consentRecords).where(and(eq(schema.consentRecords.subjectId, ok.view.me!.id), eq(schema.consentRecords.kind, 'ROOM_MEMBER_PD')));
    expect(record).toMatchObject({ subjectType: 'PARTICIPANT' });
    expect(record!.legalDocumentId).not.toBeNull();
    expect(record!.evidence).toMatchObject({ documentUrl: `/g/${code}/consent`, roomCode: code });

    const text = (await browser('get', `/rooms/${code}/consent`).expect(200)).body as { title: string; markdown: string };
    expect(text.title).toContain('Тридцать дней');
    expect(text.markdown).toContain('имя');
    expect(text.markdown).toContain(OPERATOR.name);
  });

  it('PL-27 · IDOR: чужой организатор и участник другой комнаты получают 404 и ничего не меняют', async () => {
    const a = await startRoom();
    const b = await startRoom();
    const stranger = await login();
    const inA = await join(a.code, 'Свой');
    for (const [method, url] of [
      ['get', `/projects/${a.id}/rooms`],
      ['post', `/projects/${a.id}/rooms`],
      ['get', `/projects/${a.id}/rooms/${a.code}`],
      ['post', `/projects/${a.id}/rooms/${a.code}/finish`],
      ['get', `/projects/${a.id}/rooms/${a.code}/qr.png`],
      ['get', `/projects/${a.id}/rooms/${a.code}/qr.svg`],
      ['get', `/projects/${a.id}/rooms/${a.code}/qr.pdf`],
    ] as const) {
      expect((await call(stranger.cookie, method, url)).status, url).toBe(404);
      // Владелец сборки B не достаёт комнату A ни через свою сборку, ни через чужую.
      expect((await call(b.owner.cookie, method, url)).status, url).toBe(404);
    }
    expect((await call(b.owner.cookie, 'get', `/projects/${b.id}/rooms/${a.code}`)).status).toBe(404);
    expect((await call(b.owner.cookie, 'post', `/projects/${b.id}/rooms/${a.code}/finish`)).status).toBe(404);
    expect((await db.db.select().from(schema.rooms).where(eq(schema.rooms.projectId, a.id))).map((r) => r.status)).toEqual(['ACTIVE']);

    // Ключ участника комнаты A в комнате B — никто: не видит списка, не может выйти, входит только как новый участник.
    const asB = (inA.key ?? '').replace(`bk_room_${a.code}=`, `bk_room_${b.code}=`);
    const seen = (await browser('get', `/rooms/${b.code}`, asB).expect(200)).body as RoomView;
    expect(seen.me).toBeNull();
    expect(seen.list).toEqual([]);
    expect((await browser('post', `/rooms/${b.code}/leave`, asB).expect(403)).body.error.code).toBe('NOT_A_MEMBER');
    expect((await browser('get', '/rooms/nesushestvuet')).status).toBe(404);
    // Битый cookie — не участник и не ошибка сервера.
    expect(((await browser('get', `/rooms/${a.code}`, `bk_room_${a.code}=%`).expect(200)).body as RoomView).me).toBeNull();
  });

  it('PL-27 · после завершения игры вход закрыт, а участники и организатор по-прежнему видят комнату', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Анна');
    await join(code, 'Пётр');
    const finished = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200)).body as Summary;
    expect(finished).toMatchObject({ status: 'FINISHED', members: 2, online: 0 });
    expect((await join(code, 'Опоздавший')).res.body.error).toEqual({ code: 'ROOM_FINISHED', message: 'Игра завершена — войти в неё уже нельзя.' });
    const page = (await browser('get', `/rooms/${code}`, anna.key).expect(200)).body as RoomView;
    expect(page.status).toBe('FINISHED');
    expect(page.me!.name).toBe('Анна');
    expect(page.list.map((m) => m.name)).toEqual(['Анна', 'Пётр']);
    expect(((await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as Summary).list).toHaveLength(2);
    // Повторное завершение ничего не ломает.
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
  });

  it('PL-29 · «в сети» — опрос за 15 с, «вышел из игры» — нет опроса 2 мин или кнопка «Покинуть игру»; тот же браузер возвращается', async () => {
    const { owner, id, code } = await startRoom();
    const anna = await join(code, 'Анна');
    const petr = await join(code, 'Пётр');
    const vera = await join(code, 'Вера');
    const ago = (ms: number) => new Date(Date.now() - ms);
    await db.db.update(schema.roomMembers).set({ lastSeenAt: ago(ONLINE_MS + 5000) }).where(eq(schema.roomMembers.id, petr.view.me!.id));
    await db.db.update(schema.roomMembers).set({ lastSeenAt: ago(GONE_MS + 5000) }).where(eq(schema.roomMembers.id, vera.view.me!.id));
    const presence = async () => Object.fromEntries((((await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as Summary).list ?? []).map((m) => [m.name, m.presence]));
    expect(await presence()).toEqual({ Анна: 'online', Пётр: 'offline', Вера: 'gone' });

    // Опрос страницы возвращает в сеть.
    await browser('get', `/rooms/${code}`, vera.key).expect(200);
    expect((await presence()).Вера).toBe('online');

    const left = (await browser('post', `/rooms/${code}/leave`, anna.key).expect(200)).body as RoomView;
    expect(left.me!.status).toBe('LEFT');
    expect(await presence()).toMatchObject({ Анна: 'gone' });
    const summary = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as Summary;
    expect(summary.members).toBe(2);
    // Опрос того, кто вышел, не возвращает его в игру — только «Вернуться в игру».
    await browser('get', `/rooms/${code}`, anna.key).expect(200);
    expect((await presence()).Анна).toBe('gone');
    const back = await join(code, 'Анна', { key: anna.key });
    expect(back.view.me).toEqual({ ...anna.view.me, status: 'IN_GAME' });
    expect((await presence()).Анна).toBe('online');
  });

  it('PL-27 · лимит участников — из Entitlements: у «Старта» 15 (D-25), значение тарифа срезает настройку сборки', async () => {
    const open = await startRoom({ room: { enabled: true, journal: 'organizer' } });
    expect(open.room.maxMembers).toBe(15);
    const [free] = await db.db.select().from(schema.plans).where(eq(schema.plans.code, 'FREE'));
    const limits = free ? free.limits : null;
    if (free) await db.db.update(schema.plans).set({ limits: { ...free.limits, roomMembers: 5 } }).where(eq(schema.plans.code, 'FREE'));
    else {
      const { PLANS } = await import('@blokum/db');
      const seed = PLANS.find((p) => p.code === 'FREE')!;
      await db.db.insert(schema.plans).values({ code: seed.code, title: seed.title, priceMonthRub: seed.priceMonthRub, priceYearRub: seed.priceYearRub, priceOnceRub: seed.priceOnceRub, sort: seed.sort, limits: { ...seed.limits, roomMembers: 5 } });
    }
    try {
      const capped = await startRoom({ room: { enabled: true, maxMembers: 10, journal: 'organizer' } });
      expect(capped.room.maxMembers).toBe(5);
      const fewer = await startRoom({ room: { enabled: true, maxMembers: 3, journal: 'organizer' } });
      expect(fewer.room.maxMembers).toBe(3);
    } finally {
      if (limits) await db.db.update(schema.plans).set({ limits }).where(eq(schema.plans.code, 'FREE'));
      else await db.db.delete(schema.plans).where(eq(schema.plans.code, 'FREE'));
    }
  });

  it('PL-27 · Q-02…Q-04 · QR комнаты в PNG, SVG и PDF ведёт на /g/{код}', async () => {
    const { owner, id, code } = await startRoom();
    const png = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.png?size=1024`).buffer(true).expect(200);
    expect(png.headers['content-type']).toBe('image/png');
    expect(await reads(png.body as Buffer, `http://localhost:3110/g/${code}`)).toBe(true);
    const svg = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.svg`).buffer(true).expect(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    const pdf = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.pdf?layout=cards`).buffer(true).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  }, 60_000);

  it('PL-27 · TS-13 · много входов с одного адреса за час — дальше только с капчей', async () => {
    const { code } = await startRoom({ room: { enabled: true, journal: 'organizer' } });
    const ip = '10.9.9.9';
    for (let i = 0; i < 12; i++) expect((await join(code, `Гость ${i + 1}`, { ip })).res.status).toBe(200);
    const over = await join(code, 'Гость 13', { ip });
    expect(over.res.status).toBe(429);
    // В тестах ключей SmartCaptcha нет — сверх лимита вход закрыт; с другого адреса — открыт.
    expect(over.res.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect((await join(code, 'Сосед', { ip: '10.9.9.10' })).res.status).toBe(200);
  });
});
