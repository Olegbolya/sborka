import { z } from './locale.js';
import { type Block, Block as BlockSchema } from './blocks.js';
import { walkBlocks } from './walk.js';
import { SCHEMA_VERSION } from './ids.js';
import { Id, MediaRef, int, num } from './primitives.js';
import { Condition, ROOM_MOMENT, Rule, Variable } from './scenario.js';
import { Fill } from './style.js';
import { ThemeTokens } from './theme.js';
import { MediaByAnswer, ParticlesConfig, Transition } from './transitions.js';

/** Document limits (docs/02-ARCHITECTURE.md §4 п. 2). */
export const DOCUMENT_LIMITS = {
  screens: 50,
  blocksPerScreen: 100,
  rulesPerDocument: 1000,
  variables: 200,
  bytes: 3 * 1024 * 1024,
} as const;

export const BranchTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('next') }),
  z.strictObject({ kind: z.literal('screen'), screenId: Id }),
  z.strictObject({ kind: z.literal('finish') }),
]);
export type BranchTarget = z.infer<typeof BranchTarget>;

/** L-02: «если … → экран Y»; the first matching branch wins, otherwise the next screen. */
export const BranchRule = z.strictObject({ id: Id, if: Condition, to: BranchTarget, transition: Transition.optional() });
export type BranchRule = z.infer<typeof BranchRule>;

export const Screen = z.strictObject({
  id: Id,
  name: z.string().min(1).max(80),
  kind: z.enum(['content', 'question', 'result']).default('content'),
  height: int(400, 5000).default(844),
  background: z.array(Fill).max(4).default([]),
  particles: ParticlesConfig.optional(),
  blocks: z.array(BlockSchema).max(DOCUMENT_LIMITS.blocksPerScreen),
  transitionIn: Transition.prefault({ kind: 'fade', durationMs: 400 }),
  mediaByAnswer: MediaByAnswer.optional(),
  branches: z.array(BranchRule).max(50).default([]),
  rules: z.array(Rule).max(200).default([]),
  /** `toRoomDeadline` (AC-25) — in a game the timer runs to the deadline of the room, the same for everybody; `seconds` is the time outside a game. */
  timer: z.strictObject({ seconds: int(1, 3600), onExpire: BranchTarget, toRoomDeadline: z.boolean().optional() }).optional(),
});
export type Screen = z.infer<typeof Screen>;

/** L-04: how the final result is chosen; the server evaluates it (PL-15). */
export const ResultRule = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('scoreRange'), id: Id, key: z.string().min(1).max(60), screenId: Id, min: num(-100000, 100000), max: num(-100000, 100000) }),
  z.strictObject({ kind: z.literal('tag'), id: Id, key: z.string().min(1).max(60), screenId: Id, tag: z.string().min(1).max(40) }),
  z.strictObject({ kind: z.literal('variable'), id: Id, key: z.string().min(1).max(60), screenId: Id, if: Condition }),
]);

/** Who reads the journal of a room (B-29, VR-06): the organizer only, also the holders of a key of a service member, or everybody in it. */
export const ROOM_JOURNAL_READERS = ['organizer', 'keys', 'all'] as const;
/** The most members a room may ever be asked for; the tariff (`Entitlements`) usually allows fewer. */
export const ROOM_MEMBERS_MAX = 500;

/** PL-31 · the most service members one project may have. */
export const SERVICE_MEMBERS_MAX = 20;

/**
 * PL-31 · a service member: a character of the game the creator adds — nobody plays it, it is in the list and the counter of every room
 * started from the project; rules (AC-23), the organizer and the holders of its key (D-24) act for it. `created` is the caption
 * «создан …» of its card; absent — the moment the room began.
 */
export const ServiceMember = z.strictObject({
  id: Id,
  name: z.string().trim().min(1).max(30),
  /** Its picture from the media library; null — «без фото», a grey card. */
  avatar: MediaRef.nullable().default(null),
  created: z.string().trim().min(1).max(60).optional(),
});
export type ServiceMember = z.infer<typeof ServiceMember>;

export const ROOM_ROLES_MAX = 20;

/**
 * AC-21 · a role of the game the creator writes: the name and the words the member sees, «тайная» (only its holder, the organizer and the
 * owner know it, until it is revealed) or «явная» (everybody sees it at once), «служебная» (never dealt by chance — only given by the
 * organizer or by a rule), and how many members get it when the roles are dealt (absent — the ones left over).
 */
export const RoomRole = z.strictObject({
  id: Id,
  name: z.string().trim().min(1).max(30),
  description: z.string().trim().max(300).default(''),
  secret: z.boolean().default(true),
  service: z.boolean().default(false),
  count: int(0, 500).optional(),
});
export type RoomRole = z.infer<typeof RoomRole>;

/**
 * AC-25 · the one deadline of a room (ADR-191): a moment on the clock of the game (`at`) or `amount` minutes or hours after its start. It is
 * counted on the server, so every member sees the same time left; a timer of a screen or a block, a task and a rule «в срок комнаты» read it.
 */
export const RoomDeadline = z.strictObject({
  mode: z.enum(['at', 'afterStart']),
  at: z.string().regex(ROOM_MOMENT, 'Дата и время — в виде ГГГГ-ММ-ДДTЧЧ:ММ').optional(),
  amount: int(1, 10000).optional(),
  unit: z.enum(['minutes', 'hours']).optional(),
});
export type RoomDeadline = z.infer<typeof RoomDeadline>;

