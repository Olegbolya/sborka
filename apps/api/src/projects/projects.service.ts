import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { AGE_RATINGS, dpaAcceptedCurrent, choiceLimitWarnings, createDocument, createId, createSlug, customSlugSchema, ProjectDocument, ThemeTokens, pdFieldsOf, screensWithoutConsent, validateDocument } from '@blokum/schema';
import { AGE_RATING_REQUIRED } from './projects.tokens.js';
import { HttpException, Inject, Optional } from '@nestjs/common';
import { SafetyService, type PublishVerdict } from '../admin/safety.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { FileCopierService } from './file-copier.service.js';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { DB } from '../tokens.js';
import { hashPassword } from '../play/secrets.js';
import { RESERVED_SLUGS } from './slug-rules.js';
import { type PassageMode, allowedPassageModes, effectivePassageMode, isPassageMode } from '../play/passage-mode.js';

/** The settings of access the cabinet may write (PL-06…PL-10); the password goes separately and is stored as a hash. */
const ACCESS_SETTING_KEYS = ['maxStarts', 'maxCompletions', 'scheduledOpenAt', 'scheduledCloseAt', 'age18', 'ageRating', 'singleAttempt', 'restartOnReload', 'showBack', 'closedText', 'answersRetentionDays', 'allowIndexing', 'allowCopy'] as const;

export interface ProjectSettings {
  /** PL-06 · at most so many started and/or completed passages. */
  maxStarts?: number;
  maxCompletions?: number;
  scheduledOpenAt?: string | null;
  scheduledCloseAt?: string | null;
  /** PL-08 · the password is kept only as a hash (`passwordHash`); the plain text is never stored or returned. */
  passwordHash?: string;
  /** What the cabinet sends to set (`string`) or remove (`''`) the password; never stored. */
  password?: string;
  hasPassword?: boolean;
  /** PL-09 · the screen «Вам есть 18 лет?» before the first screen. */
  age18?: boolean;
  /** P8.7 · the age category (436-ФЗ): 0, 6, 12, 16 or 18. */
  ageRating?: number | null;
  /** P8.8 · the creator keeps the answers for fewer days than the plan allows. */
  answersRetentionDays?: number | null;
  /** PL-10 · one passage per device. */
  singleAttempt?: boolean;
  /** PL-11 · after a reload the passage begins again from the first screen instead of continuing. */
  restartOnReload?: boolean;
  /** PL-11 · the creator lets the participant see the «← Назад» button (hidden by default: it may break the design). */
  showBack?: boolean;
  closedText?: string;
  /** PL-05 · the creator lets search engines index the build (the plan must have it; `noindex` otherwise). */
  allowIndexing?: boolean;
  /** ADR-120 · anybody may copy the published project («Скопировать себе»); «Автор» and up. */
  allowCopy?: boolean;
  /** D-07 · how often the creator hears about passages: at once, once an hour, once a day, never. */
  notifications?: { passage?: PassageMode };
}

/** What the cabinet needs to draw the choice of D-07: what the plan allows and what is in force now. */
export interface NoticeModes {
  allowed: readonly PassageMode[];
  effective: PassageMode;
}

/** PL-23: operator info required when publishing a project with B-19 contacts block. */
export interface OperatorInfo {
  name: string;
  email: string;
  inn?: string;
  purpose: string;
  retentionPeriod: string;
}

/**
 * PL-23 · 05-LEGAL §4 · the details of the creator as the operator of the participants' data, as they will stand in the consent
 * text: a name, an address for requests, the purpose and the term; the ИНН is optional for a private person, but when given it is
 * 10 or 12 digits. Returns the Russian reason of the first problem, or null.
 */
export function operatorInfoProblem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return 'Заполните сведения об операторе.';
  const r = raw as Record<string, unknown>;
  const text = (k: string): string => (typeof r[k] === 'string' ? r[k].trim() : '');
  if (text('name').length < 3 || text('name').length > 200) return 'Укажите ФИО или название организации (от 3 до 200 символов).';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text('email')) || text('email').length > 200) return 'Укажите почту для обращений участников, например name@mail.ru.';
  if (text('inn') !== '' && !/^(\d{10}|\d{12})$/.test(text('inn'))) return 'ИНН — 10 цифр у организации или 12 цифр у ИП и физического лица.';
  if (text('purpose').length < 3 || text('purpose').length > 500) return 'Опишите цель обработки данных (от 3 до 500 символов).';
  if (text('retentionPeriod').length < 2 || text('retentionPeriod').length > 200) return 'Укажите срок хранения данных, например «1 год».';
  return null;
}

export interface AdMarking {
  advertiser: string;
  inn?: string;
  erid: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  slug: string;
  status: string;
  starts: number;
  completions: number;
  opens?: number;
  maxStarts?: number | null;
  maxCompletions?: number | null;
  previewMediaId?: string | null;
  updatedAt: Date;
  createdAt: Date;
  /** Только в списке удалённых: когда сборку удалили (восстановить можно в течение 30 дней). */
  deletedAt?: Date;
}

export interface ProjectDetail extends Omit<ProjectSummary, 'starts' | 'completions'> {
  document: ProjectDocument | null;
  draftVersionId: string | null;
  draftVersionNumber: number | null;
  settings: ProjectSettings;
  starts: number;
  completions: number;
}

/** What the creator is told after a publication (P9.1): `review` — it waits for a moderator; `warnings` — what a person will look at. */
export interface PublishResult {
  review: boolean;
  warnings: string[];
}

/** TPL-05.5 · a label of origin: letters, digits, dot, dash, underscore, up to 40; anything else is dropped, the draft is made all the same. */
export function sourceLabelOf(raw: unknown): string | null {
  return typeof raw === 'string' && /^[a-z0-9][a-z0-9._-]{0,39}$/i.test(raw) ? raw.toLowerCase() : null;
}

function sha256(doc: ProjectDocument): string {
  return createHash('sha256').update(JSON.stringify(doc)).digest('hex');
}

