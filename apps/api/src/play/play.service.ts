import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { NotificationsService } from '../admin/notifications.service.js';
import { BoardService } from '../board/board.service.js';
import { hashIp } from '../auth/ip-hash.js';
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId, PD_FIELD_TEXT, pdFieldsOf, type ProjectDocument, type PublicDocument, type ThemeTokens, toPublicDocument } from '@blokum/schema';
import { API_CONFIG, DB } from '../tokens.js';
import { type ApiConfig } from '../config.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { LocalStorageService, servedKey } from '../media/storage.js';
import { type ProjectSettings } from '../projects/projects.service.js';
import { checkUnlockToken, deviceHash, unlockToken, verifyPassword } from './secrets.js';
import { type CreatorLimitNotice, creatorLimitNotice } from './creator-limits.js';
import { PLAY_CAPTCHA, type PlayCaptcha, admitByAddress } from './smart-captcha.js';


/** The first state a participant meets (docs/01-PRODUCT-SPEC.md §10.3). */
export type PlayView = PlayOpen | PlayBlocked;

/** PL-05: `noindex` unless the creator allowed indexing and the plan still has it (a lowered plan closes the build again). */
function indexable(settings: unknown, planAllows: boolean): boolean {
  return planAllows && (settings as { allowIndexing?: unknown } | null)?.allowIndexing === true;
}

export interface PlayOpen {
  state: 'ok';
  projectId: string;
  versionId: string;
  slug: string;
  title: string;
  description: string;
  /** Own picture for link previews (PL-04): a media file of the published version. */
  ogImageId: string | null;
  /** noindex by default (PL-05); a paid tariff may allow indexing. */
  indexable: boolean;
  /** PL-22: on a tariff with direct links a link opens at once, without the page «Вы переходите на другой сайт» (the links are checked at publication, TS-05). */
  directLinks: boolean;
  document: PublicDocument;
  /**
   * Kinds of the media the document refers to, so the player draws a picture, a video or a sound as it should.
   * TS-24: entries with `stub` are not available to serve but need a placeholder in the player.
   */
  media: Record<string, { kind: string; mime: string; stub?: 'processing' | 'blocked' }>;
  /**
   * TH-04: пользовательские шрифты, используемые в документе.
   * fontId → { family: "bk-font-{fontId}", styles: { "400": mediaId, "700": mediaId2 } }
   */
  fonts: Record<string, { family: string; styles: Record<string, string> }>;
  /** PL-16 · the tariff of the creator asks for the mark «Сделано в Блоккере — создать свою». */
  watermark: boolean;
  /** P8.7 · the age mark in the footer: 0, 6, 12, 16, 18, or null when the creator has not chosen one. */
  ageRating: number | null;
  /** PL-11 · the creator allows the «← Назад» button in the player. */
  showBack: boolean;
  /** TPL-05.4 · this project is the example of a system template: the player offers «Собрать такую же» (the address of the template page). */
  buildSimilar: { slug: string } | null;
  /** ADR-120 · the creator lets anybody copy this project: the player offers «Скопировать себе». */
  copyable: boolean;
  /** D-18 · the address of the board when the creator switched it on and wants the button on the last screen. */
  board: { code: string } | null;
  /** PL-18 · an advertising project says so: who advertises and the erid. */
  ad: { advertiser: string; inn?: string; erid: string } | null;
  /** Given after the right password: the browser keeps it for the tab and sends it with later calls (PL-08). */
  unlock?: string;
  /**
   * PL-08, PL-09 · a project behind a password or «18+»: the key the player adds to the addresses of the files (`?k=`). The files of
   * such a project are not given without it — except the picture of the link preview, which messengers fetch (ADR-132).
   */
  mediaKey?: string;
}

/** A state with no document: the theme is enough to draw it. */
export interface PlayBlocked {
  state: 'not_open' | 'closed' | 'password' | 'age18';
  slug: string;
  projectId: string;
  title: string;
  /** What the creator wrote for this state, or the standard text. */
  text: string;
  opensAt?: string;
  theme: ThemeTokens;
  /** The proof of the password, when the next gate («18+») is still ahead. */
  unlock?: string;
}

/** What the browser says about itself; the server trusts none of it beyond what it can check. */
export interface PlayContext {
  unlock?: string | undefined;
  ageConfirmed?: boolean | undefined;
  now?: Date;
}

const fail = (status: number, code: string, message: string): HttpException => new HttpException({ error: { code, message } }, status);
const unavailable = (): HttpException => fail(404, 'UNAVAILABLE', 'Недоступно');

const monthStart = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export interface UsageNotice {
  kind: 'usage-80' | 'usage-100';
  title: string;
  body: string;
}

/** P7.2 · PL-07: the message to the creator when `used` passages are reached of `limit`; null when this start crosses nothing. `projectTitle` is set for the pass «Праздник», whose limit is the project's. */
export function usageNotice(used: number, limit: number, projectTitle: string | null): UsageNotice | null {
  if (limit < 1) return null;
  const where = projectTitle ? `сборки «${projectTitle.slice(0, 80)}» за срок пропуска` : 'в этом месяце';
  if (used === limit) {
    return {
      kind: 'usage-100',
      title: 'Лимит прохождений исчерпан',
      body: `Использовано ${used} из ${limit} прохождений ${where}. Новые участники увидят «Временно недоступно», а те, кто уже начал, смогут закончить. Чтобы сборка снова принимала участников, перейдите на тариф с большим лимитом в разделе «Тарифы».`,
    };
  }
  if (used === Math.ceil(limit * 0.8)) {
    return {
      kind: 'usage-80',
      title: 'Использовано 80 % прохождений',
      body: `Использовано ${used} из ${limit} прохождений ${where}. Когда лимит закончится, новые участники не смогут начать. Если ждёте ещё гостей, подключите тариф с большим лимитом в разделе «Тарифы».`,
    };
  }
  return null;
}

