'use client';

import { type Block, type RichText, type ThemeTokens } from '@blokum/schema';
import { type AnswerValue, type BlockView as RuntimeView, type RuntimeEvent, type VariableValue } from '@blokum/engine';
import { type ReactNode, createContext, useContext } from 'react';
import { type BlockCss, type MediaResolver } from './style/style-to-css.js';
import { type SoundManager } from './sound/sound-manager.js';
import { DEFAULT_RENDER_TOKENS } from './theme/default-tokens.js';

/** Where blocks are drawn: the editor canvas, the participant's player or a static thumbnail. */
export type RenderMode = 'editor' | 'player' | 'thumbnail';

export type TextRunValue = (run: RichText['paragraphs'][number]['runs'][number]) => string | null;

/** PL-29, PL-30, PL-31 · a member of a room as its card shows it (B-26). */
export interface RoomMemberCard {
  id: string;
  name: string;
  /** The checked photo; null — the initials (a member) or «без фото» (a service member). */
  avatarUrl: string | null;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  presence: 'online' | 'offline' | 'gone';
  isService: boolean;
  joinedAt: string;
  /** «создан …» of a service member as the creator wrote it; null — the moment the room began. */
  created: string | null;
}

/** B-27 · a message of the feed of a room as the block shows it. `to` — the addressee of a personal one; null — to everybody. */
export interface RoomFeedMessage {
  seq: number;
  at: string;
  from: { kind: 'MEMBER' | 'ORGANIZER' | 'SERVICE' | 'SYSTEM'; memberId: string | null; name: string };
  to: string | null;
  text: string;
  /** The message it answers; `text` null — that one was deleted. */
  replyTo: { seq: number; name: string; text: string | null } | null;
  /** AC-23, TPL-05 · the button under the message: `/t/{slug}`, followed only by a press of the member. */
  link?: { slug: string; label: string };
}

/** PL-32 · the notifications of the browser on this phone: what the member decided, or that the browser has none. */
export type FeedNotifications = 'unsupported' | 'default' | 'granted' | 'denied';

/** B-27 · the feed of the room and what the member may do with it; each call answers the refusal in Russian, or null. */
export interface RoomFeedState {
  messages: readonly RoomFeedMessage[];
  send?: (input: { text: string; to: string | null; replyTo: number | null; asService?: string | null }) => Promise<string | null>;
  /** D-24 · the service members the member may write for (a live key): the composer offers «От имени». */
  keys?: ReadonlyArray<{ serviceId: string; name: string }>;
  remove?: (seq: number) => Promise<string | null>;
  report?: (seq: number, category: string) => Promise<string | null>;
  notifications: FeedNotifications;
  /** PL-32 · asks the browser for the permission — only from a tap of the member. */
  enableNotifications?: () => void;
}

/** B-28 · one candidate of a vote; the votes and the percent are null while the results are not shown. */
export interface RoomVoteCandidate {
  id: string;
  name: string;
  votes: number | null;
  percent: number | null;
}

/** B-28 · a vote of the room as this member sees it: in an anonymous vote nobody's ballot is in it but their own. */
export interface RoomVoteCard {
  id: string;
  blockId: string;
  title: string;
  status: 'OPEN' | 'CLOSED';
  anonymous: boolean;
  resultsShown: boolean;
  closesAt: string | null;
  candidates: readonly RoomVoteCandidate[];
  voted: number;
  myVote: string | null;
  canVote: boolean;
  outcome: 'winner' | 'tie' | 'none' | null;
  winners: readonly string[];
  ballots: ReadonlyArray<{ voter: string; candidate: string }>;
}

/** B-28 · the votes of the room and the one ballot of the member; `cast` answers the refusal in Russian, or null. */
export interface RoomVotesState {
  votes: readonly RoomVoteCard[];
  cast?: (voteId: string, candidateId: string) => Promise<string | null>;
  /** AC-24 · the member was excluded: sees the results, does not vote. */
  excluded: boolean;
}

/** B-29 · one line of the journal of the room as the block shows it. */
export interface RoomLogLine {
  key: string;
  at: string;
  type: 'entries' | 'values' | 'messages' | 'votes' | 'stage' | 'admin';
  who: string | null;
  text: string;
  deleted: boolean;
}

