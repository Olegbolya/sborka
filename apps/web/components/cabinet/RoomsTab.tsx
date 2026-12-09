'use client';
import { useCallback, useEffect, useState } from 'react';
import { type Archive, type ArchiveType, RoomArchive, RoomStage } from './RoomArchive';

type Presence = 'online' | 'offline' | 'gone';
interface Member {
  id: string;
  name: string;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  presence: Presence;
  isService: boolean;
  joinedAt: string;
}
interface Room {
  code: string;
  status: 'ACTIVE' | 'FINISHED';
  maxMembers: number;
  members: number;
  online: number;
  startedAt: string;
  finishedAt: string | null;
  stage: string | null;
}
type ActorKind = 'MEMBER' | 'ORGANIZER' | 'SERVICE' | 'SYSTEM';
/**
 * AC-23, B-27 · a message of a rule or of a member (`deleted` — its author deleted it, the members no longer see it); MESSAGE_DELETED —
 * the trace of the deletion; ALARM — the rules were stopped (a loop); RULE_PROBLEM — what a rule could not do.
 */
type JournalNotice =
  | { seq: number; at: string; kind: 'MESSAGE'; from: { kind: ActorKind; memberId: string | null; name: string }; to: string | null; text: string; replyTo: { seq: number; name: string; text: string | null } | null; deleted: boolean; via?: string | null }
  | { seq: number; at: string; kind: 'MESSAGE_DELETED'; target: number; by: string }
  | { seq: number; at: string; kind: 'ALARM' | 'RULE_PROBLEM' | 'MEMBER_STATUS' | 'ROLE' | 'TASK' | 'KEY'; text: string };
type JournalEvent = JournalChange | JournalNotice;
interface JournalChange {
  seq: number;
  at: string;
  kind: 'VARIABLE';
  variableId: string;
  memberId: string | null;
  before: unknown;
  after: unknown;
  note: string | null;
  noteHidden: boolean;
  actor: { kind: ActorKind; memberId: string | null; name: string | null };
}
interface Journal {
  seq: number;
  variables: Array<{ id: string; name: string; scope: 'shared' | 'member'; hidden: boolean }>;
  values: { shared: Record<string, unknown>; members: Record<string, Record<string, unknown>> };
  members: Array<{ id: string; name: string }>;
  events: JournalEvent[];
  truncated: boolean;
}
/** AC-22 · a draw of the game: who drew whom now. */
interface Draw {
  variableId: string;
  variableName: string;
  ruleName: string | null;
  pairs: Array<{ memberId: string; name: string; pair: string }>;
}
/** B-28 · a vote of the game and the blocks it is opened from; the journal of the ballots is for the organizer only (D-23). */
interface VoteSite {
  blockId: string;
  title: string;
  anonymous: boolean;
  results: 'now' | 'afterClose';
  durationMinutes: number;
}
interface VoteLine {
  id: string;
  blockId: string;
  title: string;
  status: 'OPEN' | 'CLOSED';
  anonymous: boolean;
  closesAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  candidates: Array<{ id: string; name: string; votes: number | null; percent: number | null }>;
  voted: number;
  outcome: 'winner' | 'tie' | 'none' | null;
  winners: string[];
}
interface VoteBallotLine {
  voteId: string;
  at: string;
  voter: string;
  voterIsService: boolean;
  viaOrganizer: boolean;
  candidate: string;
}
interface VotesPanel {
  sites: VoteSite[];
  votes: VoteLine[];
  ballots: VoteBallotLine[];
}
interface Rooms {
  rooms: Room[];
  enabled: boolean;
  published: boolean;
}

const note = { fontSize: 13, color: 'var(--muted)', margin: '6px 0 0', lineHeight: 1.5 } as const;
const btn = { padding: '10px 18px', fontSize: 14, fontWeight: 600, borderRadius: 8, border: 'none', cursor: 'pointer', background: 'var(--accent)', color: '#fff' } as const;
const btnSecondary = { padding: '7px 12px', fontSize: 13, borderRadius: 8, border: '1px solid var(--border, #ddd)', cursor: 'pointer', background: 'transparent', color: 'inherit' } as const;
const card = { border: '1px solid var(--border, #e5e5e5)', borderRadius: 12, padding: 16, margin: '16px 0' } as const;
const PRESENCE: Record<Presence, string> = { online: 'в сети', offline: 'не в сети', gone: 'вышел из игры' };
const DOT: Record<Presence, string> = { online: '#1f9d55', offline: '#b7b7b7', gone: 'transparent' };

async function request<T>(method: string, url: string): Promise<T> {
  const res = await fetch(`/api/v1${url}`, { method, credentials: 'include' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? `Ошибка ${res.status}`);
  return (await res.json()) as T;
}

async function send<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/v1${url}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? `Ошибка ${res.status}`);
  return (await res.json()) as T;
}

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

const show = (v: unknown): string => {
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (v === '') return 'пусто';
  if (typeof v === 'number' || typeof v === 'string') return String(v);
  return '—';
};
const ACTOR: Record<ActorKind, string> = { MEMBER: 'участник', ORGANIZER: 'организатор', SERVICE: 'служебный участник', SYSTEM: 'система' };

