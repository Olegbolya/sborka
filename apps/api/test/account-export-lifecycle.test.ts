import { createLogger } from '@blokum/observability';
import { expect, it, vi } from 'vitest';
import { AccountExportLifecycle, type AccountExportRuntime } from '../src/auth/account-export-lifecycle.js';

it('запускает подготовку и уборку один раз и ждёт обе при остановке', async () => {
  let finishBuild!: () => void;
  let finishCleanup!: () => void;
  const build = new Promise<null>((resolve) => { finishBuild = () => resolve(null); });
  const clean = new Promise<null>((resolve) => { finishCleanup = () => resolve(null); });
  const run = vi.fn<AccountExportRuntime['run']>(() => build);
  const runCleanup = vi.fn<AccountExportRuntime['runCleanup']>(() => clean);
  const life = new AccountExportLifecycle({ run, runCleanup }, createLogger({ service: 'export-test', version: 'test' }));
  life.onApplicationBootstrap();
  life.onApplicationBootstrap();
  expect(run).toHaveBeenCalledOnce();
  expect(runCleanup).toHaveBeenCalledOnce();
  const signal = run.mock.calls[0]![0];
  expect(runCleanup).toHaveBeenCalledWith(signal);
  expect(signal.aborted).toBe(false);

  let done = false;
  const shutdown = life.onModuleDestroy().then(() => { done = true; });
  expect(signal.aborted).toBe(true);
  finishBuild();
  await build;
  expect(done).toBe(false);
  finishCleanup();
  await shutdown;
  life.onApplicationBootstrap();
  expect(run).toHaveBeenCalledOnce();
  expect(runCleanup).toHaveBeenCalledOnce();
});
