import { type DynamicModule, Module } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { RedisOptions } from 'bullmq';
import { MEDIA_QUEUE } from '../tokens.js';
import { type ApiConfig } from '../config.js';
import { LocalStorageService } from './storage.js';
import { MediaService } from './media.service.js';
import { MediaController } from './media.controller.js';
import { MEDIA_QUEUE_NAME, type IMediaQueue } from './media-jobs.js';

@Module({})
export class MediaModule {
  static register(config: ApiConfig, queueOverride?: IMediaQueue): DynamicModule {
    return {
      module: MediaModule,
      // ADR-133: the queue of processing is global — the import of the library (admin) hands its files to the same worker.
      global: true,
      // B-26 · PL-30: the photos of the members of a room go through the same upload (RoomMembersService).
      exports: [MEDIA_QUEUE, MediaService],
      controllers: [MediaController],
      providers: [
        MediaService,
        { provide: LocalStorageService, useValue: new LocalStorageService(config.mediaDir) },
        queueOverride
          ? { provide: MEDIA_QUEUE, useValue: queueOverride }
          : {
              provide: MEDIA_QUEUE,
              useFactory: (): IMediaQueue => {
                const url = new URL(config.redisUrl);
                const connection: RedisOptions = {
                  host: url.hostname,
                  port: Number(url.port) || 6379,
                  db: Number(url.pathname.slice(1)) || 0,
                };
                const q = new Queue(MEDIA_QUEUE_NAME, { connection, prefix: 'bk' });
                return {
                  // TS-20, TS-21 · ADR-133: if the antivirus or ffmpeg is missing for a while the job is retried for about a day (the file waits, unserved).
                  add: (name, data) => q.add(name, data, { attempts: 12, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 1000, removeOnFail: 1000 }).then(() => undefined),
                };
              },
            },
      ],
    };
  }
}
