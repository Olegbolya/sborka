import { BadRequestException, Controller, Delete, Get, Headers, HttpCode, Inject, Ip, Param, Post, Query, Body, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { CurrentUser, Public } from '../auth/decorators.js';
import type { RequestUser } from '../auth/session.service.js';
import { type ApiConfig } from '../config.js';
import { PRINT_LAYOUTS, type PrintLayout } from '../projects/qr-render.js';
import { API_CONFIG } from '../tokens.js';
import { AVATAR_MAX_BYTES, RoomMembersService } from './room-members.service.js';
import { RoomDrawService } from './room-draw.service.js';
import { RoomRolesService } from './room-roles.service.js';
import { RoomKeysService } from './room-keys.service.js';
import { RoomExportService } from './room-export.service.js';
import { RoomLogService } from './room-log.service.js';
import { RoomTasksService } from './room-tasks.service.js';
import { RoomVotesService } from './room-votes.service.js';
import { RoomFeedService } from './room-feed.service.js';
import { RoomStateService } from './room-state.service.js';
import { ROOM_COOKIE_MAX_AGE_S, RoomsService, roomCookieName, roomCookiePath } from './rooms.service.js';

/** PL-30 · a photo of a card: private (members of the room only), changes its address when it changes. */
async function sendPhoto(res: Response, file: { path: string; mime: string }): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    res.sendFile(file.path, { headers: { 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }, dotfiles: 'allow' }, (err?: Error & { code?: string }) => {
      if (!err || res.headersSent || err.code === 'ECONNABORTED') return resolve();
      reject(err);
    });
  });
}

function cookieOf(req: Request, name: string): string | undefined {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // A broken cookie is nobody's key: the page treats the browser as not a member.
      return undefined;
    }
  }
  return undefined;
}

