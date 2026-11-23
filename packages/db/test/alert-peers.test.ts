import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminAlertPeers, schema } from '../src/index.js';
import { createTestDb, type TestDb } from './helpers.js';

describe('P0.6 · тревоги во ВКонтакте: кому', () => {
  let t: TestDb;
  let pgSkip = false;
  beforeAll(async () => {
    try {
      t = await createTestDb();
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') { pgSkip = true; return; }
      throw e;
    }
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(({ skip }) => { if (pgSkip) skip(); });

  it('P0.6 · получатели — только действующие администраторы, подключившие тревоги в админке; создатели и модераторы не получают', async () => {
    const make = async (role: 'USER' | 'MODERATOR' | 'ADMIN', status: 'ACTIVE' | 'BLOCKED', peer: string | null) => {
      const [u] = await t.db.insert(schema.users).values({ displayName: role, role, status }).returning();
      if (peer) await t.db.insert(schema.alertRecipients).values({ userId: u!.id, peerId: peer });
      return u!.id;
    };
    expect(await adminAlertPeers(t.db)).toEqual([]);
    await make('ADMIN', 'ACTIVE', '1001');
    await make('ADMIN', 'ACTIVE', null);
    await make('ADMIN', 'BLOCKED', '1002');
    await make('MODERATOR', 'ACTIVE', '1003');
    await make('USER', 'ACTIVE', '1004');
    expect(await adminAlertPeers(t.db)).toEqual(['1001']);
  });

  it('P0.6 · ADR-149 · диалог для сообщений о прохождениях (vk_links) тревог не получает — даже у администратора', async () => {
    const [u] = await t.db.insert(schema.users).values({ displayName: 'Админ', role: 'ADMIN', status: 'ACTIVE' }).returning();
    await t.db.insert(schema.vkLinks).values({ userId: u!.id, peerId: '2001' });
    expect(await adminAlertPeers(t.db)).not.toContain('2001');
  });
});
