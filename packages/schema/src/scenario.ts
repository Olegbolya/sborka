import { z } from './locale.js';
import { Easing, Id, MediaRef, Point, Rect, VariableName, int, num } from './primitives.js';
import { MAX_PATH_LENGTH, isValidPath } from './path.js';
import { ANIMATABLE, PATH_DATA } from './style.js';
import { MediaOverlay, Transition } from './transitions.js';

// Scenarios: rules «Когда → Если → Сделать», behaviors and variables (01-PRODUCT-SPEC.md §7).
// There are no built-in games: every mechanic is assembled from these parts.

// ── Sources and targets ───────────────────────────────────────────────────────
/** What a trigger listens to: a block, any copy spawned from a block (BH-05, AC-09) or a group. */
export const Source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('block'), blockId: Id }),
  z.strictObject({ kind: z.literal('copiesOf'), blockId: Id }),
  z.strictObject({ kind: z.literal('group'), groupId: Id }),
]);
export type Source = z.infer<typeof Source>;

/** What an action changes: a block, the block (or copy) that fired the rule, or all copies of a block. */
export const Target = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('block'), blockId: Id }),
  z.strictObject({ kind: z.literal('self') }),
  z.strictObject({ kind: z.literal('copiesOf'), blockId: Id }),
]);
export type Target = z.infer<typeof Target>;

/**
 * TR-17, TR-18 · the events of a room («Совместная игра», §17) a rule can wait for: `voteCast` — a vote was given (the event is about the
 * member who voted, never about whom), `voteClosed` — a vote closed (about the winner, when there is one).
 */
export const ROOM_EVENTS = ['joined', 'left', 'gathered', 'allOnline', 'profileView', 'message', 'variableChange', 'voteCast', 'voteClosed', 'taskDone'] as const;
/** TR-18 · how a vote closed: one winner, a tie of the first places, or nobody voted. */
export const VOTE_OUTCOMES = ['winner', 'tie', 'none'] as const;
export type VoteOutcome = (typeof VOTE_OUTCOMES)[number];
export type RoomEventKind = (typeof ROOM_EVENTS)[number];
/** TR-19 · «в момент»: a date and a time on the clock of the time zone of the game, `ГГГГ-ММ-ДДTЧЧ:ММ` or with seconds. */
export const ROOM_MOMENT = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
/** TR-19 · «каждый день в …»: `ЧЧ:ММ`. */
export const ROOM_CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

