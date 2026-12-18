import { describe, expect, it, vi } from 'vitest';
import { dropTestDatabase } from './drop-test-database.js';

const NAME = 'blokum_t_123456789abc';
const busy = Object.assign(new Error('test database is still in use'), { code: '55006' });
const noWait = () => vi.fn(() => Promise.resolve());

describe('isolated PostgreSQL teardown', () => {
  it('waits for connections to drain and never forces their termination', async () => {
    const query = vi.fn<(sql: string) => Promise<unknown>>()
      .mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValue(undefined);
    const wait = noWait();
    await dropTestDatabase(NAME, query, wait);
    expect(query.mock.calls).toEqual(Array.from({ length: 3 }, () => [`DROP DATABASE IF EXISTS "${NAME}"`]));
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('fails on a leaked connection after the bounded wait', async () => {
    const query = vi.fn(() => Promise.reject(busy));
    const wait = noWait();
    await expect(dropTestDatabase(NAME, query, wait)).rejects.toBe(busy);
    expect(query).toHaveBeenCalledTimes(21);
    expect(wait).toHaveBeenCalledTimes(20);
  });

  it('does not catch or retry other failures', async () => {
    const fatal = Object.assign(new Error('connection terminated'), { code: '57P01' });
    const query = vi.fn(() => Promise.reject(fatal));
    const wait = noWait();
    await expect(dropTestDatabase(NAME, query, wait)).rejects.toBe(fatal);
    expect(query).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('rejects any database outside the generated naming convention', async () => {
    const query = vi.fn(() => Promise.resolve());
    await expect(dropTestDatabase('blokum_test', query)).rejects.toThrow('Expected a generated test database name');
    expect(query).not.toHaveBeenCalled();
  });
});
