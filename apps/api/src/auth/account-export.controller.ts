import { Body, Controller, Delete, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiConfig } from '../config.js';
import { API_CONFIG } from '../tokens.js';
import { writeAccountExportReply } from './account-export-http.js';
import type { makeAccountExportResponses } from './account-export-responses.js';
import { hasCsrfProof } from './csrf.guard.js';
import { parseSessionCookie } from './session.service.js';

export const ACCOUNT_EXPORT_RESPONSES = Symbol('ACCOUNT_EXPORT_RESPONSES');
const isJobId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{16}$/.test(id);

function expectedId(body: unknown): string | null | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)
    || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'expectedReadyId')) return undefined;
  const { expectedReadyId } = body as { expectedReadyId: unknown };
  return expectedReadyId === null || isJobId(expectedReadyId) ? expectedReadyId : undefined;
}

// Registered only for an explicitly configured isolated application.
// The production module rejects activation before this controller is installed.
@Controller('auth/account/background-export')
export class AccountExportController {
  constructor(
    @Inject(ACCOUNT_EXPORT_RESPONSES) private readonly policy: ReturnType<typeof makeAccountExportResponses>,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  @Post()
  async enqueue(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    const expected = expectedId(body);
    if (expected === undefined) {
      writeAccountExportReply(res, { status: 400, headers: {}, body: { code: 'INVALID_INPUT' } });
      return;
    }
    const csrf = hasCsrfProof(req.headers, this.config.allowedOrigins);
    writeAccountExportReply(res, await this.policy.request(parseSessionCookie(req.headers.cookie), expected, csrf));
  }

  @Get()
  async latest(@Req() req: Request, @Res() res: Response): Promise<void> {
    writeAccountExportReply(res, await this.policy.status(parseSessionCookie(req.headers.cookie)));
  }

  @Get(':id')
  async status(@Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!isJobId(id)) { writeAccountExportReply(res, { status: 404, headers: {} }); return; }
    writeAccountExportReply(res, await this.policy.status(parseSessionCookie(req.headers.cookie), id));
  }

  @Get(':id/download')
  async download(@Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!isJobId(id)) { writeAccountExportReply(res, { status: 404, headers: {} }); return; }
    writeAccountExportReply(res, await this.policy.download(parseSessionCookie(req.headers.cookie), id));
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!isJobId(id)) { writeAccountExportReply(res, { status: 404, headers: {} }); return; }
    const csrf = hasCsrfProof(req.headers, this.config.allowedOrigins);
    writeAccountExportReply(res, await this.policy.remove(parseSessionCookie(req.headers.cookie), id, csrf));
  }
}
