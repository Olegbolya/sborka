import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';

describe('P2.3 · настройка паузы объединения аккаунтов', () => {
  it('по умолчанию и при значении 0 пауза выключена', () => {
    expect(loadApiConfig({}).accountMergePaused).toBe(false);
    expect(loadApiConfig({ ACCOUNT_MERGE_PAUSED: '0' }).accountMergePaused).toBe(false);
  });

  it('значение 1 включает паузу', () => {
    expect(loadApiConfig({ ACCOUNT_MERGE_PAUSED: '1' }).accountMergePaused).toBe(true);
  });

  it.each(['', 'true', '2'])('отклоняет недопустимое значение %j', (value) => {
    expect(() => loadApiConfig({ ACCOUNT_MERGE_PAUSED: value })).toThrow('ACCOUNT_MERGE_PAUSED — 0 или 1');
  });
});
