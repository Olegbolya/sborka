import { createHash, randomInt } from 'node:crypto';
import { HttpException, Inject, Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import {
  type AnswerValue,
  FlowError,
  type FlowState,
  computeResult,
  navigate,
  correctOptionIds,
  createRng,
  finalFeedback,
  hasKey,
  isAnswered,
  isCorrect,
  isQuestion,
  looksLikeCardNumber,
  normalizeAnswer,
  questionScore,
  scoreTotals,
  startFlow,
} from '@blokum/engine';
import { RETENTION, type Block, type ProjectDocument, isPdConsent, limitedOptions, pdFieldsOfBlock, plainText, walkBlocks } from '@blokum/schema';
import { type OptionPlaces, fullOptionsFor, lockOptions, placesFor } from './choice-limits.js';
import { type ApiConfig } from '../config.js';
import { PassageNoticesService } from './passage-notices.service.js';
import { BoardService } from '../board/board.service.js';
import { NotificationsService } from '../admin/notifications.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { creatorLimitNotice } from './creator-limits.js';
import { API_CONFIG, DB } from '../tokens.js';

const fail = (status: number, code: string, message: string): HttpException => new HttpException({ error: { code, message } }, status);
/** PL-24 · the options of the answer that others have taken; the player shows the text and refreshes the places. */
const optionTaken = (takenOptionIds: string[]): HttpException => new HttpException({ error: { code: 'OPTION_TAKEN', message: 'Этот вариант только что заняли — выберите другой.', takenOptionIds } }, 409);
const gone = (): HttpException => fail(404, 'UNAVAILABLE', 'Недоступно');

const MAX_STATE_BYTES = 64 * 1024;
const SESSION_ID = /^[a-z0-9]{16}$/;

/** What the engine needs from a session: its pinned version of the document and the answers given so far. */
interface Loaded {
  session: typeof schema.participantSessions.$inferSelect;
  doc: ProjectDocument;
  ownerId: string;
  /** PL-06 · the creator's own limit of completions, re-checked at the end. */
  settings: { maxCompletions?: number | null; closedText?: string | null };
}

/** The answers of a session as the engine reads them. */
type Answers = Record<string, AnswerValue>;

/** PL-11…PL-15 · a passage on the server: resume, answers (checked and idempotent), feedback, the end with the result. */
@Injectable()
export class PlaySessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly windows = new Map<string, number[]>();
  private sweepAt = 0;
  /** For tests: how many passages are being counted now. */
  get throttledCount(): number {
    return this.windows.size;
  }

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Optional() private readonly flags?: FeatureFlagsService,
    @Optional() private readonly passageNotices?: PassageNoticesService,
    @Optional() private readonly board?: BoardService,
    @Optional() private readonly webhooks?: WebhooksService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private purgeTimer: ReturnType<typeof setInterval> | null = null;

  /** The session id is the participant's capability: unguessable, kept by the browser. */
  private async load(sessionId: string): Promise<Loaded> {
    // AD-07: with the player off no passage goes on.
    if (this.flags && !(await this.flags.isEnabled('PLAYER_ENABLED'))) throw gone();
    if (!SESSION_ID.test(sessionId)) throw gone();
    const [row] = await this.db
      .select({ session: schema.participantSessions, document: schema.projectVersions.document, ownerId: schema.projects.ownerId, settings: schema.projects.settings, status: schema.projects.status, moderation: schema.projects.moderationStatus, deletedAt: schema.projects.deletedAt })
      .from(schema.participantSessions)
      .innerJoin(schema.projectVersions, eq(schema.projectVersions.id, schema.participantSessions.versionId))
      .innerJoin(schema.projects, eq(schema.projects.id, schema.participantSessions.projectId))
      .where(eq(schema.participantSessions.id, sessionId));
    if (!row || row.deletedAt || row.status !== 'PUBLISHED' || row.moderation === 'BLOCKED') throw gone();
    return { session: row.session, doc: row.document as unknown as ProjectDocument, ownerId: row.ownerId, settings: row.settings ?? {} };
  }

  private throttle(sessionId: string, now = Date.now()): void {
    const limit = this.config.playLimits?.answersPerMinutePerSession ?? 240;
    // ADR-132: once a minute the windows of passages that went quiet are dropped — the map does not grow with every passage ever made.
    if (now >= this.sweepAt) {
      for (const [id, times] of this.windows) if (!times.some((t) => now - t < 60_000)) this.windows.delete(id);
      this.sweepAt = now + 60_000;
    }
    const recent = (this.windows.get(sessionId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) throw fail(429, 'TOO_MANY_REQUESTS', 'Слишком часто. Подождите немного.');
    recent.push(now);
    this.windows.set(sessionId, recent);
  }

  private async answersOf(sessionId: string): Promise<Answers> {
    const rows = await this.db.select({ blockId: schema.answers.blockId, value: schema.answers.value }).from(schema.answers).where(and(eq(schema.answers.sessionId, sessionId), eq(schema.answers.source, 'QUESTION')));
    return Object.fromEntries(rows.filter((r) => r.blockId).map((r) => [r.blockId!, r.value as AnswerValue]));
  }

  private questionOf(doc: ProjectDocument, blockId: unknown): { block: Block; screenId: string } {
    if (typeof blockId !== 'string') throw fail(400, 'INVALID_INPUT', 'Не указан вопрос');
    for (const s of doc.screens) for (const b of walkBlocks(s.blocks)) if (b.id === blockId) {
      if (!isQuestion(b)) throw fail(422, 'NOT_A_QUESTION', 'Этот блок не принимает ответы');
      return { block: b, screenId: s.id };
    }
    throw fail(422, 'UNKNOWN_BLOCK', 'Такого вопроса нет');
  }

  /** PL-11 · the saved place of a passage and its answers, after a reload. */
  async resume(sessionId: string): Promise<{ sessionId: string; projectId: string; status: string; versionId: string; runtimeState: Record<string, unknown> | null; answers: Answers; singleAttempt: boolean; restartOnReload: boolean }> {
    const { session } = await this.load(sessionId);
    const [project] = await this.db.select({ settings: schema.projects.settings }).from(schema.projects).where(eq(schema.projects.id, session.projectId));
    const singleAttempt = Boolean(((project?.settings ?? {}) as { singleAttempt?: boolean }).singleAttempt);
    const restartOnReload = Boolean(((project?.settings ?? {}) as { restartOnReload?: boolean }).restartOnReload);
    return { sessionId, projectId: session.projectId, status: session.status, versionId: session.versionId, runtimeState: session.runtimeState ?? null, answers: await this.answersOf(sessionId), singleAttempt, restartOnReload };
  }

  /**
   * PL-12, PL-13 · one answer: checked against the question (PL-15: the key is the server's), a card number is refused
   * and never stored (TS-10), a repeat of the same event changes nothing and an older event never overwrites a newer.
   */
  async answer(sessionId: string, body: { blockId?: unknown; value?: unknown; clientEventId?: unknown; clientTs?: unknown; timeOnScreenMs?: unknown }): Promise<{ stored: boolean; answer: AnswerValue }> {
    this.throttle(sessionId);
    const { session, doc, ownerId } = await this.load(sessionId);
    if (session.status !== 'IN_PROGRESS') throw fail(409, 'SESSION_FINISHED', 'Прохождение уже завершено.');
    const { block, screenId } = this.questionOf(doc, body.blockId);
    if (typeof body.clientEventId !== 'string' || body.clientEventId.length < 6 || body.clientEventId.length > 64) throw fail(400, 'INVALID_INPUT', 'Нет номера события');
    if (typeof body.value !== 'object' || body.value === null) throw fail(400, 'INVALID_INPUT', 'Нет ответа');
    const clientTs = typeof body.clientTs === 'number' && Number.isFinite(body.clientTs) ? Math.round(body.clientTs) : Date.now();
    let answer: AnswerValue;
    try {
      answer = normalizeAnswer(block as Parameters<typeof normalizeAnswer>[0], body.value as AnswerValue);
    } catch (e) {
      if (!(e instanceof FlowError)) throw e;
      if (e.code === 'CARD_LIKE') {
        // The answer is dropped; the creator gets a flag (TS-10), the text itself is not kept anywhere.
        await this.db.insert(schema.playEvents).values({ sessionId, type: 'ACTION', payload: { kind: 'CARD_LIKE_REJECTED', blockId: block.id } });
      }
      throw fail(422, e.code, e.message);
    }
    const instant = doc.settings.feedbackMode === 'instant' && hasKey(block);
    // P8.9: while the mode of the organizer of dissemination is on, every message of a participant to a creator is entered in its journal.
    const ori = this.flags ? await this.flags.isEnabled('ORI_MODE') : false;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'session:' + sessionId}))`);
      const [again] = await tx.select({ id: schema.answers.id }).from(schema.answers).where(and(eq(schema.answers.sessionId, sessionId), eq(schema.answers.clientEventId, body.clientEventId as string)));
      if (again) return { stored: false, answer };
      // B-24, PL-24: a limited option is given to the passage only if a place is left, decided under the lock of the option.
      const wanted = answer.kind === 'choice' ? answer.optionIds : [];
      const limited = limitedOptions(doc).filter((o) => wanted.includes(o.optionId));
      if (limited.length > 0) {
        await lockOptions(tx, session.projectId, limited.map((o) => o.optionId));
        const full = await fullOptionsFor(tx, session.projectId, doc, wanted, sessionId);
        if (full.length > 0) throw optionTaken(full);
      }
      const [existing] = await tx.select().from(schema.answers).where(and(eq(schema.answers.sessionId, sessionId), eq(schema.answers.blockId, block.id)));
      if (existing) {
        // «Сразу»: an answer to a question with a key is final.
        if (instant && isAnswered(existing.value as AnswerValue)) throw fail(409, 'ANSWER_LOCKED', 'Ответ уже засчитан — изменить его нельзя.');
        if ((existing.clientTs ?? 0) > clientTs) return { stored: false, answer: existing.value as AnswerValue };
        await tx
          .update(schema.answers)
          .set({ value: answer, screenId, clientEventId: body.clientEventId as string, clientTs, answeredAt: new Date(), timeOnScreenMs: typeof body.timeOnScreenMs === 'number' ? Math.max(0, Math.round(body.timeOnScreenMs)) : null })
          .where(eq(schema.answers.id, existing.id));
      } else {
        await tx.insert(schema.answers).values({ sessionId, screenId, blockId: block.id, source: 'QUESTION', value: answer, clientEventId: body.clientEventId as string, clientTs, timeOnScreenMs: typeof body.timeOnScreenMs === 'number' ? Math.max(0, Math.round(body.timeOnScreenMs)) : null });
      }
      await tx.update(schema.participantSessions).set({ lastActivityAt: new Date() }).where(eq(schema.participantSessions.id, sessionId));
      // 152-ФЗ ст. 9 ч. 3 · proof of the consent: when, in which passage, which version of the published text (ADR-131).
      if (answer.kind === 'consent' && isPdConsent(block)) {
        await tx.insert(schema.playEvents).values({ sessionId, type: 'ACTION', payload: { kind: answer.value ? 'PD_CONSENT_GIVEN' : 'PD_CONSENT_WITHDRAWN', blockId: block.id, versionId: session.versionId, textUrl: `/legal/consent/${session.projectId}` } });
      }
      if (ori) {
        const at = new Date();
        await tx.insert(schema.commsMetaLog).values({
          kind: 'ANSWER',
          projectId: session.projectId,
          recipientId: ownerId,
          sessionId,
          senderIpHash: session.ipHash,
          senderDevice: session.deviceType,
          bytes: Buffer.byteLength(JSON.stringify(answer), 'utf8'),
          contentUntil: new Date(at.getTime() + RETENTION.oriContentDays * 86_400_000),
        });
      }
      return { stored: true, answer };
    });
  }

  /**
   * L-03, PL-15 · feedback for one answered question («сразу»): whether it is right, which options are right, the points.
   * The key leaves the server only after the participant has answered, and only in the mode that shows it.
   */
  async check(sessionId: string, blockId: unknown): Promise<{ blockId: string; correct: boolean | null; correctOptionIds: string[]; score: number }> {
    this.throttle(sessionId);
    const { doc } = await this.load(sessionId);
    if (doc.settings.feedbackMode !== 'instant') throw fail(409, 'FEEDBACK_NOT_INSTANT', 'Здесь верность ответов показывается не сразу.');
    const { block } = this.questionOf(doc, blockId);
    const answers = await this.answersOf(sessionId);
    const answer = answers[block.id];
    if (!answer || !isAnswered(answer) || !hasKey(block)) throw fail(409, 'NOT_ANSWERED', 'Сначала нужно ответить.');
    return { blockId: block.id, correct: isCorrect(block, answer), correctOptionIds: correctOptionIds(block), score: questionScore(block, answer) };
  }

  /** PL-25 · the places of the limited options for this passage: which are taken and, where the creator allows, how many are left. */
  async places(sessionId: string): Promise<{ options: Record<string, OptionPlaces> }> {
    this.throttle(sessionId);
    const { session, doc } = await this.load(sessionId);
    return { options: await placesFor(this.db, session.projectId, doc, sessionId) };
  }

  /** PL-11 · the place of the passage and the variables of scenarios, to continue after a reload. */
  async saveState(sessionId: string, state: unknown): Promise<{ saved: true }> {
    this.throttle(sessionId);
    const { session, doc } = await this.load(sessionId);
    if (session.status !== 'IN_PROGRESS') throw fail(409, 'SESSION_FINISHED', 'Прохождение уже завершено.');
    if (typeof state !== 'object' || state === null || Array.isArray(state)) throw fail(400, 'INVALID_INPUT', 'Неверное состояние');
    if (Buffer.byteLength(JSON.stringify(state)) > MAX_STATE_BYTES) throw fail(413, 'STATE_TOO_LARGE', 'Состояние слишком большое.');
    // Only what resuming needs; the result and the totals are the server's and are never taken from here.
    const { screenId, history, variables } = state as Record<string, unknown>;
    // Review P11.7-3, В-1 · the result, the branches and the message to the creator read these variables: only declared ones are kept,
    // each checked by its type and range the same way as `values` (a value that does not fit refuses the whole state).
    const declared = new Map(doc.variables.map((v) => [v.id, v]));
    const checkedVars: Record<string, unknown> = {};
    if (variables && typeof variables === 'object' && !Array.isArray(variables)) {
      for (const [id, value] of Object.entries(variables as Record<string, unknown>)) {
        const def = declared.get(id);
        if (!def) continue;
        const v = this.plausible(def.type, value, def.name);
        // The speed of change since the last saved place (or the start): a number cannot grow faster than a person plays.
        if (def.type === 'number' && typeof v === 'number') {
          const before = ((session.runtimeState ?? {}) as { variables?: Record<string, unknown> }).variables?.[id];
          const was = typeof before === 'number' ? before : typeof def.initial === 'number' ? def.initial : 0;
          const since = typeof before === 'number' ? session.lastActivityAt : session.startedAt;
          const seconds = Math.max(0, (Date.now() - since.getTime()) / 1000);
          if (Math.abs(v - was) > MAX_CHANGE_BASE + MAX_CHANGE_PER_SECOND * seconds) throw fail(422, 'CHANGE_TOO_FAST', `Значение «${def.name}» изменилось слишком быстро`);
        }
        checkedVars[id] = v;
      }
    }
    const kept = { ...(typeof screenId === 'string' && doc.screens.some((x) => x.id === screenId) ? { screenId } : {}), ...(Array.isArray(history) ? { history: history.filter((h): h is string => typeof h === 'string' && doc.screens.some((x) => x.id === h)).slice(-200) } : {}), ...(variables && typeof variables === 'object' ? { variables: checkedVars } : {}) };
    await this.db
      .update(schema.participantSessions)
      .set({ runtimeState: { ...(session.runtimeState ?? {}), ...kept }, lastActivityAt: new Date() })
      .where(eq(schema.participantSessions.id, sessionId));
    return { saved: true };
  }

  /**
   * PL-15 · the end: the points, the right answers and the result are worked out here by the same engine, from the answers the
   * server holds. Repeating the call returns the same result and counts the completion once.
   */
  async complete(sessionId: string): Promise<{ score: number; max: number; correct: number; keyed: number; result: { key: string; screenId: string | null } | null; feedback: Array<{ blockId: string; correct: boolean | null; correctOptionIds: string[]; score: number }>; board: { place: number | null; total: number } | null; boardLink: { code: string } | null }> {
    this.throttle(sessionId);
    const { session, doc, ownerId, settings } = await this.load(sessionId);
    // 05-LEGAL §2.4, ADR-131: personal data left without the consent checkbox ticked is not kept — whatever the browser did.
    if (session.status === 'IN_PROGRESS') await this.dropUnconsentedPd(sessionId, doc);
    const answers = await this.answersOf(sessionId);
    // A passage that waited longer than the hold time may have lost its place to someone else (PL-26): it must choose again. The check
    // and the completion are one transaction under the locks of the options (PL-24, М-8 of the review P11.2): nobody can take the last
    // place between «there is a place» and «the passage is finished».
    const held = Object.values(answers).flatMap((a) => (a.kind === 'choice' ? a.optionIds : []));
    const mine = limitedOptions(doc).filter((o) => held.includes(o.optionId));
    if (session.status === 'IN_PROGRESS' && mine.length > 0) {
      // Early answer before anything is drawn or counted; the decisive check is repeated inside the completion below.
      const full = await fullOptionsFor(this.db, session.projectId, doc, held, sessionId);
      if (full.length > 0) throw optionTaken(full);
    }
    const variables = ((session.runtimeState ?? {}) as { variables?: Record<string, never> }).variables ?? {};
    const seed = createHash('sha256').update(sessionId).digest().readUInt32BE(0);
    const totals = scoreTotals(doc, answers);
    const computed = computeResult(doc, totals, { doc, answers, variables: { ...startFlow(doc, 0).variables, ...variables }, rng: createRng(seed), random: await this.resultRandom(sessionId) });
    // No rule fits: a screen of kind «результат» that no rule points at is the result «по ветке» (L-04).
    const fallback = doc.screens.find((s) => s.kind === 'result' && !doc.results.some((r) => r.screenId === s.id));
    const result = computed ?? (fallback ? { ruleId: null, key: fallback.name, screenId: fallback.id } : null);
    const base = startFlow(doc, session.startedAt.getTime());
    const state: FlowState = { ...base, answers, finished: true, result: result ? { ruleId: result.ruleId, key: result.key, screenId: result.screenId } : null };
    // L-03, PL-15 · ADR-132: the key at the end is shown for the questions the participant answered; a question left without an answer
    // does not give its right options (otherwise «start → finish at once» reads the whole key and a new passage scores full marks).
    const feedback = finalFeedback(doc, state).map((f) => (isAnswered(answers[f.blockId]) ? f : { ...f, correctOptionIds: [] }));
    const now = new Date();
    let firstCompletion = false;
    let completions: number | null = null;
    if (session.status === 'IN_PROGRESS') {
      await this.db.transaction(async (tx) => {
        // PL-06 · review P11.7-3, М-5: a passage holds a place in the creator's limit of completions only while it is active (24 h,
        // see the start); one that comes back later may find every place taken by others. The count is read under the lock of the
        // project — the same one the start takes — so two ends never both take the last place. The project lock comes before the
        // locks of the options: the answers take only those, the start only account → project, so no two orders cross.
        if (settings.maxCompletions) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'project:' + session.projectId}))`);
          const [counter] = await tx.select({ value: schema.limitCounters.value }).from(schema.limitCounters).where(and(eq(schema.limitCounters.projectId, session.projectId), eq(schema.limitCounters.kind, 'COMPLETIONS')));
          if (Number(counter?.value ?? 0) >= settings.maxCompletions) throw fail(403, 'CLOSED', settings.closedText?.trim() || 'Сборка закрыта: все места уже заняты.');
        }
        if (mine.length > 0) {
          await lockOptions(tx, session.projectId, mine.map((o) => o.optionId));
          const full = await fullOptionsFor(tx, session.projectId, doc, held, sessionId);
          if (full.length > 0) throw optionTaken(full);
        }
        const done = await tx
          .update(schema.participantSessions)
          .set({ status: 'COMPLETED', completedAt: now, lastActivityAt: now, score: totals.score, resultKey: result?.key ?? null, durationMs: Math.max(0, now.getTime() - session.startedAt.getTime()), runtimeState: { ...(session.runtimeState ?? {}), result: result ?? null } })
          .where(and(eq(schema.participantSessions.id, sessionId), eq(schema.participantSessions.status, 'IN_PROGRESS')))
          .returning({ id: schema.participantSessions.id });
        if (done.length === 0) return;
        firstCompletion = true;
        const [counter] = await tx
          .insert(schema.limitCounters)
          .values({ projectId: session.projectId, kind: 'COMPLETIONS', value: 1 })
          .onConflictDoUpdate({ target: [schema.limitCounters.projectId, schema.limitCounters.kind], set: { value: sql`${schema.limitCounters.value} + 1` } })
          .returning({ value: schema.limitCounters.value });
        completions = counter?.value ?? null;
      });
    }
    // D-07 · «о лимитах»: the passage that fills the creator's own limit of completions (PL-06) closes the project — say so once.
    if (firstCompletion && completions !== null) await this.tellCreatorLimit(session.projectId, ownerId, 'completions', completions).catch(() => undefined);
    // D-07 · the webhook («Про»): sent in the background, the participant does not wait for the creator's server.
    if (firstCompletion && this.webhooks) void this.webhooks.passageCompleted(ownerId, session.projectId, sessionId).catch(() => undefined);
    // D-07: the creator hears about a finished passage in the cabinet. It is an extra: its failure never fails the participant's end.
    if (firstCompletion) await this.notifyOwner(session, doc, ownerId, answers, variables, result?.key ?? null, result?.screenId ?? null).catch(() => undefined);
    // D-18: the place on the board of the project (for «{{место}}»); the board is an extra, its failure does not fail the end.
    const finishBoard = await this.board?.finishDetails(session.projectId, sessionId).catch(() => null);
    return { score: totals.score, max: totals.max, correct: totals.correct, keyed: totals.keyed, result: result ? { key: result.key, screenId: result.screenId } : null, feedback, board: finishBoard?.board ?? null, boardLink: finishBoard?.boardLink ?? null };
  }

  /**
   * 05-LEGAL §2.4 · ADR-131 · the answers with personal data (B-19, B-13 «имя / телефон / почта / город») of a passage whose consent
   * (B-20) is not ticked are deleted; returns how many. The player does not let the participant leave such a screen without the
   * consent, but the server does not rely on the browser.
   */
  async dropUnconsentedPd(sessionId: string, doc: ProjectDocument): Promise<number> {
    const pdBlocks = new Set<string>();
    // Only the consent to the processing counts: the tick «показ имени на табло» is another consent (ст. 10.1 152-ФЗ, ADR-158).
    const pdConsents = new Set<string>();
    for (const screen of doc.screens)
      for (const b of walkBlocks(screen.blocks)) {
        if (pdFieldsOfBlock(b).length > 0) pdBlocks.add(b.id);
        if (isPdConsent(b)) pdConsents.add(b.id);
      }
    if (pdBlocks.size === 0) return 0;
    const rows = await this.db.select({ id: schema.answers.id, blockId: schema.answers.blockId, value: schema.answers.value }).from(schema.answers).where(eq(schema.answers.sessionId, sessionId));
    const consented = rows.some((r) => r.blockId !== null && pdConsents.has(r.blockId) && (r.value as { kind?: string; value?: unknown } | null)?.kind === 'consent' && (r.value as { value?: unknown }).value === true);
    if (consented) return 0;
    const drop = rows.filter((r) => r.blockId !== null && pdBlocks.has(r.blockId)).map((r) => r.id);
    if (drop.length === 0) return 0;
    await this.db.delete(schema.answers).where(inArray(schema.answers.id, drop));
    await this.db.insert(schema.playEvents).values({ sessionId, type: 'ACTION', payload: { kind: 'PD_DROPPED_NO_CONSENT', count: drop.length } });
    return drop.length;
  }

  /**
   * ADR-131 · a passage left unfinished keeps no personal data without consent either: once a day the passages idle for more than a
   * day are cleaned the same way. Returns how many answers were deleted. `now` is a parameter so tests choose the time.
   */
  async purgeUnconsented(now: Date = new Date()): Promise<number> {
    // A passage is looked at once after it went idle; again only if something happened in it since (М-5 of the review P11.2):
    // otherwise every hour would go through all the abandoned passages ever made.
    const stale = await this.db
      .selectDistinct({ id: schema.participantSessions.id, document: schema.projectVersions.document })
      .from(schema.participantSessions)
      .innerJoin(schema.answers, eq(schema.answers.sessionId, schema.participantSessions.id))
      .innerJoin(schema.projectVersions, eq(schema.projectVersions.id, schema.participantSessions.versionId))
      .where(
        and(
          ne(schema.participantSessions.status, 'COMPLETED'),
          lt(schema.participantSessions.lastActivityAt, new Date(now.getTime() - 86_400_000)),
          or(isNull(schema.participantSessions.pdCheckedAt), lt(schema.participantSessions.pdCheckedAt, schema.participantSessions.lastActivityAt)),
        ),
      );
    let dropped = 0;
    for (const row of stale) {
      dropped += await this.dropUnconsentedPd(row.id, row.document as unknown as ProjectDocument);
      await this.db.update(schema.participantSessions).set({ pdCheckedAt: now }).where(eq(schema.participantSessions.id, row.id));
    }
    return dropped;
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV !== 'production') return;
    this.purgeTimer = setInterval(() => void this.purgeUnconsented().catch(() => undefined), 3_600_000);
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.purgeTimer) clearInterval(this.purgeTimer);
  }

  /** D-07 · PL-06: the creator's own limit is reached — one message in the cabinet (the counter reaches the limit exactly once). */
  private async tellCreatorLimit(projectId: string, ownerId: string, kind: 'completions', value: number): Promise<void> {
    if (!this.notifications) return;
    const [project] = await this.db.select({ title: schema.projects.title, settings: schema.projects.settings }).from(schema.projects).where(eq(schema.projects.id, projectId));
    if (!project) return;
    const notice = creatorLimitNotice(kind, value, project.settings ?? {}, project.title);
    if (notice) await this.notifications.notify({ userId: ownerId, kind: notice.kind, title: notice.title, body: notice.body, projectId });
  }

  /**
   * D-07 · «о прохождении — сразу»: one message in the cabinet with the answers, the saved variables and the way through the screens.
   * Contacts of a participant stay in the table of answers (D-04), not in the text of a message. A project that is passed very often
   * does not bury the cabinet: after 50 unread messages of this project new ones are not added (the passages are all in the table).
   * The project setting `notifications.passage` = 'off' (D-07) silences them.
   */
  private async notifyOwner(
    session: typeof schema.participantSessions.$inferSelect,
    doc: ProjectDocument,
    ownerId: string,
    answers: Answers,
    variables: Record<string, unknown>,
    resultKey: string | null,
    resultScreenId: string | null = null,
  ): Promise<void> {
    const [project] = await this.db.select({ title: schema.projects.title, settings: schema.projects.settings }).from(schema.projects).where(eq(schema.projects.id, session.projectId));
    if (!project) return;
    // D-07: «выкл», at once, once an hour or once a day — by the choice of the creator within what the plan allows.
    const mode = this.passageNotices ? await this.passageNotices.modeOf(ownerId, session.projectId, project.settings) : 'instant';
    if (mode === 'off') return;
    const [unread] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, ownerId), eq(schema.notifications.projectId, session.projectId), eq(schema.notifications.kind, 'passage'), isNull(schema.notifications.readAt)));
    if ((unread?.n ?? 0) >= 50) return;

    const clip = (t: string, n = 200): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t).replace(/\s+/g, ' ').trim();
    const blocks = new Map<string, Block>();
    for (const sc of doc.screens) for (const b of walkBlocks(sc.blocks)) blocks.set(b.id, b);
    const label = (b: Block): string => clip(b.name || (b.textLayer ? plainText(b.textLayer) : '') || 'Вопрос', 60);
    // The answer holds the id of an option of the question; the option itself is a block (B-11), found through `props.options`.
    const optionText = (b: Block, id: string): string => {
      const options = (b.props as { options?: Array<{ id: string; blockId: string }> } | undefined)?.options ?? [];
      const o = blocks.get(options.find((x) => x.id === id)?.blockId ?? id);
      return o ? clip((o.textLayer ? plainText(o.textLayer) : '') || o.name, 80) : 'вариант удалён';
    };

    const lines: string[] = [];
    for (const [blockId, a] of Object.entries(answers)) {
      const b = blocks.get(blockId);
      if (!b) continue;
      let value: string;
      switch (a.kind) {
        case 'choice': value = a.optionIds.map((id) => optionText(b, id)).join(', '); break;
        // ADR-131 · a field with personal data («имя / телефон / почта / город») stays in the table of answers only: a message is kept
        // longer than an answer and is not destroyed with it.
        case 'text': value = pdFieldsOfBlock(b).length > 0 ? 'персональные данные — в таблице ответов' : a.value; break;
        case 'number': value = String(a.value); break;
        case 'swipe': value = a.value === 'right' ? 'вправо' : 'влево'; break;
        case 'ranking': value = a.order.map((id) => optionText(b, id)).join(' → '); break;
        case 'consent': value = a.value ? 'да' : 'нет'; break;
        case 'contacts': value = 'контакты — в таблице ответов'; break;
      }
      lines.push(`• ${label(b)}: ${clip(value)}`);
      if (lines.length >= 20) break;
    }
    const saved: string[] = [];
    for (const v of doc.variables) {
      if (!v.saveToAnswers) continue;
      const raw = variables[v.id];
      const text = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'boolean' ? (raw ? 'да' : 'нет') : typeof raw === 'number' || typeof raw === 'string' ? String(raw) : '';
      saved.push(`• ${v.name}: ${clip(text)}`);
      if (saved.length >= 20) break;
    }
    // The screens in the order the participant saw them: the ones left behind and the one the passage ended on (as in the cabinet).
    const { history, screenId } = (session.runtimeState ?? {}) as { history?: unknown; screenId?: unknown };
    const route = [...(Array.isArray(history) ? history.filter((h): h is string => typeof h === 'string') : []), ...(typeof screenId === 'string' ? [screenId] : [])];
    // Review P11.7-3, М-9: the place is saved before the end, the result screen the server chose is not in it yet — it ends the way.
    if (resultScreenId && route[route.length - 1] !== resultScreenId) route.push(resultScreenId);
    const screenName = (id: string): string => clip(doc.screens.find((x) => x.id === id)?.name ?? '', 40);
    const way = route.filter((id, i) => id !== route[i - 1]).map(screenName).filter(Boolean);

    const parts = [
      lines.length > 0 ? `Ответы:\n${lines.join('\n')}` : 'Ответов на вопросы не было.',
      ...(saved.length > 0 ? [`Сохранённые значения:\n${saved.join('\n')}`] : []),
      ...(resultKey ? [`Результат: ${clip(resultKey, 80)}`] : []),
      ...(way.length > 0 ? [`Пройденные экраны: ${way.join(' → ')}`] : []),
    ];
    const title = `Новое прохождение: «${clip(project.title, 80)}»`;
    const body = parts.join('\n\n');
    if (this.passageNotices) await this.passageNotices.deliver({ ownerId, projectId: session.projectId, title, body, mode });
    else await this.db.insert(schema.notifications).values({ userId: ownerId, kind: 'passage', title, body, projectId: session.projectId });
  }

  /**
   * L-02, PL-15 · the branch of a screen decided here when its conditions read the answer key (correct, points): the screen to go
   * to, `null` for the end. The key never reaches the browser; the answers are the server's.
   */
  async branch(sessionId: string, screenId: unknown): Promise<{ to: string | null }> {
    this.throttle(sessionId);
    const { session, doc } = await this.load(sessionId);
    if (session.status !== 'IN_PROGRESS') throw fail(409, 'SESSION_FINISHED', 'Прохождение уже завершено.');
    if (typeof screenId !== 'string' || !doc.screens.some((s) => s.id === screenId)) throw fail(422, 'UNKNOWN_SCREEN', 'Такого экрана нет');
    const answers = await this.answersOf(sessionId);
    const saved = (session.runtimeState ?? {}) as { variables?: Record<string, never>; history?: string[] };
    const seed = createHash('sha256').update(`${sessionId}:${screenId}`).digest().readUInt32BE(0);
    const base = startFlow(doc, session.startedAt.getTime());
    const state: FlowState = { ...base, screenId, history: saved.history ?? [], answers, variables: { ...base.variables, ...(saved.variables ?? {}) } };
    // Required questions were checked in the browser, where it is known which of them are on show; here only the branches are read.
    const nav = navigate(doc, state, { to: 'branch' }, { now: Date.now(), rng: createRng(seed), random: await this.resultRandom(sessionId), isVisible: () => false });
    return { to: nav.to };
  }

  /**
   * RN-01 · randomness the server itself needs for the result (a tie between results, a «chance» condition that affects it):
   * 32 numbers written down once for the session, so that repeating the call gives the same outcome.
   */
  private async resultRandom(sessionId: string): Promise<{ next(): number }> {
    const SOURCE = 'result';
    const COUNT = 32;
    let rows = await this.db.select().from(schema.randomDraws).where(and(eq(schema.randomDraws.sessionId, sessionId), eq(schema.randomDraws.sourceId, SOURCE)));
    if (rows.length < COUNT) {
      await this.db
        .insert(schema.randomDraws)
        .values(Array.from({ length: COUNT }, (_x, seq) => ({ sessionId, sourceId: SOURCE, seq, outcome: { value: unit() } })))
        .onConflictDoNothing();
      rows = await this.db.select().from(schema.randomDraws).where(and(eq(schema.randomDraws.sessionId, sessionId), eq(schema.randomDraws.sourceId, SOURCE)));
    }
    const values = rows.sort((a, b) => a.seq - b.seq).map((r) => (r.outcome as { value: number }).value);
    let at = 0;
    return { next: () => values[at++ % values.length]! };
  }

  // ── RN-01 · random that affects the result ─────────────────────────────────

  /**
   * RN-01 · the draw of a wheel (the index of the sector, by weights the browser never has) or of the general stream (a float):
   * made here and written down before the animation is shown. The same request (session, source, number) gets the same outcome;
   * numbers go one after another, so nobody can ask again until a draw he does not like.
   */
  async random(sessionId: string, body: { sourceId?: unknown; seq?: unknown }): Promise<{ sourceId: string; seq: number; outcome: { index: number } | { value: number } }> {
    this.throttle(sessionId);
    const { session, doc } = await this.load(sessionId);
    if (session.status !== 'IN_PROGRESS') throw fail(409, 'SESSION_FINISHED', 'Прохождение уже завершено.');
    const sourceId = body.sourceId;
    const seq = body.seq;
    if (typeof sourceId !== 'string' || sourceId.length === 0 || sourceId.length > 64) throw fail(400, 'INVALID_INPUT', 'Не указан источник случайности');
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0 || seq >= MAX_DRAWS) throw fail(400, 'INVALID_INPUT', 'Неверный номер розыгрыша');
    let wheel: Extract<Block['behaviors'][number], { kind: 'wheel' }> | undefined;
    if (sourceId !== MAIN_STREAM) {
      for (const s of doc.screens) for (const b of walkBlocks(s.blocks)) if (b.id === sourceId) wheel = b.behaviors.find((x): x is NonNullable<typeof wheel> => x.kind === 'wheel');
      if (!wheel) throw fail(422, 'UNKNOWN_SOURCE', 'Такого колеса нет');
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'random:' + sessionId}))`);
      const [existing] = await tx.select().from(schema.randomDraws).where(and(eq(schema.randomDraws.sessionId, sessionId), eq(schema.randomDraws.sourceId, sourceId), eq(schema.randomDraws.seq, seq)));
      if (existing) return { sourceId, seq, outcome: existing.outcome as { index: number } | { value: number } };
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${schema.randomDraws.seq}), -1)` }).from(schema.randomDraws).where(and(eq(schema.randomDraws.sessionId, sessionId), eq(schema.randomDraws.sourceId, sourceId)));
      if (seq > Number(last?.n ?? -1) + 1) throw fail(409, 'SEQ_GAP', 'Розыгрыши идут по порядку.');
      const outcome = wheel ? { index: drawSector(wheel.sectors.map((x) => x.weight)) } : { value: unit() };
      await tx.insert(schema.randomDraws).values({ sessionId, sourceId, seq, outcome });
      return { sourceId, seq, outcome };
    });
  }

  // ── RN-02, AC-14, VR-04 · values counted on the device ─────────────────────

  /**
   * RN-02 · values the browser reports (a score of a game, a time, moves; variables with «сохранять в ответы»; «записать в ответы»):
   * kept as «посчитано на устройстве», after checks of plausibility — the type, the range, the speed of change, the size and the
   * number. Anything that does not pass is refused whole; nothing of the request is kept.
   */
  async values(sessionId: string, body: { values?: unknown; clientTs?: unknown }): Promise<{ stored: number }> {
    this.throttle(sessionId);
    const { session, doc } = await this.load(sessionId);
    if (session.status !== 'IN_PROGRESS') throw fail(409, 'SESSION_FINISHED', 'Прохождение уже завершено.');
    if (!Array.isArray(body.values) || body.values.length === 0 || body.values.length > 50) throw fail(400, 'INVALID_INPUT', 'Не переданы значения');
    const now = typeof body.clientTs === 'number' && Number.isFinite(body.clientTs) ? Math.round(body.clientTs) : Date.now();
    const defs = new Map(doc.variables.map((v) => [v.id, v]));
    const checked: Array<{ variableId: string | null; label: string | null; value: unknown }> = [];
    for (const raw of body.values as Array<Record<string, unknown>>) {
      if (typeof raw !== 'object' || raw === null) throw fail(400, 'INVALID_INPUT', 'Неверное значение');
      const value = raw.value;
      if (typeof raw.variableId === 'string') {
        const def = defs.get(raw.variableId);
        if (!def) throw fail(422, 'UNKNOWN_VARIABLE', 'Такой переменной нет');
        checked.push({ variableId: def.id, label: null, value: this.plausible(def.type, value, def.name) });
      } else if (typeof raw.label === 'string') {
        const label = raw.label.trim();
        if (label.length === 0 || label.length > 60) throw fail(422, 'INVALID_LABEL', 'Название значения — от 1 до 60 знаков');
        if (typeof value === 'string' && value.length > 500) throw fail(422, 'VALUE_TOO_LONG', 'Значение слишком длинное');
        if (!(typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_NUMBER))) throw fail(422, 'OUT_OF_RANGE', `Значение «${label}» не подходит`);
        if (typeof value === 'string' && looksLikeCardNumber(value)) throw fail(422, 'CARD_LIKE', 'Похоже на номер карты. Никогда не вводите данные карт в опросах');
        checked.push({ variableId: null, label, value });
      } else throw fail(400, 'INVALID_INPUT', 'Не указано, что за значение');
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'values:' + sessionId}))`);
      const existing = await tx.select().from(schema.answers).where(and(eq(schema.answers.sessionId, sessionId), inArray(schema.answers.source, ['VARIABLE', 'ACTION'])));
      let labels = existing.filter((r) => r.source === 'ACTION').length;
      for (const c of checked) {
        const prev = existing.find((r) => (c.variableId ? r.variableId === c.variableId : r.source === 'ACTION' && (r.value as { label?: string }).label === c.label));
        if (c.variableId) {
          const def = defs.get(c.variableId)!;
          // The speed of change: a number cannot grow faster than a person plays.
          if (prev && def.type === 'number' && typeof c.value === 'number' && typeof prev.value === 'number') {
            const seconds = Math.max(0, (now - (prev.clientTs ?? prev.answeredAt.getTime())) / 1000);
            if (Math.abs(c.value - prev.value) > MAX_CHANGE_BASE + MAX_CHANGE_PER_SECOND * seconds) throw fail(422, 'CHANGE_TOO_FAST', `Значение «${def.name}» изменилось слишком быстро`);
          }
          if (prev) await tx.update(schema.answers).set({ value: c.value, clientTs: now, answeredAt: new Date(), deviceReported: true }).where(eq(schema.answers.id, prev.id));
          else await tx.insert(schema.answers).values({ sessionId, variableId: c.variableId, source: 'VARIABLE', value: c.value, deviceReported: true, clientTs: now });
        } else {
          const payload = { label: c.label, value: c.value };
          if (prev) await tx.update(schema.answers).set({ value: payload, clientTs: now, answeredAt: new Date() }).where(eq(schema.answers.id, prev.id));
          else {
            if (labels >= MAX_LABELS) throw fail(422, 'TOO_MANY_VALUES', 'Слишком много разных значений');
            labels++;
            await tx.insert(schema.answers).values({ sessionId, source: 'ACTION', value: payload, deviceReported: true, clientTs: now });
          }
        }
      }
      await tx.update(schema.participantSessions).set({ lastActivityAt: new Date() }).where(eq(schema.participantSessions.id, sessionId));
      return { stored: checked.length };
    });
  }

  /** The type and range of a value of a variable (VR-01); the value is returned as it will be kept. */
  private plausible(type: 'number' | 'text' | 'bool' | 'list', value: unknown, name: string): unknown {
    const bad = (message: string): never => {
      throw fail(422, 'OUT_OF_RANGE', message);
    };
    if (type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return bad(`Значение «${name}» — не число`);
      if (Math.abs(value) > MAX_NUMBER) return bad(`Значение «${name}» вне допустимых пределов`);
      return value;
    }
    if (type === 'bool') return typeof value === 'boolean' ? value : bad(`Значение «${name}» — не «да/нет»`);
    if (type === 'text') {
      if (typeof value !== 'string') return bad(`Значение «${name}» — не текст`);
      if (value.length > 1000) return bad(`Значение «${name}» слишком длинное`);
      if (looksLikeCardNumber(value)) throw fail(422, 'CARD_LIKE', 'Похоже на номер карты. Никогда не вводите данные карт в опросах');
      return value;
    }
    if (!Array.isArray(value) || value.length > 500 || value.some((x) => !(typeof x === 'number' ? Number.isFinite(x) : typeof x === 'string' && x.length <= 200))) return bad(`Значение «${name}» — неверный список`);
    return value;
  }
}

/** A float in [0, 1) from the system's secure source (`randomInt` takes a range up to 2^48 − 1). */
const RANGE = 2 ** 48 - 1;
const unit = (): number => randomInt(0, RANGE) / RANGE;

const MAIN_STREAM = 'main';
const MAX_DRAWS = 5000;
const MAX_NUMBER = 1_000_000_000;
/** A number reported by the device may differ from the previous report by this much, plus this much for every second between them. */
const MAX_CHANGE_BASE = 10_000;
const MAX_CHANGE_PER_SECOND = 10_000;
const MAX_LABELS = 50;

/** The sector of a wheel by its weights (all zero — any sector with the same chance). */
function drawSector(weights: number[]): number {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return randomInt(0, weights.length);
  let r = unit() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r < 0) return i;
  }
  return weights.length - 1;
}
