import { z } from './locale.js';
import { Color, Id, MediaRef, int, num } from './primitives.js';
import { Behavior, Condition, Rule } from './scenario.js';
import { BlockAnimation, BlockStates, Frame, StyleOverride } from './style.js';
import { RichText } from './text.js';

// Catalogue of universal blocks (01-PRODUCT-SPEC.md §6). Every block has the same style (S-00),
// may hold rules and behaviors (§7) and child blocks; only `props` differ by type.

const media = MediaRef.nullable().default(null);

/**
 * B-11, B-12 · ADR-119 · подсветка выбранного ответа: включает автор у вопроса (по умолчанию выключена), цвет — свой или
 * из темы. Свой вид «Выбрано» у варианта (S-15) важнее подсветки.
 */
export const ChosenHighlight = z.strictObject({ color: Color.default({ token: 'primary', alpha: 1 }) });

/** Option of a choice question (B-11, B-12): its look is a child block, the meta is here. */
export const ChoiceOption = z.strictObject({
  id: Id,
  blockId: Id,
  correct: z.boolean().default(false),
  score: num(-1000, 1000).default(0),
  resultTags: z.array(z.string().min(1).max(40)).max(10).default([]),
  /** B-24 · how many participants may choose this option (none = no limit); the count lives on the server, the limit itself stays off the participant's document. */
  limit: int(1, 10000).optional(),
  /** B-24 · the player says how many places are left («осталось 2 места»). */
  showRemaining: z.boolean().optional(),
});