// ── TR-01…TR-19 Triggers ──────────────────────────────────────────────────────
export const Trigger = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tap'), source: Source }), // TR-01
  z.strictObject({ kind: z.literal('doubleTap'), source: Source }), // TR-02
  z.strictObject({ kind: z.literal('longPress'), source: Source, ms: int(300, 3000).default(600) }), // TR-03
  z.strictObject({ kind: z.literal('hover'), source: Source, phase: z.enum(['enter', 'leave']).default('enter') }), // TR-04
  z.strictObject({ kind: z.literal('drag'), source: Source, phase: z.enum(['start', 'end']).default('start') }), // TR-05
  z.strictObject({ kind: z.literal('drop'), source: Source, target: Source }), // TR-06
  z.strictObject({ kind: z.literal('collide'), source: Source, target: Source, phase: z.enum(['start', 'end']).default('start') }), // TR-07
  z.strictObject({
    kind: z.literal('swipe'),
    direction: z.enum(['left', 'right', 'up', 'down']),
    on: z.union([z.literal('screen'), Source]).default('screen'),
  }), // TR-08
  z.strictObject({ kind: z.literal('screen'), phase: z.enum(['show', 'leave']).default('show') }), // TR-09
  z.strictObject({
    kind: z.literal('timer'),
    mode: z.enum(['after', 'every', 'timerEnd']),
    seconds: num(0.05, 3600).optional(),
    timerBlockId: Id.optional(),
  }), // TR-10
  z.strictObject({ kind: z.literal('variableChange'), variableId: Id }), // TR-11 (with «Если» = «условие стало истинным»)
  z.strictObject({ kind: z.literal('answer'), questionBlockId: Id }), // TR-12
  z.strictObject({ kind: z.literal('mediaEnd'), source: Source }), // TR-13
  z.strictObject({ kind: z.literal('scratched'), source: Source, percent: int(1, 100).default(60) }), // TR-14
  z.strictObject({
    kind: z.literal('deviceMotion'),
    motion: z.enum(['shake', 'tiltLeft', 'tiltRight', 'tiltForward', 'tiltBack']),
  }), // TR-15
  z.strictObject({ kind: z.literal('key'), key: z.string().min(1).max(20) }), // TR-16
  /**
   * TR-17 · an event of a room: it happens on the server and the rule runs there, for the whole room. `count` — «собралось N
   * участников»; `variableId` — the room variable that changed.
   */
  z.strictObject({ kind: z.literal('room'), event: z.enum(ROOM_EVENTS), count: int(2, 500).optional(), variableId: Id.optional(), outcome: z.enum(VOTE_OUTCOMES).optional(), voteBlockId: Id.optional(), taskKey: Id.optional() }),
  /**
   * TR-19 · by the time of a room, on the server, even if nobody has the page open: `at` — at a moment on the clock of the time zone of
   * the game; `afterStart` / `afterEvent` — `amount` minutes or hours after the start of the game or after an event of the room;
   * `daily` — every day at `time`.
   */
  z.strictObject({
    kind: z.literal('roomTime'),
    mode: z.enum(['at', 'afterStart', 'afterEvent', 'daily', 'deadline']),
    at: z.string().regex(ROOM_MOMENT, 'Дата и время — в виде ГГГГ-ММ-ДДTЧЧ:ММ').optional(),
    amount: int(1, 10000).optional(),
    unit: z.enum(['minutes', 'hours']).optional(),
    event: z.enum(ROOM_EVENTS).optional(),
    count: int(2, 500).optional(),
    time: z.string().regex(ROOM_CLOCK, 'Время — в виде ЧЧ:ММ').optional(),
  }),
]);
export type Trigger = z.infer<typeof Trigger>;
export type TriggerKind = Trigger['kind'];

// ── CN-01…CN-06 Conditions ────────────────────────────────────────────────────
export const COMPARE_OPS = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'empty'] as const;
const Scalar = z.union([z.number(), z.string().max(1000), z.boolean()]);

/** The conditions that are not groups; the editor of scenarios compares its list with these. */
export const ConditionLeaf = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('variable'),
    variableId: Id,
    op: z.enum(COMPARE_OPS),
    value: Scalar.optional(),
    /** CN-07 · in a rule of a room: whose value of «у каждого своя» — of the member who did it or of the one the event is about; absent — the latter. */
    of: z.enum(['actor', 'subject']).optional(),
  }), // CN-01
  /** CN-07 · the role or the status of a member of the room: `value` — the id of a role, or `IN_GAME` / `EXCLUDED` / `LEFT` / `SERVICE`; `none` — no role. */
  z.strictObject({ kind: z.literal('roomMember'), of: z.enum(['actor', 'subject']).default('subject'), field: z.enum(['role', 'status']), op: z.enum(['eq', 'ne']).default('eq'), value: z.string().min(1).max(40) }),
  /** CN-07 · «сейчас позже / раньше даты» on the clock of the game, checked on the server (the clock of a phone is not asked). */
  z.strictObject({ kind: z.literal('roomDate'), op: z.enum(['after', 'before']), at: z.string().regex(ROOM_MOMENT, 'Дата и время — в виде ГГГГ-ММ-ДДTЧЧ:ММ') }),
  z.strictObject({
    kind: z.literal('answer'),
    questionBlockId: Id,
    op: z.enum(['selected', 'notSelected', 'eq', 'contains', 'empty', 'scoreGte', 'scoreLte', 'correct', 'wrong', 'taken', 'free']),
    optionId: Id.optional(),
    value: Scalar.optional(),
  }), // CN-02; `taken` / `free` — the option has no place left for this passage / has one (L-09, with `optionId`)
  z.strictObject({
    kind: z.literal('blockState'),
    blockId: Id,
    state: z.enum(['visible', 'hidden', 'selected', 'onZone', 'dragging', 'copiesCount']),
    zoneId: Id.optional(),
    op: z.enum(COMPARE_OPS).optional(),
    value: z.number().optional(),
  }), // CN-03
  z.strictObject({ kind: z.literal('ruleCount'), op: z.enum(['eq', 'ne', 'gt', 'lt', 'gte', 'lte']), value: int(0, 100000) }), // CN-04
  z.strictObject({ kind: z.literal('chance'), percent: num(0, 100), affectsResult: z.boolean().default(false) }), // CN-05
]);

