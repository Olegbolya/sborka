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
    @Inject(ACCOUNT_EXPORT_RUNTIME) private readonly runtime: AccountExportRuntime,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    if (this.task || this.stop.signal.aborted) return;
    this.task = this.runtime.run(this.stop.signal).then(() => undefined, () => {
      this.logger.error('Background export stopped unexpectedly');
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    await this.task;
  }
}
