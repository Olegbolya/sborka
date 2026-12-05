import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { AVATARS_PER_HOUR } from '../src/rooms/room-members.service.js';
import { type RoomPublicView } from '../src/rooms/rooms.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };

/*
 * B-26 · PL-30 · PL-31: the members of a room as cards — the service members of the project are in every room from its start (grey,
 * «создан …», nobody plays them, nobody removes them), a member's own photo goes through the upload of media and is shown only when
 * checked, opening another member's card is the event «просмотр профиля».
 */
describe('B-26 · PL-30 · PL-31 · участники комнаты: служебные, фото, просмотр карточки', () => {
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
    const phone = `+7906${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const me = (await call(cookie, 'get', '/auth/account').expect(200)).body as { id: string };
    return { cookie, id: me.id };
  }

  const png = (background: string) => sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();

  /** A published project with the room on and the service members «Ноль» (without a photo) and «Ведущий» (with the creator's photo). */
  async function startRoom() {
    const owner = await login();
    const photo = (await call(owner.cookie, 'post', '/media').attach('file', await png('#445566'), { filename: 'vedushchii.png', contentType: 'image/png' }).expect(201)).body as { id: string };
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Тридцать дней' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = {
      enabled: true,
      maxMembers: 3,
      journal: 'organizer',
      serviceMembers: [
        { id: 'sluzhebnyi_nol', name: 'Ноль', avatar: null, created: '30 ноября' },
        { id: 'sluzhebnyi_ved', name: 'Ведущий', avatar: { source: 'media', id: photo.id } },
      ],
    };
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const started = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string; members: number };
    return { owner, id: created.id, code: started.code, started, photo: photo.id };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as RoomPublicView).me!.id };
  };
  const view = async (code: string, key: string) => (await browser('get', `/rooms/${code}`, key).expect(200)).body as RoomPublicView;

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

  it('PL-31 · служебные участники из сборки — в комнате с начала игры: в списке и счётчике, серые, «создан …», места не занимают, играть ими нельзя', async () => {
    const { owner, id, code, started, photo } = await startRoom();
    // The counter of the organizer counts them from the start.
    expect(started.members).toBe(2);
    const anya = await join(code, 'Аня');
    const v = await view(code, anya.key);
    expect(v.members).toBe(3);
    expect(v.startedAt).toMatch(/^\d{4}-/);
    const nol = v.list.find((m) => m.name === 'Ноль')!;
    const ved = v.list.find((m) => m.name === 'Ведущий')!;
    expect(nol).toMatchObject({ isService: true, status: 'IN_GAME', presence: 'offline', avatarUrl: null, created: '30 ноября' });
    // The creator's photo is not processed yet (no worker in the test): the card waits with «без фото».
    expect(ved).toMatchObject({ isService: true, avatarUrl: null, created: null });
    await db.db.update(schema.media).set({ status: 'READY' }).where(eq(schema.media.id, photo));
    const after = await view(code, anya.key);
    const url = after.list.find((m) => m.name === 'Ведущий')!.avatarUrl!;
    expect(url).toBe(`/api/v1/rooms/${code}/members/${ved.id}/avatar?v=${photo}`);
    const file = await browser('get', url.replace('/api/v1', ''), anya.key).expect(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['cache-control']).toBe('private, max-age=3600');
    // Not a member of the room — no photo; the organizer sees it in the cabinet.
    await browser('get', url.replace('/api/v1', '')).expect(404);
    await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/members/${ved.id}/avatar`).expect(200);
    const stranger = await login();
    await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/members/${ved.id}/avatar`).expect(404);
    // Places are for those who play: the limit of 3 takes three people besides the two service members.
    await join(code, 'Борис');
    await join(code, 'Вера');
    const full = await browser('post', `/rooms/${code}/join`, undefined, { name: 'Глеб', consent: true }).expect(409);
    expect(full.body.error.code).toBe('ROOM_FULL');
    // Nobody holds the key of a service member: it never leaves and is never «in» a browser.
    const rows = await db.db.select().from(schema.roomMembers).where(and(eq(schema.roomMembers.isService, true), eq(schema.roomMembers.name, 'Ноль')));
    expect(rows.find((r) => r.id === nol.id)).toMatchObject({ keyHash: null, serviceRef: 'sluzhebnyi_nol', status: 'IN_GAME' });
    await browser('post', `/rooms/${code}/leave`, `bk_room_${code}=${nol.id}.x`).expect(403);
    await browser('post', `/rooms/${code}/avatar`, `bk_room_${code}=${nol.id}.x`).attach('file', await png('#000000'), { filename: 'a.png', contentType: 'image/png' }).expect(403);
    // After the game ends they stay in the list.
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    const detail = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}`).expect(200)).body as { list: Array<{ name: string; isService: boolean }> };
    expect(detail.list.filter((m) => m.isService).map((m) => m.name)).toEqual(['Ноль', 'Ведущий']);
  });

  it('PL-30 · своё фото — через загрузку медиа с проверками: не картинка — отказ по-русски; до проверки — инициалы, после — фото; «Убрать фото» удаляет файл', async () => {
    const { owner, code } = await startRoom();
    const anya = await join(code, 'Аня');
    const boris = await join(code, 'Борис');
    const notPhoto = await browser('post', `/rooms/${code}/avatar`, anya.key).attach('file', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'), { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(notPhoto.status).toBe(400);
    expect(notPhoto.body.error.message).toBe('Это не фотография — выберите файл JPEG, PNG или WebP.');
    const gif = await browser('post', `/rooms/${code}/avatar`, anya.key).attach('file', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'), { filename: 'a.gif', contentType: 'image/gif' });
    expect(gif.status).toBe(400);

    const set = await browser('post', `/rooms/${code}/avatar`, anya.key).attach('file', await png('#e8572a'), { filename: 'ya.png', contentType: 'image/png' }).expect(200);
    const mine = (set.body as RoomPublicView).list.find((m) => m.id === anya.id)!;
    // Unchecked: the others see the initials.
    expect(mine.avatarUrl).toBeNull();
    const [row] = await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, anya.id));
    const [media] = await db.db.select().from(schema.media).where(eq(schema.media.id, row!.avatarMediaId!));
    // The file is the organizer's, processed by the worker like any other upload.
    expect(media).toMatchObject({ ownerId: owner.id, kind: 'IMAGE', status: 'UPLOADED' });
    await db.db.update(schema.media).set({ status: 'READY' }).where(eq(schema.media.id, media!.id));
    const seen = (await view(code, boris.key)).list.find((m) => m.id === anya.id)!;
    expect(seen.avatarUrl).toBe(`/api/v1/rooms/${code}/members/${anya.id}/avatar?v=${media!.id}`);
    await browser('get', seen.avatarUrl!.replace('/api/v1', ''), boris.key).expect(200);
    // A photo the check blocked is not shown.
    await db.db.update(schema.media).set({ status: 'BLOCKED' }).where(eq(schema.media.id, media!.id));
    expect((await view(code, boris.key)).list.find((m) => m.id === anya.id)!.avatarUrl).toBeNull();
    await browser('get', seen.avatarUrl!.replace('/api/v1', ''), boris.key).expect(404);

    // A new photo replaces the old one, whose file is deleted.
    await browser('post', `/rooms/${code}/avatar`, anya.key).attach('file', await png('#2a7be8'), { filename: 'ya2.png', contentType: 'image/png' }).expect(200);
    const [old] = await db.db.select({ deletedAt: schema.media.deletedAt }).from(schema.media).where(eq(schema.media.id, media!.id));
    expect(old!.deletedAt).not.toBeNull();
    const removed = (await browser('delete', `/rooms/${code}/avatar`, anya.key).expect(200)).body as RoomPublicView;
    expect(removed.list.find((m) => m.id === anya.id)!.avatarUrl).toBeNull();
    const [cleared] = await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, anya.id));
    expect(cleared).toMatchObject({ avatarMediaId: null, avatarSource: null });
    // At most five changes an hour.
    for (let i = 3; i < AVATARS_PER_HOUR; i++) await browser('delete', `/rooms/${code}/avatar`, anya.key).expect(200);
    const many = await browser('delete', `/rooms/${code}/avatar`, anya.key).expect(429);
    expect(many.body.error.message).toBe('Фото можно менять не чаще пяти раз в час. Попробуйте позже.');
    // A member changes only the own photo: nobody else is named in the request.
    const [borisRow] = await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, boris.id));
    expect(borisRow!.avatarMediaId).toBeNull();
  });

  it('PL-30 · TR-17 · просмотр чужой карточки — событие «просмотр профиля»; своя, повтор в течение минуты и участник другой комнаты — нет', async () => {
    const first = await startRoom();
    const anya = await join(first.code, 'Аня');
    const boris = await join(first.code, 'Борис');
    const nol = (await view(first.code, anya.key)).list.find((m) => m.name === 'Ноль')!;
    expect((await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: boris.id }).expect(200)).body).toEqual({ recorded: true });
    expect((await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: boris.id }).expect(200)).body).toEqual({ recorded: false });
    expect((await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: anya.id }).expect(200)).body).toEqual({ recorded: false });
    expect((await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: nol.id }).expect(200)).body).toEqual({ recorded: true });
    const events = await db.db.select().from(schema.roomEvents).where(eq(schema.roomEvents.kind, 'PROFILE_VIEW'));
    expect(events.filter((e) => e.actorMemberId === anya.id).map((e) => e.memberId).sort()).toEqual([boris.id, nol.id].sort());
    // Another room's member and a stranger are refused; a member of this room cannot name a member of another one.
    const second = await startRoom();
    const vera = await join(second.code, 'Вера');
    await browser('post', `/rooms/${first.code}/profile-view`, vera.key, { memberId: boris.id }).expect(403);
    await browser('post', `/rooms/${first.code}/profile-view`, undefined, { memberId: boris.id }).expect(403);
    await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: vera.id }).expect(404);
    await browser('post', `/rooms/${first.code}/profile-view`, anya.key, { memberId: '../x' }).expect(400);
    // Looking at cards does not eat the limit of the changes of the game (PL-28).
    const state = await browser('get', `/rooms/${first.code}/state`, anya.key).expect(200);
    expect(state.body.events).toEqual([]);
  });
});
