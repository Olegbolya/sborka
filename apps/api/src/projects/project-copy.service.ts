import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { schema, type Db } from '@blokum/db';
import { ProjectDocument } from '@blokum/schema';
import { DB } from '../tokens.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { FileCopierService } from './file-copier.service.js';
import { ProjectsService, type ProjectDetail, type ProjectSettings } from './projects.service.js';

const unavailable = () => new NotFoundException({ error: { code: 'COPY_UNAVAILABLE', message: 'Эту сборку нельзя скопировать: автор не разрешил копирование или сборка снята с публикации.' } });

/**
 * ADR-120 · «Скопировать себе»: anybody signed in gets a whole independent copy of a published project whose creator allowed it
 * (setting `allowCopy`, only on «Автор» and up — checked again at every copy, so a creator back on «Старт» stops it).
 *
 * The copy is of the published version: screens, blocks, scenarios, variables, theme — the correct answers and scores too, the
 * creator chose to share them. Answers, statistics, access settings and the password are not copied. The creator's own files and
 * fonts are copied into the new owner's account (new ids, the files themselves copied on disk), so the copy keeps working when the
 * creator deletes theirs; they count towards the new owner's storage. A project behind a password is never copied.
 */
@Injectable()
export class ProjectCopyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly entitlements: EntitlementsService,
    private readonly files: FileCopierService,
    private readonly projects: ProjectsService,
  ) {}

  /** Whether the player offers «Скопировать себе» for this published project. */
  async copyable(ownerId: string, settings: ProjectSettings): Promise<boolean> {
    if (settings.allowCopy !== true || settings.passwordHash) return false;
    return (await this.entitlements.planOf(ownerId)).limits.allowCopy === true;
  }

  async copyBySlug(userId: string, slug: string): Promise<ProjectDetail> {
    const [row] = await this.db
      .select({
        id: schema.projects.id,
        ownerId: schema.projects.ownerId,
        title: schema.projects.title,
        status: schema.projects.status,
        moderationStatus: schema.projects.moderationStatus,
        settings: schema.projects.settings,
        document: schema.projectVersions.document,
      })
      .from(schema.projects)
      .innerJoin(schema.projectVersions, eq(schema.projects.publishedVersionId, schema.projectVersions.id))
      .where(and(eq(schema.projects.slug, slug), isNull(schema.projects.deletedAt)));
    if (!row || row.status !== 'PUBLISHED' || row.moderationStatus === 'BLOCKED' || !row.ownerId) throw unavailable();
    if (!(await this.copyable(row.ownerId, (row.settings ?? {})))) throw unavailable();

    const source = ProjectDocument.parse(row.document);
    const copied = await this.files.bring(row.ownerId, userId, source);
    // The theme is carried in the document; the creator's saved theme stays theirs.
    delete copied.theme.themeId;
    return this.projects.createFromDocument(userId, `${row.title}`.slice(0, 120), copied, 'copy');
  }
}
