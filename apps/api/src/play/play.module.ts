import { type DynamicModule, Module } from '@nestjs/common';
import { type ApiConfig } from '../config.js';
import { LocalStorageService } from '../media/storage.js';
import { API_CONFIG } from '../tokens.js';
import { PlayController } from './play.controller.js';
import { PassageNoticesService } from './passage-notices.service.js';
import { ScheduleNoticesService } from './schedule-notices.service.js';
import { PlaySessionsService } from './play-sessions.service.js';
import { PlayService } from './play.service.js';
import { PLAY_CAPTCHA, type PlayCaptcha, YandexSmartCaptcha } from './smart-captcha.js';
import { ProjectRoomsController, RoomsController } from '../rooms/rooms.controller.js';
import { RoomMembersService } from '../rooms/room-members.service.js';
import { RoomDrawService } from '../rooms/room-draw.service.js';
import { RoomRolesService } from '../rooms/room-roles.service.js';
import { RoomKeysService } from '../rooms/room-keys.service.js';
import { RoomExportService } from '../rooms/room-export.service.js';
import { RoomLogService } from '../rooms/room-log.service.js';
import { RoomTasksService } from '../rooms/room-tasks.service.js';
import { RoomFeedService } from '../rooms/room-feed.service.js';
import { RoomVotesService } from '../rooms/room-votes.service.js';
import { RoomStateService } from '../rooms/room-state.service.js';
import { RoomsService } from '../rooms/rooms.service.js';
import { RoomRulesService } from '../rooms/room-rules.service.js';
import { Queue, type RedisOptions } from 'bullmq';
import { ROOM_SCHEDULE_JOB, ROOM_SCHEDULE_QUEUE, type RoomJobData, type RoomJobSink, roomJobId } from '@blokum/db';
import type { Logger } from '@blokum/observability';
import { LOGGER, ROOM_SCHEDULE } from '../tokens.js';

/** TR-19 · the queue of the jobs of time of the rooms; it connects to Redis only when the first job is put. */
function roomScheduleQueue(config: ApiConfig): RoomJobSink {
  let queue: Queue<RoomJobData> | null = null;
  return async (jobs) => {
    if (jobs.length === 0) return;
    if (!queue) {
      const url = new URL(config.redisUrl);
      const connection: RedisOptions = { host: url.hostname, port: Number(url.port) || 6379, db: Number(url.pathname.slice(1)) || 0 };
      queue = new Queue<RoomJobData>(ROOM_SCHEDULE_QUEUE, { connection, prefix: 'bk' });
    }
    for (const job of jobs) {
      await queue.add(ROOM_SCHEDULE_JOB, job, { jobId: roomJobId(job), delay: Math.max(0, job.at - Date.now()), attempts: 5, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000, removeOnFail: 1000 });
    }
  };
}

@Module({})
export class PlayModule {
  static register(config: ApiConfig, captchaFetch: typeof fetch | undefined, rooms: { logger: Logger; schedule?: RoomJobSink }): DynamicModule {
    const captcha: PlayCaptcha | null = config.smartCaptcha ? new YandexSmartCaptcha(config.smartCaptcha.clientKey, config.smartCaptcha.serverKey, captchaFetch) : null;
    return {
      module: PlayModule,
      controllers: [PlayController, RoomsController, ProjectRoomsController],
      providers: [PlayService, PlaySessionsService, RoomsService, RoomStateService, RoomMembersService, RoomFeedService, RoomDrawService, RoomRolesService, RoomTasksService, RoomKeysService, RoomLogService, RoomExportService, RoomVotesService, RoomRulesService, { provide: ROOM_SCHEDULE, useValue: rooms.schedule ?? roomScheduleQueue(config) }, { provide: LOGGER, useValue: rooms.logger }, PassageNoticesService, ScheduleNoticesService, { provide: API_CONFIG, useValue: config }, { provide: PLAY_CAPTCHA, useValue: captcha }, { provide: LocalStorageService, useValue: new LocalStorageService(config.mediaDir) }],
      exports: [PlayService, PassageNoticesService, ScheduleNoticesService],
    };
  }
}
