import { type Action, type Condition, type RoomEventKind, type RoomRole, type Rule, type Trigger, type Variable, SCENARIO_LIMITS } from '@blokum/schema';
import { type VariableValue, evaluateCondition } from './flow/conditions.js';
import { formatValue } from './flow/substitute.js';
import { runDraw } from './draw-pairs.js';
import { type RoleHolder, dealRoles, memberStatusOf } from './room-roles.js';
import { zonedToUtc } from './zoned.js';
import { type TaskInfo, awardTaskPoints, taskDueAt, taskHolders, taskRecipients } from './room-tasks.js';
import { excludeMember } from './room-votes.js';
import { type Rng } from './random.js';
import { type RoomChange, type RoomState, roomValue } from './room.js';
import { type RulesDoc, allRules } from './room-refs.js';
import { applyVariableOp } from './runtime/runtime.js';

/**
 * TR-17, TR-19, AC-23 · the rules of a room (ADR-183). A rule that waits for an event of the room or for its time runs on the server, once
 * for the whole room, never in a browser: here is what it does — which rules an event wakes, when a rule of time is due, and what one
 * run changes and says. The server keeps the lock, the journal and the limit of runs; nothing here touches a database or a clock.
 */

export { zonedToUtc };
export type RoomTrigger = Extract<Trigger, { kind: 'room' }>;
export type RoomTimeTrigger = Extract<Trigger, { kind: 'roomTime' }>;
export type SendMessage = Extract<Action, { kind: 'sendMessage' }>;

/** Is the rule one of a room: it runs on the server, not in the browser of a member. */
export const isRoomRule = (rule: Pick<Rule, 'when'>): boolean => rule.when.kind === 'room' || rule.when.kind === 'roomTime';

/** A member as the rules of a room see it. */
export interface RoomMemberInfo {
  id: string;
  name: string;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  isService: boolean;
  /** PL-31 · the id of the service member in the document; null for a member who plays. */
  serviceRef: string | null;
  /** AC-21 · the id of the role of the member; absent or null — none. */
  role?: string | null;
  /** AC-21 · a secret role that was made known to everybody. */
  roleRevealed?: boolean;
}

/**
 * Something that happened in a room. `actor` — the member who did it (joined, opened a card, changed a value); `subject` — the member
 * the event is about (whose card, whose value); `players` — the members in the game after it. `time` — a rule of time is due (`ruleId`).
 */
export interface RoomEvent {
  kind: RoomEventKind | 'time';
  actor: string | null;
  subject: string | null;
  players?: number;
  variableId?: string;
  ruleId?: string;
  /** TR-18 · how the vote that closed ended; `voteBlockId` — the block it was opened from. */
  outcome?: 'winner' | 'tie' | 'none';
  voteBlockId?: string;
  /** AC-25 · the key of the task that was done. */
  taskKey?: string;
}

/** The members who play and are in the game: what «собралось N участников» counts. */
export const playersInGame = (members: readonly RoomMemberInfo[]): number => members.filter((m) => !m.isService && m.status === 'IN_GAME').length;

/** Does the trigger of the rule wait for this event. «Собралось N» is a join that brought the players to N or more. */
export function roomEventMatches(trigger: { event: RoomEventKind; count?: number | undefined; variableId?: string | undefined; outcome?: string | undefined; voteBlockId?: string | undefined; taskKey?: string | undefined }, event: RoomEvent): boolean {
  if (trigger.event === 'taskDone') return event.kind === 'taskDone' && (trigger.taskKey === undefined || trigger.taskKey === event.taskKey);
  if (trigger.event === 'voteClosed') return event.kind === 'voteClosed' && (trigger.outcome === undefined || trigger.outcome === event.outcome) && (trigger.voteBlockId === undefined || trigger.voteBlockId === event.voteBlockId);
  if (trigger.event === 'gathered') return event.kind === 'joined' && (event.players ?? 0) >= (trigger.count ?? 2);
  if (trigger.event === 'variableChange') return event.kind === 'variableChange' && (trigger.variableId === undefined || trigger.variableId === event.variableId);
  return trigger.event === event.kind;
}

