import { HttpException, Inject, Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { type Alerts } from '@blokum/observability';
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import type { ApiConfig } from '../config.js';
import { ALERTS, API_CONFIG, DB, PAYMENT_PROVIDER, PAYMENT_PROVIDERS } from '../tokens.js';
import { type PaymentProvider, PaymentProviderError } from './payment-provider.js';
import { NpdIncomeService } from './npd-income.service.js';
import { type OrderKindName, PromoService } from './promo.service.js';
import { addMonths, addSubscription, takeBackSubscription } from './subscription-queue.js';

/** How the providers are named to the owner in the admin messages. */
const PROVIDER_TITLES: Record<string, string> = { yookassa: 'ЮКассу', robokassa: 'Робокассу' };
/** The names of the providers as they stand in an alert. */
const PROVIDER_NAMES: Record<string, string> = { yookassa: 'ЮKassa', robokassa: 'Робокасса' };

const fail = (status: number, code: string, message: string, cause?: unknown): HttpException =>
  new HttpException({ error: { code, message } }, status, cause === undefined ? undefined : { cause });

export type OrderRequest = { kind?: unknown; planCode?: unknown; period?: unknown; projectId?: unknown; addon?: unknown };
export interface OrderView {
  id: string;
  kind: 'SUBSCRIPTION' | 'PASS' | 'ADDON';
  status: 'PENDING' | 'PAID' | 'CANCELED' | 'REFUNDED';
  amountKop: number;
  item: Record<string, unknown>;
  createdAt: Date;
  paidAt: Date | null;
  /** Название тарифа подписки («Автор», «Плюс»…); у других покупок — null. */
  planTitle: string | null;
  /** D-09 · what the buyer should know about the receipt of a paid order (422-ФЗ); null — no receipt is due (free, promo, not paid). */
  receipt: string | null;
}

/**
 * D-09 · the receipt of an order as the buyer reads it: Robokassa makes the receipt of the self-employed itself («Робочеки СМЗ»,
 * ADR-125) and sends it to the address given at payment; for ЮKassa the owner issues it in «Мой налог» and marks it in the admin (ADR-093).
 */
export function receiptText(o: { status: string; amountKop: number; provider: string; receipt: Record<string, unknown> | null }): string | null {
  if ((o.status !== 'PAID' && o.status !== 'REFUNDED') || o.amountKop <= 0 || o.provider === 'manual' || o.provider === 'promo') return null;
  if (o.provider === 'robokassa') return 'чек самозанятого формирует Робокасса и присылает на почту, указанную при оплате';
  const issued = typeof o.receipt?.issuedAt === 'string' ? new Date(o.receipt.issuedAt) : null;
  return issued ? `чек выдан ${issued.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}` : 'чек готовится';
}

/** The size of extra storage is kept in megabytes: the column is a 32-bit integer. */
const MB = 1024 * 1024;

export { addMonths } from './subscription-queue.js';

/** Прибавляет к дате месяц или год. */
export function addPeriod(from: Date, period: 'MONTH' | 'YEAR'): Date {
  return addMonths(from, period === 'MONTH' ? 1 : 12);
}

/**
 * P7.3 · заказы и оплата. Деньги и права двигаются только здесь: заказ создаётся до оплаты, а права (подписка, пропуск)
 * выдаются, когда провайдер подтвердил оплату, ровно один раз — сколько бы раз ни пришло уведомление.
 */
/** An unpaid order older than this is abandoned (review P11.7-1, К-1). */
const ABANDONED_AFTER_MS = 24 * 3_600_000;

@Injectable()
export class PaymentsService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    @Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProvider[],
    private readonly promos: PromoService,
    private readonly npd: NpdIncomeService,
    @Optional() @Inject(ALERTS) private readonly alerts?: Alerts,
  ) {}

  /** Once an hour while the API runs: abandoned payments are closed, asked refunds are looked at (not under tests — they call the methods themselves). */
  onModuleInit(): void {
    if (process.env.NODE_ENV !== 'production') return;
    this.timer = setInterval(() => {
      void this.expireAbandoned().catch(() => undefined);
      void this.checkRefunds().catch(() => undefined);
    }, 3_600_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Review P11.7-1, К-1 · an order nobody paid for a day is canceled and its promo code use goes back: Robokassa does not report an
   * abandoned payment, so without this a code «на 100 человек» runs out on people who never paid. A payment link lives less than a day.
   */
  private async refundRequested(orderId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, 'ORDER_REFUND_REQUESTED'), eq(schema.auditLog.targetType, 'ORDER'), eq(schema.auditLog.targetId, orderId)))
      .limit(1);
    return Boolean(row);
  }

  /**
   * Review P11.7-1, В-1 · paid orders whose refund was asked for through the provider are looked at once an hour: Robokassa never
   * reports a refund, its state of the payment does (60 — returned). Returns how many orders were closed as refunded.
   */
  async checkRefunds(): Promise<number> {
    const asked = await this.db
      .select({ id: schema.orders.id, provider: schema.orders.provider, providerPaymentId: schema.orders.providerPaymentId })
      .from(schema.orders)
      .innerJoin(schema.auditLog, and(eq(schema.auditLog.targetId, schema.orders.id), eq(schema.auditLog.targetType, 'ORDER'), eq(schema.auditLog.action, 'ORDER_REFUND_REQUESTED')))
      .where(eq(schema.orders.status, 'PAID'))
      .limit(200);
    let closed = 0;
    for (const o of asked) {
      const provider = this.providerNamed(o.provider);
      if (!provider || !o.providerPaymentId) continue;
      try {
        await this.settle(provider, o.providerPaymentId);
        const [after] = await this.db.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, o.id));
        if (after?.status === 'REFUNDED') closed++;
      } catch {
        // The provider is not reachable now: the next hour asks again.
      }
    }
    return closed;
  }

  async expireAbandoned(now = new Date()): Promise<number> {
    const stale = await this.db
      .update(schema.orders)
      .set({ status: 'CANCELED' })
      .where(and(eq(schema.orders.status, 'PENDING'), lt(schema.orders.createdAt, new Date(now.getTime() - ABANDONED_AFTER_MS))))
      .returning({ id: schema.orders.id });
    for (const o of stale) await this.promos.release({ orderId: o.id });
    return stale.length;
  }

  private requireProvider(): PaymentProvider {
    if (!this.provider) throw fail(503, 'PAYMENTS_UNAVAILABLE', 'Оплата пока не подключена. Попробуйте позже.');
    return this.provider;
  }

  /** ADR-113 · the provider by name, whether or not it takes new payments now; `null` — its keys are not on the server. */
  private providerNamed(name: string): PaymentProvider | null {
    return this.providers.find((p) => p.name === name) ?? null;
  }

  /** What the order costs and what it is, before any discount and without writing anything. */
  private async priceOrder(userId: string, body: OrderRequest): Promise<{ kind: OrderKindName; amountKop: number; item: Record<string, unknown>; description: string }> {
    const kind = body.kind;
    let amountKop: number;
    let item: Record<string, unknown>;
    let description: string;
    if (kind === 'SUBSCRIPTION') {
      const planCode = typeof body.planCode === 'string' ? body.planCode : '';
      const period = body.period === 'YEAR' ? 'YEAR' : body.period === 'MONTH' ? 'MONTH' : null;
      if (!period) throw fail(400, 'ORDER_INVALID', 'Выберите срок: месяц или год.');
      const [plan] = await this.db.select().from(schema.plans).where(and(eq(schema.plans.code, planCode), eq(schema.plans.public, true)));
      const price = period === 'YEAR' ? plan?.priceYearRub : plan?.priceMonthRub;
      if (!plan || !price || price <= 0 || plan.priceOnceRub !== null) throw fail(400, 'ORDER_INVALID', 'Такого тарифа нет.');
      amountKop = price * 100;
      item = { kind, planCode: plan.code, period };
      description = `Блоккер, тариф «${plan.title}» на ${period === 'YEAR' ? 'год' : 'месяц'}`;
    } else if (kind === 'PASS') {
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const [project] = await this.db
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, projectId), eq(schema.projects.ownerId, userId), isNull(schema.projects.deletedAt)));
      if (!project) throw fail(404, 'PROJECT_NOT_FOUND', 'Сборка не найдена.');
      const [plan] = await this.db.select().from(schema.plans).where(eq(schema.plans.code, 'PASS'));
      if (!plan?.priceOnceRub) throw fail(400, 'ORDER_INVALID', 'Пропуск «Праздник» сейчас не продаётся.');
      amountKop = plan.priceOnceRub * 100;
      item = { kind, planCode: 'PASS', projectId };
      description = 'Блоккер, пропуск «Праздник» на одну сборку';
    } else if (kind === 'ADDON') {
      const addon = await this.addonFor(userId, body.addon, body.projectId);
      amountKop = addon.row.priceRub * 100;
      item = { kind, addon: addon.row.code, ...(addon.projectId ? { projectId: addon.projectId } : {}) };
      description = `Блоккер, ${addon.row.title}`;
    } else {
      throw fail(400, 'ORDER_INVALID', 'Неизвестный вид заказа.');
    }
    return { kind, amountKop, item, description };
  }

  /** P7.5 · the price with a promo code, for the line «К оплате» before the payment; nothing is used up. */
  async quote(userId: string, body: OrderRequest & { promo?: unknown }): Promise<{ listKop: number; discountKop: number; finalKop: number; code: string } | { code: string; kind: string; value: number; appliesTo: string[] }> {
    // Without a purchase named, only the code itself is checked.
    if (body.kind === undefined) return this.promos.describe(userId, body.promo);
    const priced = await this.priceOrder(userId, body);
    const q = await this.promos.quote(userId, body.promo, priced.kind, priced.amountKop);
    return { listKop: q.listKop, discountKop: q.discountKop, finalKop: q.finalKop, code: q.code };
  }

  /** Создаёт заказ «подписка», «пропуск» или допродажа и платёж у провайдера; человек идёт оплачивать по `confirmationUrl`. */
  async createOrder(userId: string, body: OrderRequest & { promo?: unknown }): Promise<{ orderId: string; confirmationUrl: string }> {
    // With a promo code the provider is needed only when something is left to pay (a free pass needs no payment).
    const withPromo = typeof body.promo === 'string' && body.promo.trim() !== '';
    const provider = withPromo ? this.provider : this.requireProvider();
    const priced = await this.priceOrder(userId, body);
    const { kind, description } = priced;
    const { order, amountKop, item } = await this.db.transaction(async (tx) => {
      const promo = withPromo ? await this.promos.reserve(tx, userId, body.promo, kind, priced.amountKop) : null;
      const amountKop = promo?.finalKop ?? priced.amountKop;
      const item = promo ? { ...priced.item, promo: promo.code, listPriceKop: promo.listKop, discountKop: promo.discountKop } : priced.item;
      if (amountKop > 0 && !provider) {
        throw fail(503, 'PAYMENTS_UNAVAILABLE', 'Оплата пока не подключена. Попробуйте позже.');
      }
      const [made] = await tx.insert(schema.orders)
        .values({ userId, kind, item, amountKop, provider: amountKop === 0 ? 'promo' : provider!.name })
        .returning({ id: schema.orders.id });
      if (promo) await this.promos.attach(tx, promo.redemptionId, made!.id);
      return { order: made!, amountKop, item };
    });
    const returnUrl = kind === 'PASS' ? `${this.config.webUrl}/app/projects/${String(item.projectId)}/edit?paid=${order.id}` : `${this.config.webUrl}/cabinet/billing?order=${order.id}`;
    // A free pass by a promo code: nothing to pay, the rights are given at once, the same way as after a payment.
    if (amountKop === 0) {
      await this.markPaid(order.id);
      return { orderId: order.id, confirmationUrl: returnUrl };
    }
    try {
      const created = await provider!.createPayment({ orderId: order.id, amountKop, description, returnUrl });
      await this.db.update(schema.orders).set({ providerPaymentId: created.providerPaymentId }).where(eq(schema.orders.id, order.id));
      return { orderId: order.id, confirmationUrl: created.confirmationUrl };
    } catch (e) {
      const canceled = await this.db.update(schema.orders).set({ status: 'CANCELED' })
        .where(and(eq(schema.orders.id, order.id), eq(schema.orders.status, 'PENDING'))).returning({ id: schema.orders.id });
      if (canceled.length > 0) await this.promos.release({ orderId: order.id });
      if (e instanceof PaymentProviderError) throw fail(502, 'PAYMENTS_FAILED', 'Платёжный сервис сейчас не отвечает. Попробуйте позже.', e);
      throw e;
    }
  }

  /** The catalogue of extra purchases with what each can be bought for right now (`reason` tells why not). */
  async addons(userId: string, projectId?: string): Promise<Array<{ code: string; title: string; description: string; priceRub: number; needsProject: boolean; available: boolean; reason: string | null }>> {
    const rows = await this.db.select().from(schema.addons).where(eq(schema.addons.active, true)).orderBy(schema.addons.sort);
    const out = [];
    for (const row of rows) {
      let reason: string | null = null;
      try {
        await this.addonFor(userId, row.code, projectId, rows);
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        reason = (e.getResponse() as { error?: { message?: string } }).error?.message ?? 'Сейчас недоступно.';
      }
      const needsProject = row.params.effect === 'PASS_COMPLETIONS' || row.params.effect === 'PASS_EXTEND';
      out.push({ code: row.code, title: row.title, description: row.description, priceRub: row.priceRub, needsProject, available: reason === null, reason });
    }
    return out;
  }

  /** Checks that the extra purchase fits the person (and the project) and returns it; every refusal says in Russian what to do. */
  private async addonFor(userId: string, code: unknown, projectId: unknown, known?: Array<typeof schema.addons.$inferSelect>): Promise<{ row: typeof schema.addons.$inferSelect; projectId: string | null }> {
    const [row] = known ? known.filter((a) => a.code === code) : await this.db.select().from(schema.addons).where(and(eq(schema.addons.code, typeof code === 'string' ? code : ''), eq(schema.addons.active, true)));
    if (!row) throw fail(400, 'ORDER_INVALID', 'Такой покупки нет.');
    const now = new Date();
    const effect = row.params.effect;
    if (effect === 'PASS_COMPLETIONS' || effect === 'PASS_EXTEND') {
      const id = typeof projectId === 'string' ? projectId : '';
      if (!id) throw fail(400, 'ADDON_NEEDS_PROJECT', 'Выберите сборку, к которой относится покупка.');
      const [project] = await this.db.select({ id: schema.projects.id }).from(schema.projects).where(and(eq(schema.projects.id, id), eq(schema.projects.ownerId, userId), isNull(schema.projects.deletedAt)));
      if (!project) throw fail(404, 'PROJECT_NOT_FOUND', 'Сборка не найдена.');
      const passes = await this.db.select({ to: schema.entitlements.validTo }).from(schema.entitlements).where(and(eq(schema.entitlements.projectId, id), eq(schema.entitlements.feature, 'PASS')));
      if (passes.length === 0) throw fail(409, 'ADDON_NOT_APPLICABLE', 'У этой сборки нет пропуска «Праздник». Сначала включите его.');
      if (effect === 'PASS_COMPLETIONS' && !passes.some((x) => x.to === null || x.to > now)) throw fail(409, 'ADDON_NOT_APPLICABLE', 'Пропуск «Праздник» у этой сборки закончился. Продлите его.');
      return { row, projectId: id };
    }
    if (effect === 'FREE_EXTRAS') {
      const [sub] = await this.db.select({ id: schema.subscriptions.id }).from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, ['ACTIVE', 'TRIAL']), gt(schema.subscriptions.currentPeriodEnd, now))).limit(1);
      if (sub) throw fail(409, 'ADDON_NOT_APPLICABLE', 'Эта покупка только для тарифа «Старт».');
      return { row, projectId: null };
    }
    const [paid] = await this.db.select({ id: schema.subscriptions.id }).from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.status, 'ACTIVE'), eq(schema.subscriptions.trial, false), gt(schema.subscriptions.currentPeriodEnd, now))).limit(1);
    if (!paid) throw fail(409, 'ADDON_NOT_APPLICABLE', 'Эта покупка только для платной подписки.');
    return { row, projectId: null };
  }

  async myOrders(userId: string): Promise<OrderView[]> {
    return this.db
      .select({ id: schema.orders.id, kind: schema.orders.kind, status: schema.orders.status, amountKop: schema.orders.amountKop, item: schema.orders.item, createdAt: schema.orders.createdAt, paidAt: schema.orders.paidAt, planTitle: schema.plans.title, provider: schema.orders.provider, receipt: schema.orders.receipt })
      .from(schema.orders)
      .leftJoin(schema.plans, sql`${schema.plans.code} = ${schema.orders.item}->>'planCode'`)
      .where(eq(schema.orders.userId, userId))
      .orderBy(desc(schema.orders.createdAt))
      .limit(100)
      .then((rows) => rows.map(({ provider, receipt, ...o }) => ({ ...o, receipt: receiptText({ status: o.status, amountKop: o.amountKop, provider, receipt }) })));
  }

  /**
   * Уведомление провайдера. Ему не верится на слово: платёж перечитывается у провайдера по номеру, и только его ответ
   * решает. Подделка (платежа нет у провайдера) — 400; сбой связи — 502, чтобы провайдер повторил позже.
   */
  async handleNotification(body: unknown): Promise<{ ok: true; duplicate?: boolean }> {
    // ADR-113: after a switch to another provider the payments already made through ЮKassa still get their notices (refunds too).
    const provider = this.providerNamed('yookassa');
    if (!provider) throw fail(404, 'NOT_FOUND', 'Такого адреса нет.');
    const event = (body as { event?: unknown } | null)?.event;
    const object = (body as { object?: { id?: unknown; payment_id?: unknown } } | null)?.object;
    const isRefund = event === 'refund.succeeded';
    const paymentId = isRefund ? object?.payment_id : object?.id;
    if (typeof event !== 'string' || typeof paymentId !== 'string') throw fail(400, 'BAD_NOTIFICATION', 'Непонятное уведомление.');
    if (!isRefund) return this.settle(provider, paymentId);
    if (typeof object?.id !== 'string') throw fail(400, 'BAD_NOTIFICATION', 'Не указан номер возврата.');
    return this.settle(provider, paymentId, object.id);
  }

  /** Robokassa · ResultURL: подпись проверяет провайдер, дальше — та же перепроверка платежа, что и у ЮKassa. Ответ — `OK{InvId}`. */
  async handleResultNotification(params: Record<string, unknown>): Promise<string> {
    const provider = this.providerNamed('robokassa');
    if (!provider) throw fail(404, 'NOT_FOUND', 'Такого адреса нет.');
    const parsed = provider.parseResultNotification?.(params);
    if (!parsed) throw fail(400, 'BAD_NOTIFICATION', 'Непонятное уведомление.');
    await this.settle(provider, parsed.paymentId);
    return parsed.reply;
  }

  private async settle(provider: PaymentProvider, paymentId: string, refundId?: string): Promise<{ ok: true; duplicate?: boolean }> {
    let payment;
    try {
      payment = await provider.getPayment(paymentId);
      if (refundId !== undefined && (!payment || payment.id !== paymentId || payment.status !== 'succeeded' || !(await provider.confirmsRefund?.(refundId, payment)))) {
        throw fail(400, 'REFUND_UNCONFIRMED', 'Полный возврат по платежу не подтверждён.');
      }
    } catch (e) {
      if (e instanceof PaymentProviderError) {
        // Review P11.7-3, В-4 · §9: an error of the payment notices is told to the administrator (the provider will repeat it later).
        await this.alerts?.raise(`payment-provider-unreachable:${provider.name}`, 'Платёжный сервис не отвечает на проверку платежа', `${PROVIDER_NAMES[provider.name] ?? provider.name}: ${e.message.slice(0, 200)}. Оплаты могут засчитываться с задержкой.`, 'warning').catch(() => undefined);
        throw fail(502, 'PROVIDER_UNREACHABLE', 'Платёж не удалось проверить, повторите позже.', e);
      }
      throw e;
    }
    if (!payment) throw fail(400, 'UNKNOWN_PAYMENT', 'Такого платежа нет.');
    const [order] = await this.db
      .select()
      .from(schema.orders)
      .where(and(eq(schema.orders.provider, provider.name), eq(schema.orders.providerPaymentId, payment.id)));
    // The order is found by the provider's own payment number, unique for the provider; the order number the provider echoes is
    // a second check where it is given (Robokassa may leave its user fields out of the state answer).
    if (!order || (payment.orderId !== null && payment.orderId !== order.id) || payment.amountKop !== order.amountKop) {
      // What did not match goes to the log (no personal data): the order, its number at the provider, the sums.
      const why = !order ? 'заказа с таким номером платежа нет' : `номер заказа у сервиса ${payment.orderId === null ? 'не передан' : payment.orderId === order.id ? 'совпадает' : 'другой'}; сумма у сервиса ${String(payment.amountKop)} коп., в заказе ${String(order.amountKop)} коп.`;
      await this.alerts?.raise(`payment-mismatch:${payment.id}`, 'Уведомление об оплате не совпало с заказом', `${PROVIDER_NAMES[provider.name] ?? provider.name}, платёж ${payment.id}: ${why}. Если деньги пришли, проверьте заказ в админке «Платежи и доход».`, 'critical').catch(() => undefined);
      throw fail(400, 'ORDER_MISMATCH', 'Платёж не совпадает с заказом.', why);
    }

    if (refundId !== undefined) return this.markRefunded(order.id, true);
    if (payment.status === 'succeeded') return this.markPaid(order.id);
    // Review P11.7-1, В-1 · Robokassa sends no notice about a refund: the state of the payment says it, and the order closes here.
    if (payment.status === 'refunded' && order.status === 'PAID') return this.markRefunded(order.id);
    if (payment.status === 'canceled' || payment.status === 'refunded') {
      const canceled = await this.db.update(schema.orders).set({ status: 'CANCELED' }).where(and(eq(schema.orders.id, order.id), eq(schema.orders.status, 'PENDING'))).returning({ id: schema.orders.id });
      // The use of a promo code goes back when the payment is canceled.
      if (canceled.length > 0) await this.promos.release({ orderId: order.id });
    }
    return { ok: true };
  }

  /** PENDING → PAID ровно один раз: второй и пятый повтор уведомления упираются в условие статуса и ничего не выдают. */
  private async markPaid(orderId: string): Promise<{ ok: true; duplicate?: boolean }> {
    const result = await this.markPaidInTx(orderId);
    // AD-12: a new payment may carry the income over 80 % or 95 % of the limit; the warning is the extra, the payment is already done.
    if (!result.duplicate) await this.npd.checkLimit().catch(() => undefined);
    return result;
  }

  private async markPaidInTx(orderId: string): Promise<{ ok: true; duplicate?: boolean }> {
    let lateOrder: { id: string; amountKop: number } | null = null;
    const result = await this.db.transaction(async (tx) => {
      const now = new Date();
      const [order] = await tx
        .update(schema.orders)
        .set({ status: 'PAID', paidAt: now })
        .where(and(eq(schema.orders.id, orderId), eq(schema.orders.status, 'PENDING')))
        .returning();
      if (!order) {
        // Money for an order that was canceled before it was paid (replaced by a newer order with the same code, or abandoned for a day):
        // the payment is real, so the order becomes PAID, but no rights are given — the administrator returns the money by hand.
        const [late] = await tx
          .update(schema.orders)
          .set({ status: 'PAID', paidAt: now, item: sql`${schema.orders.item} || '{"paidAfterCancel": true}'::jsonb` })
          .where(and(eq(schema.orders.id, orderId), eq(schema.orders.status, 'CANCELED')))
          .returning({ id: schema.orders.id, amountKop: schema.orders.amountKop });
        if (late) {
          lateOrder = late;
          return { ok: true as const };
        }
        return { ok: true as const, duplicate: true };
      }
      if (!order.userId) return { ok: true as const };
      const item = order.item as { kind?: string; planCode?: string; period?: 'MONTH' | 'YEAR'; projectId?: string };
      if (order.kind === 'SUBSCRIPTION' && item.planCode && item.period) {
        // ADR-126: the paid period joins the queue — the same tariff gets longer, an older one starts now, a younger one waits.
        await addSubscription(tx, order.userId, item.planCode, item.period === 'YEAR' ? 12 : 1, item.period, now);
      } else if (order.kind === 'PASS' && item.projectId) {
        const [plan] = await tx.select({ limits: schema.plans.limits }).from(schema.plans).where(eq(schema.plans.code, 'PASS'));
        const days = plan?.limits.passDays ?? 30;
        const [active] = await tx
          .select()
          .from(schema.entitlements)
          .where(and(eq(schema.entitlements.projectId, item.projectId), eq(schema.entitlements.feature, 'PASS'), or(isNull(schema.entitlements.validTo), gt(schema.entitlements.validTo, now))))
          .orderBy(desc(schema.entitlements.validTo))
          .limit(1);
        const from = active?.validTo && active.validTo > now ? active.validTo : now;
        // A renewal keeps the start of the pass it continues, so the passages of the term are counted from the first day.
        await tx.insert(schema.entitlements).values({ userId: order.userId, projectId: item.projectId, feature: 'PASS', validFrom: active?.validTo && active.validTo > now ? active.validFrom : now, validTo: new Date(from.getTime() + days * 86_400_000), sourceOrderId: order.id });
      } else if (order.kind === 'ADDON' && (item as { addon?: string }).addon) {
        await this.grantAddon(tx, order, item as { addon: string; projectId?: string }, now);
      }
      return { ok: true as const };
    });
    if (lateOrder) {
      const o: { id: string; amountKop: number } = lateOrder;
      await this.alerts
        ?.raise(`order-paid-after-cancel:${o.id}`, 'Оплачен отменённый заказ — верните деньги', `Заказ ${o.id} на ${(o.amountKop / 100).toFixed(2)} ₽ был отменён до оплаты (заменён новым заказом с тем же промокодом или брошен больше суток). Права не выданы. Верните деньги в кабинете Робокассы и отметьте в админке: «Платежи и доход» → «Деньги уже вернул вручную».`, 'critical')
        .catch(() => undefined);
    }
    return result;
  }

  /** P7.5 · what a paid extra purchase gives; the rights are rows of `entitlements` tied to the order, so a refund closes them. */
  private async grantAddon(tx: Parameters<Parameters<Db['transaction']>[0]>[0], order: typeof schema.orders.$inferSelect, item: { addon: string; projectId?: string }, now: Date): Promise<void> {
    const [addon] = await tx.select().from(schema.addons).where(eq(schema.addons.code, item.addon));
    if (!addon || !order.userId) return;
    const p = addon.params;
    const months = (n: number): Date => addMonths(now, n);
    const base = { userId: order.userId, validFrom: now, sourceOrderId: order.id };
    switch (p.effect) {
      case 'PASS_COMPLETIONS': {
        if (!item.projectId) return;
        const [pass] = await tx
          .select({ to: schema.entitlements.validTo })
          .from(schema.entitlements)
          .where(and(eq(schema.entitlements.projectId, item.projectId), eq(schema.entitlements.feature, 'PASS'), or(isNull(schema.entitlements.validTo), gt(schema.entitlements.validTo, now))))
          .orderBy(desc(schema.entitlements.validTo))
          .limit(1);
        await tx.insert(schema.entitlements).values({ ...base, projectId: item.projectId, feature: 'EXTRA_COMPLETIONS', quantity: p.quantity ?? 0, validTo: pass?.to ?? now });
        return;
      }
      case 'PASS_EXTEND': {
        if (!item.projectId) return;
        const [plan] = await tx.select({ limits: schema.plans.limits }).from(schema.plans).where(eq(schema.plans.code, 'PASS'));
        const days = p.days ?? plan?.limits.passDays ?? 30;
        const [last] = await tx
          .select({ to: schema.entitlements.validTo, from: schema.entitlements.validFrom })
          .from(schema.entitlements)
          .where(and(eq(schema.entitlements.projectId, item.projectId), eq(schema.entitlements.feature, 'PASS')))
          .orderBy(desc(schema.entitlements.validTo))
          .limit(1);
        const running = Boolean(last?.to && last.to > now);
        const from = running ? last!.to! : now;
        await tx.insert(schema.entitlements).values({ ...base, projectId: item.projectId, feature: 'PASS', validFrom: running ? last!.from : now, validTo: new Date(from.getTime() + days * 86_400_000) });
        return;
      }
      case 'SUBSCRIPTION_COMPLETIONS':
        await tx.insert(schema.entitlements).values({ ...base, feature: 'EXTRA_COMPLETIONS', quantity: p.quantity ?? 0, validTo: months(p.months ?? 12) });
        return;
      case 'SUBSCRIPTION_STORAGE':
        await tx.insert(schema.entitlements).values({ ...base, feature: 'EXTRA_STORAGE', quantity: Math.round((p.quantity ?? 0) / MB), validTo: months(p.months ?? 1) });
        return;
      case 'FREE_EXTRAS':
        await tx.insert(schema.entitlements).values([
          { ...base, feature: 'EXTRA_THEMES', quantity: p.themes ?? 0, validTo: null },
          { ...base, feature: 'EXTRA_RULES', quantity: p.rules ?? 0, validTo: null },
        ]);
        return;
    }
  }

  /** PAID → REFUNDED: права, выданные этим заказом, закрываются сразу. */
  private async markRefunded(orderId: string, confirmedByProvider = false): Promise<{ ok: true; duplicate?: boolean }> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      if (confirmedByProvider) {
        // A confirmed full refund can arrive before payment.succeeded. No rights were granted yet.
        const [early] = await tx.update(schema.orders).set({ status: 'REFUNDED', refundedAt: now, paidAt: now })
          .where(and(eq(schema.orders.id, orderId), inArray(schema.orders.status, ['PENDING', 'CANCELED'])))
          .returning({ id: schema.orders.id });
        if (early) return { ok: true as const };
      }
      const [order] = await tx
        .update(schema.orders)
        .set({ status: 'REFUNDED', refundedAt: now })
        .where(and(eq(schema.orders.id, orderId), inArray(schema.orders.status, ['PAID'])))
        .returning();
      if (!order) return { ok: true as const, duplicate: true };
      await tx.update(schema.entitlements).set({ validTo: now }).where(eq(schema.entitlements.sourceOrderId, order.id));
      const item = order.item as { planCode?: string; period?: 'MONTH' | 'YEAR'; paidAfterCancel?: boolean };
      if (order.kind === 'SUBSCRIPTION' && order.userId && item.planCode && item.paidAfterCancel !== true) {
        // ADR-126: the refunded period is taken back from the tariff (other paid periods of it stay); the queue moves up.
        await takeBackSubscription(tx, order.userId, item.planCode, item.period === 'YEAR' ? 12 : 1, now);
      }
      return { ok: true as const };
    });
  }

  /**
   * AD-05 · уведомление платёжного сервиса не дошло или было отклонено (20.11.2026: деньги списаны, заказ «Ждёт оплаты»):
   * администратор просит сервер спросить о платеже у того сервиса, что его принимал. Решение — то же, что по уведомлению.
   */
  async recheck(orderId: string): Promise<{ status: string }> {
    const [order] = await this.db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
    // A paid order whose refund was asked for is checked too: whether the money went back (review P11.7-1, В-1).
    if (order?.status === 'PAID' && order.providerPaymentId && (await this.refundRequested(order.id))) {
      const provider = this.providerNamed(order.provider);
      if (!provider) throw fail(503, 'PAYMENTS_UNAVAILABLE', `Заказ оформлен через ${PROVIDER_TITLES[order.provider] ?? 'другой платёжный сервис'}, а ключи этого сервиса на сервере не подключены.`);
      await this.settle(provider, order.providerPaymentId);
      const [after] = await this.db.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, orderId));
      if (after!.status !== 'REFUNDED') throw fail(409, 'REFUND_PENDING', 'Платёжный сервис ещё не подтвердил возврат — проверьте позже.');
      return { status: after!.status };
    }
    if (!order || order.status !== 'PENDING' || !order.providerPaymentId) throw fail(409, 'RECHECK_IMPOSSIBLE', 'Проверить у платёжного сервиса можно только заказ, который ждёт оплаты.');
    const provider = this.providerNamed(order.provider);
    if (!provider) throw fail(503, 'PAYMENTS_UNAVAILABLE', `Заказ оформлен через ${PROVIDER_TITLES[order.provider] ?? 'другой платёжный сервис'}, а ключи этого сервиса на сервере не подключены.`);
    await this.settle(provider, order.providerPaymentId);
    const [after] = await this.db.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, orderId));
    if (after!.status === 'CANCELED') throw fail(409, 'PAYMENT_CANCELED', 'Платёжный сервис сообщил, что платёж не прошёл: заказ отменён.');
    if (after!.status !== 'PAID') throw fail(409, 'PAYMENT_PENDING', 'Платёжный сервис ещё не подтвердил оплату — проверьте позже.');
    return { status: after!.status };
  }

  /**
   * AD-05 · решение владельца 23.11.2026: пока платёжный сервис не делает возвраты по запросу (Робокасса, ошибка 8401), деньги
   * возвращаются вручную в личном кабинете сервиса, а здесь заказ отмечается возвращённым — права закрываются так же, как по уведомлению.
   */
  async markRefundedByHand(orderId: string): Promise<void> {
    const [order] = await this.db.select({ status: schema.orders.status, provider: schema.orders.provider }).from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!order || order.status !== 'PAID' || order.provider === 'manual' || order.provider === 'promo') throw fail(409, 'REFUND_IMPOSSIBLE', 'Отметить возврат можно только у оплаченного заказа.');
    const done = await this.markRefunded(orderId);
    if (done.duplicate) throw fail(409, 'REFUND_IMPOSSIBLE', 'Заказ уже отмечен возвращённым.');
  }

  /**
   * Возврат полной суммы заказа (кнопка в админке — P7.7): статус меняется, когда провайдер подтвердит возврат уведомлением.
   * ADR-113: возврат идёт через того провайдера, который принял оплату, а не через того, кто принимает новые оплаты.
   */
  async refund(orderId: string): Promise<{ refundId: string; status: string }> {
    const [order] = await this.db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!order || order.status !== 'PAID' || !order.providerPaymentId) throw fail(409, 'REFUND_IMPOSSIBLE', 'Вернуть можно только оплаченный заказ.');
    const provider = this.providerNamed(order.provider);
    if (!provider) throw fail(503, 'PAYMENTS_UNAVAILABLE', `Заказ оплачен через ${PROVIDER_TITLES[order.provider] ?? 'другой платёжный сервис'}, а ключи этого сервиса на сервере не подключены. Верните их в настройки сервера, чтобы сделать возврат.`);
    let result: { refundId: string; status: string };
    try {
      result = await provider.refund({ providerPaymentId: order.providerPaymentId, amountKop: order.amountKop, idempotenceKey: `refund-${order.id}` });
    } catch (e) {
      if (e instanceof PaymentProviderError) throw fail(502, 'PAYMENTS_FAILED', 'Платёжный сервис отказал в возврате. Верните деньги в личном кабинете платёжного сервиса и нажмите «Деньги уже вернул вручную».', e);
      throw e;
    }
    // ADR-116: the provider answered our own request with the key of the shop that the refund is done — the order is closed at once;
    // the later notice finds it already returned and changes nothing. «processing» (Robokassa) waits for the notice as before.
    if (result.status === 'succeeded') await this.markRefunded(order.id);
    return result;
  }
}