export const BLOCK_PROPS = {
  text: z.strictObject({}), // B-01 — content is Block.textLayer
  image: z.strictObject({ media, caption: z.string().max(300).optional() }), // B-02
  gif: z.strictObject({ media }), // B-03
  video: z.strictObject({ media, nextOnEnd: z.boolean().default(false), trackCompletion: z.boolean().default(false) }), // B-04
  audio: z.strictObject({ media, role: z.enum(['background', 'effect']).default('effect'), volume: num(0, 1).default(1) }), // B-05
  shape: z.strictObject({}), // B-06 — any S-02 shape
  animation: z.strictObject({ media, frame: int(0, 100000).optional() }), // B-07 — Lottie/WebP/APNG/WebM
  timer: z.strictObject({
    /** `roomDeadline` (AC-25) — to the deadline of the room by the clock of the server; outside a game it runs `seconds`. */
    mode: z.enum(['duration', 'until', 'roomDeadline']).default('duration'),
    seconds: int(1, 86400).default(60),
    until: z.iso.datetime().optional(),
    format: z.enum(['mm:ss', 'hh:mm:ss', 'seconds', 'words']).default('mm:ss'),
    autoStart: z.boolean().default(true),
  }), // B-08
  progress: z.strictObject({
    variant: z.enum(['bar', 'dots', 'fraction', 'variable']).default('bar'),
    variableId: Id.optional(),
    max: num(1, 100000).optional(),
  }), // B-09
  container: z.strictObject({}), // B-21
  zone: z.strictObject({ visible: z.boolean().default(false) }), // B-22
  value: z.strictObject({
    variableId: Id,
    format: z.enum(['number', 'text', 'icons', 'time', 'fraction']).default('number'),
    icon: z.string().max(8).optional(),
    max: num(1, 100000).optional(),
  }), // B-23
  singleChoice: z.strictObject({
    required: z.boolean().default(false),
    shuffle: z.boolean().default(false),
    autoAdvance: z.boolean().default(false),
    highlight: ChosenHighlight.optional(),
    options: z.array(ChoiceOption).min(2).max(30),
  }), // B-11
  multiChoice: z.strictObject({
    required: z.boolean().default(false),
    shuffle: z.boolean().default(false),
    minSelected: int(0, 30).default(0),
    maxSelected: int(1, 30).optional(),
    highlight: ChosenHighlight.optional(),
    options: z.array(ChoiceOption).min(2).max(30),
  }), // B-12
  textInput: z.strictObject({
    multiline: z.boolean().default(false),
    placeholder: z.string().max(200).default(''),
    minLength: int(0, 5000).default(0),
    maxLength: int(1, 5000).default(500),
    mask: z.enum(['none', 'number', 'date']).default('none'),
    required: z.boolean().default(false),
    /** Personal-data meaning of the field (PL-23): makes the creator fill operator details before publishing. */
    semantic: z.enum(['none', 'name', 'phone', 'email', 'city']).default('none'),
  }), // B-13
  scale: z.strictObject({
    variant: z.enum(['stars', 'hearts', 'emoji', 'images', 'numbers', 'slider']).default('stars'),
    min: int(0, 100).default(1),
    max: int(1, 100).default(5),
    step: num(0.1, 100).default(1),
    labels: z.strictObject({ min: z.string().max(60).optional(), max: z.string().max(60).optional() }).prefault({}),
    icons: z.array(MediaRef).max(10).default([]),
    required: z.boolean().default(false),
  }), // B-14
  swipe: z.strictObject({
    leftLabel: z.string().max(40).default('Нет'),
    rightLabel: z.string().max(40).default('Да'),
    buttons: z.boolean().default(true),
    required: z.boolean().default(false),
  }), // B-15
  ranking: z.strictObject({
    items: z.array(z.strictObject({ id: Id, label: z.string().min(1).max(200) })).min(2).max(15),
    required: z.boolean().default(false),
  }), // B-16
  date: z.strictObject({
    mode: z.enum(['date', 'time', 'datetime']).default('date'),
    min: z.string().max(40).optional(),
    max: z.string().max(40).optional(),
    required: z.boolean().default(false),
  }), // B-17
  button: z.strictObject({ requiresAnswers: z.boolean().default(false) }), // B-18 — actions are its rules
  contacts: z.strictObject({
    fields: z.array(z.enum(['name', 'phone', 'email', 'city'])).min(1).max(4),
    required: z.boolean().default(true),
  }), // B-19
  consent: z.strictObject({
    linkText: z.string().min(1).max(200).default('Согласен на обработку персональных данных'),
    /** What the tick is for (review P11.7-1, В-6 · ст. 10.1 152-ФЗ): the processing of personal data, or showing the name on the board — a separate consent. */
    purpose: z.enum(['pd', 'board']).default('pd'),
  }), // B-20
  participants: z.strictObject({
    /** The filter the block opens with: everybody, those in the game, the excluded ones. */
    filter: z.enum(['all', 'inGame', 'excluded']).default('all'),
    /** The member may switch the filter «все / в игре / исключённые». */
    showFilter: z.boolean().default(true),
    /** The live counter «N участников» above the cards. */
    showCounter: z.boolean().default(true),
    /** Service members (PL-31) among the cards — grey, «создан …». */
    showService: z.boolean().default(true),
    /** Cards in a grid of tiles or one under another. */
    layout: z.enum(['grid', 'list']).default('grid'),
  }), // B-26
  feed: z.strictObject({
    /** What the block shows: the chat of the room and personal messages, only the chat, only the personal ones. */
    show: z.enum(['all', 'feed', 'personal']).default('all'),
    /** The member may write; off — the block only reads (announcements of the rules, of the organizer). */
    allowSend: z.boolean().default(true),
    /** The member may write to one member personally (from the card of the message or the list of members). */
    allowPersonal: z.boolean().default(true),
    /** «Ответить» quotes a message above the new one. */
    allowReplies: z.boolean().default(true),
    /** PL-32 · a short sound when a personal message or an announcement comes. */
    sound: z.boolean().default(true),
    /** PL-32 · the block offers «Включить уведомления» of the browser (Notification API) — the member decides. */
    notifications: z.boolean().default(true),
  }), // B-27
  vote: z.strictObject({
    /** The question over the candidates, as the member reads it. */
    title: z.string().trim().min(1).max(200).default('Голосование'),
    /** Who the candidates are: the members in the game (default), the excluded ones, everybody who plays. */
    candidates: z.enum(['inGame', 'excluded', 'all']).default('inGame'),
    /** Only the members with this role are candidates (the role of the member as the organizer gave it); empty — any. */
    role: z.string().trim().max(60).default(''),
    /** Nobody sees who voted for whom except the organizer; off — «открыто»: after the results are shown, all see it. */
    anonymous: z.boolean().default(true),
    /** The results with percents are shown at once, or only after the vote is closed. */
    results: z.enum(['now', 'afterClose']).default('afterClose'),
    /** The vote closes by itself after so many minutes; 0 — until the organizer closes it. */
    durationMinutes: z.number().int().min(0).max(10_080).default(0),
    /** A member may vote for themselves. */
    allowSelf: z.boolean().default(false),
  }), // B-28
  journal: z.strictObject({
    /** The heading over the lines. */
    title: z.string().trim().min(1).max(100).default('Журнал'),
    // Who reads it is the setting of the game (`settings.room.journal`), not of the block: the server checks it.
  }), // B-29
} as const;

