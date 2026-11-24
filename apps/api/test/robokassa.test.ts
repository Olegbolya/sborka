import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { API_PREFIX } from '../src/app.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import { RobokassaProvider } from '../src/payments/robokassa.provider.js';
import { OPTS, fakeRobokassa, md5 } from './fake-payments.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { createTestDb, startTestApp, type TestApp, type TestDb } from './helpers.js';

describe('P7.3 · Robokassa: запасной провайдер платежей', () => {
  let db: TestDb;
  let t: TestApp;
  let rk: ReturnType<typeof fakeRobokassa>;
  let provider: RobokassaProvider;
  let phone = 0;
  const otp: OtpSender & { codes: Array<{ phone: string; code: string }> } = {
    codes: [],
    sendCode(p: string, code: string) {
      this.codes.push({ phone: p, code });
      return Promise.resolve();
    },
  };
  const captcha: CaptchaVerifier = { verify: () => Promise.resolve(true) };

  async function login(): Promise<{ cookie: string; userId: string }> {
    await db.db.delete(schema.otpRequests);
    const p = `+7902${String(3000000 + ++phone)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone: p, captchaToken: 'ok' }).expect(200);
    const { code } = otp.codes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone: p, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, p));
    return { cookie, userId: u!.id };
  }
  const buy = async (planCode = 'AUTHOR') => {
    const { cookie, userId } = await login();
    const res = await request(t.http()).post(`/${API_PREFIX}/orders`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ kind: 'SUBSCRIPTION', planCode, period: 'MONTH' }).expect(201);
    const [o] = await db.db.select().from(schema.orders).where(eq(schema.orders.id, res.body.orderId as string));
    return { o: o!, userId, url: new URL(String(res.body.confirmationUrl)) };
  };
  const resultParams = (o: { id: string; providerPaymentId: string | null; amountKop: number }, over: Record<string, string> = {}) => {
    const outSum = (o.amountKop / 100).toFixed(2);
    return { OutSum: outSum, InvId: o.providerPaymentId!, Shp_order: o.id, SignatureValue: md5(`${outSum}:${o.providerPaymentId!}:${OPTS.password2}:Shp_order=${o.id}`).toUpperCase(), ...over };
  };
  const result = (params: Record<string, string>) => request(t.http()).post(`/${API_PREFIX}/payments/robokassa/result`).type('form').send(params);

  beforeAll(async () => {
    db = await createTestDb();
    rk = fakeRobokassa();
    provider = new RobokassaProvider(OPTS, rk.impl);
    t = await startTestApp({ db: db.db, otpSender: otp, captchaVerifier: captcha, paymentProvider: provider }, { phoneLogin: true });
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  it('P7.3 · Robokassa: ссылка на оплату подписана паролем №1, номер счёта — целое число из номера заказа', async () => {
    const { o, url } = await buy();
    expect(o.provider).toBe('robokassa');
    expect(o.providerPaymentId).toBe(RobokassaProvider.invId(o.id));
    expect(o.providerPaymentId).toMatch(/^\d{1,16}$/);
    expect(url.origin + url.pathname).toBe('https://auth.robokassa.ru/Merchant/Index.aspx');
    expect(url.searchParams.get('MerchantLogin')).toBe(OPTS.login);
    const sum = (o.amountKop / 100).toFixed(2);
    expect(url.searchParams.get('OutSum')).toBe(sum);
    expect(url.searchParams.get('InvId')).toBe(o.providerPaymentId);
    // Состав покупки для чека «Робочеки СМЗ»: одна услуга на всю сумму, без НДС; он входит в подпись.
    const receipt = url.searchParams.get('Receipt')!;
    expect(JSON.parse(receipt)).toEqual({ items: [{ name: expect.stringMatching(/\S/), quantity: 1, sum: o.amountKop / 100, payment_method: 'full_payment', payment_object: 'service', tax: 'none' }] });
    expect(url.searchParams.get('SignatureValue')).toBe(md5(`${OPTS.login}:${sum}:${o.providerPaymentId!}:${receipt}:${OPTS.password1}:Shp_order=${o.id}`));
    expect(url.searchParams.has('IsTest')).toBe(false);
  });

  it('P7.3 · Robokassa: подделанная подпись отклонена, оплата не засчитана', async () => {
    const { o } = await buy();
    rk.ops.set(o.providerPaymentId!, { code: 100, outSum: (o.amountKop / 100).toFixed(2), order: o.id });
    await result(resultParams(o, { SignatureValue: 'A'.repeat(32) })).expect(400);
    await result(resultParams(o, { OutSum: '1.00' })).expect(400);
    const { SignatureValue: _s, ...noSig } = resultParams(o);
    await result(noSig).expect(400);
    const [after] = await db.db.select().from(schema.orders).where(eq(schema.orders.id, o.id));
    expect(after!.status).toBe('PENDING');
  });

  it('P7.3 · Robokassa: верное уведомление отвечает OK{InvId}; повтор 5 раз = одна оплата и одна подписка', async () => {
    const { o, userId } = await buy();
    rk.ops.set(o.providerPaymentId!, { code: 100, outSum: (o.amountKop / 100).toFixed(2), order: o.id });
    for (let i = 0; i < 5; i++) {
      const res = await result(resultParams(o)).expect(200);
      expect(res.text).toBe(`OK${o.providerPaymentId!}`);
      expect(res.headers['content-type']).toContain('text/plain');
    }
    const subs = await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId));
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ planCode: 'AUTHOR', status: 'ACTIVE' });
    const [paid] = await db.db.select().from(schema.orders).where(eq(schema.orders.id, o.id));
    expect(paid!.status).toBe('PAID');
  });

  it('P7.3 · Robokassa: уведомление с верной подписью, но платёж у провайдера не оплачен или сумма не та — не засчитывается', async () => {
    const a = await buy();
    rk.ops.set(a.o.providerPaymentId!, { code: 5, outSum: (a.o.amountKop / 100).toFixed(2), order: a.o.id });
    await result(resultParams(a.o)).expect(200);
    expect((await db.db.select().from(schema.orders).where(eq(schema.orders.id, a.o.id)))[0]!.status).toBe('PENDING');
    const b = await buy();
    rk.ops.set(b.o.providerPaymentId!, { code: 100, outSum: '1.00', order: b.o.id });
    const alertsBefore = t.alerts.length;
    await result(resultParams(b.o)).expect(400);
    expect((await db.db.select().from(schema.orders).where(eq(schema.orders.id, b.o.id)))[0]!.status).toBe('PENDING');
    // Ревью P11.7-3, В-4: несовпадение платежа с заказом — тревога администратору.
    expect(t.alerts.slice(alertsBefore).map((x) => x.title)).toContain('Уведомление об оплате не совпало с заказом');
    const c = await buy();
    rk.ops.set(c.o.providerPaymentId!, { code: 100, outSum: (c.o.amountKop / 100).toFixed(2), order: b.o.id });
    await result(resultParams(c.o)).expect(400);
    expect((await db.db.select().from(schema.orders).where(eq(schema.orders.id, c.o.id)))[0]!.status).toBe('PENDING');
  });

  it('P7.3 · Robokassa: уведомление ЮKassa на этом провайдере не принимается', async () => {
    await request(t.http()).post(`/${API_PREFIX}/payments/yookassa/notify`).send({ event: 'payment.succeeded', object: { id: 'x'.repeat(20) } }).expect(404);
  });

  it('P7.3 · Robokassa: getPayment — состояния, чужой счёт и неверный пароль', async () => {
    rk.ops.set('777', { code: 100, outSum: '10.50', order: 'ord-1' });
    expect(await provider.getPayment('777')).toEqual({ id: '777', status: 'succeeded', amountKop: 1050, orderId: 'ord-1' });
    rk.ops.set('778', { code: 60, outSum: '10.50', order: 'ord-1' });
    expect((await provider.getPayment('778'))!.status).toBe('refunded');
    rk.ops.set('776', { code: 10, outSum: '10.50', order: 'ord-1' });
    expect((await provider.getPayment('776'))!.status).toBe('canceled');
    rk.ops.set('779', { code: 50, outSum: '10.50', order: 'ord-1' });
    expect((await provider.getPayment('779'))!.status).toBe('pending');
    expect(await provider.getPayment('123456')).toBeNull();
    expect(await provider.getPayment('не-число')).toBeNull();
    await expect(new RobokassaProvider({ ...OPTS, password2: 'wrong' }, rk.impl).getPayment('777')).rejects.toThrow();
  });

  it('P7.3 · Robokassa: возврат — ключ операции из OpStateExt и JWT с паролем №3', async () => {
    rk.ops.set('888', { code: 100, outSum: '1490.00', order: 'ord-2' });
    const r = await provider.refund({ providerPaymentId: '888', amountKop: 149000, idempotenceKey: 'k' });
    expect(r).toEqual({ refundId: 'rq-1', status: 'processing' });
    expect(rk.refunds.at(-1)).toEqual({ opKey: 'key-888', sum: 1490, auth: 'ok' });
    await expect(new RobokassaProvider({ ...OPTS, password3: 'wrong' }, rk.impl).refund({ providerPaymentId: '888', amountKop: 100, idempotenceKey: 'k' })).rejects.toThrow('bad jwt');
    await expect(provider.refund({ providerPaymentId: '999', amountKop: 100, idempotenceKey: 'k' })).rejects.toThrow();
  });

  it('P7.3 · Robokassa: другой алгоритм подписи (SHA-256) и тестовый режим', async () => {
    const p = new RobokassaProvider({ ...OPTS, hash: 'sha256', test: true }, rk.impl);
    const created = await p.createPayment({ orderId: 'abc', amountKop: 10050, description: 'Тест', returnUrl: 'https://blokker.ru/x' });
    const u = new URL(created.confirmationUrl);
    expect(u.searchParams.get('IsTest')).toBe('1');
    expect(u.searchParams.get('SignatureValue')).toBe(createHash('sha256').update(`${OPTS.login}:100.50:${created.providerPaymentId}:${u.searchParams.get('Receipt')!}:${OPTS.password1}:Shp_order=abc`).digest('hex'));
  });
  it('AD-05 · уведомление потерялось: администратор нажимает «Проверить оплату» — заказ оплачен по ответу Робокассы; не оплачен — понятный отказ', async () => {
    const { o, userId } = await buy();
    const admin = await login();
    await db.db.update(schema.users).set({ role: 'ADMIN' }).where(eq(schema.users.id, admin.userId));
    const recheck = (cookie: string) => request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${o.id}/recheck`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    const someone = await login();
    await recheck(someone.cookie).expect(403);
    rk.ops.set(o.providerPaymentId!, { code: 5, outSum: (o.amountKop / 100).toFixed(2), order: o.id });
    expect((await recheck(admin.cookie).expect(409)).body.error.code).toBe('PAYMENT_PENDING');
    // Робокасса может не вернуть свои поля (Shp_) в ответе о состоянии: заказ найден по её номеру платежа, сумма совпала — этого достаточно.
    rk.ops.set(o.providerPaymentId!, { code: 100, outSum: (o.amountKop / 100).toFixed(2), order: o.id, noFields: true });
    expect((await recheck(admin.cookie).expect(200)).body).toEqual({ status: 'PAID' });
    const [paid] = await db.db.select().from(schema.orders).where(eq(schema.orders.id, o.id));
    expect(paid!.status).toBe('PAID');
    expect((await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId))).length).toBe(1);
    expect((await recheck(admin.cookie).expect(409)).body.error.code).toBe('RECHECK_IMPOSSIBLE');
    const audit = await db.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, o.id));
    expect(audit.some((a) => a.action === 'ORDER_RECHECKED')).toBe(true);
  });

  it('AD-05 · возврат через Робокассу: уведомления о возврате нет, заказ закрывается по состоянию платежа — по кнопке и раз в час (ревью P11.7-1, В-1)', async () => {
    const admin = await login();
    await db.db.update(schema.users).set({ role: 'ADMIN' }).where(eq(schema.users.id, admin.userId));
    const paidOrder = async () => {
      const { o, userId } = await buy();
      rk.ops.set(o.providerPaymentId!, { code: 100, outSum: (o.amountKop / 100).toFixed(2), order: o.id });
      await request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${o.id}/recheck`).set('Cookie', admin.cookie).set('X-Blokum-CSRF', '1').expect(200);
      expect((await request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${o.id}/refund`).set('Cookie', admin.cookie).set('X-Blokum-CSRF', '1').send({ reason: 'Попросил вернуть деньги' }).expect(201)).body).toMatchObject({ status: 'processing' });
      return { o, userId };
    };
    const statusOf = async (id: string) => (await db.db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0]!.status;

    // По кнопке «Проверить»: пока Робокасса не вернула — понятный ответ, вернула — заказ «Возвращён», подписка закрыта.
    const a = await paidOrder();
    const recheck = () => request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${a.o.id}/recheck`).set('Cookie', admin.cookie).set('X-Blokum-CSRF', '1');
    expect((await recheck().expect(409)).body.error.code).toBe('REFUND_PENDING');
    rk.ops.set(a.o.providerPaymentId!, { code: 60, outSum: (a.o.amountKop / 100).toFixed(2), order: a.o.id });
    expect((await recheck().expect(200)).body).toEqual({ status: 'REFUNDED' });
    const [sub] = await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, a.userId));
    expect(sub!.currentPeriodEnd.getTime()).toBeLessThanOrEqual(Date.now());

    // Раз в час: заказы с запрошенным возвратом перечитываются сами.
    const b = await paidOrder();
    rk.ops.set(b.o.providerPaymentId!, { code: 60, outSum: (b.o.amountKop / 100).toFixed(2), order: b.o.id });
    expect(await t.app.get(PaymentsService).checkRefunds()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(b.o.id)).toBe('REFUNDED');
  });

  it('AD-05 · Робокасса не делает возврат по запросу (ошибка 8401): деньги возвращены вручную — администратор отмечает заказ, тариф закрывается', async () => {
    const { o, userId } = await buy();
    const admin = await login();
    await db.db.update(schema.users).set({ role: 'ADMIN' }).where(eq(schema.users.id, admin.userId));
    // Оплата пришла: заказ оплачен, подписка действует.
    rk.ops.set(o.providerPaymentId!, { code: 100, outSum: (o.amountKop / 100).toFixed(2), order: o.id });
    await request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${o.id}/recheck`).set('Cookie', admin.cookie).set('X-Blokum-CSRF', '1').expect(200);
    const manual = (cookie: string, reason: string) => request(t.http()).post(`/${API_PREFIX}/admin/payments/orders/${o.id}/refund-manual`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ reason });
    const someone = await login();
    await manual(someone.cookie, 'Чужой возврат').expect(403);
    expect((await manual(admin.cookie, 'да').expect(400)).body.error.code).toBe('INVALID_INPUT');
    expect((await manual(admin.cookie, 'Вернул в кабинете Робокассы').expect(200)).body).toEqual({ status: 'REFUNDED' });
    const [order] = await db.db.select().from(schema.orders).where(eq(schema.orders.id, o.id));
    expect(order!.status).toBe('REFUNDED');
    expect(order!.refundedAt).not.toBeNull();
    const [sub] = await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId));
    expect(sub!.currentPeriodEnd.getTime()).toBeLessThanOrEqual(Date.now());
    const audit = await db.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, o.id));
    expect(audit.find((a) => a.action === 'ORDER_REFUNDED_BY_HAND')?.meta).toMatchObject({ reason: 'Вернул в кабинете Робокассы' });
    // Второй раз — понятный отказ, права не трогаются повторно.
    expect((await manual(admin.cookie, 'Ещё раз').expect(409)).body.error.code).toBe('REFUND_IMPOSSIBLE');
  });
});