/** PL-27, PL-29 · the side of the members: `/g/{code}` asks here. No account; the member is the key in the cookie of the room. */
@Public()
@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly rooms: RoomsService,
    private readonly roomState: RoomStateService,
    private readonly roomMembers: RoomMembersService,
    private readonly roomFeed: RoomFeedService,
    private readonly roomVotes: RoomVotesService,
    private readonly roomTasks: RoomTasksService,
    private readonly roomLog: RoomLogService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  /** The page of the room; for a member it is also the poll that keeps it «в сети» (PL-29). */
  @Get(':code')
  view(@Param('code') code: string, @Req() req: Request) {
    return this.rooms.view(code, cookieOf(req, roomCookieName(code)));
  }

  /** B-20 · the text of the consent of a member of this room. */
  @Get(':code/consent')
  consent(@Param('code') code: string) {
    return this.rooms.consent(code);
  }

  /** PL-27 · «Войти в игру»: a nick and the consent; the same browser comes back as the same member. */
  @Post(':code/join')
  @HttpCode(200)
  async join(@Param('code') code: string, @Body() body: Parameters<RoomsService['join']>[1], @Req() req: Request, @Res({ passthrough: true }) res: Response, @Ip() ip: string) {
    const { view, key, unlock } = await this.rooms.join(code, body ?? {}, cookieOf(req, roomCookieName(code)), ip);
    if (key) res.setHeader('Set-Cookie', `${roomCookieName(code)}=${key}; Path=${roomCookiePath(code)}; HttpOnly; SameSite=Lax; Max-Age=${ROOM_COOKIE_MAX_AGE_S}${this.secure() ? '; Secure' : ''}`);
    return unlock ? { ...view, unlock } : view;
  }

  /** PL-29 · «Покинуть игру». */
  @Post(':code/leave')
  @HttpCode(200)
  leave(@Param('code') code: string, @Req() req: Request) {
    return this.rooms.leave(code, cookieOf(req, roomCookieName(code)));
  }

  /** PL-28 · what changed in the room after the event `since`, as this member may see it; a private answer kept for a second. */
  @Get(':code/state')
  async state(@Param('code') code: string, @Query('since') since: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const answer = await this.roomState.state(code, cookieOf(req, roomCookieName(code)), since);
    res.setHeader('Cache-Control', 'private, max-age=1');
    return answer;
  }

  /** PL-28, VR-05 · a rule of the member's passage changes a room variable: only the place of the action is sent. */
  @Post(':code/act')
  @HttpCode(200)
  act(@Param('code') code: string, @Body() body: { ruleId?: unknown; path?: unknown }, @Req() req: Request) {
    return this.roomState.act(code, cookieOf(req, roomCookieName(code)), body ?? {});
  }

  /** B-27 · a message to the feed or to one member; the others get it with their next poll of `state`. */
  @Post(':code/messages')
  @HttpCode(200)
  sendMessage(@Param('code') code: string, @Body() body: { text?: unknown; to?: unknown; replyTo?: unknown; asService?: unknown }, @Req() req: Request) {
    return this.roomFeed.send(code, cookieOf(req, roomCookieName(code)), body ?? {});
  }

  /** B-27 · the author deletes the own message. */
  @Delete(':code/messages/:seq')
  deleteMessage(@Param('code') code: string, @Param('seq') seq: string, @Req() req: Request) {
    return this.roomFeed.remove(code, cookieOf(req, roomCookieName(code)), seq);
  }

  /** B-27 · «Пожаловаться» on a message of another member: it goes to the queue of moderation. */
  @Post(':code/messages/:seq/report')
  @HttpCode(200)
  reportMessage(@Param('code') code: string, @Param('seq') seq: string, @Body() body: { category?: unknown }, @Req() req: Request, @Ip() ip: string) {
    return this.roomFeed.report(code, cookieOf(req, roomCookieName(code)), seq, body ?? {}, ip);
  }

  /** B-28 · a member gives the one ballot of a vote; the answer is the vote as they see it. */
  @Post(':code/votes/:voteId/ballot')
  @HttpCode(200)
  castVote(@Param('code') code: string, @Param('voteId') voteId: string, @Body() body: { candidateId?: unknown }, @Req() req: Request) {
    return this.roomVotes.cast(code, cookieOf(req, roomCookieName(code)), voteId, body ?? {});
  }

  /** AC-25 · a member marks their own task done (if the task allows it); the answer is the task. */
  @Post(':code/tasks/:taskId/complete')
  @HttpCode(200)
  completeTask(@Param('code') code: string, @Param('taskId') taskId: string, @Req() req: Request) {
    return this.roomTasks.complete(code, cookieOf(req, roomCookieName(code)), taskId);
  }

  /** B-29 · the journal of the game for a member the block «Журнал» lets read it (403 for anybody else). */
  @Get(':code/log')
  log(@Param('code') code: string, @Query('type') type: string | undefined, @Query('limit') limit: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.roomLog.forMember(code, cookieOf(req, roomCookieName(code)), { type, limit });
  }

  /** PL-28 · the project of the room for its member: the version of the game, without the key of answers. */
  @Get(':code/play')
  play(@Param('code') code: string, @Req() req: Request, @Res({ passthrough: true }) res: Response, @Headers('x-play-unlock') unlock: string | undefined, @Headers('x-play-age') age: string | undefined) {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.roomState.playOf(code, cookieOf(req, roomCookieName(code)), { unlock, age18: age === '1' });
  }

  /** PL-30 · a member opened another member's card: the event «просмотр профиля». */
  @Post(':code/profile-view')
  @HttpCode(200)
  profileView(@Param('code') code: string, @Body() body: { memberId?: unknown }, @Req() req: Request) {
    return this.roomMembers.profileView(code, cookieOf(req, roomCookieName(code)), body ?? {});
  }

  /** PL-30 · the member's own photo: the usual upload of media with its checks. */
  @Post(':code/avatar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: AVATAR_MAX_BYTES } }))
  setAvatar(@Param('code') code: string, @UploadedFile() file: Express.Multer.File | undefined, @Req() req: Request) {
    if (!file?.buffer?.length) throw new BadRequestException({ error: { code: 'FILE_MISSING', message: 'Выберите фото.' } });
    return this.roomMembers.setAvatar(code, cookieOf(req, roomCookieName(code)), file.buffer);
  }

  /** PL-30 · «Убрать фото»: the card shows the initials again. */
  @Delete(':code/avatar')
  removeAvatar(@Param('code') code: string, @Req() req: Request) {
    return this.roomMembers.setAvatar(code, cookieOf(req, roomCookieName(code)), null);
  }

  /** PL-30 · the photo on a card, for the members of this room. */
  @Get(':code/members/:memberId/avatar')
  async avatar(@Param('code') code: string, @Param('memberId') memberId: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await sendPhoto(res, await this.roomMembers.avatarForMember(code, cookieOf(req, roomCookieName(code)), memberId));
  }

  private secure(): boolean {
    return this.config.webUrl.startsWith('https://') || process.env.NODE_ENV === 'production';
  }
}

/** PL-27 · the organizer's side: start, watch the counter, the address and its QR, end the game. */
@Controller('projects/:projectId/rooms')
export class ProjectRoomsController {
  constructor(
    private readonly rooms: RoomsService,
    private readonly roomState: RoomStateService,
    private readonly roomMembers: RoomMembersService,
    private readonly roomDraw: RoomDrawService,
    private readonly roomRoles: RoomRolesService,
    private readonly roomVotes: RoomVotesService,
    private readonly roomTasks: RoomTasksService,
    private readonly roomKeys: RoomKeysService,
    private readonly roomFeed: RoomFeedService,
    private readonly roomLog: RoomLogService,
    private readonly roomExport: RoomExportService,
  ) {}