export type BlockType = keyof typeof BLOCK_PROPS;
export const BLOCK_TYPES = Object.keys(BLOCK_PROPS) as BlockType[];

/** Specification ids of block types (01-PRODUCT-SPEC.md §6). */
export const BLOCK_TYPE_IDS: Record<BlockType, string> = {
  text: 'B-01',
  image: 'B-02',
  gif: 'B-03',
  video: 'B-04',
  audio: 'B-05',
  shape: 'B-06',
  animation: 'B-07',
  timer: 'B-08',
  progress: 'B-09',
  singleChoice: 'B-11',
  multiChoice: 'B-12',
  textInput: 'B-13',
  scale: 'B-14',
  swipe: 'B-15',
  ranking: 'B-16',
  date: 'B-17',
  button: 'B-18',
  contacts: 'B-19',
  consent: 'B-20',
  container: 'B-21',
  zone: 'B-22',
  value: 'B-23',
  participants: 'B-26',
  feed: 'B-27',
  vote: 'B-28',
  journal: 'B-29',
};

/** Blocks whose answer is stored in a participant session. */
export const QUESTION_TYPES: readonly BlockType[] = ['singleChoice', 'multiChoice', 'textInput', 'scale', 'swipe', 'ranking', 'date', 'contacts', 'consent'];

/** Fields shared by every block, whatever its type (S-00, S-01, S-12…S-17). */
const commonFields = {
  id: Id,
  name: z.string().min(1).max(60),
  frame: Frame,
  z: int(0, 100000).default(0),
  locked: z.boolean().default(false),
  hiddenInEditor: z.boolean().default(false),
  groupId: Id.optional(),
  /**
   * Own style of the block (TH-06): only the style groups the creator changed by hand. Everything else
   * comes from the theme's default for this block type — see `resolveBlockStyle`.
   */
  style: StyleOverride.default({}),
  textLayer: RichText.optional(),
  animation: BlockAnimation.optional(),
  states: BlockStates.optional(),
  visibleIf: Condition.optional(),
  initiallyHidden: z.boolean().default(false),
  behaviors: z.array(Behavior).max(8).default([]),
  rules: z.array(Rule).max(50).default([]),
  a11y: z.strictObject({ alt: z.string().max(300).optional(), label: z.string().max(200).optional() }).prefault({}),
};

type Common = z.infer<z.ZodObject<typeof commonFields>>;
type CommonInput = z.input<z.ZodObject<typeof commonFields>>;
type PropsOf<T extends BlockType> = z.infer<(typeof BLOCK_PROPS)[T]>;
type PropsInputOf<T extends BlockType> = z.input<(typeof BLOCK_PROPS)[T]>;

export type BlockOf<T extends BlockType> = Common & { type: T; props: PropsOf<T>; children: Block[] };
export type Block = { [T in BlockType]: BlockOf<T> }[BlockType];
/** `props` may be omitted when every property of the type has a default (text, shape, button…). */
export type BlockInputOf<T extends BlockType> = CommonInput & { type: T; props?: PropsInputOf<T>; children?: BlockInput[] };
export type BlockInput = { [T in BlockType]: BlockInputOf<T> }[BlockType];

const member = <T extends BlockType>(type: T) =>
  z.strictObject({
    ...commonFields,
    type: z.literal(type),
    props: (BLOCK_PROPS[type] as unknown as z.ZodType<PropsOf<T>, PropsInputOf<T>>).prefault({} as PropsInputOf<T>),
    children: z.array(z.lazy(() => Block)).max(100).default([]),
  });

/** A block of any type with its child blocks (recursive). */
export const Block: z.ZodType<Block, BlockInput> = z.lazy(
  () =>
    z.discriminatedUnion(
      'type',
      BLOCK_TYPES.map((t) => member(t)) as unknown as [ReturnType<typeof member>, ...ReturnType<typeof member>[]],
    ) as unknown as z.ZodType<Block, BlockInput>,
);
