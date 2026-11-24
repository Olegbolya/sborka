import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { type SQL, and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { Inject } from '@nestjs/common';
import { DB } from '../tokens.js';
import { type AnswerColumn, type DocumentNames, addDocumentNames, buildColumns, columnKey, emptyNames, showValue } from './response-columns.js';

export interface ResponseRow {
  id: string;
  projectId: string;
  status: string;
  startedAt: Date;
  completedAt: Date | null;
  durationMs: number | null;
  deviceType: string;
  score: number | null;
  resultKey: string | null;
  accessPointId: string | null;
  viewedAt: Date | null;
}

/** D-04 · a row of the table: the answers and saved variables by columns, and where the participant came from. */
export interface TableRow extends ResponseRow {
  sourceLabel: string;
  cells: Record<string, string>;
}

export interface ResponseDetail extends ResponseRow {
  answers: Array<{
    id: string;
    screenId: string | null;
    blockId: string | null;
    variableId: string | null;
    source: string;
    value: unknown;
    answeredAt: Date;
    /** RN-02 · counted on the participant's device, only checked for plausibility here. */
    deviceReported: boolean;
    /** Name of the block or the variable, and the answer as a person reads it (the text of the chosen option, the typed text). */
    label: string;
    shown: string;
  }>;
  /** D-04 · the names of the screens the participant went through, in order. */
  path: string[];
  /** D-04 · how the participant came: by a link or by a QR code (the label of the access point, if it has one). */
  source: { kind: 'LINK' | 'QR'; label: string };
}

export interface ResponsesPage {
  items: TableRow[];
  nextCursor: string | null;
  /** D-04 · the columns of answers and saved variables of the whole project, the same for every page. */
  columns: AnswerColumn[];
  /** D-04 · the places participants came from, for the filter «Источник». */
  sources: Array<{ id: string; label: string; kind: 'LINK' | 'QR' }>;
}

export interface TableQuery {
  cursor?: string;
  limit?: number;
  status?: string;
  /** An access point id, or `link` for the main link of the project. */
  source?: string;
  /** Search by the text of answers (the typed text, the text of a chosen option) and by the result. */
  q?: string;
}

const STATUSES = ['IN_PROGRESS', 'COMPLETED', 'ABANDONED', 'REJECTED'] as const;
/** A passage opened by the address of the project itself, without the code of an access point. */
const MAIN_LINK = 'Прямая ссылка';

@Injectable()
export class ResponsesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** D-04 · a page of the table of passages with the columns of answers; filters by status and source, search by text. */
  async listResponses(userId: string, projectId: string, opts: TableQuery = {}): Promise<ResponsesPage> {
    await this.assertProjectOwner(userId, projectId);
    const names = await this.namesOfProject(projectId);
    const [columns, sources] = await Promise.all([this.columnsOfProject(projectId, names), this.sourcesOf(projectId)]);
    const limit = Math.max(1, Math.min(Number.isFinite(opts.limit) ? Number(opts.limit) : 50, 200));
    const { items, nextCursor } = await this.rowsPage(projectId, opts, limit, names, sources);
    return { items, nextCursor, columns, sources };
  }

  /**
   * The rows after `cursor`, newest first, with their cells. The cursor is the id of the last row: rows started in the same
   * millisecond are told apart by id, so a page never loses or repeats one.
   */
  async rowsPage(projectId: string, opts: TableQuery, limit: number, names: DocumentNames, sources: ResponsesPage['sources']): Promise<{ items: TableRow[]; nextCursor: string | null }> {
    const ps = schema.participantSessions;
    const status = STATUSES.find((x) => x === opts.status);
    const rows = await this.db
      .select({
        id: ps.id,
        projectId: ps.projectId,
        status: ps.status,
        startedAt: ps.startedAt,
        completedAt: ps.completedAt,
        durationMs: ps.durationMs,
        deviceType: ps.deviceType,
        score: ps.score,
        resultKey: ps.resultKey,
        accessPointId: ps.accessPointId,
        viewedAt: ps.viewedAt,
      })
      .from(ps)
      .where(
        and(
          eq(ps.projectId, projectId),
          eq(ps.isPreview, false),
          status ? eq(ps.status, status) : undefined,
          opts.source === 'link' ? isNull(ps.accessPointId) : opts.source ? eq(ps.accessPointId, opts.source) : undefined,
          opts.q?.trim() ? this.searchCondition(projectId, opts.q.trim(), names) : undefined,
          opts.cursor ? sql`(${ps.startedAt}, ${ps.id}) < (SELECT started_at, id FROM participant_sessions WHERE id = ${opts.cursor})` : undefined,
        ),
      )
      .orderBy(desc(ps.startedAt), desc(ps.id))
      .limit(limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const cells = new Map<string, Record<string, string>>(page.map((r) => [r.id, {}]));
    if (page.length > 0) {
      const answers = await this.db
        .select({ sessionId: schema.answers.sessionId, blockId: schema.answers.blockId, variableId: schema.answers.variableId, source: schema.answers.source, value: schema.answers.value })
        .from(schema.answers)
        .where(inArray(schema.answers.sessionId, page.map((r) => r.id)));
      for (const a of answers) cells.get(a.sessionId)![columnKey(a)] = showValue(a.value, names.options);
    }
    const labelOf = new Map(sources.map((x) => [x.id, x.label]));
    return {
      items: page.map((r) => ({ ...r, sourceLabel: r.accessPointId ? (labelOf.get(r.accessPointId) ?? MAIN_LINK) : MAIN_LINK, cells: cells.get(r.id)! })),
      nextCursor: hasMore ? page[page.length - 1]!.id : null,
    };
  }

  /** How many passages the table (and the export) holds. */
  async countRows(projectId: string): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<string>`count(*)` })
      .from(schema.participantSessions)
      .where(and(eq(schema.participantSessions.projectId, projectId), eq(schema.participantSessions.isPreview, false)));
    return Number(row?.n ?? 0);
  }

  /**
   * D-04 · search by text: a typed answer, a value of a game, contacts, the result, or the text of a chosen option (the option ids
   * whose text matches are looked up in the documents first — the answers keep ids, not texts).
   */
  private searchCondition(projectId: string, q: string, names: DocumentNames): SQL {
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const needle = q.toLocaleLowerCase('ru');
    const optionIds = [...names.options].filter(([, text]) => text.toLocaleLowerCase('ru').includes(needle)).map(([id]) => id);
    const a = schema.answers;
    const byOption = optionIds.length
      ? sql` OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${a.value}->'optionIds') = 'array' THEN ${a.value}->'optionIds' WHEN jsonb_typeof(${a.value}->'order') = 'array' THEN ${a.value}->'order' ELSE '[]'::jsonb END) AS o(id) WHERE o.id = ANY(string_to_array(${optionIds.join(',')}, ',')))`
      : sql``;
    // One pass over the answers of this project (a hash join), not a lookup per passage: 10 000 passages are searched in well under a second.
    return sql`(${schema.participantSessions.resultKey} ILIKE ${pattern} OR ${schema.participantSessions.id} IN (
      SELECT ${a.sessionId} FROM ${a} JOIN participant_sessions AS sp ON sp.id = ${a.sessionId}
      WHERE sp.project_id = ${projectId} AND sp.is_preview = false AND (
        coalesce(${a.value}->>'value', CASE WHEN jsonb_typeof(${a.value}) <> 'object' THEN ${a.value} #>> '{}' END, '') ILIKE ${pattern}
        OR coalesce((${a.value}->'values')::text, '') ILIKE ${pattern}${byOption})))`;
  }

  /** The names of every version participants passed, newest first: a question renamed later keeps its newest text. */
  async namesOfProject(projectId: string): Promise<DocumentNames> {
    const versions = await this.db
      .select({ document: schema.projectVersions.document })
      .from(schema.projectVersions)
      .where(
        and(
          eq(schema.projectVersions.projectId, projectId),
          sql`${schema.projectVersions.id} IN (SELECT DISTINCT version_id FROM participant_sessions WHERE project_id = ${projectId} AND is_preview = false)`,
        ),
      )
      .orderBy(desc(schema.projectVersions.number));
    const names = emptyNames();
    for (const v of versions) addDocumentNames(names, v.document);
    return names;
  }

  /** The columns of the whole project: every question, saved variable and labeled value somebody answered. */
  async columnsOfProject(projectId: string, names: DocumentNames): Promise<AnswerColumn[]> {
    const keys = await this.db.execute<{ block_id: string | null; variable_id: string | null; label: string | null }>(sql`
      SELECT DISTINCT a.block_id, a.variable_id, CASE WHEN a.block_id IS NULL AND a.variable_id IS NULL THEN a.value->>'label' END AS label
      FROM answers a JOIN participant_sessions s ON s.id = a.session_id
      WHERE s.project_id = ${projectId} AND s.is_preview = false`);
    return buildColumns(
      keys.rows.map((k) => columnKey({ blockId: k.block_id, variableId: k.variable_id, source: '', value: { label: k.label ?? undefined } })),
      names,
    );
  }

  async sourcesOf(projectId: string): Promise<ResponsesPage['sources']> {
    const points = await this.db
      .select({ id: schema.accessPoints.id, kind: schema.accessPoints.kind, label: schema.accessPoints.label })
      .from(schema.accessPoints)
      .where(eq(schema.accessPoints.projectId, projectId))
      .orderBy(schema.accessPoints.createdAt);
    return points.map((p) => ({ id: p.id, kind: p.kind, label: p.label || (p.kind === 'QR' ? 'QR-код' : 'Ссылка') }));
  }

  async getResponse(userId: string, sessionId: string): Promise<ResponseDetail> {
    const rows = await this.db
      .select({
        id: schema.participantSessions.id,
        projectId: schema.participantSessions.projectId,
        status: schema.participantSessions.status,
        startedAt: schema.participantSessions.startedAt,
        completedAt: schema.participantSessions.completedAt,
        durationMs: schema.participantSessions.durationMs,
        deviceType: schema.participantSessions.deviceType,
        score: schema.participantSessions.score,
        resultKey: schema.participantSessions.resultKey,
        accessPointId: schema.participantSessions.accessPointId,
        viewedAt: schema.participantSessions.viewedAt,
        versionId: schema.participantSessions.versionId,
        runtimeState: schema.participantSessions.runtimeState,
      })
      .from(schema.participantSessions)
      .where(eq(schema.participantSessions.id, sessionId));

    const session = rows[0];
    if (!session) throw new NotFoundException();
    await this.assertProjectOwner(userId, session.projectId);

    const answers = await this.db
      .select({
        id: schema.answers.id,
        screenId: schema.answers.screenId,
        blockId: schema.answers.blockId,
        variableId: schema.answers.variableId,
        source: schema.answers.source,
        value: schema.answers.value,
        answeredAt: schema.answers.answeredAt,
        deviceReported: schema.answers.deviceReported,
      })
      .from(schema.answers)
      .where(eq(schema.answers.sessionId, sessionId))
      .orderBy(schema.answers.answeredAt);

    const names = await this.namesOf(session.versionId);
    const state = (session.runtimeState ?? {}) as { screenId?: string | null; history?: string[] };
    const route = [...(state.history ?? []), ...(state.screenId ? [state.screenId] : [])];
    const path = route.filter((id, i) => id !== route[i - 1]).map((id) => names.screens.get(id) ?? 'Экран удалён');
    let source: ResponseDetail['source'] = { kind: 'LINK', label: 'Ссылка' };
    if (session.accessPointId) {
      const [point] = await this.db.select({ kind: schema.accessPoints.kind, label: schema.accessPoints.label }).from(schema.accessPoints).where(eq(schema.accessPoints.id, session.accessPointId));
      if (point) source = { kind: point.kind, label: point.label || (point.kind === 'QR' ? 'QR-код' : 'Ссылка') };
    }
    const { versionId: _version, runtimeState: _state, ...row } = session;
    return {
      ...row,
      path,
      source,
      answers: answers.map((a) => ({
        ...a,
        label: (a.blockId && names.blocks.get(a.blockId)) || (a.variableId && names.variables.get(a.variableId)) || (a.source === 'ACTION' ? columnKey(a).slice(2) : 'Ответ'),
        shown: showValue(a.value, names.options),
      })),
    };
  }

  /** The names in the document as it was published for this passage: screens, blocks, variables and the texts of options. */
  private async namesOf(versionId: string): Promise<DocumentNames> {
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    const names = emptyNames();
    addDocumentNames(names, v?.document);
    return names;
  }

  async deleteResponse(userId: string, sessionId: string): Promise<void> {
    const rows = await this.db
      .select({ projectId: schema.participantSessions.projectId })
      .from(schema.participantSessions)
      .where(eq(schema.participantSessions.id, sessionId));
    const session = rows[0];
    if (!session) throw new NotFoundException();
    await this.assertProjectOwner(userId, session.projectId);
    await this.db.delete(schema.participantSessions).where(eq(schema.participantSessions.id, sessionId));
  }

  async markViewed(userId: string, sessionId: string): Promise<void> {
    const rows = await this.db
      .select({ projectId: schema.participantSessions.projectId })
      .from(schema.participantSessions)
      .where(eq(schema.participantSessions.id, sessionId));
    const session = rows[0];
    if (!session) throw new NotFoundException();
    await this.assertProjectOwner(userId, session.projectId);
    await this.db
      .update(schema.participantSessions)
      .set({ viewedAt: new Date() })
      .where(eq(schema.participantSessions.id, sessionId));
  }

  async assertProjectOwner(userId: string, projectId: string): Promise<void> {
    const rows = await this.db
      .select({ ownerId: schema.projects.ownerId })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId));
    const project = rows[0];
    if (!project) throw new NotFoundException();
    if (project.ownerId !== userId) throw new ForbiddenException();
  }
}
