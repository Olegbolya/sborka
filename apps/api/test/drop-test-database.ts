/** Drop only a generated test database, without terminating its sessions. */
export async function dropTestDatabase(
  name: string,
  query: (sql: string) => Promise<unknown>,
  wait: () => Promise<unknown> = () => new Promise((resolve) => setTimeout(resolve, 250)),
): Promise<void> {
  if (!/^blokum_t_[A-Za-z0-9_-]{12}$/.test(name)) throw new Error('Expected a generated test database name');
  // Pool shutdown can resolve while a socket is still disconnecting. A normal
  // DROP waits by retrying object_in_use; forcing teardown can send 57P01 to it.
  for (let attempt = 0; ; attempt++) {
    try {
      await query(`DROP DATABASE IF EXISTS "${name}"`);
      return;
    } catch (error) {
      if (attempt >= 20 || (error as { code?: string } | null)?.code !== '55006') throw error;
      await wait();
    }
  }
}
