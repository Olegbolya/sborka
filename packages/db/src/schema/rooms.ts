import { boolean, doublePrecision, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, ts } from './columns.js';
import { projectVersions, projects } from './projects.js';
import { users } from './users.js';

/**
 * PL-27 · a room of «Совместная игра» (§17, ADR-177, ADR-180): one started game of a published project. The address `/g/{code}` and its QR lead
 * here; the version is the one published when the game began, so a new publication does not change a game under way.
 * `status`: 'ACTIVE' — people join and play; 'FINISHED' — the organizer ended it: read only, the results stay.
 */
export const rooms = pgTable(
  'rooms',
  {
    id: id(),
    /** Not guessable and not linked to the address of the project. */
    code: text('code').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    versionId: text('version_id')
      .notNull()
      .references(() => projectVersions.id, { onDelete: 'cascade' }),
    organizerId: text('organizer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('ACTIVE'),
    /** The places of the room, fixed when it begins: the setting of the project within the limit of the tariff. */
    maxMembers: integer('max_members').notNull(),
    /**
     * VR-05, PL-28 · the values of the variables of the room: `shared` — one for the room, `members` — each member's own, by the id
     * of the member. Changed only under `SELECT … FOR UPDATE` of this row, together with `seq` and a line of `room_events`.
     */
    state: jsonb('state')
      .$type<{ shared: Record<string, unknown>; members: Record<string, Record<string, unknown>> }>()
      .notNull()
      .default({ shared: {}, members: {} }),
    /** The number of the last event of the room: `GET /rooms/{код}/state?since=` gives what came after it. */
    seq: integer('seq').notNull().default(0),
    /** TR-17 · «все в сети» was told to the rules and nobody has gone quiet since: the event comes again only after someone does. */
    allOnline: boolean('all_online').notNull().default(false),
    /** D-23 · the stage of the game as the organizer named it («Знакомство», «Голосование»…): members see it on the page; null — none. */
    stage: text('stage'),
    stageAt: ts('stage_at'),
    startedAt: ts('started_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('rooms_code_uq').on(t.code), index('rooms_project_idx').on(t.projectId, t.startedAt)],
);

/**
 * PL-27, PL-29 · a member of a room. The browser keeps a random key in the cookie `bk_room_{code}`; here only its hash (no fingerprints,
 * TS-12). `status`: 'IN_GAME', 'LEFT' («Покинуть игру»; the same browser comes back as the same member), 'EXCLUDED' (B-28).
 * «В сети» and «вышел» are read from `lastSeenAt` — the last poll of the page.
 */
export const roomMembers = pgTable(
  'room_members',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** PL-30 · the photo of the member (uploaded through the media of the organizer, checked by the worker) or of a service member. */
    avatarMediaId: text('avatar_media_id'),
    /** Where `avatarMediaId` is: 'media' — a file of the organizer, 'library' — an item of the platform library (a service member). */
    avatarSource: text('avatar_source'),
    /** PL-31 · the id of the service member in the document of the project; null for a member who plays. */
    serviceRef: text('service_ref'),
    /** PL-31 · «создан …» of a service member as the creator wrote it; null — the moment the room began. */
    createdNote: text('created_note'),
    /** sha256 of the key of the browser; null for a service member (PL-31), whom nobody plays. */
    keyHash: text('key_hash'),
    /** AC-21 · the id of the role of the member (in `settings.room.roles` of the document); null — none. */
    role: text('role'),
    /** AC-21 · a secret role the organizer or a rule made known to everybody. */
    roleRevealed: boolean('role_revealed').notNull().default(false),
    status: text('status').notNull().default('IN_GAME'),
    isService: boolean('is_service').notNull().default(false),
    /** TS-13 · the hash of the address the member joined from (rotating every day): the limit of joins from one address. */
    ipHash: text('ip_hash'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
    /** TR-17 · «вышел из игры» by silence (no poll for 2 min) was told to the rules; the next poll clears it. */
    awayNotedAt: ts('away_noted_at'),
    /** D-23 · the organizer closed the entrance to this member (also one who holds a key): no state, no messages, no way back with the same browser. */
    blockedAt: ts('blocked_at'),
  },
  (t) => [
    uniqueIndex('room_members_key_uq').on(t.keyHash),
    index('room_members_room_idx').on(t.roomId, t.joinedAt),
    index('room_members_ip_idx').on(t.ipHash, t.joinedAt),
  ],
);

/**
 * VR-06 · the journal of a room: every change of a room variable — who (a member by a rule, the organizer, a service member and whose
 * key), when, «было → стало», «за что» and whether it is hidden from the members. Numbered by `seq` within the room.
 * `kind`: 'VARIABLE'; 'PROFILE_VIEW' — a member opened another member's card (PL-30, `memberId` — whose); 'AVATAR' — a member changed
 * the own photo (PL-30); 'MESSAGE' — a message of a rule (AC-23): `actorMemberId` — the service member who speaks, `memberId` — to whom
 * (null — the feed), `text`; 'ALARM' — the rules of the room were stopped (too many runs), for the organizer only; 'RULE_PROBLEM' — what a
 * rule could not do, for the organizer only; 'MEMBER_STATUS' — a member was excluded or returned (AC-24), `memberId` — whose, `text` — what happened, for the organizer only; 'ROLE' — a role was dealt, given or revealed (AC-21), `memberId` — whose, `text` — what happened with the name of the role, for the organizer only (never sent to a member); 'KEY' — a key of a service member was given or taken back (D-24), `memberId` — the holder, `actorMemberId` — the service member, for the organizer only; 'TASK' — a task was given out or done (AC-25), `memberId` — whose, `text` — what happened, for the organizer only. Votes and the feed of the members come with P13.5…P13.7.
 * `actorKind`: 'MEMBER' (a rule of the member's passage), 'ORGANIZER', 'SERVICE' (a service member, through a key of D-24), 'SYSTEM'.
 */
export const roomEvents = pgTable(
  'room_events',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind').notNull(),
    actorKind: text('actor_kind').notNull(),
    actorMemberId: text('actor_member_id'),
    ruleId: text('rule_id'),
    variableId: text('variable_id'),
    /** Whose value changed: the member for «у каждого своя», null for a shared variable. */
    memberId: text('member_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    note: text('note'),
    noteHidden: boolean('note_hidden').notNull().default(false),
    /** AC-23 · the text of a message, of an alarm or of a problem of a rule. */
    text: text('text'),
    /** AC-23, TPL-05 · the button under a message of a rule: the address of a template (`/t/{slug}`) and the caption. */
    link: jsonb('link').$type<{ slug: string; label: string }>(),
    /** B-29 · what a system line is about, for the filter of the journal: 'VOTE' — a vote opened or closed. null — nothing in particular. */
    topic: text('topic'),
    /** B-27 · a message — the one it answers; MESSAGE_DELETED — the message deleted. */
    refSeq: integer('ref_seq'),
    /** D-24 · a message of a service member written through a key: the member whose key it was (the organizer's journal says «ключом: …»). */
    viaMemberId: text('via_member_id'),
    /** B-27 · the author deleted the message: the members no longer see it, the organizer sees «удалено». */
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('room_events_seq_uq').on(t.roomId, t.seq), index('room_events_actor_idx').on(t.actorMemberId, t.createdAt)],
);

/**
 * TR-17, TR-19 · every run of a rule of a room (ADR-183): the limit of runs a minute counts these, and `key` makes a run happen once —
 * a rule of time once a moment (`t:{ms}`), «собралось N» and «только один раз» once a room. A run without a key may repeat.
 */
export const roomRuleRuns = pgTable(
  'room_rule_runs',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    ruleId: text('rule_id').notNull(),
    key: text('key'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('room_rule_runs_key_uq').on(t.roomId, t.ruleId, t.key), index('room_rule_runs_room_idx').on(t.roomId, t.createdAt)],
);

/**
 * B-28 · a vote of a room: opened by the organizer from a block «Голосование» of the document (`blockId`), with the settings of the block
 * as they were then. `candidates` — the members the vote is about, fixed when it opened. `status`: 'OPEN' / 'CLOSED'; a closed vote keeps
 * its `outcome` ('winner' / 'tie' / 'none') and the `winners` (ids of the members). `closedBy`: 'organizer', 'deadline'.
 */
export const roomVotes = pgTable(
  'room_votes',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    blockId: text('block_id').notNull(),
    title: text('title').notNull(),
    anonymous: boolean('anonymous').notNull().default(true),
    /** 'now' — the results are shown while the vote is open; 'afterClose' — only when it is closed. */
    results: text('results').notNull().default('afterClose'),
    allowSelf: boolean('allow_self').notNull().default(false),
    candidates: jsonb('candidates').notNull().$type<string[]>(),
    status: text('status').notNull().default('OPEN'),
    outcome: text('outcome'),
    winners: jsonb('winners').$type<string[]>(),
    closesAt: ts('closes_at'),
    closedAt: ts('closed_at'),
    closedBy: text('closed_by'),
    createdAt: createdAt(),
  },
  (t) => [index('room_votes_room_idx').on(t.roomId, t.createdAt)],
);

/**
 * B-28 · one ballot: who voted for whom. The unique index is the rule «один голос»: two requests of one member at once leave one row.
 * `viaOrganizer` — the organizer voted for a service member (PL-31), marked so in the journal of the votes (D-23).
 */
export const roomVoteBallots = pgTable(
  'room_vote_ballots',
  {
    id: id(),
    voteId: text('vote_id')
      .notNull()
      .references(() => roomVotes.id, { onDelete: 'cascade' }),
    voterId: text('voter_id').notNull(),
    candidateId: text('candidate_id').notNull(),
    viaOrganizer: boolean('via_organizer').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('room_vote_ballots_one_uq').on(t.voteId, t.voterId)],
);

/**
 * AC-25 · a task of a member (ADR-191): given by a rule of the room (`key` — the key of the action that gives it; one task of a key to
 * one member) with the text, the term (`dueAt`, the clock of the server) and the points, which go to the variable `variableId` when it is
 * done. `status`: 'OPEN' / 'DONE'; `doneBy`: 'member' (by themselves), 'organizer', 'rule' (an action of a rule); `doneById` — the member
 * or the organizer user who did it.
 */
export const roomTasks = pgTable(
  'room_tasks',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    memberId: text('member_id')
      .notNull()
      .references(() => roomMembers.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    dueAt: ts('due_at'),
    points: doublePrecision('points'),
    variableId: text('variable_id'),
    selfComplete: boolean('self_complete').notNull().default(true),
    status: text('status').notNull().default('OPEN'),
    doneAt: ts('done_at'),
    doneBy: text('done_by'),
    doneById: text('done_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('room_tasks_one_uq').on(t.roomId, t.key, t.memberId), index('room_tasks_member_idx').on(t.roomId, t.memberId)],
);

/**
 * D-24 · the key of a service member: a player the organizer trusted to write in the name of a character (`serviceMemberId`). Given and
 * taken back only by the organizer; one live key per pair (the partial index). What is written with it is signed in the journal with the
 * holder (`room_events.via_member_id`); a blocked, excluded or departed holder, or a taken-back key, writes nothing.
 */
export const roomKeys = pgTable(
  'room_keys',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    serviceMemberId: text('service_member_id').notNull(),
    holderMemberId: text('holder_member_id').notNull(),
    issuedAt: ts('issued_at').notNull().defaultNow(),
    issuedBy: text('issued_by').notNull(),
    revokedAt: ts('revoked_at'),
    revokedBy: text('revoked_by'),
  },
  (t) => [uniqueIndex('room_keys_live_uq').on(t.roomId, t.serviceMemberId, t.holderMemberId).where(sql`${t.revokedAt} is null`), index('room_keys_holder_idx').on(t.holderMemberId)],
);

/**
 * D-23, B-29 · the archive of entries of a room (ADR-194): every time a member came in, came back or went out, with the hash of the
 * address of that moment (rotating every day, TS-13), so the organizer sees entries from one address at the same time. A separate log
 * from `room_events`: it never moves the number of the room, so the polls of the members do not wake up on a stranger's entry.
 * `kind`: 'JOINED' (a new member), 'RETURNED' (the same browser came back, also after «Покинуть игру»), 'LEFT' («Покинуть игру»),
 * 'AWAY' (no poll for 2 min).
 */
export const roomEntries = pgTable(
  'room_entries',
  {
    id: id(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    kind: text('kind').notNull(),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [index('room_entries_room_idx').on(t.roomId, t.createdAt)],
);