/** The rules an event wakes now, the most important first (SC-01 priority). */
export function roomRulesFor(doc: RulesDoc, event: RoomEvent): Rule[] {
  const out: Rule[] = [];
  for (const rule of allRules(doc)) {
    if (!rule.enabled) continue;
    if (event.kind === 'time') {
      if (rule.when.kind === 'roomTime' && rule.id === event.ruleId) out.push(rule);
    } else if (rule.when.kind === 'room' && roomEventMatches(rule.when, event)) out.push(rule);
  }
  return out.sort((a, b) => b.priority - a.priority);
}

/** The key that makes a run happen once: «собралось N» — once a room; a run of time — once a moment; others — every time. */
export function roomRunKey(rule: Rule, event: RoomEvent, at: number | null): string | null {
  if (rule.when.kind === 'roomTime') return `t:${at ?? 0}`;
  if (rule.once) return 'once';
  if (rule.when.kind === 'room' && rule.when.event === 'gathered') return 'gathered';
  return null;
}

// ── Time (TR-19) ──────────────────────────────────────────────────────────────

/** A job of the schedule of a room: the rule, the moment (ms since 1970, UTC) and who the event it follows was about. */
export interface RoomJob {
  ruleId: string;
  at: number;
  actor: string | null;
  subject: string | null;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** «Каждый день в ЧЧ:ММ»: the first such moment after `after`. */
export function nextDaily(time: string, timeZone: string, after: number): number {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(after));
  let at = zonedToUtc(`${day}T${time}`, timeZone);
  // The clocks of Russia do not move, so the same time the next day is a day later.
  while (at <= after) at += DAY;
  return at;
}

/** «Через N минут / часов» in ms. */
export const roomDelayMs = (t: Pick<RoomTimeTrigger, 'amount' | 'unit'>): number => (t.amount ?? 1) * (t.unit === 'hours' ? 60 * MINUTE : MINUTE);

/** The jobs a room has from its start: «в момент» (not past), «через N от начала», the first «каждый день», «в срок комнаты». */
export function startJobs(doc: RulesDoc, timeZone: string, startedAt: number, deadlineAt: number | null = null): RoomJob[] {
  const jobs: RoomJob[] = [];
  for (const rule of allRules(doc)) {
    if (!rule.enabled || rule.when.kind !== 'roomTime') continue;
    const t = rule.when;
    let at: number | null = null;
    if (t.mode === 'at' && t.at) at = zonedToUtc(t.at, timeZone);
    if (t.mode === 'afterStart') at = startedAt + roomDelayMs(t);
    if (t.mode === 'daily' && t.time) at = nextDaily(t.time, timeZone, startedAt);
    // AC-25 · «в срок комнаты»: the moment of the deadline of the room, the same for every rule that waits for it.
    if (t.mode === 'deadline') at = deadlineAt;
    if (at !== null && at >= startedAt) jobs.push({ ruleId: rule.id, at, actor: null, subject: null });
  }
  return jobs;
}

/** The jobs an event of the room sets: «через N минут / часов от события». */
export function jobsAfterEvent(doc: RulesDoc, event: RoomEvent, now: number): RoomJob[] {
  if (event.kind === 'time') return [];
  const jobs: RoomJob[] = [];
  for (const rule of allRules(doc)) {
    if (!rule.enabled || rule.when.kind !== 'roomTime' || rule.when.mode !== 'afterEvent' || !rule.when.event) continue;
    if (roomEventMatches({ event: rule.when.event, count: rule.when.count }, event)) jobs.push({ ruleId: rule.id, at: now + roomDelayMs(rule.when), actor: event.actor, subject: event.subject });
  }
  return jobs;
}