export type Condition =
  | z.infer<typeof ConditionLeaf>
  | { kind: 'group'; op: 'and' | 'or' | 'not'; items: Condition[] };
type ConditionInput = z.input<typeof ConditionLeaf> | { kind: 'group'; op: 'and' | 'or' | 'not'; items: ConditionInput[] };

/** CN-06: groups И / ИЛИ / НЕ, nested to any depth (validated up to 8 levels). */
export const Condition: z.ZodType<Condition, ConditionInput> = z.lazy(() =>
  z.union([
    ConditionLeaf,
    z.strictObject({ kind: z.literal('group'), op: z.enum(['and', 'or', 'not']), items: z.array(Condition).min(1).max(30) }),
  ]),
);

// ── AC-01…AC-20 Actions ───────────────────────────────────────────────────────
/** Block properties that AC-02 can change; values are validated by the runtime against the style schema. */
export const SETTABLE_PROPERTIES = [
  'frame.x',
  'frame.y',
  'frame.w',
  'frame.h',
  'frame.rotation',
  'frame.flipX',
  'frame.flipY',
  'style.shape',
  'style.radius',
  'style.fills',
  'style.stroke',
  'style.shadows',
  'style.glow',
  'style.effects',
  'style.filters',
  'style.padding',
  'style.text',
  'style.media',
  'style.transform3d',
  'style.mask',
  'style.layout',
  'textLayer',
  'props.media',
  // S-00 (review P11.7-2, В-4): the animations (S-12…S-14), the states (S-15) and the order of the layer (S-17) of a block.
  'animation',
  'states',
  'z',
] as const;

const Destination = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('point'), point: Point }),
  z.strictObject({ kind: z.literal('block'), blockId: Id }),
  z.strictObject({ kind: z.literal('randomIn'), area: Rect }),
  z.strictObject({ kind: z.literal('by'), dx: num(-10000, 10000), dy: num(-10000, 10000) }),
]);

