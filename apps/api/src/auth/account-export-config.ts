import { posix } from 'node:path';

export type AccountExportStartup = Readonly<{
  root: string;
  // Decimal strings keep the uint64 identity exact and the config JSON-safe.
  slotDev: string;
  slotIno: string;
}>;

function uint64(value: string | undefined, min: bigint, setting: string): string {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,19})$/.test(value)
    || BigInt(value) < min || BigInt(value) > 18_446_744_073_709_551_615n) {
    throw new Error(setting + ' — expected an unsigned decimal filesystem identifier');
  }
  return value;
}

// No filesystem access, provisioning, or process start during config parsing.
export function accountExportStartup(env: NodeJS.ProcessEnv): AccountExportStartup | undefined {
  const enabled = env.ACCOUNT_EXPORT_ENABLED;
  if (enabled === undefined || enabled === '0') return undefined;
  if (enabled !== '1') throw new Error('ACCOUNT_EXPORT_ENABLED — 0 или 1');

  const root = env.ACCOUNT_EXPORT_ROOT;
  if (!root || root.trim() !== root || Array.from(root).some(c => c.charCodeAt(0) < 32)
    || !posix.isAbsolute(root) || posix.resolve(root) !== root || posix.basename(root) !== 'account-exports') {
    throw new Error('ACCOUNT_EXPORT_ROOT — expected an absolute canonical private export directory');
  }
  return {
    root,
    slotDev: uint64(env.ACCOUNT_EXPORT_SLOT_DEV, 0n, 'ACCOUNT_EXPORT_SLOT_DEV'),
    slotIno: uint64(env.ACCOUNT_EXPORT_SLOT_INO, 1n, 'ACCOUNT_EXPORT_SLOT_INO'),
  };
}
