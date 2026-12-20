import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';

describe('Явное включение конфигурации фоновой выгрузки', () => {
  const valid = {
    ACCOUNT_EXPORT_ENABLED: '1',
    ACCOUNT_EXPORT_ROOT: '/srv/private/account-exports',
    ACCOUNT_EXPORT_SLOT_DEV: '0',
    ACCOUNT_EXPORT_SLOT_INO: '18446744073709551615',
  };

  it('по умолчанию и при 0 не открывает даже заданное хранилище', () => {
    expect(loadApiConfig({}).accountExport).toBeUndefined();
    expect(loadApiConfig({ ...valid, ACCOUNT_EXPORT_ENABLED: '0', ACCOUNT_EXPORT_ROOT: 'ignored' }).accountExport).toBeUndefined();
  });

  it('сохраняет точный uint64 в явной конфигурации', () => {
    expect(loadApiConfig(valid).accountExport).toEqual({
      root: valid.ACCOUNT_EXPORT_ROOT, slotDev: '0', slotIno: '18446744073709551615',
    });
  });

  it.each(['', 'true', '2', ' 1'])('отклоняет значение переключателя %j', (flag) => {
    expect(() => loadApiConfig({ ...valid, ACCOUNT_EXPORT_ENABLED: flag })).toThrow('ACCOUNT_EXPORT_ENABLED');
  });

  it.each(['account-exports', '/srv/../account-exports', '/srv/account-exports/', '/srv/public', '/srv/\n/account-exports'])
  ('отклоняет неверный путь %j', root => {
    expect(() => loadApiConfig({ ...valid, ACCOUNT_EXPORT_ROOT: root })).toThrow('ACCOUNT_EXPORT_ROOT');
  });

  it.each([undefined, '0', '01', '-1', '18446744073709551616', '1e3'])
  ('отклоняет неверный inode %j', inode => {
    expect(() => loadApiConfig({ ...valid, ACCOUNT_EXPORT_SLOT_INO: inode })).toThrow('ACCOUNT_EXPORT_SLOT_INO');
  });
});