/** An unfinished passage counts against the completion limit only while it is fresh. */
const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
const PASSWORD_TRIES = 10;
const PASSWORD_WINDOW_MS = 10 * 60 * 1000;

/** PL-16, PL-18 · what the player must show whatever the creator drew: the tariff's mark and the advertising label. */
/** PL-04 · картинка превью ссылки: своя картинка автора, а если её нет — снимок первого экрана, сделанный при публикации. */
export function previewImageId(doc: ProjectDocument): string | null {
  const own = doc.meta.ogImage;
  if (own?.source === 'media') return own.id;
  const shot = doc.meta.ogSnapshot;
  return shot?.source === 'media' ? shot.id : null;
}

function marks(p: { isAdvertising: boolean; adMarking: { advertiser: string; inn?: string; erid: string } | null; settings?: unknown }, watermark: boolean): Pick<PlayOpen, 'watermark' | 'ad' | 'ageRating' | 'showBack'> {
  const rating = (p.settings as { ageRating?: unknown } | null | undefined)?.ageRating;
  return { watermark, ad: p.isAdvertising && p.adMarking ? p.adMarking : null, ageRating: typeof rating === 'number' ? rating : null, showBack: (p.settings as { showBack?: unknown } | null | undefined)?.showBack === true };
}

export function deviceTypeOf(userAgent: string | undefined): 'PHONE' | 'TABLET' | 'DESKTOP' | 'UNKNOWN' {
  if (!userAgent) return 'UNKNOWN';
  if (/iPad|Tablet|Nexus 7|SM-T\d/i.test(userAgent)) return 'TABLET';
  if (/Mobi|iPhone|Android/i.test(userAgent)) return 'PHONE';
  return 'DESKTOP';
}

