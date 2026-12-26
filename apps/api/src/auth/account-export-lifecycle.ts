import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Logger } from '@blokum/observability';
import { LOGGER } from '../tokens.js';
import type { bindAccountExportRuntime } from './account-export-runtime.js';

export const ACCOUNT_EXPORT_RUNTIME = Symbol('ACCOUNT_EXPORT_RUNTIME');
export type AccountExportRuntime = Awaited<ReturnType<typeof bindAccountExportRuntime>>;

@Injectable()
export class AccountExportLifecycle implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly stop = new AbortController();
  private task?: Promise<void>;

  constructor(
    @Inject(ACCOUNT_EXPORT_RUNTIME) private readonly runtime: Pick<AccountExportRuntime, 'run' | 'runCleanup'>,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    if (this.task || this.stop.signal.aborted) return;
    const signal = this.stop.signal;
    // Both loops share the shutdown signal, but a failed loop doesn't leave
    // its sibling's transaction unawaited during application shutdown.
    const build = this.runtime.run(signal).catch(() => {
      this.logger.error('Background export stopped unexpectedly');
    });
    const cleanup = this.runtime.runCleanup(signal).catch(() => {
      this.logger.error('Background export cleanup stopped unexpectedly');
    });
    this.task = Promise.allSettled([build, cleanup]).then(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    await this.task;
  }
}