/** The job after a run of time: «каждый день» comes again the next day; the others run once. */
export function nextJob(doc: RulesDoc, timeZone: string, job: RoomJob): RoomJob | null {
  for (const rule of allRules(doc)) {
    if (rule.id !== job.ruleId || rule.when.kind !== 'roomTime') continue;
    if (rule.when.mode === 'daily' && rule.when.time && rule.enabled && !rule.once) return { ruleId: rule.id, at: nextDaily(rule.when.time, timeZone, job.at), actor: null, subject: null };
    return null;
  }
  return null;
}

// ── One run (AC-04 for the room, AC-23) ───────────────────────────────────────

/** A message of a room a rule sends: to the feed (`to` null) or to one member. */
export interface RoomMessage {
  ruleId: string;
  from: SendMessage['from'];
  /** The member of the room who speaks: the service member; null for the organizer and «Система». */
  speakerId: string | null;
  to: string | null;
  text: string;
  /** AC-23, TPL-05 · the button under the message: the address of a template (`/t/{slug}`) and its caption. */
  link?: { slug: string; label: string };
}

export interface RoomRunInput {
  doc: RulesDoc & { variables: Variable[] };
  rule: Rule;
  event: RoomEvent;
  state: RoomState;
  members: readonly RoomMemberInfo[];
  rng: Rng;
  /** AC-21 · the roles of the game. */
  roles?: readonly RoomRole[];
  /** CN-07 · the moment of the run (ms since 1970) and the time zone of the game, for «сейчас позже / раньше даты». */
  now?: number;
  timeZone?: string;
  /** AC-25 · the deadline of the room (ms since 1970, UTC) and the tasks the members have now. */
  deadlineAt?: number | null;
  tasks?: readonly TaskInfo[];
}

/** AC-25 · a task a run gave out or closed: the server writes it. */
export type TaskOutcome =
  | { op: 'issue'; key: string; memberId: string; text: string; dueAt: number | null; points: number | null; variableId: string | null; selfComplete: boolean }
  | { op: 'complete'; key: string; memberId: string; text: string };

export interface RoomRunResult {
  state: RoomState;
  changes: Array<RoomChange & { ruleId: string }>;
  messages: RoomMessage[];
  /** AC-24 · members excluded or returned by this run: the server writes their status. */
  statuses: Array<{ memberId: string; status: 'EXCLUDED' | 'IN_GAME' }>;
  /** AC-21 · the roles this run dealt, changed or revealed: the server writes them. `how` — what happened to the role. */
  roles: Array<{ memberId: string; role: string | null; revealed: boolean; how: 'deal' | 'change' | 'reveal' }>;
  /** AC-25 · the tasks this run gave out or marked done (each done task already paid its points into `changes`). */
  tasks: TaskOutcome[];
  /** «Изменилась переменная» of the room for each change: the rules of the room wait for these too. */
  events: RoomEvent[];
  /** What could not be done (a value that did not fit, a message nobody gets): the organizer sees it in the journal. */
  problems: string[];
}

/** The member a rule of this event acts on: the one the event is about, else the one who did it. */
const subjectOf = (event: RoomEvent): string | null => event.subject ?? event.actor;

/** The values a condition of a room reads: the room's (the subject's own for «у каждого своя»), and the starting values of the rest. */
function conditionValues(variables: Variable[], state: RoomState, memberId: string | null): Record<string, VariableValue> {
  const out: Record<string, VariableValue> = {};
  for (const v of variables) out[v.id] = v.room ? roomValue(v, state, memberId) : structuredClone(v.initial);
  return out;
}

/**
 * AC-23 · `{{…}}` of a message: `{{кто}}`, `{{о_ком}}`, `{{участников}}` and the variables of the room the reader may see — shared ones
 * that are not hidden, and «у каждого своя» when it is open to all or the message goes to its owner. Anything else is left out: a
 * message must not show what the rules keep secret.
 */