/** B-29 · the journal the member may read (the server decides who may) and the filter of its lines; `allowed` false — the block shows nothing. */
export interface RoomLogState {
  allowed: boolean;
  lines: readonly RoomLogLine[];
  /** The kind of lines shown now; 'all' — every kind. */
  type: 'all' | RoomLogLine['type'];
  more: boolean;
  loading: boolean;
  problem: string | null;
  setType: (type: RoomLogState['type']) => void;
  showMore: () => void;
}

/** §17 · the room the passage is played in: its members and what the cards may do (B-26, PL-30). */
export interface RoomRenderState {
  members: readonly RoomMemberCard[];
  /** The member who plays on this phone. */
  meId: string | null;
  startedAt: string;
  /** PL-30 · another member's card was opened — the event «просмотр профиля». */
  openCard?: (memberId: string) => void;
  /** PL-30 · the member sets (a file) or removes (null) the own photo; answers the refusal in Russian, or null. */
  changeAvatar?: (file: File | null) => Promise<string | null>;
  /** B-27 · the feed of the room. */
  feed?: RoomFeedState;
  /** B-28 · the votes of the room. */
  votes?: RoomVotesState;
  /** B-29 · the journal of the room. */
  journal?: RoomLogState;
  /** AC-21 · the roles this member may know, by member: their own and the explicit or revealed ones of the others. Never another's secret one. */
  roles?: Readonly<Record<string, { name: string; description: string }>>;
}

export interface RenderContextValue {
  mode: RenderMode;
  tokens: ThemeTokens;
  media: MediaResolver;
  /** Text of a placeholder run (variables, answers, «баллы»…); null keeps the placeholder visible (editor). */
  runText: TextRunValue;
  /** Address a text link opens through (PL-22 safe redirect in the player). */
  linkHref: (url: string) => string;
  /** Live state from the scenario runtime (player and preview). */
  views?: ReadonlyMap<string, RuntimeView>;
  dispatch?: (event: RuntimeEvent) => void;
  /** Lets a block move its element itself when only its place changes (see `RuntimeStore.registerPosition`). */
  registerPosition?: (instanceId: string, sink: (x: number, y: number) => void) => () => void;
  /** Sounds of the player (unlocked by the first gesture). */
  sound?: SoundManager;
  /** Answers of the passage (from the runtime): chosen options, typed text, scale values (B-11…B-20). */
  answers?: Readonly<Record<string, AnswerValue>>;
  /** Variables of the passage (B-09 «значение переменной», B-23). */
  variables?: Readonly<Record<string, VariableValue>>;
  /** Place of the screen in the passage for «экран N из M» (B-09). */
  progress?: { index: number; total: number };
  /** Seconds left on a timer block (B-08), from the runtime. */
  timerRemaining?: (blockId: string) => number | undefined;
  /** Text of the consent to personal data processing (B-20), generated from the creator's details (PL-23). */
  consentUrl?: string;
  /** B-24 · PL-25: places of limited options by option id — taken for this passage, and how many are left when the creator lets it be said. */
  optionPlaces?: ReadonlyMap<string, { taken: boolean; left: number | null }>;
  /** Questions on the screen still blocking «дальше» (L-07) — a button with «требует ответов» waits for them. */
  requiredMissing?: boolean;
  /** §17 · the room of «Совместная игра» the passage is played in (B-26). */
  room?: RoomRenderState;
  /** Type-specific content of a block (media, questions…), drawn under its text layer. */
  renderContent?: (block: Block, css: BlockCss, instanceId: string) => ReactNode;
}

const placeholder: TextRunValue = (run) => {
  if ('sys' in run) return `{{${run.sys}}}`;
  if ('v' in run) return '{{переменная}}';
  if ('answer' in run) return '{{ответ}}';
  return null;
};

export const defaultRenderContext: RenderContextValue = {
  mode: 'editor',
  tokens: DEFAULT_RENDER_TOKENS,
  media: () => null,
  runText: placeholder,
  linkHref: (url) => url,
};

export const RenderContext = createContext<RenderContextValue>(defaultRenderContext);
export const useRenderContext = (): RenderContextValue => useContext(RenderContext);
