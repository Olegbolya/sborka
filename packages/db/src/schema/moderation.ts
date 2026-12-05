import { bigserial, boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './users.js';
import { createdAt, id, ts, updatedAt } from './columns.js';
import {
  appealStatus,
  caseStatus,
  copyrightClaimStatus,
  dataRequestKind,
  moderationActionKind,
  moderationTarget,
  reportPriority,
  reportStatus,
  supportAuthor,
  supportQuestionStatus,
} from './enums.js';
import { media } from './content.js';
import { projectVersions, projects } from './projects.js';
import { roomEvents } from './rooms.js';

export const reports = pgTable(
  'reports',
  {
    id: id(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    mediaId: text('media_id').references(() => media.id, { onDelete: 'set null' }),
    snapshotVersionId: text('snapshot_version_id').references(() => projectVersions.id, { onDelete: 'set null' }),
    category: text('category').notNull(),
    text: text('text').notNull(),
    reporterContact: text('reporter_contact'),
    reporterIpHash: text('reporter_ip_hash'),
    priority: reportPriority('priority').notNull(),
    status: reportStatus('status').notNull().default('NEW'),
    slaDueAt: ts('sla_due_at').notNull(),
    createdAt: createdAt(),
    resolvedAt: ts('resolved_at'),
    resolution: text('resolution'),
    /** AD-03: the moderator who took the complaint. */
    assigneeId: text('assignee_id'),
    /** B-27 · «Пожаловаться» on a message of a room: the message the moderator reads. */
    roomEventId: text('room_event_id').references(() => roomEvents.id, { onDelete: 'set null' }),
  },
  (t) => [index('reports_status_due_idx').on(t.status, t.slaDueAt), index('reports_project_idx').on(t.projectId)],
);

/** Copyright holder's notice under 149-ФЗ ст. 15.7 (fields of part 2 are in `claimant`/`statement`). */
export const copyrightClaims = pgTable(
  'copyright_claims',
  {
    id: id(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    claimant: jsonb('claimant').$type<Record<string, unknown>>().notNull(),
    objectDescription: text('object_description').notNull(),
    urls: text('urls').array().notNull(),
    statement: jsonb('statement').$type<Record<string, unknown>>().notNull(),
    attachments: jsonb('attachments').$type<string[]>().notNull().default([]),
    status: copyrightClaimStatus('status').notNull().default('NEW'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    clarifyRequestedAt: ts('clarify_requested_at'),
    dueAt: ts('due_at').notNull(),
    resolvedAt: ts('resolved_at'),
    resolution: text('resolution'),
    /** P8.4: the public form is limited by the address it came from (a hash, not the address). */
    ipHash: text('ip_hash'),
  },
  (t) => [index('copyright_claims_status_due_idx').on(t.status, t.dueAt)],
);

export const authorityRequests = pgTable(
  'authority_requests',
  {
    id: id(),
    source: text('source').notNull(),
    number: text('number').notNull(),
    receivedAt: ts('received_at').notNull(),
    dueAt: ts('due_at').notNull(),
    subject: text('subject').notNull(),
    actions: jsonb('actions').$type<Array<{ at: string; action: string }>>().notNull().default([]),
    status: caseStatus('status').notNull().default('NEW'),
    closedAt: ts('closed_at'),
  },
  (t) => [index('authority_requests_due_idx').on(t.status, t.dueAt)],
);

export const moderationActions = pgTable(
  'moderation_actions',
  {
    id: id(),
    targetType: moderationTarget('target_type').notNull(),
    targetId: text('target_id').notNull(),
    action: moderationActionKind('action').notNull(),
    reasonCode: text('reason_code').notNull(),
    note: text('note').notNull(),
    actorId: text('actor_id').notNull(),
    reportId: text('report_id').references(() => reports.id, { onDelete: 'set null' }),
    /** What the action changed (the state before it): `RESTORE` puts it back. */
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('moderation_actions_target_idx').on(t.targetType, t.targetId)],
);

export const dataSubjectRequests = pgTable(
  'data_subject_requests',
  {
    id: id(),
    kind: dataRequestKind('kind').notNull(),
    subjectContact: text('subject_contact').notNull(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    details: text('details').notNull(),
    status: caseStatus('status').notNull().default('NEW'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    dueAt: ts('due_at').notNull(),
    closedAt: ts('closed_at'),
    /** P8.5: what was answered; the one motivated extension (152-ФЗ ст. 20: +5 working days); the hash of the sender's address. */
    resolution: text('resolution'),
    extendedAt: ts('extended_at'),
    extensionReason: text('extension_reason'),
    ipHash: text('ip_hash'),
    /**
     * Review P11.7-1, В-5 · the public form proves nothing about who writes: before the data of an account is exported or deleted, the
     * account itself confirms the request (a message in its cabinet). Which account was asked, when, and when it confirmed.
     */
    confirmUserId: text('confirm_user_id'),
    confirmRequestedAt: ts('confirm_requested_at'),
    confirmedAt: ts('confirmed_at'),
  },
  (t) => [index('data_subject_requests_due_idx').on(t.status, t.dueAt)],
);

/**
 * Append-only audit log (AD-08). UPDATE and DELETE are rejected by a database trigger
 * (migration 0001_audit_log_append_only), so even a bug in the API cannot rewrite history.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    ipHash: text('ip_hash'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('audit_log_target_idx').on(t.targetType, t.targetId), index('audit_log_created_idx').on(t.createdAt)],
);

export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull(),
  note: text('note').notNull().default(''),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedById: text('updated_by_id'),
});

/** The creator's appeal against a moderation action (docs/06-TRUST-SAFETY.md §5); another moderator decides. */
export const appeals = pgTable(
  'appeals',
  {
    id: id(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actionId: text('action_id')
      .notNull()
      .references(() => moderationActions.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    status: appealStatus('status').notNull().default('NEW'),
    reviewerId: text('reviewer_id'),
    decisionNote: text('decision_note'),
    createdAt: createdAt(),
    decidedAt: ts('decided_at'),
  },
  (t) => [index('appeals_status_idx').on(t.status, t.createdAt), index('appeals_user_idx').on(t.userId)],
);

/**
 * TS-23: stop-list of perceptual hashes of images blocked by moderators.
 * When a moderator blocks a media item, its pHash is added here so that
 * future uploads of the same (or perceptually identical) image are auto-blocked.
 */
export const mediaBlockedHashes = pgTable(
  'media_blocked_hashes',
  {
    id: id(),
    phash: text('phash').notNull().unique(),
    reason: text('reason').notNull().default(''),
    addedById: text('added_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('media_blocked_hashes_phash_idx').on(t.phash)],
);

/**
 * P9.1 · TS-04, TS-05 · dictionaries the administrators edit: stop words of categories A/B with weights (`STOP`) and the stop-list
 * of domains for links (`DOMAIN`). The publication check reads them; a change goes to the audit log.
 */
export const safetyTerms = pgTable(
  'safety_terms',
  {
    id: id(),
    kind: text('kind').$type<'STOP' | 'DOMAIN'>().notNull(),
    /** A stem of a word or phrase («гарантирован доход»), or a domain («evil.example»). */
    term: text('term').notNull(),
    /** Category of docs/06-TRUST-SAFETY.md §2 for a stop word: `A` or `B`; empty for a domain. */
    category: text('category').$type<'A' | 'B'>(),
    /** 1–100; from 80 the publication waits for a person (STOP_WORD_BLOCK_WEIGHT). */
    weight: integer('weight').notNull().default(50),
    active: boolean('active').notNull().default(true),
    note: text('note').notNull().default(''),
    createdById: text('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('safety_terms_kind_term_idx').on(t.kind, t.term)],
);

/**
 * P9.2 · TS-31, TS-32 · what a blocked account can no longer come back with: the phone and the VK / Яндекс identifiers, kept as
 * keyed hashes (not readable). It outlives the account row: a deleted blocked account cannot be registered again. Lifting the
 * block (`RESTORE`) removes the rows.
 */
export const blockedIdentities = pgTable(
  'blocked_identities',
  {
    id: id(),
    kind: text('kind').$type<'PHONE' | 'VK' | 'YANDEX'>().notNull(),
    hash: text('hash').notNull(),
    /** The account whose block put this here; no foreign key, so the row stays when the account is erased. */
    userId: text('user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('blocked_identities_kind_hash_idx').on(t.kind, t.hash), index('blocked_identities_user_idx').on(t.userId)],
);

/** A message to a user in the cabinet (and by mail when the address is confirmed): moderation decisions, appeal answers. */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    readAt: ts('read_at'),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);

/**
 * D-07 · passages waiting for a digest: with the notification mode «раз в час» or «раз в день» the creator gets one message for
 * many passages. Each row holds the text of one passage (answers, saved values, result, path); the digest removes them when sent.
 */
export const passageDigestQueue = pgTable(
  'passage_digest_queue',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('passage_digest_queue_idx').on(t.userId, t.projectId, t.createdAt)],
);

/**
 * P8.8 · the journal of destruction (152-ФЗ ст. 21, приказ РКН № 179): what was destroyed, how much, when and on what ground.
 * It holds no personal data itself — only kinds, counts and identifiers of projects.
 */
export const destructionLog = pgTable(
  'destruction_log',
  {
    id: id(),
    kind: text('kind').notNull(),
    count: integer('count').notNull(),
    basis: text('basis').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('destruction_log_created_idx').on(t.createdAt)],
);

/**
 * P8.9 · the journal of the organizer of dissemination of information (149-ФЗ ст. 10.1), written only while the switch `ORI_MODE` is on:
 * the fact of a message from a participant to a creator — when, from which passage, to whom, how large. The content stays in the answers
 * and is kept at least six months (`contentUntil`); this row — three years.
 */
export const commsMetaLog = pgTable(
  'comms_meta_log',
  {
    id: id(),
    kind: text('kind').notNull(),
    projectId: text('project_id').notNull(),
    recipientId: text('recipient_id').notNull(),
    sessionId: text('session_id').notNull(),
    senderIpHash: text('sender_ip_hash'),
    senderDevice: text('sender_device'),
    bytes: integer('bytes').notNull(),
    contentUntil: ts('content_until').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('comms_meta_created_idx').on(t.createdAt), index('comms_meta_project_idx').on(t.projectId, t.createdAt)],
);

/** D-07 · the VK dialog where a creator hears about passages: the community of the owner writes to this person (ADR-110). One per creator. */
export const vkLinks = pgTable('vk_links', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** The VK id of the person (the peer of the dialog with the community). */
  peerId: text('peer_id').notNull(),
  linkedAt: ts('linked_at').notNull().defaultNow(),
});

/** D-07 · a one-time word in the link to the community dialog (`ref`) or typed by hand; it lives a quarter of an hour. */
export const vkLinkCodes = pgTable(
  'vk_link_codes',
  {
    code: text('code').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: ts('expires_at').notNull(),
    /** What the word links: `passages` — messages about passages (D-07); `alerts` — alerts of the service to an administrator (ADR-149). */
    purpose: text('purpose').notNull().default('passages'),
  },
  (t) => [index('vk_link_codes_user_idx').on(t.userId)],
);

/**
 * ADR-149 · the VK dialog an administrator linked in the admin («Состояние» → «Тревоги во ВКонтакте») for alerts of the service.
 * Separate from `vk_links` (messages about passages): alerts go only here, and only while the person is an active administrator.
 */
export const alertRecipients = pgTable('alert_recipients', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  peerId: text('peer_id').notNull(),
  linkedAt: ts('linked_at').notNull().defaultNow(),
});

/**
 * AD-13 · вопросы пользователей со страницы «Помощь» — у каждого своя переписка (чат) с поддержкой: сообщения в
 * `support_messages`. Приходят администратору в админку, ответ уходит человеку в кабинет (уведомление). Пишут только вошедшие.
 */
export const supportQuestions = pgTable(
  'support_questions',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Первое сообщение — тема переписки в списке. */
    text: text('text').notNull(),
    /** NEW — последнее слово за пользователем (ждёт ответа), ANSWERED — за поддержкой, CLOSED — переписка закрыта. */
    status: supportQuestionStatus('status').notNull().default('NEW'),
    answeredById: text('answered_by_id'),
    createdAt: createdAt(),
    answeredAt: ts('answered_at'),
    lastMessageAt: ts('last_message_at').notNull().defaultNow(),
  },
  (t) => [index('support_questions_status_idx').on(t.status, t.createdAt), index('support_questions_user_idx').on(t.userId, t.createdAt)],
);

/** AD-13 · сообщения переписки по вопросу: первое — сам вопрос, дальше по очереди пользователь и поддержка. */
export const supportMessages = pgTable(
  'support_messages',
  {
    id: id(),
    questionId: text('question_id')
      .notNull()
      .references(() => supportQuestions.id, { onDelete: 'cascade' }),
    author: supportAuthor('author').notNull(),
    authorId: text('author_id'),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('support_messages_question_idx').on(t.questionId, t.createdAt)],
);

/**
 * D-07 · the webhook of a project («Про», ADR-129): where a finished passage is sent as JSON signed with HMAC-SHA256. The secret is
 * kept encrypted (AES-256-GCM, the key of the server) and shown only to the owner of the project.
 */
export const projectWebhooks = pgTable('project_webhooks', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  secretEnc: text('secret_enc').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  /** When the creator was last told that deliveries fail: one message a day at most. */
  failNoticeAt: ts('fail_notice_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** D-07 · one event for the webhook of a project and its attempts: a delivery is tried again with growing pauses until it succeeds or the attempts end. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: id(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    /** PENDING — waits for an attempt; DELIVERED — the receiver answered 2xx; FAILED — all attempts are spent. */
    status: text('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    /** The answer of the last attempt for the creator: «HTTP 500», «нет ответа за 10 с»… */
    lastResult: text('last_result'),
    lastAttemptAt: ts('last_attempt_at'),
    deliveredAt: ts('delivered_at'),
    createdAt: createdAt(),
  },
  (t) => [index('webhook_deliveries_due_idx').on(t.status, t.nextAttemptAt), index('webhook_deliveries_project_idx').on(t.projectId, t.createdAt)],
);

/** D-07 · a moment of the schedule (opening or closing) the creator has already been told about: the message goes once. */
export const scheduleNotices = pgTable(
  'schedule_notices',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    at: ts('at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.kind, t.at] })],
);
