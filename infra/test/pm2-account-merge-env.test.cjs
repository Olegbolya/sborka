// Synthetic regression: configuration assembly only, never runs PM2 or deploy.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

test('an unchanged release config reads each explicit merge pause setting', () => {
  const root = mkdtempSync(join(tmpdir(), 'export-pm2-env-'));
  const shared = join(root, 'shared');
  const envFile = join(shared, '.env.prod');
  const source = readFileSync(join(__dirname, '../pm2/ecosystem.config.cjs'), 'utf8');
  try {
    mkdirSync(shared);
    for (const value of ['1', '0', '1']) {
      writeFileSync(envFile, `ACCOUNT_MERGE_PAUSED="${value}"\n`, { mode: 0o600 });
      const common = { BLOKUM_ROOT: root, APP_VERSION: 'unchanged-test-revision', ACCOUNT_MERGE_PAUSED: value === '1' ? '0' : '1' };
      const module = { exports: {} };
      runInNewContext(source, { module, process: { env: common }, require });
      const api = module.exports.apps.find((app) => app.name === 'blokum-api');
      assert.ok(api);
      assert.equal(api.env.ACCOUNT_MERGE_PAUSED, value);
      assert.equal(api.env.APP_VERSION, 'unchanged-test-revision');
      const observed = execFileSync(process.execPath,
        [...api.node_args, '-p', 'process.env.ACCOUNT_MERGE_PAUSED'],
        { encoding: 'utf8', env: { ...common, ...api.env } }).trim();
      assert.equal(observed, value);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
