import { HttpException, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, like, or, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { AuditLogService } from '../auth/audit-log.service.js';
import { DB } from '../tokens.js';
import { type IncomeView, NpdIncomeService } from './npd-income.service.js';
import { PaymentsService } from './payments.service.js';
import { addSubscription } from './subscription-queue.js';

const fail = (status: number, code: string, message: string): HttpException => new HttpException({ error: { code, message } }, status);

export interface AdminOrderView {
  id: string;
  kind: string;
  status: string;
  amountKop: number;
  payerType: string;
  payerInn: string | null;
  provider: string;
  createdAt: Date;
  paidAt: Date | null;
  refundedAt: Date | null;
  /** AD-05 · возврат уже запрошен у платёжного сервиса (последний запрос), а подтверждения ещё может не быть; `null` — не запрашивали. */
  refundRequestedAt: Date | null;
  /** Название тарифа для людей («Автор»), а не код (`AUTHOR`); `null` — заказ не на тариф. */
  planTitle: string | null;
  /** Чек самозанятого в «Мой налог» выдан вручную (ADR-093): когда отмечено; `null` — не отмечено. */
  receiptIssuedAt: Date | null;
  /** Платёж принят деньгами, а чек ещё не отмечен выданным. */
  needsReceipt: boolean;
  item: Record<string, unknown>;
  user: { id: string; displayName: string | null } | null;
}

/** Деньги реально приняты (не подарок и не бесплатный заказ по промокоду): по такому платежу нужен чек. */
const receiptDue = (o: { status: string; amountKop: number; provider: string }): boolean => (o.status === 'PAID' || o.status === 'REFUNDED') && o.amountKop > 0 && o.provider !== 'manual' && o.provider !== 'promo';
const issuedAt = (receipt: Record<string, unknown> | null): Date | null => (typeof receipt?.issuedAt === 'string' ? new Date(receipt.issuedAt) : null);

/**
 * P7.7 · AD-05, AD-12 · what the administrator does with payments: sees the orders, returns money, gives a plan or a pass by hand,
 * and watches the income of the self-employed against the yearly limit. Every action goes to the audit log.
 */
@Injectable()
export class PaymentsAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly payments: PaymentsService,
    private readonly audit: AuditLogService,
    private readonly npd: NpdIncomeService,
  ) {}

  // ── Income (AD-12) ───────────────────────────────────────────────────────

  income(now = new Date()): Promise<IncomeView> {
    return this.npd.income(now);
  }

  async setLimit(actorId: string, rawRub: unknown, ip?: string): Promise<IncomeView> {
    const rub = Number(rawRub);
    if (!Number.isInteger(rub) || rub < 1000 || rub > 100_000_000) throw fail(400, 'INVALID_INPUT', 'Лимит — целое число рублей от 1 000 до 100 000 000.');
    await this.npd.saveLimit(actorId, rub);
    await this.audit.log({ actorId, action: 'NPD_LIMIT_CHANGED', targetType: 'SETTING', targetId: 'npd_limit_rub', ...(ip ? { ip } : {}), meta: { rub } });
    await this.npd.checkLimit();
    return this.npd.income();
  }

  // ── Orders ───────────────────────────────────────────────────────────────

  async orders(filter: { status?: string; kind?: string; q?: string; page?: number; receipt?: string }): Promise<{ orders: AdminOrderView[]; total: number }> {
    const conds = [];
    if (filter.status && ['PENDING', 'PAID', 'CANCELED', 'REFUNDED'].includes(filter.status)) conds.push(eq(schema.orders.status, filter.status as 'PAID'));
    if (filter.kind && ['SUBSCRIPTION', 'PASS', 'ADDON'].includes(filter.kind)) conds.push(eq(schema.orders.kind, filter.kind as 'PASS'));
    if (filter.receipt === 'missing') conds.push(inArray(schema.orders.status, ['PAID', 'REFUNDED']), gt(schema.orders.amountKop, 0), sql`${schema.orders.provider} not in ('manual', 'promo')`, sql`${schema.orders.receipt} is null`);
    const q = filter.q?.trim();
    if (q) conds.push(or(like(schema.orders.id, `${q.replace(/[%_]/g, '')}%`), like(schema.users.displayName, `%${q.replace(/[%_]/g, '')}%`)));
    const where = conds.length > 0 ? and(...conds) : undefined;
    const page = Math.max(0, Math.floor(filter.page ?? 0));
    const rows = await this.db
      .select({ order: schema.orders, userName: schema.users.displayName })
      .from(schema.orders)
      .leftJoin(schema.users, eq(schema.users.id, schema.orders.userId))
      .where(where)
      .orderBy(desc(schema.orders.createdAt))
      .limit(50)
      .offset(page * 50);
    const [total] = await this.db.select({ n: sql<number>`count(*)::int` }).from(schema.orders).leftJoin(schema.users, eq(schema.users.id, schema.orders.userId)).where(where);
    const ids = rows.map((r) => r.order.id);
    const requested = new Map<string, Date>();
    if (ids.length > 0) {
      const log = await this.db
        .select({ targetId: schema.auditLog.targetId, at: sql<Date>`max(${schema.auditLog.createdAt})` })
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.action, 'ORDER_REFUND_REQUESTED'), eq(schema.auditLog.targetType, 'ORDER'), inArray(schema.auditLog.targetId, ids)))
        .groupBy(schema.auditLog.targetId);
      for (const l of log) requested.set(l.targetId, new Date(l.at));
    }
    const titles = new Map((await this.db.select({ code: schema.plans.code, title: schema.plans.title }).from(schema.plans)).map((p) => [p.code, p.title]));
    return {
      total: total?.n ?? 0,
      orders: rows.map(({ order: o, userName }) => ({
        id: o.id,
        kind: o.kind,
        status: o.status,
        amountKop: o.amountKop,
        payerType: o.payerType,
        payerInn: o.payerInn,
        provider: o.provider,
        createdAt: o.createdAt,
        paidAt: o.paidAt,
        refundedAt: o.refundedAt,
        refundRequestedAt: requested.get(o.id) ?? null,
        planTitle: typeof o.item.planCode === 'string' ? (titles.get(o.item.planCode) ?? null) : null,
        receiptIssuedAt: issuedAt(o.receipt),
        needsReceipt: receiptDue(o) && o.receipt === null,
        item: o.item,
        user: o.userId ? { id: o.userId, displayName: userName } : null,
      })),
    };
  }

  /** Who paid: a person (4 %) or a company or sole trader (6 %, the INN is required); changes the split of the income. */
  async setPayer(actorId: string, orderId: string, body: { payerType?: unknown; payerInn?: unknown }, ip?: string): Promise<AdminOrderView> {
    const payerType = body.payerType;
    if (payerType !== 'PERSON' && payerType !== 'BUSINESS') throw fail(400, 'INVALID_INPUT', 'Выберите плательщика: физлицо или юрлицо/ИП.');
    let inn: string | null = null;
    if (payerType === 'BUSINESS') {
      inn = typeof body.payerInn === 'string' ? body.payerInn.trim() : '';
      if (!/^(\d{10}|\d{12})$/.test(inn)) throw fail(400, 'INVALID_INPUT', 'ИНН — 10 цифр у организации или 12 у ИП.');
    }
    const [order] = await this.db.update(schema.orders).set({ payerType, payerInn: inn }).where(eq(schema.orders.id, orderId)).returning({ id: schema.orders.id });
    if (!order) throw fail(404, 'NOT_FOUND', 'Заказ не найден.');
    await this.audit.log({ actorId, action: 'ORDER_PAYER_CHANGED', targetType: 'ORDER', targetId: orderId, ...(ip ? { ip } : {}), meta: { payerType, hasInn: inn !== null } });
    await this.npd.checkLimit();
    const found = await this.orders({ q: orderId });
    return found.orders.find((o) => o.id === orderId)!;
  }

  /** Отметить, что чек в «Мой налог» выдан (или снять отметку): только для платежей с реальными деньгами. Чек выдаёт владелец сам, ЮKassa их больше не делает (ADR-093). */
  async setReceipt(actorId: string, orderId: string, issued: unknown, ip?: string): Promise<AdminOrderView> {
    if (typeof issued !== 'boolean') throw fail(400, 'INVALID_INPUT', 'Укажите: чек выдан или нет.');
    const [o] = await this.db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!o) throw fail(404, 'NOT_FOUND', 'Заказ не найден.');
    if (!receiptDue(o)) throw fail(409, 'NO_RECEIPT_NEEDED', 'По этому заказу чек не нужен: деньги не принимались.');
    await this.db.update(schema.orders).set({ receipt: issued ? { issuedAt: new Date().toISOString(), by: actorId } : null }).where(eq(schema.orders.id, orderId));
    await this.audit.log({ actorId, action: 'ORDER_RECEIPT_MARKED', targetType: 'ORDER', targetId: orderId, ...(ip ? { ip } : {}), meta: { issued } });
    const found = await this.orders({ q: orderId });
    return found.orders.find((x) => x.id === orderId)!;
  }

  /** The full return of an order (AD-05): the provider is asked; the order becomes «Возвращён» when the provider confirms. */
  async refund(actorId: string, orderId: string, reason: unknown, ip?: string): Promise<{ refundId: string; status: string }> {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < 3 || text.length > 300) throw fail(400, 'INVALID_INPUT', 'Напишите причину возврата — от 3 до 300 знаков.');
    const result = await this.payments.refund(orderId);
    await this.audit.log({ actorId, action: 'ORDER_REFUND_REQUESTED', targetType: 'ORDER', targetId: orderId, ...(ip ? { ip } : {}), meta: { reason: text, refundId: result.refundId } });
    return result;
  }

  /** AD-05 · the money was returned by hand in the account of the provider (the owner's decision of 23.11.2026): the order is closed here. */
  async refundByHand(actorId: string, orderId: string, reason: unknown, ip?: string): Promise<{ status: 'REFUNDED' }> {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < 3 || text.length > 300) throw fail(400, 'INVALID_INPUT', 'Напишите причину возврата — от 3 до 300 знаков.');
    await this.payments.markRefundedByHand(orderId);
    await this.audit.log({ actorId, action: 'ORDER_REFUNDED_BY_HAND', targetType: 'ORDER', targetId: orderId, ...(ip ? { ip } : {}), meta: { reason: text } });
    return { status: 'REFUNDED' };
  }

  /** A lost notice (AD-05): the provider is asked about the payment again; the order is settled by its answer. */
  async recheck(actorId: string, orderId: string, ip?: string): Promise<{ status: string }> {
    const result = await this.payments.recheck(orderId);
    await this.audit.log({ actorId, action: 'ORDER_RECHECKED', targetType: 'ORDER', targetId: orderId, ...(ip ? { ip } : {}), meta: { status: result.status } });
    return result;
  }

  // ── By hand (AD-05) ──────────────────────────────────────────────────────

  /**
   * A plan for some months or a pass for a project, given by the administrator with a reason (a gift, a compensation, a failed
   * payment). It is kept as a free order «manual», so it is in the list, and it is not income.
   */
  /** The person of a grant: by the number of the account, or by the phone typed in any way («8 996 336-97-34», «+7 996…»). */
  private async resolveUser(typed: string): Promise<string> {
    const [byId] = await this.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, typed));
    if (byId) return byId.id;
    const digits = typed.replace(/\D/g, '');
    const phone = digits.length === 11 && digits.startsWith('8') ? `7${digits.slice(1)}` : digits;
    if (typed !== '' && phone.length >= 10 && /^[\d\s()+-]+$/.test(typed)) {
      const found = await this.db.select({ id: schema.users.id }).from(schema.users).where(and(sql`${schema.users.deletedAt} is null`, eq(sql`regexp_replace(${schema.users.phoneE164}, '\\D', '', 'g')`, phone))).limit(2);
      if (found.length === 1) return found[0]!.id;
      if (found.length > 1) throw fail(409, 'AMBIGUOUS', 'Этот номер указан у нескольких аккаунтов: возьмите номер пользователя из раздела «Пользователи».');
    }
    throw fail(404, 'NOT_FOUND', 'Пользователь не найден. Введите телефон, как в аккаунте, или откройте человека в разделе «Пользователи» и начислите там. Если человек входил через VK ID или Яндекс ID без телефона, ищите по имени.');
  }

  async grant(actorId: string, body: Record<string, unknown>, ip?: string): Promise<{ orderId: string }> {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 300) throw fail(400, 'INVALID_INPUT', 'Напишите причину начисления — от 3 до 300 знаков.');
    const typed = typeof body.userId === 'string' ? body.userId.trim() : '';
    const userId = await this.resolveUser(typed);
    const now = new Date();
    const kind = body.kind;
    return this.db.transaction(async (tx) => {
      if (kind === 'SUBSCRIPTION') {
        const planCode = typeof body.planCode === 'string' ? body.planCode : '';
        const months = Number(body.months);
        // ADR-141 · «Админ» is the owner's own tariff and is given for a long time (up to 100 years); a gift of a sold tariff — up to 3 years.
        const maxMonths = planCode === 'ADMIN' ? 1200 : 36;
        if (!Number.isInteger(months) || months < 1 || months > maxMonths) throw fail(400, 'INVALID_INPUT', `Срок — целое число месяцев от 1 до ${maxMonths}.`);
        const [plan] = await tx.select({ code: schema.plans.code, priceOnceRub: schema.plans.priceOnceRub }).from(schema.plans).where(eq(schema.plans.code, planCode));
        if (!plan || plan.priceOnceRub !== null || plan.code === 'FREE') throw fail(400, 'INVALID_INPUT', 'Такого тарифа нет.');
        const [order] = await tx.insert(schema.orders).values({ userId, kind: 'SUBSCRIPTION', item: { kind: 'SUBSCRIPTION', planCode, period: 'MONTH', manual: true, months, reason, byAdmin: actorId }, amountKop: 0, status: 'PAID', provider: 'manual', paidAt: now }).returning({ id: schema.orders.id });
        // ADR-126: the months join the queue like a paid period — the same tariff gets longer, an older one starts now, a younger one waits.
        await addSubscription(tx, userId, planCode, months, 'MONTH', now);
        const [mine] = await tx
          .select({ from: schema.subscriptions.currentPeriodStart })
          .from(schema.subscriptions)
          .where(and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.planCode, planCode), eq(schema.subscriptions.status, 'ACTIVE'), gt(schema.subscriptions.currentPeriodEnd, now)))
          .limit(1);
        const from = mine?.from ?? now;
        await this.audit.log({ actorId, action: 'MANUAL_GRANT', targetType: 'USER', targetId: userId, ...(ip ? { ip } : {}), meta: { kind, planCode, months, reason, orderId: order!.id, from: from.toISOString() } });
        return { orderId: order!.id };
      }
      if (kind === 'PASS') {
        const projectId = typeof body.projectId === 'string' ? body.projectId : '';
        const [project] = await tx.select({ id: schema.projects.id, ownerId: schema.projects.ownerId }).from(schema.projects).where(eq(schema.projects.id, projectId));
        if (!project || project.ownerId !== userId) throw fail(404, 'PROJECT_NOT_FOUND', 'У этого пользователя нет такой сборки.');
        const [plan] = await tx.select({ limits: schema.plans.limits }).from(schema.plans).where(eq(schema.plans.code, 'PASS'));
        const days = plan?.limits.passDays ?? 30;
        const [order] = await tx.insert(schema.orders).values({ userId, kind: 'PASS', item: { kind: 'PASS', planCode: 'PASS', projectId, manual: true, reason, byAdmin: actorId }, amountKop: 0, status: 'PAID', provider: 'manual', paidAt: now }).returning({ id: schema.orders.id });
        const [active] = await tx
          .select({ from: schema.entitlements.validFrom, to: schema.entitlements.validTo })
          .from(schema.entitlements)
          .where(and(eq(schema.entitlements.projectId, projectId), eq(schema.entitlements.feature, 'PASS'), gt(schema.entitlements.validTo, now)))
          .orderBy(desc(schema.entitlements.validTo))
          .limit(1);
        const from = active?.to ?? now;
        await tx.insert(schema.entitlements).values({ userId, projectId, feature: 'PASS', validFrom: active?.from ?? now, validTo: new Date(from.getTime() + days * 86_400_000), sourceOrderId: order!.id });
        await this.audit.log({ actorId, action: 'MANUAL_GRANT', targetType: 'USER', targetId: userId, ...(ip ? { ip } : {}), meta: { kind, projectId, days, reason, orderId: order!.id } });
        return { orderId: order!.id };
      }
      throw fail(400, 'INVALID_INPUT', 'Выберите, что начислить: тариф или «Праздник».');
    });
  }
}
