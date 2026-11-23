import { and, eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { users } from './schema/users.js';
import { alertRecipients } from './schema/moderation.js';

/**
 * Решение владельца 23.11.2026 (ADR-147, ADR-149): тревоги сервера — сообщением во ВКонтакте только администраторам. Получатели —
 * диалоги, которые администратор подключил в админке («Состояние» → «Тревоги во ВКонтакте», таблица `alert_recipients`).
 * Диалог для сообщений о прохождениях (`vk_links`) тревог не получает; снятый с роли или заблокированный — тоже.
 */
export async function adminAlertPeers(db: Db): Promise<string[]> {
  const rows = await db
    .select({ peerId: alertRecipients.peerId })
    .from(alertRecipients)
    .innerJoin(users, eq(users.id, alertRecipients.userId))
    .where(and(eq(users.role, 'ADMIN'), eq(users.status, 'ACTIVE')));
  return [...new Set(rows.map((r) => r.peerId))];
}