/** VR-06 · the journal of the game for its organizer: the values now and every change — who, when, «было → стало», «за что». */
function RoomJournal({ journal }: { journal: Journal }) {
  const name = (id: string) => journal.variables.find((v) => v.id === id)?.name ?? id;
  const member = (id: string | null) => journal.members.find((m) => m.id === id)?.name ?? '';
  if (journal.variables.length === 0 && journal.events.length === 0) return <p style={note}>Журнал пуст: в сборке нет переменных совместной игры, а правила игры ещё ничего не отправили.</p>;
  // TR-17 · the rules were stopped by the limit of runs: the organizer sees it first.
  const alarm = [...journal.events].reverse().find((e) => e.kind === 'ALARM');
  return (
    <div data-testid="room-journal" style={{ marginTop: 12 }}>
      {alarm && alarm.kind === 'ALARM' && (
        <p role="alert" data-testid="room-alarm" style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: 8, background: 'color-mix(in srgb, #dc2626 12%, transparent)', fontSize: 14, lineHeight: 1.5 }}>
          <strong>Тревога, {new Date(alarm.at).toLocaleTimeString('ru-RU')}.</strong> {alarm.text}
        </p>
      )}
      {journal.variables.length > 0 && <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Переменные игры</h4>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 14 }}>
        {journal.variables.map((v) =>
          v.scope === 'shared' ? (
            <li key={v.id} data-testid={`room-value-${v.id}`}>
              {v.name}: <strong>{show(journal.values.shared[v.id])}</strong>
              {v.hidden ? ' (скрыта от участников)' : ''}
            </li>
          ) : (
            <li key={v.id}>
              {v.name} (у каждого своя{v.hidden ? ', скрыта от участников' : ''}):{' '}
              {Object.entries(journal.values.members)
                .filter(([, vals]) => v.id in vals)
                .map(([id, vals]) => `${member(id)} — ${show(vals[v.id])}`)
                .join('; ') || 'пока никто'}
            </li>
          ),
        )}
      </ul>
      <h4 style={{ margin: '12px 0 6px', fontSize: 14 }}>Журнал изменений и сообщений</h4>
      {journal.events.length === 0 && <p style={note}>Изменений и сообщений пока не было.</p>}
      {journal.truncated && <p style={note}>Показаны последние изменения.</p>}
      <ol style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 13 }} data-testid="room-journal-events">
        {[...journal.events].reverse().map((e) => (
          <li key={e.seq} data-kind={e.kind} style={{ padding: '6px 0', borderTop: '1px solid var(--border, #eee)', overflowWrap: 'anywhere' }}>
            <span style={{ color: 'var(--muted)' }}>{new Date(e.at).toLocaleTimeString('ru-RU')}</span> ·{' '}
            {e.kind === 'VARIABLE' ? (
              <>
                {e.actor.name ? `${e.actor.name} (${ACTOR[e.actor.kind]})` : e.actor.kind === 'SYSTEM' ? 'правило игры' : ACTOR[e.actor.kind]} · {name(e.variableId)}
                {e.memberId ? ` у «${member(e.memberId)}»` : ''}: {show(e.before)} → <strong>{show(e.after)}</strong>
                {e.note ? ` · за что: ${e.note}${e.noteHidden ? ' (скрыто от участников)' : ''}` : ''}
              </>
            ) : e.kind === 'MESSAGE' ? (
              <>
                сообщение от {e.from.kind === 'SERVICE' ? `«${e.from.name}» (служебный участник)` : e.from.kind === 'MEMBER' ? `«${e.from.name}»` : e.from.kind === 'ORGANIZER' ? 'организатора' : '«Системы»'} {e.to ? `лично «${member(e.to)}»` : 'всем'}
                {e.via ? <span data-testid="room-journal-via"> · {e.via === 'организатор' ? 'написал организатор' : `ключом: ${e.via}`}</span> : null}
                {e.replyTo ? ` в ответ «${e.replyTo.name}»` : ''}: <strong style={e.deleted ? { textDecoration: 'line-through' } : undefined}>{e.text}</strong>
                {e.deleted && <em data-testid="room-journal-deleted"> · удалено автором</em>}
              </>
            ) : e.kind === 'MESSAGE_DELETED' ? (
              <>
                «{e.by}» удалил(а) своё сообщение № {e.target}
              </>
            ) : e.kind === 'ALARM' ? (
              <strong>Тревога: {e.text}</strong>
            ) : e.kind === 'MEMBER_STATUS' || e.kind === 'ROLE' || e.kind === 'TASK' || e.kind === 'KEY' ? (
              <>{e.text}</>
            ) : (
              <>правило не выполнено: {e.text}</>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

interface RolesPanel {
  roles: Array<{ id: string; name: string; description: string; secret: boolean; service: boolean; count?: number }>;
  members: Array<{ memberId: string; name: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED'; isService: boolean; roleId: string | null; revealed: boolean }>;
}

/**
 * AC-21 · the roles of the game for its organizer: who holds which role (a secret one is shown here and nowhere else), «Раздать роли»
 * again, a role given by hand, «Раскрыть» of one or of all. Every change goes to the journal below — who, when, what.
 */
function RoomRoles({ base, panel, active, onPanel, setError }: { base: string; panel: RolesPanel; active: boolean; onPanel: (p: RolesPanel) => void; setError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = async (path: string, body?: unknown) => {
    setError('');
    setBusy(true);
    try {
      onPanel(await send<RolesPanel>(`${base}/roles/${path}`, body ?? {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (panel.roles.length === 0) return null;
  const select = { padding: '7px 8px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', minWidth: 0, maxWidth: '100%' } as const;
  const nameOf = (id: string | null) => panel.roles.find((r) => r.id === id);
  return (
    <div data-testid="room-roles" style={{ marginTop: 12, borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Роли</h4>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 14, display: 'grid', gap: 6 }}>
        {panel.members.map((m) => {
          const role = nameOf(m.roleId);
          return (
            <li key={m.memberId} data-testid={`room-role-row-${m.memberId}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ overflowWrap: 'anywhere', flex: '1 1 120px' }}>
                {m.name}
                {m.isService ? ' (служебный)' : m.status === 'EXCLUDED' ? ' (исключён)' : ''}
              </span>
              {active && m.status !== 'EXCLUDED' ? (
                <select style={select} value={m.roleId ?? ''} disabled={busy} aria-label={`Роль участника ${m.name}`} onChange={(e) => void act('assign', { memberId: m.memberId, roleId: e.target.value === '' ? null : e.target.value })} data-testid={`room-role-select-${m.memberId}`}>
                  <option value="">без роли</option>
                  {panel.roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                <strong>{role?.name ?? 'без роли'}</strong>
              )}
              {role?.secret && m.roleId && <span style={note}>{m.revealed ? 'раскрыта всем' : 'тайная'}</span>}
              {active && role?.secret && m.roleId && !m.revealed && (
                <button type="button" style={btnSecondary} disabled={busy} onClick={() => void act('reveal', { memberId: m.memberId })} data-testid={`room-role-reveal-${m.memberId}`}>
                  Раскрыть
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {active && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <button type="button" style={btnSecondary} disabled={busy} onClick={() => void act('deal')} data-testid="room-roles-deal">
            Раздать роли заново
          </button>
          <button type="button" style={btnSecondary} disabled={busy} onClick={() => void act('reveal', { memberId: 'all' })} data-testid="room-roles-reveal-all">
            Раскрыть все роли
          </button>
        </div>
      )}
    </div>
  );
}

interface TasksPanel {
  tasks: Array<{ id: string; key: string; memberId: string; memberName: string; text: string; dueAt: number | null; points: number | null; selfComplete: boolean; status: 'OPEN' | 'DONE'; overdue: boolean; doneBy: 'member' | 'organizer' | 'rule' | null }>;
  clock: { now: number; deadlineAt: number | null; timeZone: string };
}

const DONE_BY = { member: 'сам участник', organizer: 'организатор', rule: 'правило' } as const;

interface KeysPanel {
  services: Array<{ id: string; name: string }>;
  keys: Array<{ id: string; serviceId: string; serviceName: string; holderId: string; holderName: string; issuedAt: string; revokedAt: string | null }>;
  members: Array<{ id: string; name: string; status: string; blocked: boolean }>;
}

/** D-23, D-24 · the keys of the service members, the blocking of a player and a message in the name of a service member. */
function RoomKeys({ base, panel, active, onPanel, setError }: { base: string; panel: KeysPanel; active: boolean; onPanel: (p: KeysPanel) => void; setError: (e: string) => void }) {
  const [service, setService] = useState('');
  const [holder, setHolder] = useState('');
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const act = async (run: () => Promise<unknown>) => {
    setError('');
    try {
      const done = await run();
      onPanel((done as KeysPanel | undefined)?.keys ? (done as KeysPanel) : await request<KeysPanel>('GET', `${base}/keys`));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (panel.services.length === 0 && panel.members.length === 0) return null;
  const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const players = panel.members.filter((m) => m.status === 'IN_GAME' && !m.blocked);
  const serviceId = service || panel.services[0]?.id || '';
  return (
    <div data-testid="room-keys-panel" style={{ marginTop: 12, borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Служебные участники и ключи</h4>
      {panel.services.length > 0 && active && (
        <>
          <p style={{ ...note, margin: '0 0 6px' }}>Ключ позволяет игроку писать в ленту от имени служебного участника. В журнале каждое такое сообщение подписано «ключом: имя игрока». Ключ можно отозвать в любой момент.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <select aria-label="Служебный участник" data-testid="room-key-service" value={serviceId} onChange={(e) => setService(e.target.value)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' }}>
              {panel.services.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <select aria-label="Кому дать ключ" data-testid="room-key-holder" value={holder} onChange={(e) => setHolder(e.target.value)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' }}>
              <option value="">Кому дать ключ</option>
              {players.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <button type="button" style={btnSecondary} disabled={holder === ''} data-testid="room-key-issue" onClick={() => void act(async () => { const r = await send<KeysPanel>(`${base}/keys`, { serviceId, memberId: holder }); setHolder(''); return r; })}>
              Выдать ключ
            </button>
          </div>
        </>
      )}
      {panel.keys.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: 6, fontSize: 14 }}>
          {panel.keys.map((k) => (
            <li key={k.id} data-testid={`room-key-row-${k.id}`} data-revoked={k.revokedAt ? 'true' : 'false'} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', opacity: k.revokedAt ? 0.6 : 1 }}>
              <span style={{ flex: '1 1 200px' }}>
                <strong>{k.serviceName}</strong> — ключ у «{k.holderName}»
                <span style={note}> · выдан {when(k.issuedAt)}{k.revokedAt ? ` · отозван ${when(k.revokedAt)}` : ''}</span>
              </span>
              {!k.revokedAt && active && (
                <button type="button" style={btnSecondary} data-testid={`room-key-revoke-${k.id}`} onClick={() => void act(() => send<KeysPanel>(`${base}/keys/${k.id}/revoke`, {}))}>
                  Отозвать
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {panel.services.length > 0 && active && (
        <form
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => { await send(`${base}/say`, { serviceId, text }); setText(''); setSent(true); });
          }}
        >
          <input aria-label="Сообщение от служебного участника" data-testid="room-say-text" value={text} maxLength={500} onChange={(e) => { setText(e.target.value); setSent(false); }} placeholder="Сообщение от имени служебного участника" style={{ flex: '1 1 220px', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' }} />
          <button type="submit" style={btnSecondary} disabled={text.trim() === ''} data-testid="room-say-send">
            Отправить всем
          </button>
          {sent && <span style={note} data-testid="room-say-sent">Отправлено</span>}
        </form>
      )}
      {panel.members.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 14 }}>Закрыть вход игроку</summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 6, fontSize: 14 }}>
            {panel.members.map((m) => (
              <li key={m.id} data-testid={`room-block-row-${m.id}`} data-blocked={m.blocked ? 'true' : 'false'} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span style={{ flex: '1 1 160px' }}>
                  {m.name}
                  {m.blocked ? <span style={note}> · вход закрыт</span> : null}
                </span>
                {active && (
                  <button type="button" style={btnSecondary} data-testid={`room-block-${m.id}`} onClick={() => void act(() => send<KeysPanel>(`${base}/member-block`, { memberId: m.id, blocked: !m.blocked }))}>
                    {m.blocked ? 'Открыть вход' : 'Закрыть вход'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * AC-25 · the tasks of the game for its organizer: the common deadline, every task with whose it is, its term and points, and «Отметить
 * выполненным» for any open one (the points go to the member, the journal tells who marked it). The terms are the server's.
 */
function RoomTasks({ base, panel, active, onPanel, setError }: { base: string; panel: TasksPanel; active: boolean; onPanel: (p: TasksPanel) => void; setError: (e: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (panel.tasks.length === 0 && panel.clock.deadlineAt === null) return null;
  const at = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const complete = async (id: string) => {
    setError('');
    setBusy(id);
    try {
      await send(`${base}/tasks/${id}/complete`, {});
      onPanel(await request<TasksPanel>('GET', `${base}/tasks`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div data-testid="room-tasks-panel" style={{ marginTop: 12, borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Задания</h4>
      {panel.clock.deadlineAt !== null && (
        <p style={{ ...note, margin: '0 0 6px' }} data-testid="room-tasks-deadline">
          Общий срок игры: {at(panel.clock.deadlineAt)}
        </p>
      )}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 14, display: 'grid', gap: 6 }}>
        {panel.tasks.map((t) => (
          <li key={t.id} data-testid={`room-task-row-${t.id}`} data-status={t.status} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span style={{ overflowWrap: 'anywhere', flex: '1 1 200px' }}>
              <strong>{t.memberName}</strong>: {t.text}
              <span style={note}>
                {' '}
                {t.status === 'DONE' ? `выполнено (${t.doneBy ? DONE_BY[t.doneBy] : '—'})` : t.overdue ? 'срок вышел' : t.dueAt === null ? 'без срока' : `срок: ${at(t.dueAt)}`}
                {t.points ? ` · ${t.points > 0 ? '+' : ''}${t.points} ${plural(Math.abs(t.points), 'балл', 'балла', 'баллов')}` : ''}
                {t.selfComplete ? '' : ' · отмечает организатор'}
              </span>
            </span>
            {active && t.status === 'OPEN' && (
              <button type="button" style={btnSecondary} disabled={busy === t.id} onClick={() => void complete(t.id)} data-testid={`room-task-complete-${t.id}`}>
                Отметить выполненным
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * AC-22 · the draws of the game for its organizer: who drew whom, «Поменять пары» of two members (nobody may get themselves) and
 * «Провести жеребьёвку заново». Every change goes to the journal below — who, when, was → became.
 */
function RoomDraws({ base, draws, active, onDraws, setError }: { base: string; draws: Draw[]; active: boolean; onDraws: (d: Draw[]) => void; setError: (e: string) => void }) {
  const [pick, setPick] = useState<Record<string, { a: string; b: string }>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (path: string, body: unknown) => {
    setError('');
    setBusy(true);
    try {
      onDraws((await send<{ draws: Draw[] }>(`${base}/draws/${path}`, body)).draws);
      setConfirm(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (draws.length === 0) return null;
  const select = { padding: '7px 8px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', minWidth: 0, maxWidth: '100%' } as const;
  return (
    <div data-testid="room-draws" style={{ marginTop: 12 }}>
      {draws.map((d) => {
        const p = pick[d.variableId] ?? { a: '', b: '' };
        const drawn = d.pairs.filter((x) => x.pair !== '');
        return (
          <div key={d.variableId} data-testid={`room-draw-${d.variableId}`} style={{ borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
            <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>
              Жеребьёвка пар · {d.variableName}
              {d.ruleName ? ` (правило «${d.ruleName}»)` : ''}
            </h4>
            {drawn.length === 0 ? (
              <p style={note}>Жеребьёвки ещё не было.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 14 }} data-testid="room-draw-pairs">
                {drawn.map((x) => (
                  <li key={x.memberId} style={{ overflowWrap: 'anywhere' }}>
                    {x.name} → <strong>{x.pair}</strong>
                  </li>
                ))}
              </ul>
            )}
            {active && drawn.length >= 2 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
                <label style={{ fontSize: 13 }}>
                  Поменять пары у{' '}
                  <select style={select} value={p.a} onChange={(e) => setPick({ ...pick, [d.variableId]: { ...p, a: e.target.value } })} data-testid="room-draw-a">
                    <option value="">кого</option>
                    {drawn.map((x) => (
                      <option key={x.memberId} value={x.memberId}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ fontSize: 13 }}>
                  и{' '}
                  <select style={select} value={p.b} onChange={(e) => setPick({ ...pick, [d.variableId]: { ...p, b: e.target.value } })} data-testid="room-draw-b">
                    <option value="">кого</option>
                    {drawn.map((x) => (
                      <option key={x.memberId} value={x.memberId}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" style={btnSecondary} disabled={busy || !p.a || !p.b} onClick={() => void act('swap', { variableId: d.variableId, a: p.a, b: p.b })} data-testid="room-draw-swap">
                  Поменять
                </button>
              </div>
            )}
            {active && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {confirm === d.variableId ? (
                  <>
                    <button type="button" style={btn} disabled={busy} onClick={() => void act('redraw', { variableId: d.variableId })} data-testid="room-draw-redraw-confirm">
                      Да, провести заново
                    </button>
                    <button type="button" style={btnSecondary} onClick={() => setConfirm(null)}>
                      Отмена
                    </button>
                  </>
                ) : (
                  <button type="button" style={btnSecondary} onClick={() => setConfirm(d.variableId)} data-testid="room-draw-redraw">
                    {drawn.length === 0 ? 'Провести жеребьёвку' : 'Провести жеребьёвку заново'}
                  </button>
                )}
              </div>
            )}
            {confirm === d.variableId && <p style={note}>У всех участников пары вытянутся заново, каждому придёт новое личное сообщение.</p>}
          </div>
        );
      })}
    </div>
  );
}

const OUTCOME_LINE: Record<string, string> = { winner: 'есть победитель', tie: 'ничья', none: 'никто не проголосовал' };

/**
 * B-28, D-23 · the votes of the game for its organizer: «Начать голосование» from a block of the game, «Закрыть голосование», the results,
 * and the journal of the ballots — who voted for whom and when (the members never see it in an anonymous vote). The organizer gives the
 * ballot of a service member here, and the journal marks it.
 */
function RoomVotes({ base, panel, services, active, onPanel, setError }: { base: string; panel: VotesPanel; services: Member[]; active: boolean; onPanel: (p: VotesPanel) => void; setError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [service, setService] = useState<Record<string, { voter: string; candidate: string }>>({});
  const act = async (path: string, body: unknown) => {
    setError('');
    setBusy(true);
    try {
      onPanel(await send<VotesPanel>(`${base}/votes${path}`, body));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (panel.sites.length === 0 && panel.votes.length === 0) return null;
  const select = { padding: '7px 8px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', minWidth: 0, maxWidth: '100%' } as const;
  return (
    <div data-testid="room-votes" style={{ marginTop: 12 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Голосования</h4>
      {panel.sites.map((site) => {
        const running = panel.votes.some((v) => v.blockId === site.blockId && v.status === 'OPEN');
        return (
          <div key={site.blockId} data-testid={`room-vote-site-${site.blockId}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border, #eee)', fontSize: 14 }}>
            <span style={{ flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>
              «{site.title}» · {site.anonymous ? 'анонимно' : 'открыто'} · итоги {site.results === 'now' ? 'сразу' : 'после закрытия'}
              {site.durationMinutes > 0 ? ` · ${site.durationMinutes} мин.` : ' · пока вы не закроете'}
            </span>
            {active && (
              <button type="button" style={btnSecondary} disabled={busy || running} onClick={() => void act('', { blockId: site.blockId })} data-testid={`room-vote-open-${site.blockId}`}>
                {running ? 'Голосование идёт' : 'Начать голосование'}
              </button>
            )}
          </div>
        );
      })}
      {[...panel.votes].reverse().map((v) => {
        const mine = panel.ballots.filter((b) => b.voteId === v.id);
        const p = service[v.id] ?? { voter: '', candidate: '' };
        return (
          <div key={v.id} data-testid={`room-vote-${v.id}`} data-status={v.status} style={{ borderTop: '1px solid var(--border, #eee)', padding: '8px 0' }}>
            <strong style={{ fontSize: 14 }}>«{v.title}»</strong>{' '}
            <span style={{ color: 'var(--muted)', fontSize: 13 }}>
              {v.status === 'OPEN' ? `идёт, проголосовало ${v.voted}${v.closesAt ? `, до ${when(v.closesAt)}` : ''}` : `закрыто ${v.closedAt ? when(v.closedAt) : ''}${v.closedBy === 'deadline' ? ' по сроку' : ''} · ${OUTCOME_LINE[v.outcome ?? 'none']}`}
            </span>
            <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0 0', fontSize: 14 }}>
              {v.candidates.map((c) => (
                <li key={c.id} data-winner={v.winners.includes(c.id) ? 'true' : undefined} style={{ fontWeight: v.winners.includes(c.id) ? 700 : 400 }}>
                  {c.name}: {c.votes ?? 0} ({c.percent ?? 0} %)
                </li>
              ))}
            </ul>
            {active && v.status === 'OPEN' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <button type="button" style={btn} disabled={busy} onClick={() => void act(`/${v.id}/close`, {})} data-testid={`room-vote-close-${v.id}`}>
                  Закрыть голосование
                </button>
                {services.length > 0 && (
                  <>
                    <label style={{ fontSize: 13 }}>
                      Голос служебного{' '}
                      <select style={select} value={p.voter} onChange={(e) => setService({ ...service, [v.id]: { ...p, voter: e.target.value } })} data-testid="room-vote-service">
                        <option value="">кого</option>
                        {services.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label style={{ fontSize: 13 }}>
                      за{' '}
                      <select style={select} value={p.candidate} onChange={(e) => setService({ ...service, [v.id]: { ...p, candidate: e.target.value } })} data-testid="room-vote-service-for">
                        <option value="">кого</option>
                        {v.candidates.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" style={btnSecondary} disabled={busy || !p.voter || !p.candidate} onClick={() => void act(`/${v.id}/service-ballot`, { voterId: p.voter, candidateId: p.candidate })} data-testid="room-vote-service-cast">
                      Отдать голос
                    </button>
                  </>
                )}
              </div>
            )}
            {mine.length > 0 && (
              <ol data-testid={`room-vote-ballots-${v.id}`} style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', fontSize: 13 }}>
                {mine.map((b, i) => (
                  <li key={`${b.voter}-${i}`} style={{ overflowWrap: 'anywhere' }}>
                    <span style={{ color: 'var(--muted)' }}>{new Date(b.at).toLocaleTimeString('ru-RU')}</span> · {b.voter}
                    {b.voterIsService ? ' (служебный участник, голос дал организатор)' : ''} → <strong>{b.candidate}</strong>
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** PL-27 · one game: the live counter, the address and its QR, the members with «в сети» (PL-29), «Завершить игру». */
function RoomCard({ projectId, room, open, onToggle, onChanged, onNewGame, setError }: { projectId: string; room: Room; open: boolean; onToggle: () => void; onChanged: () => void; onNewGame?: () => void; setError: (e: string) => void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [draws, setDraws] = useState<Draw[]>([]);
  const [votes, setVotes] = useState<VotesPanel | null>(null);
  const [rolesPanel, setRolesPanel] = useState<RolesPanel | null>(null);
  const [tasksPanel, setTasksPanel] = useState<TasksPanel | null>(null);
  const [keysPanel, setKeysPanel] = useState<KeysPanel | null>(null);
  /** D-23 · the archive of events and entries, its filter and size. */
  const [archive, setArchive] = useState<Archive | null>(null);
  const [archiveType, setArchiveType] = useState<ArchiveType | 'all'>('all');
  const [archiveLimit, setArchiveLimit] = useState(100);
  /** AC-24 · what happens to the points of a member excluded by hand. */
  const [points, setPoints] = useState<'freeze' | 'reset'>('freeze');
  const [live, setLive] = useState<Room>(room);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const active = live.status === 'ACTIVE';
  /** Q-06 · the access points of the project: the QR of a place (e.g. «serial-office-3») counts the entries through it in its statistics. */
  const [places, setPlaces] = useState<Array<{ code: string; label: string; kind: string; active: boolean }>>([]);
  const [place, setPlace] = useState('');
  const url = `${window.location.origin}/g/${room.code}${place ? `?s=${encodeURIComponent(place)}` : ''}`;
  const base = `/api/v1/projects/${projectId}/rooms/${room.code}`;
  const pointQuery = (first: boolean) => (place ? `${first ? '?' : '&'}point=${encodeURIComponent(place)}` : '');

  useEffect(() => {
    if (!active) return;
    void request<Array<{ code: string; label: string; kind: string; active: boolean }>>('GET', `/projects/${projectId}/access-points`).then(
      (list) => setPlaces(list.filter((x) => x.active)),
      () => setPlaces([]),
    );
  }, [active, projectId]);

  const load = useCallback(async () => {
    const d = await request<Room & { list: Member[] }>('GET', `/projects/${projectId}/rooms/${room.code}`);
    setLive(d);
    setMembers(d.list);
    if (open) {
      setJournal(await request<Journal>('GET', `/projects/${projectId}/rooms/${room.code}/journal`));
      setDraws((await request<{ draws: Draw[] }>('GET', `/projects/${projectId}/rooms/${room.code}/draws`)).draws);
      setVotes(await request<VotesPanel>('GET', `/projects/${projectId}/rooms/${room.code}/votes`));
      setRolesPanel(await request<RolesPanel>('GET', `/projects/${projectId}/rooms/${room.code}/roles`));
      setTasksPanel(await request<TasksPanel>('GET', `/projects/${projectId}/rooms/${room.code}/tasks`));
      setKeysPanel(await request<KeysPanel>('GET', `/projects/${projectId}/rooms/${room.code}/keys`));
      setArchive(await request<Archive>('GET', `/projects/${projectId}/rooms/${room.code}/archive?type=${archiveType === 'all' ? '' : archiveType}&limit=${archiveLimit}`));
    }
  }, [projectId, room.code, open, archiveType, archiveLimit]);

  // The counter moves while people scan the QR: an open game is asked again every 3 s (15 s in a hidden tab).
  useEffect(() => {
    if (!open && !active) return;
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      try {
        await load();
      } catch (e) {
        setError((e as Error).message);
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), document.visibilityState === 'visible' ? 3000 : 15000);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [open, active, load, setError]);

  const finish = async () => {
    setError('');
    try {
      await request('POST', `/projects/${projectId}/rooms/${room.code}/finish`);
      setConfirm(false);
      await load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** D-23 · name the stage of the game (empty — clear it); the page of the members shows it with the next poll. */
  const setStage = async (name: string) => {
    setError('');
    try {
      await send(`/projects/${projectId}/rooms/${room.code}/stage`, { stage: name });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** AC-24, D-23 · «Исключить» / «Вернуть» a member by hand. */
  const setStatus = async (memberId: string, mode: 'exclude' | 'return') => {
    setError('');
    try {
      await send(`/projects/${projectId}/rooms/${room.code}/member-status`, { memberId, mode, points });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <section style={card} data-testid={`room-${room.code}`}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 12, justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>
          Игра от {when(live.startedAt)} · {active ? 'идёт' : `завершена ${live.finishedAt ? when(live.finishedAt) : ''}`}
        </h3>
        <strong style={{ fontSize: 22 }} data-testid="room-counter" aria-live="polite">
          {live.members} {plural(live.members, 'участник', 'участника', 'участников')}
        </strong>
      </div>
      <p style={note}>
        Мест: {live.maxMembers}
        {active ? ` · в сети: ${live.online}` : ''}
      </p>
      {active && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start', marginTop: 12 }}>
          <img src={`${base}/qr.svg${pointQuery(true)}`} alt="QR-код входа в игру" width={148} height={148} style={{ background: '#fff', borderRadius: 8 }} data-testid="room-qr" />
          <div style={{ minWidth: 0, flex: '1 1 220px' }}>
            <p style={{ margin: '0 0 6px', fontSize: 14 }}>Участники входят по ссылке или QR:</p>
            <a href={url} target="_blank" rel="noopener noreferrer" style={{ wordBreak: 'break-all', fontSize: 14 }} data-testid="room-link">
              {url}
            </a>
            {places.length > 0 && (
              <label style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 14 }}>
                Метка входа (точка доступа)
                <select value={place} onChange={(e) => setPlace(e.target.value)} data-testid="room-place" style={{ minHeight: 40, fontSize: 15 }}>
                  <option value="">Без метки</option>
                  {places.map((x) => (
                    <option key={x.code} value={x.code}>
                      {x.label || (x.kind === 'QR' ? 'QR-код' : 'Ссылка')}
                    </option>
                  ))}
                </select>
                <span style={note}>Входы по этому QR и ссылке попадут в статистику выбранной точки на вкладке «Аналитика» — например, по офису или съёмочной площадке.</span>
              </label>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              <button
                type="button"
                style={btnSecondary}
                onClick={() =>
                  void navigator.clipboard.writeText(url).then(
                    () => setCopied(true),
                    () => setError('Не удалось скопировать — выделите ссылку и скопируйте её вручную.'),
                  )
                }
              >
                {copied ? 'Скопировано' : 'Скопировать ссылку'}
              </button>
            </div>
            <p style={note}>
              Скачать QR: <a href={`${base}/qr.png?size=1024${pointQuery(false)}`} download>PNG 1024</a> · <a href={`${base}/qr.png?size=2048${pointQuery(false)}`} download>2048</a> · <a href={`${base}/qr.png?size=4096${pointQuery(false)}`} download>4096</a> · <a href={`${base}/qr.svg${pointQuery(true)}`} download>SVG</a> · PDF:{' '}
              <a href={`${base}/qr.pdf?layout=a4${pointQuery(false)}`} download>A4</a> · <a href={`${base}/qr.pdf?layout=a6${pointQuery(false)}`} download>A6</a> · <a href={`${base}/qr.pdf?layout=cards${pointQuery(false)}`} download>карточки</a>
            </p>
          </div>
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        <button type="button" style={btnSecondary} onClick={onToggle} aria-expanded={open} data-testid="room-members-toggle">
          {open ? 'Скрыть участников' : 'Показать участников'}
        </button>
        {active &&
          (confirm ? (
            <>
              <button type="button" style={{ ...btn, background: '#c0392b' }} onClick={() => void finish()} data-testid="room-finish-confirm">
                Да, завершить
              </button>
              <button type="button" style={btnSecondary} onClick={() => setConfirm(false)}>
                Отмена
              </button>
            </>
          ) : (
            <button type="button" style={btnSecondary} onClick={() => setConfirm(true)} data-testid="room-finish">
              Завершить игру
            </button>
          ))}
      </div>
      <p style={note} data-testid="room-export">
        Итоги игры: <a href={`${base}/export.csv`} download>CSV</a> · <a href={`${base}/export.xlsx`} download>XLSX</a>. Данные игры (имена, переписка, журнал) хранятся 30 дней после её завершения, затем удаляются.
      </p>
      {!active && onNewGame && (
        <div style={{ marginTop: 12 }}>
          <button type="button" style={btn} onClick={onNewGame} data-testid="room-new-game">
            Начать новую игру
          </button>
          <p style={note}>Новая игра — из той же сборки, с новым QR и ссылкой; участники и итоги этой игры останутся здесь.</p>
        </div>
      )}
      {confirm && <p style={note}>После завершения никто больше не войдёт; участники и итоги останутся — их можно будет посмотреть.</p>}
      {open && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }} data-testid="room-members">
          {members === null && <li style={note}>Загрузка…</li>}
          {members?.length === 0 && <li style={note}>Пока никто не вошёл.</li>}
          {members?.map((m) => (
            <li key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border, #eee)', fontSize: 14 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: DOT[m.presence], border: m.presence === 'gone' ? '1px solid var(--muted)' : 'none', flex: 'none' }} />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
              <span style={{ color: 'var(--muted)', fontSize: 13 }}>{m.isService ? 'служебный участник' : m.status === 'EXCLUDED' ? 'исключён' : PRESENCE[m.presence]}</span>
              {active && !m.isService && (
                <button type="button" style={btnSecondary} onClick={() => void setStatus(m.id, m.status === 'EXCLUDED' ? 'return' : 'exclude')} data-testid={m.status === 'EXCLUDED' ? `room-return-${m.id}` : `room-exclude-${m.id}`}>
                  {m.status === 'EXCLUDED' ? 'Вернуть' : 'Исключить'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && active && (
        <label style={{ ...note, display: 'block' }}>
          При исключении участника его баллы:{' '}
          <select value={points} onChange={(e) => setPoints(e.target.value as 'freeze' | 'reset')} style={{ padding: '4px 6px', borderRadius: 6, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' }} data-testid="room-exclude-points">
            <option value="freeze">заморозить — остаются как были</option>
            <option value="reset">обнулить — вернуть начальные</option>
          </select>
        </label>
      )}
      {open && archive && <RoomStage stage={archive.stage.name} quick={archive.stages} active={active} onSet={setStage} />}
      {open && votes && <RoomVotes base={`/projects/${projectId}/rooms/${room.code}`} panel={votes} services={(members ?? []).filter((m) => m.isService)} active={active} onPanel={setVotes} setError={setError} />}
      {open && keysPanel && <RoomKeys base={`/projects/${projectId}/rooms/${room.code}`} panel={keysPanel} active={active} onPanel={setKeysPanel} setError={setError} />}
      {open && tasksPanel && <RoomTasks base={`/projects/${projectId}/rooms/${room.code}`} panel={tasksPanel} active={active} onPanel={setTasksPanel} setError={setError} />}
      {open && rolesPanel && <RoomRoles base={`/projects/${projectId}/rooms/${room.code}`} panel={rolesPanel} active={active} onPanel={setRolesPanel} setError={setError} />}
      {open && <RoomDraws base={`/projects/${projectId}/rooms/${room.code}`} draws={draws} active={active} onDraws={setDraws} setError={setError} />}
      {open && archive && (
        <RoomArchive
          archive={archive}
          onType={(type) => {
            setArchiveType(type);
            setArchiveLimit(100);
          }}
          onMore={() => setArchiveLimit((n) => Math.min(1000, n + 100))}
        />
      )}
      {open && journal && <RoomJournal journal={journal} />}
    </section>
  );
}

/** PL-27 · «Совместная игра» in the cabinet: «Начать игру» and the games of the project. */
export function RoomsTab({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [state, setState] = useState<Rooms | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await request<Rooms>('GET', `/projects/${projectId}/rooms`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [projectId, setError]);

  useEffect(() => {
    void load();
  }, [load]);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const room = await request<Room>('POST', `/projects/${projectId}/rooms`);
      await load();
      setOpen(room.code);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!state) return <p style={note}>Загрузка…</p>;
  return (
    <div data-testid="rooms-tab">
      <p style={{ ...note, fontSize: 14, color: 'inherit', margin: '0 0 12px' }}>
        Совместная игра: участники входят в одну комнату по ссылке или QR без регистрации — с именем и согласием на обработку данных — и играют вместе. Вы видите, сколько человек вошло и кто сейчас в сети.
      </p>
      {!state.enabled ? (
        <p style={note} data-testid="rooms-off">
          Чтобы начать игру, включите «Совместную игру» в редакторе (Логика → Прохождение → Совместная игра) и опубликуйте сборку.
        </p>
      ) : (
        <button type="button" style={btn} disabled={busy} onClick={() => void start()} data-testid="room-start">
          {busy ? 'Начинаем…' : 'Начать игру'}
        </button>
      )}
      {state.rooms.length === 0 && state.enabled && <p style={note}>Игр пока не было.</p>}
      {state.rooms.map((r, i) => (
        <RoomCard key={r.code} projectId={projectId} room={r} open={open === r.code} onToggle={() => setOpen(open === r.code ? null : r.code)} onChanged={() => void load()} onNewGame={i === 0 && state.enabled && !state.rooms.some((x) => x.status === 'ACTIVE') ? () => void start() : undefined} setError={setError} />
      ))}
    </div>
  );
}