/** The actions that are not control flow; the editor of scenarios compares its list with these. */
export const ActionLeaf = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('visibility'), targets: z.array(Target).min(1).max(50), mode: z.enum(['show', 'hide', 'toggle']), animate: z.boolean().default(true) }), // AC-01
  z.strictObject({
    kind: z.literal('setProperty'),
    target: Target,
    property: z.enum(SETTABLE_PROPERTIES),
    value: z.unknown(),
    durationMs: int(0, 30000).default(0),
    easing: Easing.optional(),
  }), // AC-02
  z.strictObject({
    kind: z.literal('animateProperty'),
    target: Target,
    property: z.enum(ANIMATABLE),
    to: num(-10000, 10000),
    durationMs: int(0, 30000).default(300),
    easing: Easing.optional(),
  }), // AC-02 (smooth numeric change)
  z.strictObject({ kind: z.literal('move'), target: Target, to: Destination, durationMs: int(0, 30000).default(300), easing: Easing.optional() }), // AC-03
  z.strictObject({
    kind: z.literal('setVariable'),
    variableId: Id,
    op: z.enum(['set', 'add', 'sub', 'mul', 'div', 'random', 'pickRandom', 'append', 'remove', 'toggle']),
    value: Scalar.optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    /** VR-06 · «за что»: the caption of the change in the journal of a room; `noteHidden` shows it to the members as «скрыто». */
    note: z.string().max(200).optional(),
    noteHidden: z.boolean().optional(),
    /**
     * AC-04, GS-03 · in a rule of a room, a number «у каждого своя»: `subject` (absent) — for the member the event is about; `all` — for every
     * member who plays and passes `filter` (read for each member with their own values, their role and status; empty — everyone who plays).
     */
    who: z.enum(['subject', 'all']).optional(),
    filter: Condition.optional(),
  }), // AC-04
  z.strictObject({
    kind: z.literal('goTo'),
    to: z.enum(['next', 'back', 'screen', 'branch']),
    screenId: Id.optional(),
    transition: Transition.optional(),
  }), // AC-05
  z.strictObject({ kind: z.literal('media'), target: Target, command: z.enum(['play', 'pause', 'stop', 'restart']) }), // AC-06
  z.strictObject({
    kind: z.literal('effect'),
    effect: z.enum(['confetti', 'burst', 'shake', 'flash', 'vibrate']),
    intensity: num(0.1, 3).default(1),
    at: Target.optional(),
  }), // AC-07
  z.strictObject({ kind: z.literal('mediaOverlay'), overlay: MediaOverlay }), // AC-08
  z.strictObject({
    kind: z.literal('spawn'),
    prototypeId: Id,
    at: Destination,
    max: int(1, 200).default(50),
  }), // AC-09
  z.strictObject({ kind: z.literal('destroy'), target: Target }), // AC-10
  z.strictObject({ kind: z.literal('wait'), ms: int(0, 60000) }), // AC-11
  z.strictObject({ kind: z.literal('timer'), timerBlockId: Id, command: z.enum(['start', 'stop', 'reset']) }), // AC-13
  z.strictObject({
    kind: z.literal('record'),
    label: z.string().min(1).max(60),
    value: z.union([z.strictObject({ variableId: Id }), z.strictObject({ text: z.string().max(500) })]),
  }), // AC-14
  z.strictObject({ kind: z.literal('finish'), resultKey: z.string().max(60).optional() }), // AC-15
  z.strictObject({ kind: z.literal('openLink'), url: z.string().max(2000) }), // AC-16
  z.strictObject({ kind: z.literal('copyText'), text: z.string().max(2000) }), // AC-17
  z.strictObject({ kind: z.literal('interaction'), target: Target, enabled: z.boolean() }), // AC-18
  z.strictObject({ kind: z.literal('answer'), questionBlockId: Id, command: z.enum(['select', 'reset']), optionId: Id.optional() }), // AC-19
  z.strictObject({ kind: z.literal('shuffle'), blockIds: z.array(Id).min(2).max(100) }), // AC-20
  z.strictObject({ kind: z.literal('playSound'), media: MediaRef }), // AC-06 for sounds without a block
  /**
   * AC-23 · a message of a room, sent by the server: to the feed (all), or personally to the member who did it (`actor`) or about whom
   * the event is (`subject`); from a service member (`serviceId`), the organizer or «Система». `{{…}}` in the text are filled on the server.
   */
  z.strictObject({
    kind: z.literal('sendMessage'),
    /** `leader` (GS-03) — personally to the member who plays and has the biggest value of the number `variableId` «у каждого своя»; a tie — to each of them. */
    to: z.enum(['feed', 'actor', 'subject', 'leader']),
    variableId: Id.optional(),
    from: z.enum(['service', 'organizer', 'system']),
    serviceId: Id.optional(),
    text: z.string().trim().min(1).max(1000),
    /**
     * AC-23, TPL-05 · a button under the message to the public page `/t/{templateSlug}` of a template («Собрать такую же»): the member goes
     * there only by pressing it (§10.8), never by itself. `linkLabel` is the caption of the button; the two go together.
     */
    templateSlug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,79}$/u, 'Адрес шаблона — латинские буквы, цифры и дефис').optional(),
    linkLabel: z.string().trim().min(1).max(60).optional(),
  }),
  /**
   * AC-22 · «Жеребьёвка пар»: the server draws for every member who plays and passes `filter` (read with that member's values) another
   * one of them — nobody draws themselves, each is drawn once — and writes the name into the member's own variable `variableId`
   * («у каждого своя»). Run again, it draws anew. `notify` — a personal message, `{{пара}}` in `text` is the name drawn.
   */
  z.strictObject({
    kind: z.literal('drawPairs'),
    variableId: Id,
    filter: Condition.optional(),
    notify: z.boolean().default(true),
    text: z.string().trim().min(1).max(1000).default('Тебе выпал {{пара}}'),
  }),
  /**
   * AC-24 · «Исключить участника» / «Вернуть»: `who` — the member the event is about (the winner of a vote, whose card was opened…) or the one
   * who did it. An excluded member stays a viewer — sees the feed and the results, does not play or vote. `points`: the member's numbers
   * («у каждого своя») stay frozen as they were, or are reset to the starting ones. A service member is never excluded (PL-31).
   */
  /**
   * AC-21 · roles: `deal` — dealt by chance among the members who play (the roles of the game with their numbers; «служебные» are skipped),
   * `change` — the member the event is about (or who did it) gets role `roleId`, `reveal` — a secret role becomes known to everybody (of that
   * member, or of all who have one).
   */
  z.strictObject({
    kind: z.literal('roles'),
    command: z.enum(['deal', 'change', 'reveal']),
    roleId: Id.optional(),
    who: z.enum(['subject', 'actor', 'all']).default('subject'),
  }),
  /**
   * AC-25 · a task (ADR-191): `issue` — give the task `key` (text, to whom: everybody / the member of the event / the one who did it / a role,
   * the term, the points and who may mark it done); `complete` — mark the task `key` done for the member of the event (or the one who did it,
   * or everybody who has it). Points go to the variable `variableId` of the room of the one who did the task.
   */
  z.strictObject({
    kind: z.literal('task'),
    command: z.enum(['issue', 'complete']),
    key: Id,
    text: z.string().trim().max(300).optional(),
    to: z.enum(['all', 'subject', 'actor', 'role']).default('all'),
    roleId: Id.optional(),
    due: z.enum(['none', 'deadline', 'after', 'at']).default('none'),
    amount: int(1, 10000).optional(),
    unit: z.enum(['minutes', 'hours']).optional(),
    at: z.string().regex(ROOM_MOMENT, 'Дата и время — в виде ГГГГ-ММ-ДДTЧЧ:ММ').optional(),
    points: num(-100000, 100000).optional(),
    variableId: Id.optional(),
    selfComplete: z.boolean().default(true),
    who: z.enum(['subject', 'actor', 'all']).default('subject'),
  }),
  z.strictObject({
    kind: z.literal('excludeMember'),
    mode: z.enum(['exclude', 'return']).default('exclude'),
    who: z.enum(['subject', 'actor']).default('subject'),
    points: z.enum(['freeze', 'reset']).default('freeze'),
  }),
]);

