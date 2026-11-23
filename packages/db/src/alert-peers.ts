import { and, eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { users } from './schema/users.js';
import { vkLinks } from './schema/moderation.js';

/**
 * Решение владельца 23.11.2026: тревоги сервера — сообщением во ВКонтакте только администраторам. Получатели — диалоги с
 * сообществом тех администраторов, которые подключили ВКонтакте в «Настройках» (таблица `vk_links`); заблокированные не получают.
 */
export async function adminAlertPeers(db: Db): Promise<string[]> {
  const rows = await db
    .select({ peerId: vkLinks.peerId })
    .from(vkLinks)
    .innerJoin(users, eq(users.id, vkLinks.userId))
    .where(and(eq(users.role, 'ADMIN'), eq(users.status, 'ACTIVE')));
  return [...new Set(rows.map((r) => r.peerId))];
}
