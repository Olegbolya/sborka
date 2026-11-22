'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { errorText, isApiError } from '../../lib/api-browser';
import { type AddonRow, type BillingState, type OrderRow, ORDER_STATUS_LABEL, dateRu, loadAddons, loadBilling, loadOrders, rub } from '../../lib/billing';

const planName = (o: OrderRow, addons: AddonRow[]): string =>
  o.kind === 'PASS' ? 'Пропуск «Праздник»' : o.kind === 'ADDON' ? (addons.find((a) => a.code === o.item.addon)?.title ?? 'Дополнительная покупка') : `${o.planTitle ? `Тариф «${o.planTitle}»` : 'Подписка'} ${o.item.period === 'YEAR' ? 'на год' : 'на месяц'}`;

const mb = (bytes: number): string => `${Math.ceil(bytes / 1024 / 1024)} МБ`;

/** Строка расхода: «12 из 100», на 80 % и больше — с пометкой, чтобы подойти к границе не вслепую. */
function UsageLine({ label, used, limit, format = String }: { label: string; used: number; limit: number; format?: (n: number) => string }) {
  // ADR-141 · the tariff «Админ» has no limit: the number that stands for it is not shown.
  if (limit >= Number.MAX_SAFE_INTEGER) return <>{label}: <strong>{format(used)}</strong> — без ограничения</>;
  const share = limit > 0 ? used / limit : 0;
  return (
    <>
      {label}: <strong>{format(used)}</strong> из {format(limit)}
      {share >= 1 ? ' — лимит исчерпан' : share >= 0.8 ? ' — осталось меньше 20 %' : ''}
      <span aria-hidden="true" style={{ display: 'block', height: 6, borderRadius: 3, background: 'var(--lp-line, rgba(127,127,127,.25))', marginTop: 4, maxWidth: 320 }}>
        <span style={{ display: 'block', height: '100%', width: `${Math.min(100, Math.round(share * 100))}%`, borderRadius: 3, background: share >= 0.8 ? '#d97706' : 'var(--accent, #e8572a)' }} />
      </span>
    </>
  );
}

/** P7.6 · «Тариф и оплата»: что действует сейчас, до какого числа, заказы; после возврата с оплаты ждёт подтверждения от платёжного сервиса. */
export function BillingSummary() {
  const params = useSearchParams();
  const returned = params.get('order');
  const [state, setState] = useState<BillingState | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [addons, setAddons] = useState<AddonRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [anonymous, setAnonymous] = useState(false);

  useEffect(() => {
    let stop = false;
    let tries = 0;
    const load = async () => {
      try {
        const [s, o, a] = await Promise.all([loadBilling(), loadOrders(), loadAddons().catch(() => [] as AddonRow[])]);
        if (stop) return;
        setState(s);
        setOrders(o);
        setAddons(a);
        // Платёжный сервис сообщает об оплате с задержкой: после возврата с оплаты ещё несколько раз перечитываем.
        const waiting = returned && o.find((x) => x.id === returned)?.status === 'PENDING';
        if (waiting && tries++ < 10) setTimeout(() => void load(), 3000);
      } catch (e) {
        if (isApiError(e) && e.status === 401) setAnonymous(true);
        else setError(errorText(e));
      }
    };
    void load();
    return () => {
      stop = true;
    };
  }, [returned]);

  if (anonymous) {
    return (
      <p className="lp-note">
        Чтобы увидеть тариф и заказы, <a href="/login">войдите</a>.
      </p>
    );
  }
  if (error) return <p className="lp-note" role="alert">{error}</p>;
  if (!state) return <p className="lp-note" role="status">Загрузка…</p>;

  const sub = state.subscription;
  const active = sub && (sub.status === 'ACTIVE' || sub.status === 'TRIAL') && new Date(sub.currentPeriodEnd) > new Date();
  const returnedOrder = returned ? orders.find((o) => o.id === returned) : undefined;

  return (
    <div data-testid="billing-summary">
      {returnedOrder?.status === 'PAID' && <p className="lp-note" role="status">Оплата прошла, спасибо! Тариф уже включён.</p>}
      {returnedOrder?.status === 'PENDING' && <p className="lp-note" role="status">Ждём подтверждения оплаты от платёжного сервиса — обычно это несколько секунд.</p>}
      {returnedOrder?.status === 'CANCELED' && <p className="lp-note" role="status">Оплата не прошла. Деньги не списаны — можно попробовать ещё раз.</p>}
      <p>
        Сейчас у вас тариф <strong>«{state.plan.title}»</strong>
        {active && sub ? (
          <>
            {' '}
            до {dateRu(sub.currentPeriodEnd)}
            {sub.trial ? ' (пробный период, ничего не списывается).' : ''}
          </>
        ) : (
          '.'
        )}
      </p>
      {state.queued.length > 0 && (
        <p data-testid="billing-queued">
          {state.queued.map((q, i) => (
            <span key={`${q.planCode}-${q.start}`}>
              {i === 0 ? 'Затем' : ', затем'} тариф <strong>«{q.title}»</strong> с {dateRu(q.start)} до {dateRu(q.end)}
            </span>
          ))}
          {' '}Купленные тарифы идут друг за другом, ни один оплаченный день не пропадает.
        </p>
      )}
      {active && sub && !sub.trial && <p className="lp-note">Продление — вручную: когда срок подойдёт к концу, мы напомним, а вы нажмёте «Оплатить» на карточке тарифа. Автоматических списаний нет.</p>}
      <h2 className="lp-h2">Расход лимитов</h2>
      <ul className="lp-plan-list" data-testid="billing-usage">
        <li>
          <UsageLine label="Прохождения в этом месяце" used={state.usage.completions} limit={state.usage.completionsLimit} />
        </li>
        <li>
          <UsageLine label="Место под файлы" used={state.usage.storageBytes} limit={state.usage.storageLimit} format={mb} />
        </li>
      </ul>
      {state.passes.length > 0 && (
        <>
          <h2 className="lp-h2">Пропуска «Праздник»</h2>
          <ul className="lp-plan-list" data-testid="billing-passes">
            {state.passes.map((p) => (
              <li key={p.projectId}>
                <a href={`/cabinet/projects/${p.projectId}`}>{p.title}</a> — действует до {dateRu(p.validTo)}
              </li>
            ))}
          </ul>
        </>
      )}
      {orders.length > 0 && (
        <>
          <h2 className="lp-h2">Заказы</h2>
          <ul className="lp-plan-list">
            {orders.map((o) => (
              <li key={o.id}>
                {dateRu(o.createdAt)} — {planName(o, addons)}, {rub(o.amountKop)}: {ORDER_STATUS_LABEL[o.status]}{o.receipt ? `; ${o.receipt}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