export type ActionLeaf = z.infer<typeof ActionLeaf>;
export type Action =
  | ActionLeaf
  | { kind: 'if'; if: Condition; then: Action[]; else: Action[] }
  | { kind: 'repeat'; times?: number | undefined; while?: Condition | undefined; do: Action[] };
type ActionInput =
  | z.input<typeof ActionLeaf>
  | { kind: 'if'; if: ConditionInput; then: ActionInput[]; else?: ActionInput[] }
  | { kind: 'repeat'; times?: number; while?: ConditionInput; do: ActionInput[] };

/** Actions, plus control flow: «Если/Иначе» (CN-06) and «Повторить» (AC-12, guarded by SC-04). */
export const Action: z.ZodType<Action, ActionInput> = z.lazy(() =>
  z.union([
    ActionLeaf,
    z.strictObject({ kind: z.literal('if'), if: Condition, then: z.array(Action).max(50), else: z.array(Action).max(50).default([]) }),
    z
      .strictObject({ kind: z.literal('repeat'), times: int(1, 10000).optional(), while: Condition.optional(), do: z.array(Action).min(1).max(50) })
      .refine((r) => r.times !== undefined || r.while !== undefined, 'Укажите число повторов или условие'),
  ]),
);
export type ActionKind = Action['kind'];

// ── SC-01 Rule ────────────────────────────────────────────────────────────────
export const Rule = z.strictObject({
  id: Id,
  name: z.string().max(80).optional(),
  enabled: z.boolean().default(true),
  once: z.boolean().default(false),
  priority: int(0, 100).default(50),
  when: Trigger,
  if: Condition.optional(),
  do: z.array(Action).min(1).max(50),
});
export type Rule = z.infer<typeof Rule>;
export type RuleInput = z.input<typeof Rule>;


