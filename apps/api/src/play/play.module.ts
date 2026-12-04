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
import { RoomStateService } from '../rooms/room-state.service.js';
import { RoomsService } from '../rooms/rooms.service.js';

@Module({})
export class PlayModule {
  static register(config: ApiConfig, captchaFetch?: typeof fetch): DynamicModule {
    const captcha: PlayCaptcha | null = config.smartCaptcha ? new YandexSmartCaptcha(config.smartCaptcha.clientKey, config.smartCaptcha.serverKey, captchaFetch) : null;
    return {
      module: PlayModule,
      controllers: [PlayController, RoomsController, ProjectRoomsController],
      providers: [PlayService, PlaySessionsService, RoomsService, RoomStateService, RoomMembersService, PassageNoticesService, ScheduleNoticesService, { provide: API_CONFIG, useValue: config }, { provide: PLAY_CAPTCHA, useValue: captcha }, { provide: LocalStorageService, useValue: new LocalStorageService(config.mediaDir) }],
      exports: [PlayService, PassageNoticesService, ScheduleNoticesService],
    };
  }
}