  /** D-25 · the results of the game: CSV (UTF-8 with BOM) or XLSX, as the answers (D-06). */
  @Get(':code/export.csv')
  async exportCsv(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const file = await this.roomExport.build(user.id, projectId, code, 'csv');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="igra-${code}.csv"`);
    res.end(file);
  }

  @Get(':code/export.xlsx')
  async exportXlsx(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const file = await this.roomExport.build(user.id, projectId, code, 'xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="igra-${code}.xlsx"`);
    res.end(file);
  }

  /** D-23 · the archive of events and entries (simultaneous entries marked), with the stage of the game. */
  @Get(':code/archive')
  archive(@Param('projectId') projectId: string, @Param('code') code: string, @Query('type') type: string | undefined, @Query('limit') limit: string | undefined, @CurrentUser() user: RequestUser) {
    return this.roomLog.archive(user.id, projectId, code, { type, limit });
  }

  /** D-23 · the stage of the game: a name the members see, or empty to clear it. */
  @Post(':code/stage')
  @HttpCode(200)
  stage(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { stage?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomLog.setStage(user.id, projectId, code, body ?? {});
  }

  /** D-24 · the keys of the service members: who holds which, since when; and who may be blocked. */
  @Get(':code/keys')
  keys(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomKeys.panel(user.id, projectId, code);
  }

  /** D-24 · give the key of a service member to a player. */
  @Post(':code/keys')
  @HttpCode(200)
  issueKey(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { serviceId?: unknown; memberId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomKeys.issue(user.id, projectId, code, body ?? {});
  }

  /** D-24 · take a key back. */
  @Post(':code/keys/:keyId/revoke')
  @HttpCode(200)
  revokeKey(@Param('projectId') projectId: string, @Param('code') code: string, @Param('keyId') keyId: string, @CurrentUser() user: RequestUser) {
    return this.roomKeys.revoke(user.id, projectId, code, keyId);
  }

  /** D-23, D-24 · close or open the entrance for a player, a key holder too. */
  @Post(':code/member-block')
  @HttpCode(200)
  blockMember(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { memberId?: unknown; blocked?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomKeys.block(user.id, projectId, code, body ?? {});
  }

  /** D-23 · a message in the name of a service member, from the panel of the game. */
  @Post(':code/say')
  @HttpCode(200)
  say(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { serviceId?: unknown; text?: unknown; to?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomFeed.sayAs(user.id, projectId, code, body ?? {});
  }

  /** B-28, D-23 · the blocks of votes, the votes of the game and the journal of the ballots (who voted for whom — for the organizer only). */
  @Get(':code/votes')
  votes(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomVotes.panel(user.id, projectId, code);
  }

  /** B-28 · «Начать голосование» from a block of the game. */
  @Post(':code/votes')
  @HttpCode(200)
  openVote(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { blockId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomVotes.open(user.id, projectId, code, body ?? {});
  }

  /** D-23 · «Закрыть голосование» by hand. */
  @Post(':code/votes/:voteId/close')
  @HttpCode(200)
  closeVote(@Param('projectId') projectId: string, @Param('code') code: string, @Param('voteId') voteId: string, @CurrentUser() user: RequestUser) {
    return this.roomVotes.close(user.id, projectId, code, voteId);
  }

  /** PL-31, D-23 · the ballot of a service member, given by the organizer and marked so in the journal. */
  @Post(':code/votes/:voteId/service-ballot')
  @HttpCode(200)
  serviceBallot(@Param('projectId') projectId: string, @Param('code') code: string, @Param('voteId') voteId: string, @Body() body: { voterId?: unknown; candidateId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomVotes.castForService(user.id, projectId, code, voteId, body ?? {});
  }

  /** AC-24, D-23 · exclude a member or return them, by hand. */
  @Post(':code/member-status')
  @HttpCode(200)
  memberStatus(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { memberId?: unknown; mode?: unknown; points?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomVotes.setStatus(user.id, projectId, code, body ?? {});
  }

  /** AC-22 · the draws of the game: who drew whom now. */
  @Get(':code/draws')
  draws(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomDraw.draws(user.id, projectId, code);
  }

  /** AC-22 · the draw made again by the organizer. */
  @Post(':code/draws/redraw')
  @HttpCode(200)
  redraw(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { variableId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomDraw.redraw(user.id, projectId, code, body ?? {});
  }

  /** AC-22 · the organizer exchanges the pairs of two members; both changes are in the journal. */
  @Post(':code/draws/swap')
  @HttpCode(200)
  swap(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { variableId?: unknown; a?: unknown; b?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomDraw.swap(user.id, projectId, code, body ?? {});
  }

  /** AC-25 · the tasks of the game with whose they are, and the clock of the game. */
  @Get(':code/tasks')
  tasks(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomTasks.panel(user.id, projectId, code);
  }

  /** AC-25 · the organizer marks a task done. */
  @Post(':code/tasks/:taskId/complete')
  @HttpCode(200)
  completeTaskByOrganizer(@Param('projectId') projectId: string, @Param('code') code: string, @Param('taskId') taskId: string, @CurrentUser() user: RequestUser) {
    return this.roomTasks.completeByOrganizer(user.id, projectId, code, taskId);
  }

  /** AC-21 · who holds which role: the roles of the game and the members with theirs. */
  @Get(':code/roles')
  roles(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomRoles.view(user.id, projectId, code);
  }

  /** AC-21 · the roles dealt again by chance. */
  @Post(':code/roles/deal')
  @HttpCode(200)
  dealRoles(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.roomRoles.deal(user.id, projectId, code);
  }

  /** AC-21 · a role to a member by hand (`roleId` null — none). */
  @Post(':code/roles/assign')
  @HttpCode(200)
  assignRole(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { memberId?: unknown; roleId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomRoles.assign(user.id, projectId, code, body ?? {});
  }

  /** AC-21 · a secret role made known to everybody (`memberId` «all» — of everyone who has one). */
  @Post(':code/roles/reveal')
  @HttpCode(200)
  revealRole(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { memberId?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomRoles.reveal(user.id, projectId, code, body ?? {});
  }

  /** PL-30 · the photo on a card of a member, in the cabinet of the organizer. */
  @Get(':code/members/:memberId/avatar')
  async avatar(@Param('projectId') projectId: string, @Param('code') code: string, @Param('memberId') memberId: string, @CurrentUser() user: RequestUser, @Res() res: Response): Promise<void> {
    await sendPhoto(res, await this.roomMembers.avatarForOrganizer(user.id, projectId, code, memberId));
  }

  /** VR-06 · the journal of the game: every change, «было → стало», who and «за что», hidden ones included. */
  @Get(':code/journal')
  journal(@Param('projectId') projectId: string, @Param('code') code: string, @Query('since') since: string | undefined, @CurrentUser() user: RequestUser) {
    return this.roomState.journal(user.id, projectId, code, since);
  }

  /** VR-06 · the organizer sets a value of a room variable by hand; it is written in the journal as the organizer's. */
  @Post(':code/vars')
  @HttpCode(200)
  setVariable(@Param('projectId') projectId: string, @Param('code') code: string, @Body() body: { variableId?: unknown; memberId?: unknown; value?: unknown; note?: unknown }, @CurrentUser() user: RequestUser) {
    return this.roomState.setByOrganizer(user.id, projectId, code, body ?? {});
  }

  @Get()
  list(@Param('projectId') projectId: string, @CurrentUser() user: RequestUser) {
    return this.rooms.list(user.id, projectId);
  }

  @Post()
  @HttpCode(201)
  start(@Param('projectId') projectId: string, @CurrentUser() user: RequestUser) {
    return this.rooms.start(user.id, projectId);
  }

  @Get(':code')
  detail(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.rooms.detail(user.id, projectId, code);
  }

  @Post(':code/finish')
  @HttpCode(200)
  finish(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser) {
    return this.rooms.finish(user.id, projectId, code);
  }

  /** Q-04 · PNG 1024/2048/4096. */
  @Get(':code/qr.png')
  async png(@Param('projectId') projectId: string, @Param('code') code: string, @Query('size') size: string | undefined, @Query('point') point: string | undefined, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const chosen = ([1024, 2048, 4096].includes(Number(size)) ? Number(size) : 1024) as 1024 | 2048 | 4096;
    const buf = await this.rooms.qr(user.id, projectId, code, 'png', { size: chosen, ...(point ? { point } : {}) });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}-${chosen}.png"`);
    res.end(buf);
  }

  /** Q-04 · SVG. */
  @Get(':code/qr.svg')
  async svg(@Param('projectId') projectId: string, @Param('code') code: string, @Query('point') point: string | undefined, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const svg = await this.rooms.qr(user.id, projectId, code, 'svg', point ? { point } : {});
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}.svg"`);
    res.end(svg);
  }

  /** Q-04 · a sheet for print: a4, a6 or cards. */
  @Get(':code/qr.pdf')
  async pdf(@Param('projectId') projectId: string, @Param('code') code: string, @Query('layout') layout: string | undefined, @Query('point') point: string | undefined, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const chosen = (PRINT_LAYOUTS as readonly string[]).includes(layout ?? '') ? (layout as PrintLayout) : 'a4';
    const buf = await this.rooms.qr(user.id, projectId, code, 'pdf', { layout: chosen, ...(point ? { point } : {}) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}-${chosen}.pdf"`);
    res.end(buf);
  }
}