export function fillRoomText(text: string, input: { variables: Variable[]; state: RoomState; members: readonly RoomMemberInfo[]; event: RoomEvent; to: string | null; roles?: readonly RoomRole[] }): string {
  const name = (id: string | null) => (id ? (input.members.find((m) => m.id === id)?.name ?? '') : '');
  const about = subjectOf(input.event);
  return text.replace(/\{\{\s*([^{}]{1,60}?)\s*\}\}/gu, (_m, key: string) => {
    const k = key.toLocaleLowerCase('ru-RU');
    if (k === 'кто') return name(input.event.actor);
    if (k === 'о_ком' || k === 'о ком') return name(about);
    if (k === 'участников') return String(playersInGame(input.members));
    // AC-21 · the role of the one who reads: a message to the feed has no reader, and a secret role is never told to anybody else.
    if (k === 'моя_роль' || k === 'моя роль') {
      const mine = input.to ? input.members.find((m) => m.id === input.to)?.role : null;
      return mine ? (input.roles?.find((r) => r.id === mine)?.name ?? '') : '';
    }
    const def = input.variables.find((v) => v.name.toLocaleLowerCase('ru-RU') === k);
    if (!def?.room || def.room.hidden) return '';
    if (def.room.scope === 'shared') return formatValue(roomValue(def, input.state, null));
    if (!about || (!def.room.public && input.to !== about)) return '';
    return formatValue(roomValue(def, input.state, about));
  });
}

/**
 * One run of a rule of a room: its condition, then its actions in order — «Изменить переменную» of the room, «Отправить сообщение»,
 * «Жеребьёвка пар» (AC-22), «Если» and «Повторить» (SC-04 limits the steps). Other actions change a screen of one member and are refused before publishing.
 */
