import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators.js';
import type { RequestUser } from '../auth/session.service.js';
import { ResponsesService } from './responses.service.js';
import { type ExportFormat, ExportService } from './export.service.js';

/** P6.4/P6.6 · D-04/D-06: Responses table, card, delete, viewed, export. */
@Controller('projects/:projectId/responses')
export class ResponsesController {
  constructor(
    private readonly responses: ResponsesService,
    private readonly exportSvc: ExportService,
  ) {}

  /** D-04: Paginated list of responses for a project. */
  @Get()
  list(
    @Param('projectId') projectId: string,
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('status') status: string | undefined,
    @Query('source') source: string | undefined,
    @Query('q') q: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.responses.listResponses(user.id, projectId, { cursor, limit: limit ? Number(limit) : undefined, status, source, q: q?.slice(0, 200) });
  }

  /** D-06 · the formats the plan allows and the latest exports of this project. */
  @Get('exports')
  exports(@Param('projectId') projectId: string, @CurrentUser() user: RequestUser) {
    return this.exportSvc.formats(user.id, projectId);
  }

  /** D-06 · starts an export: a small one comes back ready, a big one is built in the background. */
  @Post('exports')
  @HttpCode(200)
  startExport(@Param('projectId') projectId: string, @Body() body: { format?: unknown }, @CurrentUser() user: RequestUser) {
    return this.exportSvc.start(user.id, projectId, body?.format);
  }

  @Get('exports/:exportId')
  exportJob(@Param('projectId') projectId: string, @Param('exportId') exportId: string, @CurrentUser() user: RequestUser) {
    return this.exportSvc.job(user.id, projectId, exportId);
  }

  /** D-06 · the ready file of an export. */
  @Get('exports/:exportId/file')
  async exportFile(@Param('projectId') projectId: string, @Param('exportId') exportId: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    const { path, name } = await this.exportSvc.fileOf(user.id, projectId, exportId);
    res.setHeader('Content-Type', CONTENT_TYPE[name.endsWith('.csv') ? 'csv' : 'xlsx']);
    res.download(path, name);
  }

  /** D-06: Export responses as CSV. */
  @Get('export.csv')
  async exportCsv(@Param('projectId') projectId: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    await this.sendNow(user.id, projectId, 'csv', res);
  }

  /** D-06: Export responses as XLSX. */
  @Get('export.xlsx')
  async exportXlsx(@Param('projectId') projectId: string, @CurrentUser() user: RequestUser, @Res() res: Response) {
    await this.sendNow(user.id, projectId, 'xlsx', res);
  }

  /** Up to 2 000 passages the file is built while the browser waits; it is removed once sent. */
  private async sendNow(userId: string, projectId: string, format: ExportFormat, res: Response): Promise<void> {
    const path = await this.exportSvc.buildNow(userId, projectId, format);
    res.setHeader('Content-Type', CONTENT_TYPE[format]);
    res.download(path, `otvety-${projectId}.${format}`, () => void rm(path, { force: true }));
  }

  /** D-04: Get a single response with its answers. */
  @Get(':id')
  getOne(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.responses.getResponse(user.id, id);
  }

  /** D-04: Delete a response. */
  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.responses.deleteResponse(user.id, id);
  }

  /** D-04: Mark a response as viewed. */
  @Post(':id/viewed')
  @HttpCode(204)
  markViewed(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.responses.markViewed(user.id, id);
  }
}

const CONTENT_TYPE: Record<ExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