async function getCounters(db: Db, projectId: string): Promise<{ starts: number; completions: number }> {
  const rows = await db
    .select({ kind: schema.limitCounters.kind, value: schema.limitCounters.value })
    .from(schema.limitCounters)
    .where(eq(schema.limitCounters.projectId, projectId));
  const starts = rows.find((r) => r.kind === 'STARTS')?.value ?? 0;
  const completions = rows.find((r) => r.kind === 'COMPLETIONS')?.value ?? 0;
  return { starts, completions };
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly entitlements: EntitlementsService,
    @Optional() private readonly flags?: FeatureFlagsService,
    @Optional() private readonly safety?: SafetyService,
    @Optional() @Inject(AGE_RATING_REQUIRED) private readonly ageRatingRequired?: boolean,
    @Optional() private readonly files?: FileCopierService,
  ) {}

  async createProject(userId: string, requestedTitle?: string, templateId?: string, source?: string): Promise<ProjectDetail> {
    const projectId = createId();
    const slug = createSlug();
    const fromTemplate = templateId ? await this.anyTemplateDocument(userId, templateId) : null;
    const title = (requestedTitle ?? '').trim().slice(0, 120) || fromTemplate?.meta.title || 'Новая сборка';
    // TPL-04: a project from a template is a whole copy of its document, independent of the template from then on.
    let doc = fromTemplate ? ProjectDocument.parse({ ...structuredClone(fromTemplate), meta: { ...fromTemplate.meta, title } }) : createDocument({ title });
    // ADR-164 · review P11.7-2, В-5: the pictures, sounds and videos of a system template belong to the administrator who published it;
    // the new project gets its own copies, so the editor and the participants see them (others' files are never served).
    if (fromTemplate && this.files) {
      const owner = await this.templateFilesOwner(templateId!);
      if (owner && owner !== userId) doc = await this.files.bring(owner, userId, doc);
    }
    // TH-03: a project starts with the theme its owner made the default (a template brings its own theme).
    const [theme] = fromTemplate ? [] : await this.ownerDefaultTheme(userId);
    if (theme) {
      const tokens = ThemeTokens.safeParse(theme.tokens);
      if (tokens.success) doc.theme = { themeId: theme.id, tokens: tokens.data };
    }
    return this.insertProject(userId, projectId, slug, title, doc, sourceLabelOf(source), fromTemplate && (await this.isSystemTemplate(templateId!)) ? templateId! : null);
  }

  /** ADR-120 · a new draft of `userId` from a ready document (a copy of somebody's published project). */
  async createFromDocument(userId: string, title: string, doc: ProjectDocument, source: string): Promise<ProjectDetail> {
    const named = ProjectDocument.parse({ ...doc, meta: { ...doc.meta, title } });
    return this.insertProject(userId, createId(), createSlug(), title, named, sourceLabelOf(source), null);
  }

  /**
   * TPL-05.1 · the public page of a system template: name, category, cover and the example to try. No sign-in needed; an unknown
   * address, a taken-down template or one without a page all answer the same «not found».
   */
  async templateBySlug(slug: string): Promise<{ id: string; slug: string; name: string; category: string | null; coverMediaId: string | null; example: { slug: string } | null }> {
    const [row] = await this.db
      .select({ id: schema.templates.id, slug: schema.templates.slug, name: schema.templates.name, category: schema.templates.category, coverMediaId: schema.templates.coverMediaId, exampleProjectId: schema.templates.exampleProjectId })
      .from(schema.templates)
      .where(and(eq(schema.templates.slug, slug), eq(schema.templates.isSystem, true), isNull(schema.templates.deletedAt)));
    if (!row?.slug) throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Шаблон не найден.' } });
    let example: { slug: string } | null = null;
    if (row.exampleProjectId) {
      const [p] = await this.db
        .select({ slug: schema.projects.slug })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, row.exampleProjectId), eq(schema.projects.status, 'PUBLISHED'), isNull(schema.projects.deletedAt)));
      example = p ? { slug: p.slug } : null;
    }
    return { id: row.id, slug: row.slug, name: row.name, category: row.category, coverMediaId: row.coverMediaId, example };
  }

  private async isSystemTemplate(templateId: string): Promise<boolean> {
    const [r] = await this.db.select({ id: schema.templates.id }).from(schema.templates).where(and(eq(schema.templates.id, templateId), eq(schema.templates.isSystem, true)));
    return Boolean(r);
  }

  /** TPL-03 · the published system templates, by category and order set in the admin. */
  async listSystemTemplates(): Promise<Array<{ id: string; name: string; category: string | null; coverMediaId: string | null; isSystem: true }>> {
    const rows = await this.db
      .select({ id: schema.templates.id, name: schema.templates.name, category: schema.templates.category, coverMediaId: schema.templates.coverMediaId })
      .from(schema.templates)
      .where(and(eq(schema.templates.isSystem, true), isNull(schema.templates.deletedAt)))
      .orderBy(asc(schema.templates.category), asc(schema.templates.sort), desc(schema.templates.createdAt));
    return rows.map(r => ({ ...r, isSystem: true as const }));
  }

  /** TPL-02 · the creator's own saved templates. */
  async listOwnTemplates(userId: string): Promise<Array<{ id: string; name: string; category: string | null; coverMediaId: string | null; isSystem: false }>> {
    const rows = await this.db
      .select({ id: schema.templates.id, name: schema.templates.name, category: schema.templates.category, coverMediaId: schema.templates.coverMediaId })
      .from(schema.templates)
      .where(and(eq(schema.templates.ownerId, userId), eq(schema.templates.isSystem, false), isNull(schema.templates.deletedAt)))
      .orderBy(desc(schema.templates.createdAt));
    return rows.map(r => ({ ...r, isSystem: false as const }));
  }

  /** 04-TARIFFS §2 · «Мои шаблоны / Мои элементы»: на «Старте» 3 и 10, выше — без ограничений; у пропуска — как у аккаунта. */
  private async assertRoomFor(userId: string, what: 'templates' | 'elements'): Promise<void> {
    const plan = await this.entitlements.planOf(userId);
    const max = what === 'templates' ? plan.limits.ownTemplates : plan.limits.ownElements;
    if (max === null) return;
    const [have] =
      what === 'templates'
        ? await this.db.select({ n: count() }).from(schema.templates).where(and(eq(schema.templates.ownerId, userId), eq(schema.templates.isSystem, false), isNull(schema.templates.deletedAt)))
        : await this.db.select({ n: count() }).from(schema.savedElements).where(and(eq(schema.savedElements.ownerId, userId), isNull(schema.savedElements.deletedAt)));
    if ((have?.n ?? 0) >= max) {
      const noun = what === 'templates' ? `своих шаблонов — до ${max}` : `своих элементов — до ${max}`;
      throw new HttpException({ error: { code: 'PLAN_LIMIT', message: `На тарифе «${plan.title}» можно хранить ${noun}. Удалите ненужный или оформите подписку.` } }, 402);
    }
  }

  /** TPL-01 · save the current document of a project as the creator's own template. */
  async saveProjectAsTemplate(userId: string, projectId: string, name?: string): Promise<{ id: string }> {
    const [p] = await this.db
      .select({ title: schema.projects.title, ownerId: schema.projects.ownerId, draftVersionId: schema.projects.draftVersionId, deletedAt: schema.projects.deletedAt })
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), isNull(schema.projects.deletedAt)));
    if (!p) throw new NotFoundException();
    if (p.ownerId !== userId) throw new ForbiddenException();
    const versionId = p.draftVersionId;
    const [v] = versionId
      ? await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId))
      : [];
    if (!v) throw new BadRequestException({ error: { code: 'NO_DOCUMENT', message: 'У сборки пока нет содержимого.' } });
    await this.assertRoomFor(userId, 'templates');
    const templateName = (name ?? '').trim().slice(0, 120) || p.title;
    const [row] = await this.db
      .insert(schema.templates)
      .values({ ownerId: userId, name: templateName, document: v.document, sourceProjectId: projectId, isSystem: false })
      .returning({ id: schema.templates.id });
    return { id: row!.id };
  }

  /** TPL-02 · rename the creator's own template and/or change its cover (a picture of the creator's library). */
  async updateOwnTemplate(userId: string, templateId: string, patch: { name?: string; coverMediaId?: string | null }): Promise<void> {
    // Ownership first: a stranger gets «not found» whatever he sends, never a hint about the validation.
    const own = and(eq(schema.templates.id, templateId), eq(schema.templates.ownerId, userId), eq(schema.templates.isSystem, false), isNull(schema.templates.deletedAt));
    const found = await this.db.select({ id: schema.templates.id }).from(schema.templates).where(own).limit(1);
    if (found.length === 0) throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Шаблон не найден.' } });
    const set: { name?: string; coverMediaId?: string | null } = {};
    if (patch.name !== undefined) {
      const n = patch.name.trim().slice(0, 120);
      if (n.length < 1) throw new BadRequestException({ error: { code: 'NAME_REQUIRED', message: 'Нужно название.' } });
      set.name = n;
    }
    if (patch.coverMediaId !== undefined) set.coverMediaId = await this.coverOf(userId, patch.coverMediaId);
    if (Object.keys(set).length === 0) throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Нечего менять.' } });
    await this.db.update(schema.templates).set(set).where(own);
  }

  /** TPL-02, ME-01 · a cover is a picture from the creator's own library, or nothing. */
  private async coverOf(userId: string, mediaId: string | null): Promise<string | null> {
    if (mediaId === null) return null;
    const [m] = await this.db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(and(eq(schema.media.id, mediaId), eq(schema.media.ownerId, userId), eq(schema.media.kind, 'IMAGE'), isNull(schema.media.deletedAt)));
    if (!m) throw new BadRequestException({ error: { code: 'INVALID_COVER', message: 'Обложка — это ваше изображение из библиотеки.' } });
    return m.id;
  }

  /** TPL-02 · the screens and variables of a template (the creator's own or a system one) for inserting a single screen into an assembly. */
  async templateContent(userId: string, templateId: string): Promise<{ id: string; name: string; screens: unknown[]; variables: unknown[] }> {
    const [row] = await this.db.select({ name: schema.templates.name }).from(schema.templates).where(and(eq(schema.templates.id, templateId), isNull(schema.templates.deletedAt)));
    const doc = await this.anyTemplateDocument(userId, templateId);
    return { id: templateId, name: row?.name ?? doc.meta.title, screens: doc.screens, variables: doc.variables };
  }

  async copyTemplateScreen(userId: string, templateId: string, screenId: string): Promise<Pick<ProjectDocument, 'screens' | 'variables'>> {
    const doc = await this.anyTemplateDocument(userId, templateId);
    const screen = doc.screens.find((item) => item.id === screenId);
    if (!screen) throw new NotFoundException({ error: { code: 'SCREEN_NOT_FOUND', message: 'Экран шаблона не найден.' } });
    const owner = await this.templateFilesOwner(templateId);
    if (!owner || owner === userId || !this.files) return { screens: [screen], variables: doc.variables };
    const fragment = await this.files.bring(owner, userId, { ...createDocument(), screens: [screen], variables: doc.variables });
    return { screens: fragment.screens, variables: fragment.variables };
  }

  /** TPL-02 · delete the creator's own template. */
  async deleteOwnTemplate(userId: string, templateId: string): Promise<void> {
    const rows = await this.db
      .update(schema.templates)
      .set({ deletedAt: new Date() })
      .where(and(eq(schema.templates.id, templateId), eq(schema.templates.ownerId, userId), eq(schema.templates.isSystem, false), isNull(schema.templates.deletedAt)))
      .returning({ id: schema.templates.id });
    if (rows.length === 0) throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Шаблон не найден.' } });
  }

  /** TPL-03/04 · the document of any accessible template (system or own). */
  /** Whose files a template refers to: the creator of an own template, or the owner of the project a system template was made from. */
  private async templateFilesOwner(templateId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ ownerId: schema.templates.ownerId, sourceOwner: schema.projects.ownerId })
      .from(schema.templates)
      .leftJoin(schema.projects, eq(schema.projects.id, schema.templates.sourceProjectId))
      .where(eq(schema.templates.id, templateId));
    return row?.ownerId ?? row?.sourceOwner ?? null;
  }

  private async anyTemplateDocument(userId: string, templateId: string): Promise<ProjectDocument> {
    const [row] = await this.db
      .select({ document: schema.templates.document, isSystem: schema.templates.isSystem, ownerId: schema.templates.ownerId })
      .from(schema.templates)
      .where(and(eq(schema.templates.id, templateId), isNull(schema.templates.deletedAt)));
    if (!row) throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Такого шаблона нет.' } });
    if (!row.isSystem && row.ownerId !== userId)
      throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Такого шаблона нет.' } });
    const parsed = ProjectDocument.safeParse(row.document);
    if (!parsed.success) throw new NotFoundException({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Такого шаблона нет.' } });
    return parsed.data;
  }

  // ── Elements (ME-01, ME-02) ──────────────────────────────────────────────────

  /** ME-01 · save selected blocks (with their variables and rules) as a named element. */
  async saveElement(userId: string, name: string, fragment: Record<string, unknown>): Promise<{ id: string }> {
    const n = name.trim().slice(0, 120);
    if (n.length < 1) throw new BadRequestException({ error: { code: 'NAME_REQUIRED', message: 'Нужно название.' } });
    await this.assertRoomFor(userId, 'elements');
    const [row] = await this.db
      .insert(schema.savedElements)
      .values({ ownerId: userId, name: n, fragment })
      .returning({ id: schema.savedElements.id });
    return { id: row!.id };
  }

  /** ME-01 · list the creator's own saved elements. */
  async listElements(userId: string): Promise<Array<{ id: string; name: string; coverMediaId: string | null; createdAt: Date }>> {
    return this.db
      .select({ id: schema.savedElements.id, name: schema.savedElements.name, coverMediaId: schema.savedElements.coverMediaId, createdAt: schema.savedElements.createdAt })
      .from(schema.savedElements)
      .where(and(eq(schema.savedElements.ownerId, userId), isNull(schema.savedElements.deletedAt)))
      .orderBy(desc(schema.savedElements.createdAt));
  }

  /** ME-01 · rename a saved element and/or change its cover. */
  async updateElement(userId: string, elementId: string, patch: { name?: string; coverMediaId?: string | null }): Promise<void> {
    const own = and(eq(schema.savedElements.id, elementId), eq(schema.savedElements.ownerId, userId), isNull(schema.savedElements.deletedAt));
    const found = await this.db.select({ id: schema.savedElements.id }).from(schema.savedElements).where(own).limit(1);
    if (found.length === 0) throw new NotFoundException({ error: { code: 'ELEMENT_NOT_FOUND', message: 'Элемент не найден.' } });
    const set: { name?: string; coverMediaId?: string | null } = {};
    if (patch.name !== undefined) {
      const n = patch.name.trim().slice(0, 120);
      if (n.length < 1) throw new BadRequestException({ error: { code: 'NAME_REQUIRED', message: 'Нужно название.' } });
      set.name = n;
    }
    if (patch.coverMediaId !== undefined) set.coverMediaId = await this.coverOf(userId, patch.coverMediaId);
    if (Object.keys(set).length === 0) throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Нечего менять.' } });
    await this.db.update(schema.savedElements).set(set).where(own);
  }

  /** ME-01 · delete a saved element. */
  async deleteElement(userId: string, elementId: string): Promise<void> {
    const rows = await this.db
      .update(schema.savedElements)
      .set({ deletedAt: new Date() })
      .where(and(eq(schema.savedElements.id, elementId), eq(schema.savedElements.ownerId, userId), isNull(schema.savedElements.deletedAt)))
      .returning({ id: schema.savedElements.id });
    if (rows.length === 0) throw new NotFoundException({ error: { code: 'ELEMENT_NOT_FOUND', message: 'Элемент не найден.' } });
  }

  /** ME-02 · get the fragment (blocks + variables) of a saved element for insertion. */
  async getElement(userId: string, elementId: string): Promise<{ id: string; name: string; fragment: Record<string, unknown> }> {
    const [row] = await this.db
      .select({ id: schema.savedElements.id, name: schema.savedElements.name, fragment: schema.savedElements.fragment })
      .from(schema.savedElements)
      .where(and(eq(schema.savedElements.id, elementId), eq(schema.savedElements.ownerId, userId), isNull(schema.savedElements.deletedAt)));
    if (!row) throw new NotFoundException({ error: { code: 'ELEMENT_NOT_FOUND', message: 'Элемент не найден.' } });
    return row;
  }

  private ownerDefaultTheme(userId: string) {
    return this.db
      .select({ id: schema.themes.id, tokens: schema.themes.tokens })
      .from(schema.themes)
      .where(and(eq(schema.themes.ownerId, userId), eq(schema.themes.isDefault, true), isNull(schema.themes.deletedAt)));
  }

  private async insertProject(userId: string, projectId: string, slug: string, title: string, doc: ProjectDocument, sourceLabel: string | null = null, sourceTemplateId: string | null = null): Promise<ProjectDetail> {
    const docJson = doc as unknown as schema.ProjectDocumentJson;
    const versionId = createId();

    const defaultPointId = createId();
    const defaultPointCode = createId(8);

    await this.db.transaction(async (tx) => {
      await tx.insert(schema.projects).values({
        id: projectId,
        ownerId: userId,
        title,
        slug,
        status: 'DRAFT',
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(sourceTemplateId ? { sourceTemplateId } : {}),
      });
      await tx.insert(schema.projectVersions).values({
        id: versionId,
        projectId,
        number: 1,
        document: docJson,
        schemaVersion: doc.schemaVersion,
        sha256: sha256(doc),
        kind: 'DRAFT_SNAPSHOT',
        createdById: userId,
      });
      await tx.update(schema.projects).set({ draftVersionId: versionId }).where(eq(schema.projects.id, projectId));
      // Q-01: auto-create a default access point for every new project.
      await tx.insert(schema.accessPoints).values({
        id: defaultPointId,
        projectId,
        code: defaultPointCode,
        kind: 'LINK',
        label: 'Основная ссылка',
        active: true,
      });
    });

    return {
      id: projectId,
      title,
      slug,
      status: 'DRAFT',
      document: doc,
      draftVersionId: versionId,
      draftVersionNumber: 1,
      settings: {},
      starts: 0,
      completions: 0,
      updatedAt: new Date(),
      createdAt: new Date(),
    };
  }

  async listProjects(userId: string, opts: { search?: string; status?: string; deleted?: boolean } = {}): Promise<ProjectSummary[]> {
    const rows = await this.db
      .select({
        id: schema.projects.id,
        title: schema.projects.title,
        slug: schema.projects.slug,
        status: schema.projects.status,
        updatedAt: schema.projects.updatedAt,
        createdAt: schema.projects.createdAt,
        deletedAt: schema.projects.deletedAt,
        settings: schema.projects.settings,
        preview: sql<string | null>`coalesce(
          case when ${schema.projectVersions.document} #>> '{meta,ogImage,source}' = 'media' then ${schema.projectVersions.document} #>> '{meta,ogImage,id}' end,
          case when ${schema.projectVersions.document} #>> '{meta,ogSnapshot,source}' = 'media' then ${schema.projectVersions.document} #>> '{meta,ogSnapshot,id}' end
        )`,
        opens: sql<number>`coalesce((select sum(opens) from project_stats_daily where project_id = ${schema.projects.id} and access_point_id = ''), 0)`.mapWith(Number),
      })
      .from(schema.projects)
      .leftJoin(schema.projectVersions, eq(schema.projects.draftVersionId, schema.projectVersions.id))
      .where(
        and(
          eq(schema.projects.ownerId, userId),
          opts.deleted ? isNotNull(schema.projects.deletedAt) : isNull(schema.projects.deletedAt),
          opts.deleted ? gte(schema.projects.deletedAt, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)) : undefined,
          opts.status ? eq(schema.projects.status, opts.status as 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'BLOCKED' | 'DELETED') : undefined,
        ),
      )
      .orderBy(desc(schema.projects.updatedAt));

    const withSearch = opts.search
      ? rows.filter((r) => r.title.toLowerCase().includes(opts.search!.toLowerCase()))
      : rows;

    if (withSearch.length === 0) return [];

    const ids = withSearch.map((r) => r.id);
    const counters = await this.db
      .select({ projectId: schema.limitCounters.projectId, kind: schema.limitCounters.kind, value: schema.limitCounters.value })
      .from(schema.limitCounters)
      .where(inArray(schema.limitCounters.projectId, ids));

    return withSearch.map((r) => {
      const starts = counters.find((c) => c.projectId === r.id && c.kind === 'STARTS')?.value ?? 0;
      const completions = counters.find((c) => c.projectId === r.id && c.kind === 'COMPLETIONS')?.value ?? 0;
      const { deletedAt, settings, preview, ...rest } = r;
      const access = (settings ?? {}) as ProjectSettings;
      return { ...rest, ...(opts.deleted && deletedAt ? { deletedAt } : {}), starts, completions,
        maxStarts: access.maxStarts ?? null, maxCompletions: access.maxCompletions ?? null, previewMediaId: preview };
    });
  }

  async getProject(userId: string, projectId: string): Promise<ProjectDetail> {
    const rows = await this.db
      .select({
        id: schema.projects.id,
        ownerId: schema.projects.ownerId,
        title: schema.projects.title,
        slug: schema.projects.slug,
        status: schema.projects.status,
        settings: schema.projects.settings,
        updatedAt: schema.projects.updatedAt,
        createdAt: schema.projects.createdAt,
        deletedAt: schema.projects.deletedAt,
        draftVersionId: schema.projects.draftVersionId,
        versionId: schema.projectVersions.id,
        versionNumber: schema.projectVersions.number,
        document: schema.projectVersions.document,
      })
      .from(schema.projects)
      .leftJoin(schema.projectVersions, eq(schema.projects.draftVersionId, schema.projectVersions.id))
      .where(eq(schema.projects.id, projectId));

    const row = rows[0];
    if (!row || row.deletedAt) throw new NotFoundException();
    if (row.ownerId !== userId) throw new ForbiddenException();

    const { starts, completions } = await getCounters(this.db, projectId);

    return {
      id: row.id,
      title: row.title,
      slug: row.slug,
      status: row.status,
      document: row.document ? (row.document as unknown as ProjectDocument) : null,
      draftVersionId: row.draftVersionId ?? null,
      draftVersionNumber: row.versionNumber ?? null,
      settings: this.forOwner((row.settings ?? {})),
      starts,
      completions,
      updatedAt: row.updatedAt,
      createdAt: row.createdAt,
    };
  }

  async updateProject(userId: string, projectId: string, data: { title?: string }): Promise<ProjectSummary> {
    const project = await this.assertOwner(userId, projectId);
    if (data.title !== undefined) {
      await this.db.update(schema.projects).set({ title: data.title }).where(eq(schema.projects.id, projectId));
    }
    const { starts, completions } = await getCounters(this.db, projectId);
    return {
      id: project.id,
      title: data.title ?? project.title,
      slug: project.slug,
      status: project.status,
      starts,
      completions,
      updatedAt: new Date(),
      createdAt: project.createdAt,
    };
  }

  async deleteProject(userId: string, projectId: string): Promise<void> {
    await this.assertOwner(userId, projectId);
    await this.db.update(schema.projects).set({ deletedAt: new Date() }).where(eq(schema.projects.id, projectId));
  }

  async restoreProject(userId: string, projectId: string): Promise<void> {
    const rows = await this.db
      .select({ id: schema.projects.id, ownerId: schema.projects.ownerId, deletedAt: schema.projects.deletedAt })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId));
    const project = rows[0];
    if (!project) throw new NotFoundException();
    if (project.ownerId !== userId) throw new ForbiddenException();
    if (!project.deletedAt) throw new BadRequestException('Сборка не удалена');
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    if (project.deletedAt < thirtyDaysAgo) throw new BadRequestException('Срок восстановления истёк');
    await this.db.update(schema.projects).set({ deletedAt: null }).where(eq(schema.projects.id, projectId));
  }

  async duplicateProject(userId: string, projectId: string): Promise<ProjectDetail> {
    const source = await this.getProject(userId, projectId);
    const newId = createId();
    const newSlug = createSlug();
    const newVersionId = createId();
    const doc = source.document ?? createDocument({ title: source.title });
    const docJson = doc as unknown as schema.ProjectDocumentJson;

    const dupPointId = createId();
    const dupPointCode = createId(8);

    await this.db.transaction(async (tx) => {
      await tx.insert(schema.projects).values({
        id: newId,
        ownerId: userId,
        title: `${source.title} (копия)`,
        slug: newSlug,
        status: 'DRAFT',
      });
      await tx.insert(schema.projectVersions).values({
        id: newVersionId,
        projectId: newId,
        number: 1,
        document: docJson,
        schemaVersion: doc.schemaVersion,
        sha256: sha256(doc),
        kind: 'DRAFT_SNAPSHOT',
        createdById: userId,
      });
      await tx.update(schema.projects).set({ draftVersionId: newVersionId }).where(eq(schema.projects.id, newId));
      await tx.insert(schema.accessPoints).values({
        id: dupPointId,
        projectId: newId,
        code: dupPointCode,
        kind: 'LINK',
        label: 'Основная ссылка',
        active: true,
      });
    });

    return {
      id: newId,
      title: `${source.title} (копия)`,
      slug: newSlug,
      status: 'DRAFT',
      document: doc,
      draftVersionId: newVersionId,
      draftVersionNumber: 1,
      settings: {},
      starts: 0,
      completions: 0,
      updatedAt: new Date(),
      createdAt: new Date(),
    };
  }

  async setProjectStatus(userId: string, projectId: string, status: unknown): Promise<PublishResult | undefined> {
    const row = await this.assertOwner(userId, projectId);
    if (status !== 'PUBLISHED' && status !== 'CLOSED' && status !== 'DRAFT') {
      throw new BadRequestException({ error: { code: 'INVALID_PROJECT_STATUS', message: 'Сборку можно опубликовать, закрыть или вернуть в черновики.' } });
    }
    this.assertStatusChangeAllowed(row);
    if (status === 'PUBLISHED') {
      // Review P11.7-3, В-10 · «Открыть снова» of a closed project opens the version participants saw before — not the draft the creator
      // may have started changing since. Publishing the draft stays a separate action («Опубликовать» in the editor).
      const [p] = await this.db.select({ published: schema.projects.publishedVersionId, moderation: schema.projects.moderationStatus }).from(schema.projects).where(eq(schema.projects.id, projectId));
      if (row.status === 'CLOSED' && p?.published && p.moderation !== 'BLOCKED' && p.moderation !== 'FLAGGED') {
        await this.flags?.require('PUBLISHING_ENABLED', 'Публикация сборок временно отключена.');
        const [reopened] = await this.db.update(schema.projects).set({ status: 'PUBLISHED', updatedAt: new Date() })
          .where(and(eq(schema.projects.id, projectId), eq(schema.projects.status, 'CLOSED'), eq(schema.projects.moderationStatus, p.moderation), isNull(schema.projects.deletedAt)))
          .returning({ id: schema.projects.id });
        if (!reopened) throw new ConflictException({ error: { code: 'PROJECT_STATUS_CHANGED', message: 'Статус сборки изменился. Обновите страницу.' } });
        return { review: false, warnings: [] };
      }
      return this.publish(row);
    }
    const [updated] = await this.db.update(schema.projects).set({ status })
      .where(and(eq(schema.projects.id, projectId), ne(schema.projects.status, 'BLOCKED'), ne(schema.projects.moderationStatus, 'BLOCKED'), isNull(schema.projects.deletedAt)))
      .returning({ id: schema.projects.id });
    if (!updated) throw new ConflictException({ error: { code: 'PROJECT_STATUS_CHANGED', message: 'Статус сборки изменился. Обновите страницу.' } });
    return undefined;
  }

  private assertStatusChangeAllowed(project: { status: string; moderationStatus: string }): void {
    if (project.status === 'BLOCKED' || project.moderationStatus === 'BLOCKED') {
      throw new ConflictException({ error: { code: 'PROJECT_BLOCKED', message: 'Сборка заблокирована модерацией. Изменить её статус нельзя.' } });
    }
  }

  /**
   * L-08, SC-07, PL-23 · publishing: the draft is checked (errors block, warnings do not), and a copy of it becomes the
   * published version — the player reads that copy, so later edits of the draft or of a theme reach participants only at
   * the next publication.
   */
  private async publish(row: { id: string; ownerId: string; settings: Record<string, unknown> | null; operatorInfo: Record<string, unknown> | null; dpaAcceptedAt: Date | null; operatorAckAt?: Date | null }): Promise<PublishResult> {
    await this.flags?.require('PUBLISHING_ENABLED', 'Публикация сборок временно отключена.');
    const [project] = await this.db.select({ draftVersionId: schema.projects.draftVersionId }).from(schema.projects).where(eq(schema.projects.id, row.id));
    const [draft] = project?.draftVersionId
      ? await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, project.draftVersionId))
      : [];
    if (!draft) throw new BadRequestException({ error: { code: 'NO_DRAFT', message: 'У сборки нет черновика, который можно опубликовать.' } });
    const parsed = ProjectDocument.safeParse(draft.document);
    if (!parsed.success) {
      throw new BadRequestException({ error: { code: 'INVALID_DOCUMENT', message: `Сборка не прошла проверку: ${parsed.error.issues[0]?.message ?? 'неверная структура'}` } });
    }
    const doc = parsed.data;
    // PL-23 · the very document being published is checked (not an older snapshot).
    this.checkPdRequirements(doc, row.operatorInfo, row.dpaAcceptedAt, row.operatorAckAt ?? null);
    // P8.7 · SR-01: no publication without an age category (05-LEGAL.md §2.4).
    const rating = ((row.settings ?? {}) as ProjectSettings).ageRating;
    if (this.ageRatingRequired && (rating === undefined || rating === null)) {
      throw new UnprocessableEntityException({
        error: {
          code: 'PUBLISH_BLOCKED',
          message: 'Сборку нельзя опубликовать: выберите возрастную категорию (0+, 6+, 12+, 16+ или 18+) в настройках доступа сборки.',
          issues: [{ code: 'NO_AGE_RATING', message: 'Не выбрана возрастная категория.', path: ['settings', 'ageRating'] }],
        },
      });
    }
    const errors = validateDocument(doc).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      throw new UnprocessableEntityException({
        error: {
          code: 'PUBLISH_BLOCKED',
          message: `Сборку нельзя опубликовать, пока не исправлены ошибки: ${errors.length}.`,
          issues: errors.map((i) => ({ code: i.code, message: i.message, path: i.path })),
        },
      });
    }
    // P9.1 · SR-01, TS-02…TS-05: dictionaries and links. What stops the publication is told to the creator; what a person must look at is
    // opened as a case after the publication.
    let verdict: PublishVerdict | undefined;
    if (this.safety) {
      const [named] = await this.db.select({ title: schema.projects.title }).from(schema.projects).where(eq(schema.projects.id, row.id));
      verdict = await this.safety.check(row.ownerId, doc, named?.title ?? doc.meta.title, new Date(), row.id);
      if (verdict.errors.length > 0) {
        await this.safety.noteBlocked(row.ownerId, row.id, verdict.errors);
        throw new UnprocessableEntityException({
          error: {
            code: 'PUBLISH_BLOCKED',
            message: `Сборку нельзя опубликовать: ${verdict.errors[0]!.message}`,
            issues: verdict.errors.map((i) => ({ code: i.code, message: i.message, path: i.path })),
          },
        });
      }
    }
    const violations = await this.entitlements.publishViolations(row.ownerId, row.id, doc, (row.settings ?? {}));
    if (violations.length > 0) {
      throw new HttpException(
        { error: { code: 'PLAN_LIMIT', message: violations.map((v) => v.message).join(' '), issues: violations } },
        402,
      );
    }
    await this.db.transaction(async (tx) => {
      const [current] = await tx.select({ status: schema.projects.status, moderationStatus: schema.projects.moderationStatus }).from(schema.projects)
        .where(and(eq(schema.projects.id, row.id), isNull(schema.projects.deletedAt))).for('update');
      if (!current) throw new NotFoundException();
      this.assertStatusChangeAllowed(current);
      const [last] = await tx.select({ n: max(schema.projectVersions.number) }).from(schema.projectVersions).where(eq(schema.projectVersions.projectId, row.id));
      const versionId = createId();
      await tx.insert(schema.projectVersions).values({
        id: versionId,
        projectId: row.id,
        number: (last?.n ?? 0) + 1,
        document: doc,
        schemaVersion: doc.schemaVersion,
        sha256: sha256(doc),
        kind: 'PUBLISHED',
      });
      await tx
        .update(schema.projects)
        .set({ status: 'PUBLISHED', publishedVersionId: versionId, publishedAt: new Date(), themeId: doc.theme.themeId ?? null })
        .where(eq(schema.projects.id, row.id));
    });
    if (verdict && this.safety) await this.safety.afterPublish(row.id, verdict);
    // B-25: places on required options fewer than the passages the assembly allows.
    const places = choiceLimitWarnings(doc, ((row.settings ?? {}) as ProjectSettings).maxCompletions);
    return { review: verdict?.hold ?? false, warnings: [...(verdict?.warnings ?? []), ...places] };
  }

  /**
   * PL-23 · a project that asks for personal data — the «Контакты» block (B-19) or a text field marked «имя / телефон / почта /
   * город» (B-13) — is published only with the details of the operator, the accepted instruction (D6), the acknowledgement of the
   * operator's duties and the consent checkbox (B-20) on every screen where the data is asked for (05-LEGAL §2.4, ADR-131).
   */
  private checkPdRequirements(doc: ProjectDocument, operatorInfo: Record<string, unknown> | null, dpaAcceptedAt: Date | null, operatorAckAt: Date | null): void {
    if (pdFieldsOf(doc).length === 0) return;
    if (!operatorInfo || operatorInfoProblem(operatorInfo) !== null) {
      throw new BadRequestException({
        error: { code: 'OPERATOR_INFO_REQUIRED', message: 'Сборка собирает персональные данные участников (контакты или поля «имя / телефон / почта / город»). Заполните сведения об операторе ПД на вкладке «Оператор ПД» перед публикацией.' },
      });
    }
    if (!dpaAcceptedCurrent(dpaAcceptedAt)) {
      throw new BadRequestException({
        error: { code: 'DPA_REQUIRED', message: 'Примите условия поручения обработки персональных данных (D6) перед публикацией. Если вы принимали их раньше — условия обновлены 9 декабря 2026 года, примите новую редакцию.' },
      });
    }
    if (!operatorAckAt) {
      throw new BadRequestException({
        error: { code: 'OPERATOR_ACK_REQUIRED', message: 'Подтвердите, что вы понимаете: вы становитесь оператором персональных данных участников и должны уведомить Роскомнадзор. Это делается на вкладке «Оператор ПД».' },
      });
    }
    const bare = screensWithoutConsent(doc);
    if (bare.length > 0) {
      throw new BadRequestException({
        error: { code: 'CONSENT_BLOCK_REQUIRED', message: `На экране ${bare.map((x) => `«${x.name}»`).join(', ')} участник оставляет персональные данные, но нет блока «Согласие на обработку ПД». Добавьте его на этот экран.` },
      });
    }
  }

  /** PL-23: set operator info for participant PD collection. */
  async setOperatorInfo(userId: string, projectId: string, raw: unknown): Promise<OperatorInfo> {
    await this.assertOwner(userId, projectId);
    const problem = operatorInfoProblem(raw);
    if (problem) throw new BadRequestException({ error: { code: 'INVALID_OPERATOR_INFO', message: problem } });
    const r = raw as Record<string, string>;
    const info: OperatorInfo = { name: r.name!.trim(), email: r.email!.trim(), purpose: r.purpose!.trim(), retentionPeriod: r.retentionPeriod!.trim(), ...(r.inn?.trim() ? { inn: r.inn.trim() } : {}) };
    await this.db
      .update(schema.projects)
      .set({ operatorInfo: info as unknown as Record<string, unknown> })
      .where(eq(schema.projects.id, projectId));
    return info;
  }

  /** PL-18 · the project is advertising: who advertises and the erid; the player shows them under «Реклама». `null` — not advertising. */
  async setAdvertising(userId: string, projectId: string, body: { advertiser?: unknown; inn?: unknown; erid?: unknown } | null): Promise<AdMarking | null> {
    await this.assertOwner(userId, projectId);
    if (body === null || (body.advertiser === undefined && body.erid === undefined)) {
      await this.db.update(schema.projects).set({ isAdvertising: false, adMarking: null }).where(eq(schema.projects.id, projectId));
      return null;
    }
    const advertiser = typeof body.advertiser === 'string' ? body.advertiser.trim() : '';
    const erid = typeof body.erid === 'string' ? body.erid.trim() : '';
    const inn = typeof body.inn === 'string' ? body.inn.replace(/\s/g, '') : '';
    if (advertiser.length < 2 || advertiser.length > 200) throw new UnprocessableEntityException({ error: { code: 'AD_ADVERTISER', message: 'Укажите рекламодателя: наименование или ФИО (от 2 до 200 знаков).' } });
    if (!/^[A-Za-z0-9]{4,64}$/.test(erid)) throw new UnprocessableEntityException({ error: { code: 'AD_ERID', message: 'Укажите токен рекламы (erid): латинские буквы и цифры, от 4 знаков.' } });
    if (inn !== '' && !/^(\d{10}|\d{12})$/.test(inn)) throw new UnprocessableEntityException({ error: { code: 'AD_INN', message: 'ИНН — 10 или 12 цифр.' } });
    const ad: AdMarking = { advertiser, erid, ...(inn ? { inn } : {}) };
    await this.db.update(schema.projects).set({ isAdvertising: true, adMarking: ad }).where(eq(schema.projects.id, projectId));
    return ad;
  }

  async getAdvertising(userId: string, projectId: string): Promise<AdMarking | null> {
    const row = await this.assertOwner(userId, projectId);
    return row.isAdvertising && row.adMarking ? row.adMarking : null;
  }

  /** PL-23 · the creator confirmed the screen «Вы становитесь оператором ПД»; the time is the server's. */
  async acknowledgeOperator(userId: string, projectId: string): Promise<{ acknowledgedAt: Date }> {
    await this.assertOwner(userId, projectId);
    const acknowledgedAt = new Date();
    await this.db.update(schema.projects).set({ operatorAckAt: acknowledgedAt }).where(eq(schema.projects.id, projectId));
    return { acknowledgedAt };
  }

  /** PL-23: record DPA (D6) acceptance for this project. */
  async acceptDpa(userId: string, projectId: string): Promise<{ acceptedAt: Date }> {
    await this.assertOwner(userId, projectId);
    const acceptedAt = new Date();
    await this.db.update(schema.projects).set({ dpaAcceptedAt: acceptedAt }).where(eq(schema.projects.id, projectId));
    return { acceptedAt };
  }

  /** PL-23: get operator info and DPA status. */
  async getOperatorInfo(
    userId: string,
    projectId: string,
  ): Promise<{ operatorInfo: OperatorInfo | null; dpaAcceptedAt: Date | null; operatorAckAt: Date | null }> {
    const row = await this.assertOwner(userId, projectId);
    return {
      operatorInfo: row.operatorInfo ? (row.operatorInfo as unknown as OperatorInfo) : null,
      dpaAcceptedAt: dpaAcceptedCurrent(row.dpaAcceptedAt) ? row.dpaAcceptedAt : null,
      operatorAckAt: row.operatorAckAt ?? null,
    };
  }

  /** The settings as the cabinet sees them: the password hash is replaced by the sign that there is a password. */
  private forOwner(settings: ProjectSettings): ProjectSettings {
    const { passwordHash, password: _password, ...rest } = settings;
    return passwordHash ? { ...rest, hasPassword: true } : rest;
  }

  /** The settings of the owner and whether publishing needs an age category here (the editor asks for it on «Опубликовать»). */
  async getAccessSettings(userId: string, projectId: string): Promise<ProjectSettings & { ageRatingRequired: boolean; noticeModes: NoticeModes; indexingAllowed: boolean; copyAllowed: boolean }> {
    const row = await this.assertOwner(userId, projectId);
    return { ...this.forOwner((row.settings ?? {})), ageRatingRequired: this.ageRatingRequired === true, noticeModes: await this.noticeModes(row.ownerId, projectId, row.settings ?? {}), indexingAllowed: (await this.entitlements.limitsOfProject(row.ownerId, projectId)).plan.limits.allowIndexing, copyAllowed: (await this.entitlements.planOf(row.ownerId)).limits.allowCopy === true };
  }

  /** P7.1 · what the editor shows of the plan of the build: its name and the limits of screens and rules. */
  async getLimits(userId: string, projectId: string): Promise<{ plan: { code: string; title: string }; screens: number; rules: number; behaviors: 'all' | string[]; premiumTransitions: boolean; audio: boolean; contacts: boolean }> {
    const row = await this.assertOwner(userId, projectId);
    const { plan } = await this.entitlements.limitsOfProject(row.ownerId, projectId);
    return { plan: { code: plan.code, title: plan.title }, screens: plan.limits.screensPerProject, rules: plan.limits.rulesPerProject, behaviors: plan.limits.behaviors, premiumTransitions: plan.limits.premiumTransitions, audio: plan.limits.audio, contacts: plan.limits.contactsCollection };
  }

  /** PL-01: the address of the build and whether the plan lets the creator change it. */
  async getSlug(userId: string, projectId: string): Promise<{ slug: string; allowed: boolean; planTitle: string }> {
    const row = await this.assertOwner(userId, projectId);
    const { plan } = await this.entitlements.limitsOfProject(row.ownerId, projectId);
    return { slug: row.slug, allowed: plan.limits.customSlug, planTitle: plan.title };
  }

  /** PL-01: own address of the build (`/s/{slug}`) on the plans that have it; QR codes keep working (they point to `/q/{code}`). */
  async setSlug(userId: string, projectId: string, requested: unknown): Promise<{ slug: string }> {
    const row = await this.assertOwner(userId, projectId);
    const parsed = customSlugSchema.safeParse(typeof requested === 'string' ? requested.trim() : requested);
    if (!parsed.success) throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? 'Адрес указан неверно.' } });
    const slug = parsed.data;
    const { plan } = await this.entitlements.limitsOfProject(row.ownerId, projectId);
    if (!plan.limits.customSlug) {
      throw new HttpException({ error: { code: 'PLAN_LIMIT', message: `Свой адрес ссылки недоступен на тарифе «${plan.title}». Включите «Праздник» для этой сборки или оформите подписку.` } }, 402);
    }
    if (slug === row.slug) return { slug };
    const taken = () => new HttpException({ error: { code: 'SLUG_TAKEN', message: 'Этот адрес занят. Выберите другой.' } }, 409);
    if (RESERVED_SLUGS.has(slug)) throw taken();
    const [other] = await this.db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.slug, slug)).limit(1);
    if (other) throw taken();
    try {
      await this.db.update(schema.projects).set({ slug }).where(eq(schema.projects.id, projectId));
    } catch (e) {
      // Two people took the same address at once: the unique index lets one of them.
      if ((e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505') throw taken();
      throw e;
    }
    return { slug };
  }

  async updateAccessSettings(userId: string, projectId: string, settings: Partial<ProjectSettings>): Promise<ProjectSettings & { noticeModes: NoticeModes }> {
    const row = await this.assertOwner(userId, projectId);
    const { password } = settings;
    // ASVS V5.1.2: only the settings the cabinet offers are taken from the body; nothing else (the hash of the password, a key
    // somebody invented) gets into the stored settings.
    const incoming: Record<string, unknown> = {};
    for (const key of ACCESS_SETTING_KEYS) if (key in settings) incoming[key] = (settings as Record<string, unknown>)[key];
    const bad = () => new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Настройка указана неверно.' } });
    for (const key of ['scheduledOpenAt', 'scheduledCloseAt'] as const) {
      const v = incoming[key];
      if (v !== undefined && v !== null && (typeof v !== 'string' || Number.isNaN(Date.parse(v)))) throw bad();
    }
    for (const key of ['age18', 'singleAttempt', 'restartOnReload', 'showBack'] as const) {
      const v = incoming[key];
      if (v !== undefined && v !== null && typeof v !== 'boolean') throw bad();
    }
    if (incoming.ageRating !== undefined && incoming.ageRating !== null && !(AGE_RATINGS as readonly unknown[]).includes(incoming.ageRating)) {
      throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Возрастная категория — 0+, 6+, 12+, 16+ или 18+.' } });
    }
    if (incoming.answersRetentionDays !== undefined && incoming.answersRetentionDays !== null && (!Number.isInteger(incoming.answersRetentionDays) || (incoming.answersRetentionDays as number) < 1 || (incoming.answersRetentionDays as number) > 3650)) {
      throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Срок хранения ответов — от 1 до 3650 дней.' } });
    }
    if (incoming.allowIndexing !== undefined && incoming.allowIndexing !== null) {
      if (typeof incoming.allowIndexing !== 'boolean') throw bad();
      if (incoming.allowIndexing && !(await this.entitlements.limitsOfProject(row.ownerId, projectId)).plan.limits.allowIndexing) {
        throw new HttpException({ error: { code: 'PLAN_LIMIT', message: 'Разрешить поиск по сборке можно на тарифе «Про».' } }, 402);
      }
    }
    if (incoming.allowCopy !== undefined && incoming.allowCopy !== null) {
      if (typeof incoming.allowCopy !== 'boolean') throw bad();
      if (incoming.allowCopy && !(await this.entitlements.planOf(row.ownerId)).limits.allowCopy) {
        throw new HttpException({ error: { code: 'PLAN_LIMIT', message: 'Разрешать копирование сборки можно на тарифе «Автор» и выше.' } }, 402);
      }
    }
    if (settings.notifications !== undefined) {
      const passage = (settings.notifications as { passage?: unknown } | null)?.passage;
      if (!isPassageMode(passage)) throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Уведомления о прохождениях — сразу, раз в час, раз в день или выключены.' } });
      const allowed = allowedPassageModes((await this.entitlements.limitsOfProject(row.ownerId, projectId)).plan.limits.notifications);
      if (!allowed.includes(passage)) throw new BadRequestException({ error: { code: 'PLAN_LIMIT', message: 'На вашем тарифе уведомления приходят раз в день. Чаще — на платных тарифах.' } });
      incoming.notifications = { passage };
    }
    if (incoming.closedText !== undefined && incoming.closedText !== null && (typeof incoming.closedText !== 'string' || incoming.closedText.length > 1000)) throw bad();
    const merged: ProjectSettings = { ...((row.settings ?? {}) as ProjectSettings), ...(incoming as Partial<ProjectSettings>) };
    // P8.7: an «18+» project always asks the age before the start — the creator cannot switch the question off.
    if (merged.ageRating === 18) merged.age18 = true;
    for (const key of ['maxStarts', 'maxCompletions'] as const) {
      const v = merged[key];
      if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 1 || v > 10_000_000)) {
        throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Лимит — целое число от 1.' } });
      }
    }
    // PL-08: a new password replaces the hash, an empty one removes it.
    if (typeof password === 'string') {
      if (password === '') delete merged.passwordHash;
      else if (password.length < 4 || password.length > 100) throw new BadRequestException({ error: { code: 'INVALID_INPUT', message: 'Пароль — от 4 до 100 знаков.' } });
      else merged.passwordHash = await hashPassword(password);
    }
    delete merged.password;
    await this.db
      .update(schema.projects)
      .set({ settings: merged as Record<string, unknown> })
      .where(eq(schema.projects.id, projectId));
    return { ...this.forOwner(merged), noticeModes: await this.noticeModes(row.ownerId, projectId, merged) };
  }

  private async noticeModes(ownerId: string, projectId: string, settings: ProjectSettings): Promise<NoticeModes> {
    const allowed = allowedPassageModes((await this.entitlements.limitsOfProject(ownerId, projectId)).plan.limits.notifications);
    return { allowed, effective: effectivePassageMode(allowed, settings) };
  }

  private async assertOwner(userId: string, projectId: string) {
    const rows = await this.db
      .select({
        id: schema.projects.id,
        ownerId: schema.projects.ownerId,
        title: schema.projects.title,
        slug: schema.projects.slug,
        status: schema.projects.status,
        moderationStatus: schema.projects.moderationStatus,
        settings: schema.projects.settings,
        operatorInfo: schema.projects.operatorInfo,
        dpaAcceptedAt: schema.projects.dpaAcceptedAt,
        operatorAckAt: schema.projects.operatorAckAt,
        isAdvertising: schema.projects.isAdvertising,
        adMarking: schema.projects.adMarking,
        createdAt: schema.projects.createdAt,
        deletedAt: schema.projects.deletedAt,
      })
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), isNull(schema.projects.deletedAt)));
    const row = rows[0];
    if (!row) throw new NotFoundException();
    if (row.ownerId !== userId) throw new ForbiddenException();
    return row;
  }
}