// ── BH-01…BH-08 Behaviors ─────────────────────────────────────────────────────
export const Behavior = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('drag'),
    axis: z.enum(['both', 'x', 'y']).default('both'),
    bounds: Rect.optional(),
    snapToZones: z.array(Id).max(50).default([]),
    returnIfMissed: z.boolean().default(true),
    onePerZone: z.boolean().default(false),
  }), // BH-01
  z.strictObject({
    kind: z.literal('flee'),
    distance: num(10, 500).default(80),
    speed: num(0.1, 10).default(1),
    times: int(1, 100).default(5),
    area: Rect.optional(),
  }), // BH-02
  z.strictObject({ kind: z.literal('scratch'), brush: num(5, 200).default(40), threshold: int(1, 100).default(60) }), // BH-03
  z.strictObject({
    kind: z.literal('move'),
    angle: num(0, 360).default(90),
    speed: num(0, 2000).default(120),
    spread: num(0, 180).default(0),
    gravity: num(-2000, 2000).default(0),
    edge: z.enum(['bounce', 'destroy', 'wrap', 'stop']).default('destroy'),
    path: z.string().min(1).max(MAX_PATH_LENGTH).regex(PATH_DATA, 'Контур движения содержит недопустимые символы').refine(isValidPath, 'Контур движения не разбирается').optional(),
  }), // BH-04
  z.strictObject({
    kind: z.literal('spawner'),
    prototypeId: Id,
    everyMs: int(50, 60000).default(800),
    area: Rect,
    max: int(1, 200).default(30),
    autoStart: z.boolean().default(true),
  }), // BH-05
  z.strictObject({
    kind: z.literal('wheel'),
    sectors: z.array(z.strictObject({ blockId: Id, weight: num(0, 1000).default(1) })).min(2).max(24),
    spinMs: int(1000, 15000).default(4000),
  }), // BH-06 (outcome is drawn on the server, RN-01)
  z.strictObject({
    kind: z.literal('flip'),
    frontId: Id,
    backId: Id,
    on: z.enum(['tap', 'action']).default('tap'),
    durationMs: int(100, 3000).default(500),
  }), // BH-07
  z.strictObject({ kind: z.literal('follow'), lagMs: int(0, 2000).default(80), bounds: Rect.optional() }), // BH-08
]);
export type Behavior = z.infer<typeof Behavior>;

// ── VR-01…VR-04 Variables ─────────────────────────────────────────────────────
export const Variable = z
  .strictObject({
    id: Id,
    name: VariableName,
    type: z.enum(['number', 'text', 'bool', 'list']),
    initial: z.union([z.number(), z.string().max(1000), z.boolean(), z.array(z.union([z.number(), z.string().max(200)])).max(500)]),
    saveToAnswers: z.boolean().default(false), // VR-04
    /**
     * VR-05 · the variable of a room («Совместная игра», §17): «общая» — one for the room, «у каждого своя» — one for each member.
     * It is changed only on the server; `hidden` keeps the value from the members (the organizer sees it), `public` shows the
     * value of a member to the others. Without it the variable is the participant's own, kept in the browser as before.
     */
    room: z
      .strictObject({
        scope: z.enum(['shared', 'member']),
        public: z.boolean().default(false),
        hidden: z.boolean().default(false),
      })
      .optional(),
  })
  .refine(
    (v) =>
      (v.type === 'number' && typeof v.initial === 'number') ||
      (v.type === 'text' && typeof v.initial === 'string') ||
      (v.type === 'bool' && typeof v.initial === 'boolean') ||
      (v.type === 'list' && Array.isArray(v.initial)),
    { message: 'Начальное значение не подходит к типу переменной', path: ['initial'] },
  );
export type Variable = z.infer<typeof Variable>;

/** VR-03: read-only system variables available in texts and conditions. */
export const SYSTEM_VARIABLES = ['время_прохождения', 'время_на_экране', 'номер_экрана', 'баллы', 'имя_участника'] as const;