export function runRoomRule(input: RoomRunInput): RoomRunResult {
  const { doc, rule, event, members, rng } = input;
  const out: RoomRunResult = { state: input.state, changes: [], messages: [], statuses: [], roles: [], tasks: [], events: [], problems: [] };
  // The members as the run goes on: an exclusion of an earlier action is seen by the later ones.
  const people = members.map((m) => ({ ...m }));
  const about = subjectOf(event);
  const roles = input.roles ?? [];
  const now = input.now ?? Date.now();
  const timeZone = input.timeZone ?? 'Europe/Moscow';
  const check = (c: Condition, forMember?: string) => {
    // GS-03 · a filter of «для всех» is read for each member: «actor» and «subject» of a condition are that member then.
    const memberOf = (of: 'actor' | 'subject'): string | null => (forMember ?? (of === 'actor' ? event.actor : about));
    const own = forMember ?? about;
    return evaluateCondition(c, {
      doc: { screens: [] },
      answers: {},
      variables: conditionValues(doc.variables, out.state, own),
      rng,
      random: rng,
      // CN-07 · what the server knows: the role and the status of a member, the date of the game, the value of the member who did it.
      variableOf: (v) => conditionValues(doc.variables, out.state, memberOf(v.of ?? 'subject'))[v.variableId],
      roomMember: (m) => {
        const who = people.find((p) => p.id === memberOf(m.of));
        if (!who) return m.op === 'ne';
        const have = m.field === 'role' ? (who.role ?? 'none') : memberStatusOf(who);
        return (have === m.value) === (m.op === 'eq');
      },
      roomDate: (d) => {
        const at = zonedToUtc(d.at, timeZone);
        return d.op === 'after' ? now > at : now < at;
      },
    });
  };
  if (rule.if && !check(rule.if)) return out;
  let steps = 0;
  const walk = (actions: readonly Action[], depth: number): boolean => {
    if (depth > SCENARIO_LIMITS.nestingDepth) {
      out.problems.push('Слишком глубокое вложение действий');
      return false;
    }
    for (const a of actions) {
      steps += 1;
      if (steps > SCENARIO_LIMITS.stepsPerSecond) {
        out.problems.push('Правило сделало слишком много шагов и остановлено');
        return false;
      }
      if (a.kind === 'if') {
        if (!walk(check(a.if) ? a.then : a.else, depth + 1)) return false;
      } else if (a.kind === 'repeat') {
        for (let i = 0; a.times === undefined || i < a.times; i++) {
          if (a.while && !check(a.while)) break;
          if (!walk(a.do, depth + 1)) return false;
        }
      } else if (a.kind === 'setVariable') setVariable(a);
      else if (a.kind === 'sendMessage') sendMessage(a);
      else if (a.kind === 'drawPairs') drawPairs(a);
      else if (a.kind === 'excludeMember') exclude(a);
      else if (a.kind === 'roles') roleAction(a);
      else if (a.kind === 'task') taskAction(a);
      else out.problems.push('Это действие правило комнаты не выполняет');
    }
    return true;
  };
  const setVariable = (a: Extract<Action, { kind: 'setVariable' }>) => {
    const def = doc.variables.find((v) => v.id === a.variableId);
    if (!def?.room) {
      out.problems.push('Правило комнаты меняет только переменные комнаты');
      return;
    }
    // GS-03 · «для всех, кто подходит»: every member who plays and passes the filter (read with their own values, role and status).
    if (a.who === 'all' && def.room.scope === 'member') {
      for (const m of people) {
        if (m.isService || m.status !== 'IN_GAME') continue;
        if (a.filter && !check(a.filter, m.id)) continue;
        changeFor(def, a, m.id);
      }
      return;
    }
    const target = def.room.scope === 'member' ? about : null;
    if (def.room.scope === 'member' && !target) {
      out.problems.push(`Переменная «${def.name}» у каждого своя, а у события нет участника`);
      return;
    }
    changeFor(def, a, target);
  };
  const changeFor = (def: Variable, a: Extract<Action, { kind: 'setVariable' }>, target: string | null) => {
    if (target && people.find((m) => m.id === target)?.status === 'EXCLUDED') {
      out.problems.push(`Переменная «${def.name}»: участник исключён, его значения заморожены`);
      return;
    }
    const before = roomValue(def, out.state, target);
    const result = applyVariableOp(def, before, a, rng, conditionValues(doc.variables, out.state, target ?? about));
    if (!result.ok) {
      out.problems.push(`Переменная «${def.name}»: ${result.error}`);
      return;
    }
    const after = result.value;
    if (typeof after === 'string' && after.length > 1000) {
      out.problems.push(`Переменная «${def.name}»: текст длиннее 1000 символов`);
      return;
    }
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    const s = out.state;
    out.state = target ? { shared: s.shared, members: { ...s.members, [target]: { ...(s.members[target] ?? {}), [def.id]: after } } } : { shared: { ...s.shared, [def.id]: after }, members: s.members };
    out.changes.push({ ruleId: rule.id, variableId: def.id, memberId: target, before, after, note: a.note?.trim() || null, noteHidden: a.noteHidden === true });
    out.events.push({ kind: 'variableChange', actor: null, subject: target, variableId: def.id });
  };
  const sendMessage = (a: SendMessage) => {
    let speakerId: string | null = null;
    if (a.from === 'service') {
      speakerId = members.find((m) => m.isService && m.serviceRef === a.serviceId)?.id ?? null;
      if (!speakerId) {
        out.problems.push('Служебного участника, от которого сообщение, в игре нет');
        return;
      }
    }
    // GS-03 · `leader` — the member(s) who play and have the biggest value of the number; a tie — each of them is told.
    const recipients: Array<string | null> = a.to === 'feed' ? [null] : a.to === 'leader' ? leaders(a.variableId) : [a.to === 'actor' ? event.actor : about];
    if (a.to !== 'feed' && recipients.every((r) => !r)) {
      out.problems.push(a.to === 'leader' ? 'Лидера нет: в игре нет участников с числом, по которому он определяется' : 'Личное сообщение некому отправить: у события нет участника');
      return;
    }
    for (const to of recipients) {
      // For the leader the message is about them: {{о_ком}} is their name and a number «у каждого своя» in the text is theirs.
      const ev = a.to === 'leader' ? { ...event, subject: to } : event;
      const text = fillRoomText(a.text, { variables: doc.variables, state: out.state, members: people, event: ev, to, roles }).trim().slice(0, 1000);
      if (text === '') {
        out.problems.push('Сообщение оказалось пустым после подстановок');
        return;
      }
      const label = a.linkLabel ? fillRoomText(a.linkLabel, { variables: doc.variables, state: out.state, members: people, event: ev, to, roles }).trim().slice(0, 60) : '';
      out.messages.push({ ruleId: rule.id, from: a.from, speakerId, to, text, ...(a.templateSlug && label ? { link: { slug: a.templateSlug, label } } : {}) });
    }
  };
  const leaders = (variableId: string | undefined): string[] => {
    const def = doc.variables.find((v) => v.id === variableId);
    if (!def?.room || def.room.scope !== 'member' || def.type !== 'number') return [];
    const scored = people.filter((m) => !m.isService && m.status === 'IN_GAME').map((m) => ({ id: m.id, value: Number(roomValue(def, out.state, m.id)) }));
    const best = Math.max(...scored.map((x) => x.value));
    return scored.filter((x) => x.value === best).map((x) => x.id);
  };
  // AC-22 · the draw writes each pair as a change of the room (with its event) and tells each giver personally from «Система».
  const drawPairs = (a: Extract<Action, { kind: 'drawPairs' }>) => {
    const result = runDraw({ variables: doc.variables, action: a, state: out.state, members: people, rng });
    out.problems.push(...result.problems);
    out.state = result.state;
    for (const c of result.changes) {
      out.changes.push({ ruleId: rule.id, ...c });
      out.events.push({ kind: 'variableChange', actor: null, subject: c.memberId, variableId: c.variableId });
    }
    for (const m of result.messages) out.messages.push({ ruleId: rule.id, from: 'system', speakerId: null, to: m.to, text: m.text });
  };
  // AC-24 · exclude or return the member the event is about (or who did it); the numbers are frozen or reset as the action says.
  const exclude = (a: Extract<Action, { kind: 'excludeMember' }>) => {
    const target = a.who === 'actor' ? event.actor : about;
    if (!target) {
      out.problems.push(`${a.mode === 'return' ? 'Вернуть' : 'Исключить'} некого: у события нет участника`);
      return;
    }
    const r = excludeMember({ variables: doc.variables, state: out.state, members: people, targetId: target, mode: a.mode, points: a.points });
    if (!r.ok) {
      out.problems.push(r.error);
      return;
    }
    out.state = r.state;
    for (const c of r.changes) {
      out.changes.push({ ruleId: rule.id, ...c });
      out.events.push({ kind: 'variableChange', actor: null, subject: c.memberId, variableId: c.variableId });
    }
    const p = people.find((m) => m.id === target);
    if (p) p.status = r.status;
    out.statuses.push({ memberId: target, status: r.status });
  };
  // AC-21 · deal the roles by chance, give one role to a member, make a secret role known: every change is written for the journal.
  const roleAction = (a: Extract<Action, { kind: 'roles' }>) => {
    const holder = (p: RoomMemberInfo): RoleHolder => ({ id: p.id, isService: p.isService, status: p.status, role: p.role ?? null, roleRevealed: p.roleRevealed === true });
    const set = (id: string, role: string | null, revealed: boolean, how: 'deal' | 'change' | 'reveal') => {
      const p = people.find((m) => m.id === id);
      if (!p) return;
      p.role = role;
      p.roleRevealed = revealed;
      out.roles.push({ memberId: id, role, revealed, how });
    };
    if (a.command === 'deal') {
      const r = dealRoles(roles, people.map(holder), rng);
      out.problems.push(...r.problems);
      // A new deal takes back every dealt role, even from the one who gets none now; a service role stays.
      const serviceIds = new Set(roles.filter((x) => x.service).map((x) => x.id));
      const dealt = new Set(r.assignments.map((x) => x.memberId));
      for (const p of people) if (!p.isService && p.status === 'IN_GAME' && !dealt.has(p.id) && p.role && !serviceIds.has(p.role)) set(p.id, null, false, 'deal');
      for (const x of r.assignments) set(x.memberId, x.role, false, 'deal');
      return;
    }
    if (a.command === 'reveal' && a.who === 'all') {
      for (const p of people) if (p.role && !p.isService && !p.roleRevealed) set(p.id, p.role, true, 'reveal');
      return;
    }
    const target = a.who === 'actor' ? event.actor : about;
    const p = target ? people.find((m) => m.id === target) : undefined;
    if (!p) {
      out.problems.push(`${a.command === 'reveal' ? 'Раскрыть роль' : 'Сменить роль'} некому: у события нет участника`);
      return;
    }
    if (a.command === 'reveal') {
      if (!p.role) out.problems.push(`У участника «${p.name}» нет роли — раскрывать нечего`);
      else if (!p.roleRevealed) set(p.id, p.role, true, 'reveal');
      return;
    }
    if (!a.roleId || !roles.some((r) => r.id === a.roleId)) {
      out.problems.push('Роли, которую нужно дать, нет в списке ролей игры');
      return;
    }
    if (p.isService || p.status === 'EXCLUDED') {
      out.problems.push(`Роль не меняют у ${p.isService ? 'служебного участника' : 'исключённого'} «${p.name}»`);
      return;
    }
    if (p.role !== a.roleId) set(p.id, a.roleId, false, 'change');
  };
  // AC-25 · give a task out (once to a member: the same key again does not give it twice) or mark it done for a member, paying its points.
  const taskAction = (a: Extract<Action, { kind: 'task' }>) => {
    const known = [...(input.tasks ?? []), ...out.tasks.filter((x) => x.op === 'issue').map((x) => ({ key: x.key, memberId: x.memberId }))];
    if (a.command === 'issue') {
      const to = taskRecipients(a, people, event);
      if (to.length === 0) {
        out.problems.push('Задание некому выдать: подходящих участников в игре нет');
        return;
      }
      const deadlineAt = input.deadlineAt ?? null;
      const dueAt = taskDueAt(a, { now, deadlineAt, timeZone, zoned: zonedToUtc });
      if (a.due === 'deadline' && dueAt === null) out.problems.push('У игры нет общего срока — задание выдано без срока');
      for (const memberId of to) {
        if (known.some((k) => k.key === a.key && k.memberId === memberId)) continue;
        out.tasks.push({ op: 'issue', key: a.key, memberId, text: a.text ?? '', dueAt, points: a.points ?? null, variableId: a.variableId ?? null, selfComplete: a.selfComplete });
      }
      return;
    }
    const holders = taskHolders(a.who, input.tasks ?? [], a.key, event).filter((t) => !out.tasks.some((x) => x.op === 'complete' && x.key === a.key && x.memberId === t.memberId));
    if (holders.length === 0) out.problems.push('Отмечать некому: такого невыполненного задания у участника нет');
    for (const t of holders) {
      const paid = awardTaskPoints(doc.variables, out.state, t, people.find((m) => m.id === t.memberId));
      if (!paid.ok) out.problems.push(paid.error);
      else {
        out.state = paid.state;
        if (paid.change) {
          out.changes.push({ ruleId: rule.id, ...paid.change });
          out.events.push({ kind: 'variableChange', actor: null, subject: t.memberId, variableId: paid.change.variableId });
        }
      }
      out.tasks.push({ op: 'complete', key: a.key, memberId: t.memberId, text: t.text });
      out.events.push({ kind: 'taskDone', actor: null, subject: t.memberId, taskKey: a.key });
    }
  };
  walk(rule.do, 0);
  return out;
}
