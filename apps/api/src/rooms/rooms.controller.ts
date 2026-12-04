import { Controller, Get, HttpCode, Inject, Ip, Param, Post, Query, Body, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser, Public } from '../auth/decorators.js';
import type { RequestUser } from '../auth/session.service.js';
import { type ApiConfig } from '../config.js';
import { PRINT_LAYOUTS, type PrintLayout } from '../projects/qr-render.js';
import { API_CONFIG } from '../tokens.js';
import { ROOM_COOKIE_MAX_AGE_S, RoomsService, roomCookieName, roomCookiePath } from './rooms.service.js';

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
  async join(@Param('code') code: string, @Body() body: { name?: unknown; consent?: unknown; captchaToken?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response, @Ip() ip: string) {
    const { view, key } = await this.rooms.join(code, body ?? {}, cookieOf(req, roomCookieName(code)), ip);
    if (key) res.setHeader('Set-Cookie', `${roomCookieName(code)}=${key}; Path=${roomCookiePath(code)}; HttpOnly; SameSite=Lax; Max-Age=${ROOM_COOKIE_MAX_AGE_S}${this.secure() ? '; Secure' : ''}`);
    return view;
  }

  /** PL-29 · «Покинуть игру». */
  @Post(':code/leave')
  @HttpCode(200)
  leave(@Param('code') code: string, @Req() req: Request) {
    return this.rooms.leave(code, cookieOf(req, roomCookieName(code)));
  }

  private secure(): boolean {
    return this.config.webUrl.startsWith('https://') || process.env.NODE_ENV === 'production';
  }
}

/** PL-27 · the organizer's side: start, watch the counter, the address and its QR, end the game. */
@Controller('projects/:projectId/rooms')
export class ProjectRoomsController {
  constructor(private readonly rooms: RoomsService) {}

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
  async png(@Param('projectId') projectId: string, @Param('code') code: string, @Query('size') size: string | undefined, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const chosen = ([1024, 2048, 4096].includes(Number(size)) ? Number(size) : 1024) as 1024 | 2048 | 4096;
    const buf = await this.rooms.qr(user.id, projectId, code, 'png', { size: chosen });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}-${chosen}.png"`);
    res.end(buf);
  }

  /** Q-04 · SVG. */
  @Get(':code/qr.svg')
  async svg(@Param('projectId') projectId: string, @Param('code') code: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const svg = await this.rooms.qr(user.id, projectId, code, 'svg');
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}.svg"`);
    res.end(svg);
  }

  /** Q-04 · a sheet for print: a4, a6 or cards. */
  @Get(':code/qr.pdf')
  async pdf(@Param('projectId') projectId: string, @Param('code') code: string, @Query('layout') layout: string | undefined, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const chosen = (PRINT_LAYOUTS as readonly string[]).includes(layout ?? '') ? (layout as PrintLayout) : 'a4';
    const buf = await this.rooms.qr(user.id, projectId, code, 'pdf', { layout: chosen });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="game-${code}-${chosen}.pdf"`);
    res.end(buf);
  }
}
