import { createRequire } from 'node:module';
import path from 'node:path';

type PgClient = {
  connect(): Promise<void>;
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
};

/**
 * Подписка владельцу сборки напрямую в базе e2e: тест проверяет лимит сборки (например, 50 стартов),
 * а не месячный лимит тарифа «Старт», поэтому у владельца действует платный тариф.
 */
export async function subscribeOwner(projectId: string, planCode = 'PLUS'): Promise<void> {
  const requireFromDb = createRequire(path.resolve(process.cwd(), 'packages/db/package.json'));
  const { Client } = requireFromDb('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new Client({ connectionString: process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test' });
  await client.connect();
  try {
    const owner = await client.query('SELECT owner_id FROM projects WHERE id = $1', [projectId]);
    const userId = owner.rows[0]?.owner_id;
    if (typeof userId !== 'string') throw new Error(`Не найден владелец сборки ${projectId}`);
    await client.query(
      `INSERT INTO subscriptions (id, user_id, plan_code, period, status, current_period_start, current_period_end)
       VALUES (gen_random_uuid()::text, $1, $2, 'MONTH', 'ACTIVE', now() - interval '1 day', now() + interval '29 days')`,
      [userId, planCode],
    );
  } finally {
    await client.end();
  }
}

/** ADR-126 · подписки человека напрямую в базе e2e: `[тариф, начало, конец]` в днях от сейчас (очередь — начало в будущем). */
export async function setSubscriptions(userId: string, rows: Array<[string, number, number]>): Promise<void> {
  const requireFromDb = createRequire(path.resolve(process.cwd(), 'packages/db/package.json'));
  const { Client } = requireFromDb('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new Client({ connectionString: process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test' });
  await client.connect();
  try {
    for (const [planCode, from, to] of rows) {
      await client.query(
        `INSERT INTO subscriptions (id, user_id, plan_code, period, status, current_period_start, current_period_end)
         VALUES (gen_random_uuid()::text, $1, $2, 'MONTH', 'ACTIVE', now() + make_interval(days => $3::int), now() + make_interval(days => $4::int))`,
        [userId, planCode, from, to],
      );
    }
  } finally {
    await client.end();
  }
}

/**
 * AD-05 · оплаченный через Робокассу заказ «Автор» на месяц и подписка по нему — напрямую в базе e2e (как после настоящей оплаты),
 * чтобы проверить действия администратора с оплаченным заказом. Возвращает номер заказа.
 */
export async function paidOrder(userId: string): Promise<string> {
  const requireFromDb = createRequire(path.resolve(process.cwd(), 'packages/db/package.json'));
  const { Client } = requireFromDb('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new Client({ connectionString: process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test' });
  await client.connect();
  try {
    const order = await client.query(
      // The receipt is marked issued, as Robokassa issues it itself: the filter «Только без чека» of other tests stays empty.
      `INSERT INTO orders (id, user_id, kind, item, amount_kop, status, provider, provider_payment_id, paid_at, receipt)
       VALUES (gen_random_uuid()::text, $1, 'SUBSCRIPTION', '{"kind":"SUBSCRIPTION","planCode":"AUTHOR","period":"MONTH"}'::jsonb, 19900, 'PAID', 'robokassa', $2, now(), jsonb_build_object('issuedAt', now()::text))
       RETURNING id`,
      [userId, String(Date.now())],
    );
    await client.query(
      `INSERT INTO subscriptions (id, user_id, plan_code, period, status, current_period_start, current_period_end)
       VALUES (gen_random_uuid()::text, $1, 'AUTHOR', 'MONTH', 'ACTIVE', now() - interval '1 hour', now() + interval '30 days')`,
      [userId],
    );
    return order.rows[0]!.id as string;
  } finally {
    await client.end();
  }
}
