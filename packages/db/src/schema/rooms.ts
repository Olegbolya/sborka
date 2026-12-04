import { boolean, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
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
    avatarMediaId: text('avatar_media_id'),
    /** sha256 of the key of the browser; null for a service member (PL-31), whom nobody plays. */
    keyHash: text('key_hash'),
    role: text('role'),
    status: text('status').notNull().default('IN_GAME'),
    isService: boolean('is_service').notNull().default(false),
    /** TS-13 · the hash of the address the member joined from (rotating every day): the limit of joins from one address. */
    ipHash: text('ip_hash'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
  },
  (t) => [
    uniqueIndex('room_members_key_uq').on(t.keyHash),
    index('room_members_room_idx').on(t.roomId, t.joinedAt),
    index('room_members_ip_idx').on(t.ipHash, t.joinedAt),
  ],
);