/** TR-19 · the time zones of Russia the clock of a game may be set to (the creator's one). */
export const ROOM_TIME_ZONES = [
  'Europe/Kaliningrad',
  'Europe/Moscow',
  'Europe/Samara',
  'Asia/Yekaterinburg',
  'Asia/Omsk',
  'Asia/Krasnoyarsk',
  'Asia/Irkutsk',
  'Asia/Yakutsk',
  'Asia/Vladivostok',
  'Asia/Magadan',
  'Asia/Kamchatka',
] as const;

/** PL-27 · the settings of «Совместная игра»: switched on, the members a room takes at most (within the tariff), who reads the journal. */
export const RoomSettings = z.strictObject({
  enabled: z.boolean().default(false),
  /** Absent — as many as the tariff allows. */
  maxMembers: int(2, ROOM_MEMBERS_MAX).optional(),
  journal: z.enum(ROOM_JOURNAL_READERS).default('organizer'),
  /** PL-31 · the characters every room of the project has from its start. */
  serviceMembers: z.array(ServiceMember).max(SERVICE_MEMBERS_MAX).optional(),
  /** AC-21 · the roles of the game. */
  roles: z.array(RoomRole).max(ROOM_ROLES_MAX).optional(),
  /** AC-25 · the common countdown of the room; absent — the game has none. */
  deadline: RoomDeadline.optional(),
  /** TR-19 · the clock of «в момент» and «каждый день в …»: the time zone of the creator; absent — Moscow. */
  timeZone: z.enum(ROOM_TIME_ZONES).optional(),
});
export type RoomSettings = z.infer<typeof RoomSettings>;

export const Settings = z.strictObject({
  allowBack: z.boolean().default(true),
  showProgress: z.boolean().default(false),
  feedbackMode: z.enum(['instant', 'end', 'none']).default('end'),
  soundEnabledByDefault: z.boolean().default(true),
  /** «Аудитория — дети» forbids fields with personal data (05-LEGAL.md §2.4). */
  audience: z.enum(['general', 'children']).default('general'),
  /** Tie between personality results (L-04). */
  tieBreak: z.enum(['first', 'random']).default('first'),
  /** PL-26 · hours a started but unfinished passage keeps the option it chose when the option has a limit (B-24). */
  choiceHoldHours: z.number().int().min(1).max(720).default(24),
  /** PL-27 · «Совместная игра» (§17): the project can be started as a room; absent — a project played alone, as before. */
  room: RoomSettings.optional(),
});

export const ProjectDocument = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    meta: z
      .strictObject({ title: z.string().min(1).max(120), description: z.string().max(500).default(''), ogImage: MediaRef.optional(), ogSnapshot: MediaRef.optional() })
      .prefault({ title: 'Новая сборка' }),
    artboard: z.strictObject({ width: z.literal(390) }).default({ width: 390 }),
    theme: z.strictObject({ themeId: Id.optional(), tokens: ThemeTokens.prefault({}) }).prefault({}),
    settings: Settings.prefault({}),
    variables: z.array(Variable).max(DOCUMENT_LIMITS.variables).default([]),
    rules: z.array(Rule).max(DOCUMENT_LIMITS.rulesPerDocument).default([]),
    screens: z.array(Screen).min(1).max(DOCUMENT_LIMITS.screens),
    results: z.array(ResultRule).max(100).default([]),
  })
  .superRefine((doc, ctx) => {
    doc.screens.forEach((s, i) => {
      const count = [...walkBlocks(s.blocks)].length;
      if (count > DOCUMENT_LIMITS.blocksPerScreen) {
        ctx.addIssue({
          code: 'custom',
          path: ['screens', i, 'blocks'],
          message: `На экране «${s.name}» ${count} блоков — можно не больше ${DOCUMENT_LIMITS.blocksPerScreen}`,
        });
      }
    });
    const rules = countRules(doc);
    if (rules > DOCUMENT_LIMITS.rulesPerDocument) {
      ctx.addIssue({ code: 'custom', path: ['rules'], message: `В сборке ${rules} правил — можно не больше ${DOCUMENT_LIMITS.rulesPerDocument}` });
    }
    const ids = new Set<string>();
    const dup = (id: string, path: (string | number)[]) => {
      if (ids.has(id)) ctx.addIssue({ code: 'custom', path, message: `Идентификатор «${id}» повторяется` });
      ids.add(id);
    };
    doc.screens.forEach((s, i) => {
      dup(s.id, ['screens', i, 'id']);
      for (const b of walkBlocks(s.blocks)) dup(b.id, ['screens', i, 'blocks']);
    });
  });
export type ProjectDocument = z.infer<typeof ProjectDocument>;
export type ProjectDocumentInput = z.input<typeof ProjectDocument>;

/** All rules of a document: document-level, screen-level and block-level. */
export function countRules(doc: { rules: unknown[]; screens: Array<{ rules: unknown[]; blocks: Block[] }> }): number {
  let n = doc.rules.length;
  for (const s of doc.screens) {
    n += s.rules.length;
    for (const b of walkBlocks(s.blocks)) n += b.rules.length;
  }
  return n;
}

/** Throws if the serialised document exceeds the size limit (checked by the API before saving). */
export function assertDocumentSize(json: string): void {
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > DOCUMENT_LIMITS.bytes) {
    throw new RangeError(`Сборка слишком большая: ${(bytes / 1048576).toFixed(1)} МБ, можно не больше 3 МБ`);
  }
}