/** PL-01…PL-10 · what the player reads: the published copy of a project, whether it can be opened now, and admission. */
@Injectable()
export class PlayService {
  private readonly tries = new Map<string, { n: number; since: number }>();
  private triesSweepAt = 0;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly storage: LocalStorageService,
    private readonly entitlements: EntitlementsService,
    @Optional() private readonly flags?: FeatureFlagsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly board?: BoardService,
    @Optional() @Inject(PLAY_CAPTCHA) private readonly captcha?: PlayCaptcha | null,
  ) {}

  /**
   * TS-13 · over the hourly limit of an address a start needs the captcha (review P11.7-3, В-6): many people behind one address are
   * let in one by one, a script is not. Without the keys of SmartCaptcha, and over ten limits an hour in any case, the start is refused.
   */
  private async admitAddress(recent: number, token: unknown, ip: string): Promise<void> {
    await admitByAddress(this.captcha ?? null, { recent, limit: this.config.playLimits?.startsPerHourPerIp ?? 120, token, ip, refused: 'Слишком много запусков с вашего адреса. Попробуйте позже.' });
  }

  /** PL-27 · the published version of a project that plays now (player on, not blocked); `Недоступно` otherwise. Used by rooms. */
  async playable(projectId: string): Promise<{ id: string; ownerId: string; title: string; versionId: string; doc: ProjectDocument }> {
    const p = await this.published({ projectId });
    return { id: p.id, ownerId: p.ownerId, title: p.title, versionId: p.versionId, doc: p.doc };
  }

  private async published(by: { slug: string } | { projectId: string }) {
    // AD-07: with the player off every project answers «Недоступно».
    if (this.flags && !(await this.flags.isEnabled('PLAYER_ENABLED'))) throw unavailable();
    const [row] = await this.db
      .select({
        id: schema.projects.id,
        ownerId: schema.projects.ownerId,
        slug: schema.projects.slug,
        title: schema.projects.title,
        status: schema.projects.status,
        moderationStatus: schema.projects.moderationStatus,
        settings: schema.projects.settings,
        isAdvertising: schema.projects.isAdvertising,
        adMarking: schema.projects.adMarking,
        versionId: schema.projectVersions.id,
        document: schema.projectVersions.document,
      })
      .from(schema.projects)
      .innerJoin(schema.projectVersions, eq(schema.projects.publishedVersionId, schema.projectVersions.id))
      .where(and('slug' in by ? eq(schema.projects.slug, by.slug) : eq(schema.projects.id, by.projectId), isNull(schema.projects.deletedAt)));
    // 1. Exists, published, not blocked — otherwise «Недоступно» without telling why.
    if (!row || row.status !== 'PUBLISHED' || row.moderationStatus === 'BLOCKED') throw unavailable();
    return { ...row, doc: row.document as unknown as ProjectDocument, settings: (row.settings ?? {}) as ProjectSettings };
  }

  /**
   * PL-23 · B-20 · ADR-131 · the text of the consent the participant gives in this project: the template of the service with the
   * creator's details (operator), the purpose and term they named and the personal data the published project actually asks for.
   * `null` when the project asks for no personal data or the creator has not filled the details (then it cannot be published either).
   */
  async consentText(projectId: string, opts: { room?: boolean } = {}): Promise<{ title: string; version: number; markdown: string } | null> {
    const p = await this.published({ projectId });
    // PL-27 · B-20 · a member of a room gives a name to be seen by the others, so the consent of a room always names it.
    const fields = opts.room ? [...new Set(['name' as const, ...pdFieldsOf(p.doc)])] : pdFieldsOf(p.doc);
    if (fields.length === 0) return null;
    const [row] = await this.db.select({ operatorInfo: schema.projects.operatorInfo }).from(schema.projects).where(eq(schema.projects.id, p.id));
    const info = (row?.operatorInfo ?? null) as { name?: string; inn?: string; email?: string; purpose?: string; retentionPeriod?: string } | null;
    if (!info?.name || !info.email || !info.purpose || !info.retentionPeriod) return null;
    const [template] = await this.db
      .select({ version: schema.legalDocuments.version, bodyMd: schema.legalDocuments.bodyMd })
      .from(schema.legalDocuments)
      .where(eq(schema.legalDocuments.type, 'PARTICIPANT_CONSENT_TEMPLATE'))
      .orderBy(desc(schema.legalDocuments.version))
      .limit(1);
    if (!template) return null;
    const one = (t: string): string => t.replace(/\s+/g, ' ').trim();
    const values: Record<string, string> = {
      СБОРКА_НАЗВАНИЕ: one(p.title),
      СОЗДАТЕЛЬ_ФИО_ИЛИ_НАЗВАНИЕ: one(info.name),
      СОЗДАТЕЛЬ_ИНН: one(info.inn ?? ''),
      СОЗДАТЕЛЬ_EMAIL: one(info.email),
      СБОРКА_ЦЕЛЬ_ОБРАБОТКИ: one(info.purpose),
      СБОРКА_ПЕРЕЧЕНЬ_ПД: fields.map((f) => PD_FIELD_TEXT[f]).join(', '),
      СБОРКА_СРОК_ХРАНЕНИЯ: one(info.retentionPeriod),
    };
    const markdown = template.bodyMd
      // The note for the editors of the template is not part of the text the participant reads.
      .replace(/^> \*\*Шаблон\*\*.*\n\n?/m, '')
      // The edition is shown by the page itself.
      .replace(/^Версия \d+\.\n\n?/m, '')
      // A private person may have no ИНН to show: the clause goes away instead of «не указан».
      .replace(info.inn ? /(?!)/ : /, ИНН: \{\{СОЗДАТЕЛЬ_ИНН\}\} \(при наличии\)/, '')
      .replace(/ \(при наличии\)/, '')
      .replace(/\{\{([А-ЯЁA-Z_]+)\}\}/g, (all: string, key: string) => values[key] ?? all);
    return { title: `Согласие на обработку персональных данных — «${one(p.title)}»`, version: template.version, markdown };
  }

  private async counters(projectId: string): Promise<{ starts: number; completions: number }> {
    const rows = await this.db.select({ kind: schema.limitCounters.kind, value: schema.limitCounters.value }).from(schema.limitCounters).where(eq(schema.limitCounters.projectId, projectId));
    return { starts: rows.find((r) => r.kind === 'STARTS')?.value ?? 0, completions: rows.find((r) => r.kind === 'COMPLETIONS')?.value ?? 0 };
  }

  /** 2 and 3 of §10.3: the schedule and the limits of the creator (PL-06): null when the project is open. */
  private async closedReason(p: Awaited<ReturnType<PlayService['published']>>, now: Date): Promise<{ state: 'not_open' | 'closed'; text: string; opensAt?: string } | null> {
    const closedText = p.settings.closedText?.trim() || p.doc.theme.tokens.systemScreens.closed.text || 'Сборка закрыта';
    const opens = p.settings.scheduledOpenAt ? new Date(p.settings.scheduledOpenAt) : null;
    const closes = p.settings.scheduledCloseAt ? new Date(p.settings.scheduledCloseAt) : null;
    if (opens && now < opens) return { state: 'not_open', text: `Откроется ${opens.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'long', timeStyle: 'short' })} (МСК)`, opensAt: opens.toISOString() };
    if (closes && now >= closes) return { state: 'closed', text: closedText };
    if (p.settings.maxStarts || p.settings.maxCompletions) {
      const { starts, completions } = await this.counters(p.id);
      if ((p.settings.maxStarts && starts >= p.settings.maxStarts) || (p.settings.maxCompletions && completions >= p.settings.maxCompletions)) return { state: 'closed', text: closedText };
    }
    return null;
  }

  private unlocked(p: { id: string; settings: ProjectSettings }, token: string | undefined): boolean {
    return !p.settings.passwordHash || checkUnlockToken(this.config.totpSecretKey, p.id, p.settings.passwordHash, token);
  }

  /** The open project of a published version for a participant who is already in it (resuming a passage). */
  async openFor(projectId: string, versionId: string, roomProof?: { unlock?: string | undefined; age18?: boolean }): Promise<PlayOpen> {
    const [row] = await this.db
      .select({ slug: schema.projects.slug, ownerId: schema.projects.ownerId, title: schema.projects.title, isAdvertising: schema.projects.isAdvertising, adMarking: schema.projects.adMarking, settings: schema.projects.settings, document: schema.projectVersions.document })
      .from(schema.projectVersions)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.projectVersions.projectId))
      .where(and(eq(schema.projectVersions.id, versionId), eq(schema.projects.id, projectId)));
    if (!row) throw unavailable();
    if (roomProof) {
      const settings = row.settings as ProjectSettings;
      if (!this.unlocked({ id: projectId, settings }, roomProof.unlock)) throw fail(403, 'PASSWORD_REQUIRED', 'Нужен пароль.');
      if (settings.age18 && roomProof.age18 !== true) throw fail(403, 'AGE_REQUIRED', 'Нужно подтвердить возраст.');
    }
    const doc = row.document as unknown as ProjectDocument;
    const limits = (await this.entitlements.limitsOfProject(row.ownerId, projectId)).plan.limits;
    const fontsMap = await this.fontsOf(row.ownerId, doc);
    const media = await this.mediaOf(row.ownerId, doc);
    // Добавляем WOFF2 медиафайлы шрифтов в карту media
    for (const [, fontInfo] of Object.entries(fontsMap)) {
      for (const [, mid] of Object.entries(fontInfo.styles)) {
        media[mid] = { kind: 'FONT_SOURCE', mime: 'font/woff2' };
      }
    }
    return {
      state: 'ok',
      projectId,
      versionId,
      slug: row.slug,
      title: doc.meta.title,
      description: doc.meta.description,
      ogImageId: previewImageId(doc),
      indexable: indexable(row.settings, limits.allowIndexing),
      directLinks: limits.directExternalLinks,
      document: toPublicDocument(doc),
      media,
      fonts: fontsMap,
      ...marks(row, limits.watermark),
      buildSimilar: await this.buildSimilarOf(projectId),
      copyable: await this.copyableOf(row.ownerId, (row.settings ?? {})),
      board: (await this.board?.finishLink(projectId).catch(() => null)) ?? null,
      ...this.mediaKeyField(projectId, versionId, row.settings ?? {}),
    };
  }

  /**
   * ADR-120 · «Скопировать себе» is offered when the creator switched copying on, the project has no password, and the creator is on
   * «Автор» or up right now (a creator back on «Старт» stops it; the pass «Праздник» does not give it).
   */
  private async copyableOf(ownerId: string | null, settings: ProjectSettings): Promise<boolean> {
    if (!ownerId || settings.allowCopy !== true || settings.passwordHash) return false;
    return (await this.entitlements.planOf(ownerId)).limits.allowCopy === true;
  }

  /** TPL-05.4 · only the example of a system template with a page gets the button, whatever the tariff of its owner. */
  private async buildSimilarOf(projectId: string): Promise<{ slug: string } | null> {
    const [t] = await this.db
      .select({ slug: schema.templates.slug })
      .from(schema.templates)
      .where(and(eq(schema.templates.exampleProjectId, projectId), eq(schema.templates.isSystem, true), isNull(schema.templates.deletedAt), isNotNull(schema.templates.slug)));
    return t?.slug ? { slug: t.slug } : null;
  }

  async view(slug: string, ctx: PlayContext = {}): Promise<PlayView> {
    const now = ctx.now ?? new Date();
    const p = await this.published({ slug });
    const blocked = (state: PlayBlocked['state'], text: string, opensAt?: string): PlayBlocked => ({ state, slug: p.slug, projectId: p.id, title: p.title, text, ...(opensAt ? { opensAt } : {}), theme: p.doc.theme.tokens });
    const closed = await this.closedReason(p, now);
    if (closed) return blocked(closed.state, closed.text, closed.opensAt);
    // 5. Password, 6. «18+»: the document is not sent before they are passed.
    if (!this.unlocked(p, ctx.unlock)) return blocked('password', p.doc.theme.tokens.systemScreens.password.text || 'Введите пароль, чтобы открыть');
    if (p.settings.age18 && !ctx.ageConfirmed) return blocked('age18', p.doc.theme.tokens.systemScreens.age18.text || 'Материал для тех, кому есть 18 лет');
    const limits = (await this.entitlements.limitsOfProject(p.ownerId, p.id, now)).plan.limits;
    const media = await this.mediaOf(p.ownerId, p.doc);
    const fontsMap = await this.fontsOf(p.ownerId, p.doc);
    // Добавляем WOFF2 медиафайлы шрифтов в карту media
    for (const [, fontInfo] of Object.entries(fontsMap)) {
      for (const [, mid] of Object.entries(fontInfo.styles)) {
        media[mid] = { kind: 'FONT_SOURCE', mime: 'font/woff2' };
      }
    }
    return {
      state: 'ok',
      projectId: p.id,
      versionId: p.versionId,
      slug: p.slug,
      title: p.doc.meta.title,
      description: p.doc.meta.description,
      ogImageId: previewImageId(p.doc),
      indexable: indexable(p.settings, limits.allowIndexing),
      directLinks: limits.directExternalLinks,
      document: toPublicDocument(p.doc),
      media,
      fonts: fontsMap,
      ...marks(p, limits.watermark),
      buildSimilar: await this.buildSimilarOf(p.id),
      copyable: await this.copyableOf(p.ownerId, p.settings),
      board: (await this.board?.finishLink(p.id).catch(() => null)) ?? null,
      ...this.mediaKeyField(p.id, p.versionId, p.settings),
    };
  }

  /** PL-08, PL-09 · «Войти»: the password and/or the confirmation of age; the answer is the open project with the proof of the password. */
  async enter(slug: string, body: { password?: unknown; age18?: unknown }, ip: string): Promise<PlayView> {
    const p = await this.published({ slug });
    const token = await this.passwordProof(p, body.password, ip);
    const next = await this.view(slug, { unlock: token, ageConfirmed: body.age18 === true });
    return token ? { ...next, unlock: token } : next;
  }

  /** PL-08, PL-09 · rooms use the same password proof and age confirmation as the published project. */
  async requireRoomAccess(projectId: string, body: { unlock?: unknown; password?: unknown; age18?: unknown }, ip?: string): Promise<string | undefined> {
    const p = await this.published({ projectId });
    let unlock = typeof body.unlock === 'string' ? body.unlock : undefined;
    if (!this.unlocked(p, unlock)) {
      if (ip === undefined || typeof body.password !== 'string' || body.password === '') throw fail(403, 'PASSWORD_REQUIRED', 'Нужен пароль.');
      unlock = await this.passwordProof(p, body.password, ip);
    }
    if (p.settings.age18 && body.age18 !== true) throw fail(403, 'AGE_REQUIRED', 'Нужно подтвердить возраст.');
    return p.settings.passwordHash ? unlock : undefined;
  }

  private async passwordProof(p: { id: string; settings: ProjectSettings }, password: unknown, ip: string): Promise<string | undefined> {
    const passwordHash = p.settings.passwordHash;
    if (passwordHash) {
      const key = `${ip}:${p.id}`;
      // ADR-132: once a minute the windows that are over are dropped, so the map holds only the last ten minutes.
      const nowMs = Date.now();
      if (nowMs >= this.triesSweepAt) {
        for (const [k, v] of this.tries) if (nowMs - v.since >= PASSWORD_WINDOW_MS) this.tries.delete(k);
        this.triesSweepAt = nowMs + 60_000;
      }
      const t = this.tries.get(key);
      const fresh = t && Date.now() - t.since < PASSWORD_WINDOW_MS ? t : { n: 0, since: Date.now() };
      if (fresh.n >= PASSWORD_TRIES) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Слишком много попыток. Подождите несколько минут.');
      if (typeof password !== 'string' || !(await verifyPassword(password, passwordHash))) {
        this.tries.set(key, { n: fresh.n + 1, since: fresh.since });
        throw fail(403, 'WRONG_PASSWORD', 'Неверный пароль.');
      }
      this.tries.delete(key);
      return unlockToken(this.config.totpSecretKey, p.id, passwordHash);
    }
    return undefined;
  }

  /** PL-08, PL-09 · ADR-132 · the project is behind a gate: a password or «Мне есть 18». */
  private static gated(settings: ProjectSettings): boolean {
    return Boolean(settings.passwordHash) || settings.age18 === true;
  }

  /** The key of the files of a gated published version: HMAC with the key of the server; a new version (or password) — a new key. */
  private mediaKeyOf(projectId: string, versionId: string, settings: ProjectSettings): string {
    return createHmac('sha256', this.config.totpSecretKey).update(`media:${projectId}:${versionId}:${settings.passwordHash ?? ''}`).digest('base64url').slice(0, 32);
  }

  private mediaKeyField(projectId: string, versionId: string, settings: ProjectSettings): { mediaKey?: string } {
    return PlayService.gated(settings) ? { mediaKey: this.mediaKeyOf(projectId, versionId, settings) } : {};
  }

  /** The file of a published version for participants: only media that the published document refers to. */
  async mediaFile(slug: string, mediaId: string, key?: string): Promise<{ path: string; mime: string }> {
    const p = await this.published({ slug });
    // PL-08, PL-09 · ADR-132: behind a password or «18+» a file is given only with the key the open project gave — except the preview picture.
    if (PlayService.gated(p.settings) && mediaId !== previewImageId(p.doc)) {
      const want = Buffer.from(this.mediaKeyOf(p.id, p.versionId, p.settings));
      const got = Buffer.from(typeof key === 'string' ? key : '');
      if (want.length !== got.length || !timingSafeEqual(want, got)) throw unavailable();
    }
    // Проверяем, что mediaId упоминается в документе либо принадлежит шрифту этого проекта
    const inDoc = JSON.stringify(p.doc).includes(`"${mediaId}"`);
    // LB-02 · an item of the platform library the project refers to: the file is the library's, not the owner's; a withdrawn item is not served (LB-04).
    if (inDoc) {
      const [lib] = await this.db
        .select({ active: schema.libraryItems.active, ownerId: schema.media.ownerId, id: schema.media.id, mime: schema.media.mime, status: schema.media.status, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
        .from(schema.libraryItems)
        .innerJoin(schema.media, eq(schema.media.id, schema.libraryItems.mediaId))
        .where(and(eq(schema.libraryItems.id, mediaId), isNull(schema.media.deletedAt)));
      if (lib) {
        if (!lib.active || !lib.ownerId || lib.status !== 'READY') throw unavailable();
        return { path: this.storage.getPath(servedKey(lib.ownerId, lib.id, lib.variants, lib.storagePrefix)), mime: lib.mime };
      }
    }
    if (!inDoc) {
      // TH-04: также проверяем, является ли mediaId WOFF2-файлом шрифта владельца
      const fontRows = await this.db
        .select({ styles: schema.fonts.styles })
        .from(schema.fonts)
        .where(and(eq(schema.fonts.ownerId, p.ownerId), isNull(schema.fonts.deletedAt)));
      const fontHasMedia = fontRows.some((row) =>
        Object.values(row.styles as Record<string, { mediaId: string }>).some((s) => s.mediaId === mediaId),
      );
      if (!fontHasMedia) {
        // LB-02 · the file of a library font that the published document uses
        const lib = await this.libraryFontFile(p.doc, mediaId);
        if (lib) return lib;
        throw unavailable();
      }
    }
    const [m] = await this.db
      .select({ mime: schema.media.mime, status: schema.media.status, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(eq(schema.media.id, mediaId), eq(schema.media.ownerId, p.ownerId), isNull(schema.media.deletedAt)));
    // TS-20, TS-21, TS-24 · ADR-133: only a processed file is served — before READY it is the original as uploaded (no antivirus yet,
    // EXIF with places still inside); the player shows its placeholder until then.
    if (!m || m.status !== 'READY') throw unavailable();
    return { path: this.storage.getPath(servedKey(p.ownerId, mediaId, m.variants, m.storagePrefix)), mime: m.mime };
  }

  /** LB-02 · the WOFF2 file `mediaId` if it belongs to an active library font that the document uses. */
  private async libraryFontFile(doc: ProjectDocument, mediaId: string): Promise<{ path: string; mime: string } | null> {
    const text = JSON.stringify(doc);
    const rows = await this.db
      .select({ id: schema.fonts.id, styles: schema.fonts.styles })
      .from(schema.libraryItems)
      .innerJoin(schema.fonts, eq(schema.fonts.id, schema.libraryItems.fontId))
      .where(and(eq(schema.libraryItems.active, true), isNull(schema.fonts.deletedAt)));
    const hit = rows.find((r) => text.includes(`"${r.id}"`) && Object.values(r.styles as Record<string, { mediaId: string }>).some((s) => s.mediaId === mediaId));
    if (!hit) return null;
    const [m] = await this.db
      .select({ ownerId: schema.media.ownerId, mime: schema.media.mime, status: schema.media.status, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(eq(schema.media.id, mediaId), isNull(schema.media.deletedAt)));
    if (!m || !m.ownerId || m.status !== 'READY') return null;
    return { path: this.storage.getPath(servedKey(m.ownerId, mediaId, m.variants, m.storagePrefix)), mime: m.mime };
  }

  /**
   * TH-04 · собирает карту пользовательских шрифтов документа.
   * Рекурсивно обходит весь документ, ищет FontRef с kind:'font',
   * дедуплицирует, запрашивает таблицу fonts.
   */
  async fontsOf(ownerId: string, doc: ProjectDocument): Promise<PlayOpen['fonts']> {
    const fontIds = new Set<string>();
    // Рекурсивный обход всего дерева — FontRef {kind:'font', id:...} встречается только
    // в theme.tokens.fonts.* и в block.style.text.font, но проще обойти всё сразу.
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (o['kind'] === 'font' && typeof o['id'] === 'string') {
          fontIds.add(o['id']);
          return;
        }
        Object.values(o).forEach(walk);
      }
    };
    walk(doc);
    if (fontIds.size === 0) return {};
    const own = await this.db
      .select({ id: schema.fonts.id, family: schema.fonts.family, styles: schema.fonts.styles })
      .from(schema.fonts)
      .where(and(eq(schema.fonts.ownerId, ownerId), inArray(schema.fonts.id, [...fontIds]), isNull(schema.fonts.deletedAt)));
    // LB-02 · fonts of the platform library; a withdrawn one is not served (the text falls back to the system font, LB-04)
    const lib = await this.db
      .select({ id: schema.fonts.id, family: schema.fonts.family, styles: schema.fonts.styles })
      .from(schema.libraryItems)
      .innerJoin(schema.fonts, eq(schema.fonts.id, schema.libraryItems.fontId))
      .where(and(inArray(schema.fonts.id, [...fontIds]), eq(schema.libraryItems.active, true), isNull(schema.fonts.deletedAt)));
    const rows = [...own, ...lib.filter((l) => !own.some((o) => o.id === l.id))];
    return Object.fromEntries(
      rows.map((row) => {
        const styles = row.styles as Record<string, { mediaId: string }>;
        return [
          row.id,
          {
            family: `bk-font-${row.id}`,
            styles: Object.fromEntries(Object.entries(styles).map(([key, val]) => [key, val.mediaId])),
          },
        ];
      }),
    );
  }

  /** Media the document refers to: owner media (`{source:'media', id}`) and library items (`{source:'library', id}`). */
  private async mediaOf(ownerId: string, doc: ProjectDocument): Promise<PlayOpen['media']> {
    const ownIds = new Set<string>();
    const libIds = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (o.source === 'media' && typeof o.id === 'string') ownIds.add(o.id);
        if (o.source === 'library' && typeof o.id === 'string') libIds.add(o.id);
        Object.values(o).forEach(walk);
      }
    };
    walk(doc);

    const result: PlayOpen['media'] = {};

    if (ownIds.size > 0) {
      const rows = await this.db
        .select({ id: schema.media.id, kind: schema.media.kind, mime: schema.media.mime, status: schema.media.status })
        .from(schema.media)
        .where(and(eq(schema.media.ownerId, ownerId), inArray(schema.media.id, [...ownIds]), isNull(schema.media.deletedAt)));
      // TS-24: include all referenced media but tag non-ready files with a stub marker.
      for (const r of rows) {
        const stub: 'processing' | 'blocked' | undefined =
          r.status === 'BLOCKED' || r.status === 'REJECTED' ? 'blocked' :
          r.status === 'UPLOADED' || r.status === 'PROCESSING' ? 'processing' : undefined;
        result[r.id] = stub ? { kind: r.kind, mime: r.mime, stub } : { kind: r.kind, mime: r.mime };
      }
    }

    // LB-04: library items — withdrawn items become stubs.
    if (libIds.size > 0) {
      const libRows = await this.db
        .select({ id: schema.libraryItems.id, active: schema.libraryItems.active, mediaId: schema.libraryItems.mediaId, mime: schema.media.mime, kind: schema.media.kind })
        .from(schema.libraryItems)
        .leftJoin(schema.media, eq(schema.media.id, schema.libraryItems.mediaId))
        .where(inArray(schema.libraryItems.id, [...libIds]));
      for (const r of libRows) {
        if (!r.active) {
          result[r.id] = { kind: 'IMAGE', mime: 'image/png', stub: 'blocked' };
        } else if (r.mime && r.kind) {
          result[r.id] = { kind: r.kind, mime: r.mime };
        }
      }
    }

    return result;
  }

  /**
   * PL-02 · a scan of the QR code: counted for the access point, and the way to the current address of the project
   * (the code stays the same when the slug changes).
   */
  async scan(code: string, now = new Date()): Promise<{ slug: string; source: string }> {
    const [ap] = await this.db
      .select({ id: schema.accessPoints.id, projectId: schema.accessPoints.projectId, active: schema.accessPoints.active, slug: schema.projects.slug })
      .from(schema.accessPoints)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.accessPoints.projectId))
      .where(and(eq(schema.accessPoints.code, code), isNull(schema.projects.deletedAt)));
    if (!ap || !ap.active) throw unavailable();
    const day = now.toISOString().slice(0, 10);
    for (const accessPointId of [ap.id, '']) {
      await this.db
        .insert(schema.projectStatsDaily)
        .values({ projectId: ap.projectId, day, accessPointId, opens: 1 })
        .onConflictDoUpdate({ target: [schema.projectStatsDaily.projectId, schema.projectStatsDaily.day, schema.projectStatsDaily.accessPointId], set: { opens: sql`${schema.projectStatsDaily.opens} + 1` } });
    }
    return { slug: ap.slug, source: code };
  }

  /**
   * PL-06…PL-11 · the start of a passage: the checks of §10.3 in their order, then the admission under a lock so that a
   * flood of starts never goes over a limit (the project's own limits and the monthly limit of the tariff).
   */
  async start(projectId: string, body: { deviceToken?: unknown; source?: unknown; unlock?: unknown; age18?: unknown; captchaToken?: unknown; room?: unknown }, userAgent: string | undefined, ip: string, now = new Date()): Promise<{ sessionId: string; versionId: string }> {
    const p = await this.published({ projectId });
    // PL-28 · a passage inside a room plays the version the game began with, not a later publication.
    let versionId = p.versionId;
    if (typeof body.room === 'string') {
      const [room] = await this.db.select({ versionId: schema.rooms.versionId }).from(schema.rooms).where(and(eq(schema.rooms.code, body.room), eq(schema.rooms.projectId, p.id), eq(schema.rooms.status, 'ACTIVE')));
      if (!room) throw fail(403, 'ROOM_FINISHED', 'Игра завершена — войти в неё уже нельзя.');
      versionId = room.versionId;
    }
    // TS-13: starts are limited by the hash of the address (rotating every day; the address itself is not kept).
    const ipHash = hashIp(ip, now, 64);
    const [recent] = await this.db.select({ n: count() }).from(schema.participantSessions).where(and(eq(schema.participantSessions.ipHash, ipHash), gte(schema.participantSessions.startedAt, new Date(now.getTime() - 3_600_000))));
    await this.admitAddress(recent?.n ?? 0, body.captchaToken, ip);
    const closed = await this.closedReason(p, now);
    if (closed) throw fail(403, closed.state === 'not_open' ? 'NOT_OPEN' : 'CLOSED', closed.text);
    if (!this.unlocked(p, typeof body.unlock === 'string' ? body.unlock : undefined)) throw fail(403, 'PASSWORD_REQUIRED', 'Нужен пароль.');
    if (p.settings.age18 && body.age18 !== true) throw fail(403, 'AGE_REQUIRED', 'Нужно подтвердить возраст.');
    const device = typeof body.deviceToken === 'string' && body.deviceToken.length >= 8 && body.deviceToken.length <= 100 ? deviceHash(p.id, body.deviceToken) : null;
    if (p.settings.singleAttempt && !device) throw fail(400, 'DEVICE_TOKEN_REQUIRED', 'Не удалось определить устройство.');

    // The tariff is read before the transaction opens: inside it a second connection would be taken from the pool while this one waits.
    const { plan, pass } = await this.entitlements.limitsOfProject(p.ownerId, p.id, now);
    let usage: UsageNotice | null = null;
    let creator: CreatorLimitNotice | null = null;
    const started = await this.db.transaction(async (tx) => {
      // Locks are always taken in the same order (account, then project), so two projects of one account cannot block each other.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'owner:' + p.ownerId}))`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'project:' + p.id}))`);

      const [counter] = await tx.select({ starts: sql<number>`coalesce(max(${schema.limitCounters.value}) filter (where ${schema.limitCounters.kind} = 'STARTS'), 0)`, completions: sql<number>`coalesce(max(${schema.limitCounters.value}) filter (where ${schema.limitCounters.kind} = 'COMPLETIONS'), 0)` }).from(schema.limitCounters).where(eq(schema.limitCounters.projectId, p.id));
      const starts = Number(counter?.starts ?? 0);
      const completions = Number(counter?.completions ?? 0);
      // 3. Limit of the creator (PL-06): started and/or completed. A passage in progress will probably complete, so it holds a place.
      if (p.settings.maxStarts && starts >= p.settings.maxStarts) throw fail(403, 'CLOSED', p.settings.closedText?.trim() || 'Сборка закрыта');
      if (p.settings.maxCompletions) {
        const [active] = await tx
          .select({ n: count() })
          .from(schema.participantSessions)
          .where(and(eq(schema.participantSessions.projectId, p.id), eq(schema.participantSessions.status, 'IN_PROGRESS'), eq(schema.participantSessions.isPreview, false), gt(schema.participantSessions.lastActivityAt, new Date(now.getTime() - ACTIVE_WINDOW_MS))));
        if (completions + (active?.n ?? 0) >= p.settings.maxCompletions) throw fail(403, 'CLOSED', p.settings.closedText?.trim() || 'Сборка закрыта');
      }
      // 4. Limit of the tariff (PL-07): new passages do not start; those already begun go on. The tariff of the account counts
      // passages of the month for the whole account; the pass «Праздник» counts passages of its project for the term of the pass.
      const scoped = plan.limits.completionsScope === 'project' && pass !== null;
      const [month] = scoped
        ? await tx
            .select({ n: count() })
            .from(schema.participantSessions)
            .where(and(eq(schema.participantSessions.projectId, p.id), eq(schema.participantSessions.isPreview, false), gte(schema.participantSessions.startedAt, pass.from)))
        : await tx
            .select({ n: count() })
            .from(schema.participantSessions)
            .innerJoin(schema.projects, eq(schema.projects.id, schema.participantSessions.projectId))
            .where(and(eq(schema.projects.ownerId, p.ownerId), eq(schema.participantSessions.isPreview, false), gte(schema.participantSessions.startedAt, monthStart(now))));
      if ((month?.n ?? 0) >= plan.limits.completionsPerMonth) {
        // P7.5: passages bought extra are spent only after the limit of the tariff; one unit goes with each start.
        const spent = await tx.execute(sql`
          update entitlements set quantity = quantity - 1
          where id = (
            select id from entitlements
            where feature = 'EXTRA_COMPLETIONS' and quantity > 0 and valid_from <= ${now} and (valid_to is null or valid_to > ${now})
              and ${scoped ? sql`project_id = ${p.id}` : sql`user_id = ${p.ownerId} and project_id is null`}
            order by valid_to asc nulls last limit 1 for update)
          returning id`);
        if (spent.rows.length === 0) throw fail(503, 'TEMPORARILY_UNAVAILABLE', 'Временно недоступно');
      }
      // P7.2: the start that takes the tariff to 80 % and the one that takes it to the limit — each happens once in a period, because
      // the count is read under the lock of the account.
      usage = usageNotice((month?.n ?? 0) + 1, plan.limits.completionsPerMonth, scoped ? p.title : null);
      // 7. One attempt from a device (PL-10): a token kept by the browser, never a fingerprint.
      if (p.settings.singleAttempt && device) {
        const [again] = await tx
          .select({ id: schema.participantSessions.id })
          .from(schema.participantSessions)
          .where(and(eq(schema.participantSessions.projectId, p.id), eq(schema.participantSessions.deviceTokenHash, device), ne(schema.participantSessions.status, 'REJECTED'), eq(schema.participantSessions.isPreview, false)))
          .limit(1);
        if (again) throw fail(409, 'ALREADY_PLAYED', 'Вы уже проходили эту сборку.');
      }
      let accessPointId: string | null = null;
      if (typeof body.source === 'string') {
        const [ap] = await tx.select({ id: schema.accessPoints.id }).from(schema.accessPoints).where(and(eq(schema.accessPoints.code, body.source), eq(schema.accessPoints.projectId, p.id)));
        accessPointId = ap?.id ?? null;
      }
      const sessionId = createId();
      await tx.insert(schema.participantSessions).values({ id: sessionId, projectId: p.id, versionId, accessPointId, deviceTokenHash: device, ipHash, deviceType: deviceTypeOf(userAgent), startedAt: now, lastActivityAt: now });
      await tx
        .insert(schema.limitCounters)
        .values({ projectId: p.id, kind: 'STARTS', value: 1 })
        .onConflictDoUpdate({ target: [schema.limitCounters.projectId, schema.limitCounters.kind], set: { value: sql`${schema.limitCounters.value} + 1` } });
      // D-07 · PL-06: this start fills the creator's own limit of starts — counted under the lock of the project, so once.
      creator = creatorLimitNotice('starts', starts + 1, p.settings, p.title);
      return { sessionId, versionId };
    });
    // The message is a courtesy to the creator: its failure must not undo the passage that has begun.
    const notice = usage as UsageNotice | null;
    if (notice && this.notifications) await this.notifications.notify({ userId: p.ownerId, kind: notice.kind, title: notice.title, body: notice.body, projectId: p.id }).catch(() => undefined);
    const own = creator as CreatorLimitNotice | null;
    if (own && this.notifications) await this.notifications.notify({ userId: p.ownerId, kind: own.kind, title: own.title, body: own.body, projectId: p.id }).catch(() => undefined);
    return started;
  }
}
