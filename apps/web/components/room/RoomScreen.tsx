'use client';
import { type FeedNotifications, type RoomFeedState, type RoomLogLine, type RoomLogState, type RoomRenderState, type RoomVoteCard, outcomeText } from '@blokum/renderer';
import { type Block } from '@blokum/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText, isApiError, upload } from '../../lib/api-browser';
import { type PlayOpen, fontFaceCSS } from '../../lib/play/api';
import { type Proof, proofHeaders, readProof, saveProof } from '../../lib/play/client';
import { RoomChime, badgedTitle, isNotable, notificationBody } from '../../lib/play/room-notify';
import { type RoomMessage, type RoomScores, type RoomStateAnswer, type RoomTaskCard } from '../../lib/play/room-sync';
import { askCaptcha } from '../../lib/play/smart-captcha';
import { Player } from '../play/Player';
import './room.css';

type Presence = 'online' | 'offline' | 'gone';
interface RoomView {
  code: string;
  title: string;
  status: 'ACTIVE' | 'FINISHED';
  maxMembers: number;
  members: number;
  full: boolean;
  passwordRequired?: true;
  ageRequired?: true;
  me: { id: string; name: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED' } | null;
  startedAt: string;
  /** D-23 · the stage of the game the organizer named; null — none. */
  stage: string | null;
  list: Array<{ id: string; name: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED'; presence: Presence; isService: boolean; joinedAt: string; avatarUrl: string | null; created: string | null }>;
}

/** PL-28 · a member asks every 3 s while the tab is seen, every 15 s while it is hidden; the same question keeps it «в сети» (PL-29). */
const POLL_VISIBLE_MS = 3000;
const POLL_HIDDEN_MS = 15000;
/** B-26 · while the game is on the page, the list of members (cards, «в сети») is asked every 5 s — new members appear as they join. */
const POLL_PLAYING_MS = 5000;
/** B-29 · the journal is asked again this often (the entries of others do not move the number of the game) and when the game moves. */
const LOG_POLL_MS = 10_000;
const LOG_PAGE = 100;
/** PL-30 · the photo of a member: at most 10 МБ (the server says the same). */
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const NAME_MAX = 30;
const PRESENCE: Record<Presence, string> = { online: 'в сети', offline: 'не в сети', gone: 'вышел из игры' };
const presenceText = (m: RoomView['list'][number]): string => (m.isService ? 'служебный участник' : m.status === 'EXCLUDED' ? 'исключён из игры' : PRESENCE[m.presence]);

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

const initials = (name: string): string =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

function memberCount(view: RoomView): string {
  const services = view.list.filter((member) => member.status === 'IN_GAME' && member.isService).length;
  const total = `${view.members} ${plural(view.members, 'участник', 'участника', 'участников')}`;
  if (!services) return total;
  const players = view.members - services;
  return `${total} · ${players} ${plural(players, 'игрок', 'игрока', 'игроков')} и ${services} ${plural(services, 'служебный участник', 'служебных участника', 'служебных участников')}`;
}

function Counter({ n }: { n: number }) {
  return (
    <p className="rm-counter" data-testid="room-members-count" aria-live="polite">
      <strong>{n}</strong> {plural(n, 'участник', 'участника', 'участников')}
    </p>
  );
}

function Members({ view, roles }: { view: RoomView; roles?: Readonly<Record<string, { name: string; description: string }>> }) {
  return (
    <ul className="rm-list" data-testid="room-list">
      {view.list.map((m) => (
        <li key={m.id} className={[m.id === view.me?.id ? 'rm-me' : '', m.isService ? 'rm-service' : ''].filter(Boolean).join(' ') || undefined}>
          {m.avatarUrl ? (
            <img className="rm-avatar" src={m.avatarUrl} alt="" />
          ) : (
            <span className="rm-avatar" aria-hidden>
              {initials(m.name)}
            </span>
          )}
          <span className="rm-name">
            {m.name}
            {m.id === view.me?.id ? ' (вы)' : ''}
          </span>
          {roles?.[m.id] && (
            <span className="rm-member-role" data-testid={`room-list-role-${m.id}`}>
              Роль: {roles[m.id]!.name}
            </span>
          )}
          <span className={`rm-presence rm-${m.isService ? 'service' : m.presence}`}>{presenceText(m)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * PL-28 · the game itself for a member in it: the project of the room (the version the game began with) in the player, whose rules
 * change the variables of the room on the server and whose texts show their values.
 */
type FeedProps = Extract<Block, { type: 'feed' }>['props'];

/** B-27 · the first block «Лента» of the game: its settings of sound and notifications are the game's (PL-32); null — the game has none. */
export function feedOf(view: PlayOpen): FeedProps | null {
  const walk = (blocks: readonly Block[]): FeedProps | null => {
    for (const b of blocks) {
      if (b.type === 'feed') return b.props;
      const inner = walk(b.children);
      if (inner) return inner;
    }
    return null;
  };
  for (const screen of view.document.screens) {
    const found = walk(screen.blocks);
    if (found) return found;
  }
  return null;
}

/** AC-25 · «1:05:09» or «05:09»: the time left, as it is told on the page. */
export function leftText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** AC-25 · the clock of the server, ticking every second: the device's own clock plus how far it is from the server's. */
function useServerNow(skew: number): number {
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    setNow(Date.now() + skew);
    const id = window.setInterval(() => setNow(Date.now() + skew), 1000);
    return () => window.clearInterval(id);
  }, [skew]);
  return now;
}

/** AC-25 · the common countdown of the room and the member's tasks: the same time for everybody, counted by the clock of the server. */
function TasksCard({ code, tasks, deadlineAt, skew, onDone }: { code: string; tasks: RoomTaskCard[]; deadlineAt: number | null; skew: number; onDone: (task: RoomTaskCard) => void }) {
  const now = useServerNow(skew);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (deadlineAt === null && tasks.length === 0) return null;
  const complete = async (task: RoomTaskCard) => {
    setBusy(task.id);
    setError(null);
    try {
      await api(`/rooms/${encodeURIComponent(code)}/tasks/${encodeURIComponent(task.id)}/complete`, { method: 'POST', body: {} });
      onDone(task);
    } catch (e) {
      setError(isApiError(e) ? errorText(e) : 'Не удалось отметить задание. Попробуйте ещё раз.');
    } finally {
      setBusy(null);
    }
  };
  const left = (at: number) => at - now;
  return (
    <section className="rm-tasks" data-testid="room-tasks" aria-label="Задания">
      {deadlineAt !== null && (
        <p className="rm-deadline" data-testid="room-deadline" data-over={left(deadlineAt) <= 0 ? 'true' : 'false'}>
          {left(deadlineAt) > 0 ? (
            <>
              До конца игры <strong data-testid="room-deadline-left">{leftText(left(deadlineAt))}</strong>
            </>
          ) : (
            <strong data-testid="room-deadline-left">Время вышло</strong>
          )}
        </p>
      )}
      {tasks.length > 0 && <p className="rm-kicker">Ваши задания</p>}
      {error && (
        <p role="alert" className="rm-error" data-testid="room-task-error">
          {error}
        </p>
      )}
      <ul className="rm-task-list">
        {tasks.map((t) => (
          <li key={t.id} className="rm-task" data-testid="room-task" data-status={t.status} data-overdue={t.overdue || (t.status === 'OPEN' && t.dueAt !== null && left(t.dueAt) <= 0) ? 'true' : 'false'}>
            <span className="rm-task-text">{t.text}</span>
            <span className="rm-task-meta">
              {t.status === 'DONE' ? 'Выполнено' : t.dueAt === null ? 'Без срока' : left(t.dueAt) > 0 ? <>Осталось <span data-testid="room-task-left">{leftText(left(t.dueAt))}</span></> : 'Срок вышел'}
              {t.points ? ` · ${t.points > 0 ? '+' : ''}${t.points} ${plural(Math.abs(t.points), 'балл', 'балла', 'баллов')}` : ''}
            </span>
            {t.status === 'OPEN' &&
              (t.selfComplete ? (
                <button type="button" className="rm-btn rm-small" disabled={busy === t.id} onClick={() => void complete(t)} data-testid="room-task-done">
                  Выполнено
                </button>
              ) : (
                <small>Выполнение отмечает организатор.</small>
              ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** D-22 · the table of places: the first place is lit, the own row is marked, the prize is shown; when the game is over — who won. */
function ScoresCard({ scores, meId }: { scores: RoomScores | null; meId: string }) {
  if (!scores) return null;
  const winners = scores.rows.filter((r) => r.rank === 1);
  return (
    <section className="rm-scores" data-testid="room-scores" aria-label="Таблица баллов">
      <p className="rm-kicker">Таблица баллов: {scores.title}</p>
      {scores.prize ? (
        <p className="rm-prize" data-testid="room-prize">
          Приз: <strong>{scores.prize}</strong>
          {scores.over && winners.length > 0 ? <span data-testid="room-winner"> · победил(а): {winners.map((w) => w.name).join(', ')}</span> : null}
        </p>
      ) : null}
      {scores.rows.length === 0 ? (
        <p className="rm-empty">Очков пока ни у кого нет.</p>
      ) : (
        <ol className="rm-score-list">
          {scores.rows.map((r) => (
            <li key={r.key} className="rm-score" data-testid="room-score" data-rank={r.rank} data-winner={r.rank === 1 ? 'true' : 'false'} data-me={r.key === meId ? 'true' : 'false'}>
              <span className="rm-score-rank">{r.rank}</span>
              <span className="rm-score-name">
                {r.name}
                {r.key === meId ? ' (вы)' : ''}
              </span>
              <span className="rm-score-value">{r.value}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function RoomGame({ code, source, proof, onAccessError, onStatus, onFeed, cards }: { code: string; source: string | null; proof: Proof; onAccessError: (message: string) => void; onStatus: (answer: RoomStateAnswer) => void; onFeed: (feed: FeedProps | null) => void; cards: RoomRenderState }) {
  const [view, setView] = useState<PlayOpen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ title: string; text: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    api<PlayOpen>(`/rooms/${encodeURIComponent(code)}/play`, { headers: proofHeaders(proof) }).then(
      (v) => {
        if (cancelled) return;
        setView(v);
        onFeed(feedOf(v));
      },
      (e: unknown) => {
        if (cancelled) return;
        if (isApiError(e) && (e.code === 'PASSWORD_REQUIRED' || e.code === 'AGE_REQUIRED')) onAccessError(errorText(e));
        else setError(errorText(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, onAccessError, onFeed, proof]);
  if (error)
    return (
      <p role="alert" className="rm-error" data-testid="room-game-error">
        {error}
      </p>
    );
  if (blocked)
    return (
      <p className="rm-note" data-testid="room-game-blocked">
        <strong>{blocked.title}.</strong> {blocked.text}
      </p>
    );
  if (!view) return <p className="rm-note">Загружаем игру…</p>;
  const fonts = Object.keys(view.fonts).length > 0 ? fontFaceCSS(view) : '';
  return (
    <div className="rm-game" data-testid="room-game">
      {fonts && <style dangerouslySetInnerHTML={{ __html: fonts }} />}
      <Player view={view} proof={proof} source={source} onBlocked={setBlocked} room={{ code, onStatus, cards }} />
    </div>
  );
}

/** AC-23, B-27 · the messages of the game the page keeps (the feed shows them; without a feed — the last ones above the game). */
const MESSAGES_KEPT = 500;
const MESSAGES_SHOWN = 3;

/**
 * AC-23 · the messages the rules of the room send (from a service member, the organizer or «Система»): to all, or to this member
 * personally. They come with the poll of the state; a reader of the screen hears each new one.
 */
/** AC-23, TPL-05 · the button under a message of a rule: the member goes to the public page of the template only by pressing it. */
function RoomMessageLink({ link }: { link: { slug: string; label: string } }) {
  return (
    <a className="rm-btn rm-small rm-message-link" href={`/t/${encodeURIComponent(link.slug)}`} data-testid="room-message-link">
      {link.label}
    </a>
  );
}

function RoomMessages({ messages: chronological, meId }: { messages: RoomMessage[]; meId: string }) {
  const [all, setAll] = useState(false);
  const messages = useMemo(() => chronological.filter((m) => m.from.kind !== 'MEMBER').reverse(), [chronological]);
  if (messages.length === 0) return null;
  const shown = all ? messages : messages.slice(0, MESSAGES_SHOWN);
  return (
    <section className="rm-messages" aria-label="Сообщения игры" data-testid="room-messages">
      <h2>Сообщения игры</h2>
      <ol role="log" aria-live="polite">
        {shown.map((m) => (
          <li key={m.seq} className={m.to ? 'rm-message rm-personal' : 'rm-message'} data-testid="room-message">
            <strong className="rm-message-from">{m.from.name}</strong>
            {m.to === meId && <span className="rm-message-tag">лично вам</span>}
            <span className="rm-message-time">{new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
            <p className="rm-message-text">{m.text}</p>
            {m.link && <RoomMessageLink link={m.link} />}
          </li>
        ))}
      </ol>
      {messages.length > MESSAGES_SHOWN && (
        <button type="button" className="rm-btn rm-secondary rm-small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Свернуть' : `Все сообщения (${messages.length})`}
        </button>
      )}
    </section>
  );
}

/**
 * AC-24 · an excluded member stays a viewer: the chat of the game and the results of the votes, asked every 3 s like the game of the
 * others — no values, no journal, no way to write or to vote.
 */
function ExcludedView({ code, name, meId, onBack }: { code: string; name: string; meId: string; onBack: () => void }) {
  const [answer, setAnswer] = useState<RoomStateAnswer | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const a = await api<RoomStateAnswer>(`/rooms/${encodeURIComponent(code)}/state?since=0`);
        if (!stopped) {
          setAnswer(a);
          // The organizer returned the member to the game: the page shows the game again.
          if (a.me.status !== 'EXCLUDED') onBack();
        }
      } catch {
        // A lost poll changes nothing: the next one asks again.
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [code, onBack]);
  const messages = (answer?.events ?? []).filter((e): e is RoomMessage => e.kind === 'MESSAGE' && (e.to === null || e.to === meId));
  return (
    <>
      <p className="rm-note" data-testid="room-excluded">
        Вас исключили из этой игры, {name}. Вы видите сообщения и итоги голосований, но не играете и не голосуете.
      </p>
      {(answer?.votes ?? []).map((v) => (
        <section key={v.id} className="rm-vote" data-testid="room-excluded-vote" aria-label={v.title}>
          <h2>{v.title}</h2>
          <p className="rm-vote-state">{v.status === 'CLOSED' ? outcomeText(v) : `Голосование идёт · проголосовало: ${v.voted}`}</p>
          <ul>
            {v.candidates.map((c) => (
              <li key={c.id} data-winner={v.winners.includes(c.id) ? 'true' : undefined}>
                <span>{c.name}</span>
                {c.percent !== null && c.votes !== null && <span>{`${c.percent} % · ${c.votes}`}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <section className="rm-messages" aria-label="Сообщения игры" data-testid="room-excluded-feed">
        <h2>Сообщения игры</h2>
        {messages.length === 0 && <p className="rm-note">Сообщений пока нет.</p>}
        <ol role="log" aria-live="polite">
          {messages.map((m) => (
            <li key={m.seq} className={m.to ? 'rm-message rm-personal' : 'rm-message'} data-testid="room-message">
              <strong className="rm-message-from">{m.from.name}</strong>
              {m.to === meId && <span className="rm-message-tag">лично вам</span>}
              <span className="rm-message-time">{new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
              <p className="rm-message-text">{m.text}</p>
            {m.link && <RoomMessageLink link={m.link} />}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/** PL-27, PL-29 · the page `/g/{code}`: the entry with a nick and the consent, then the room with the others and «Покинуть игру». */
/** Q-06 · `source` — the code of the access point of the QR or link the member came by (`?s=` of the address), if any. */
export function RoomScreen({ code, source = null }: { code: string; source?: string | null }) {
  const [view, setView] = useState<RoomView | null>(null);
  const [missing, setMissing] = useState(false);
  /** B-27 · every message the member may see, oldest first. */
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  /** B-27 · the settings of the block «Лента» of the game; undefined — the game is not loaded yet, null — it has no feed. */
  const [feedProps, setFeedProps] = useState<FeedProps | null | undefined>(undefined);
  /** B-28 · the votes of the game as this member sees them (from the poll of `state`). */
  const [votes, setVotes] = useState<RoomVoteCard[]>([]);
  /** AC-21 · the roles this member knows (from the poll of `state`): their own and the explicit or revealed ones. */
  const [roles, setRoles] = useState<NonNullable<RoomStateAnswer['roles']>>({ mine: null, others: [] });
  /** AC-25 · the tasks of this member and the clock of the game (from the poll of `state`). */
  const [tasks, setTasks] = useState<RoomTaskCard[]>([]);
  const [scores, setScores] = useState<RoomScores | null>(null);
  const [keys, setKeys] = useState<Array<{ serviceId: string; name: string }>>([]);
  /** D-23 · the stage the poll of `state` brought (null — none); undefined — not asked yet: the page's own view tells. */
  const [stage, setStage] = useState<string | null | undefined>(undefined);
  /** B-29 · the journal: may this member read it, which kind and how many lines, and the lines. */
  const [logAllowed, setLogAllowed] = useState(false);
  const [logSeq, setLogSeq] = useState(0);
  const [logType, setLogType] = useState<RoomLogState['type']>('all');
  const [logLimit, setLogLimit] = useState(LOG_PAGE);
  const [logLines, setLogLines] = useState<RoomLogLine[]>([]);
  const [logMore, setLogMore] = useState(false);
  const [logLoading, setLogLoading] = useState(false);
  const [logProblem, setLogProblem] = useState<string | null>(null);
  const [clock, setClock] = useState<{ skew: number; deadlineAt: number | null }>({ skew: 0, deadlineAt: null });
  const [permission, setPermission] = useState<FeedNotifications>(() => (typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'));
  const chime = useRef(new RoomChime());
  const unread = useRef(0);
  const primed = useRef(false);
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [password, setPassword] = useState('');
  const [age18, setAge18] = useState(false);
  const [proof, setProof] = useState<Proof>({});
  const proofKey = `room:${code}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  /** While the game is on the page, the room's own state (PL-28) is asked every 3 s; the list of members — every 5 s (B-26). */
  const playing = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setView(await api<RoomView>(`/rooms/${encodeURIComponent(code)}`));
    } catch (e) {
      if (isApiError(e) && e.status === 404) setMissing(true);
    }
  }, [code]);

  useEffect(() => { setProof(readProof(proofKey)); }, [proofKey]);

  const resetProof = useCallback((message: string) => {
    saveProof(proofKey, {});
    setProof({});
    setError(message);
    void refresh();
  }, [proofKey, refresh]);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      await refresh();
      if (!stopped) timer.current = window.setTimeout(() => void tick(), document.visibilityState !== 'visible' ? POLL_HIDDEN_MS : playing.current ? POLL_PLAYING_MS : POLL_VISIBLE_MS);
    };
    void tick();
    // A tab that comes back into view asks at once instead of waiting out the slow pace of a hidden tab.
    const seen = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(timer.current);
      void tick();
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      stopped = true;
      window.clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [refresh]);

  const join = async (body: { name?: string; consent?: boolean }) => {
    setBusy(true);
    setError(null);
    const payload: Record<string, unknown> = { ...body, ...proof, ...(password ? { password } : {}), ...(age18 ? { age18 } : {}), ...(source ? { source } : {}) };
    try {
      for (;;) {
        try {
          const { unlock, ...joined } = await api<RoomView & { unlock?: string }>(`/rooms/${encodeURIComponent(code)}/join`, { method: 'POST', body: payload });
          const saved = { ...(unlock ? { unlock } : {}), ...(payload.age18 === true ? { age18: true } : {}) };
          setProof(saved);
          saveProof(proofKey, saved);
          setPassword('');
          setView(joined);
          return;
        } catch (e) {
          // TS-13 · many entries from this address: the captcha is asked once, then the entry is sent again with its token.
          if (isApiError(e) && e.code === 'CAPTCHA_REQUIRED' && e.captchaKey && !payload.captchaToken) {
            const token = await askCaptcha(e.captchaKey);
            if (token) {
              payload.captchaToken = token;
              continue;
            }
            setError('Не удалось подтвердить, что вы не робот. Обновите страницу и попробуйте ещё раз.');
            return;
          }
          setError(errorText(e));
          if (isApiError(e) && (e.code === 'PASSWORD_REQUIRED' || e.code === 'AGE_REQUIRED')) resetProof(errorText(e));
          if (isApiError(e) && (e.code === 'ROOM_FULL' || e.code === 'ROOM_FINISHED')) void refresh();
          return;
        }
      }
    } finally {
      setBusy(false);
    }
  };

  /** AC-23, B-27 · new messages and deletions from a poll of `state`; PL-32 · a notable one is told about while the tab is open. */
  const takeEvents = useCallback(
    (answer: RoomStateAnswer, meId: string) => {
      const fresh = answer.events.filter((e): e is RoomMessage => e.kind === 'MESSAGE');
      const gone = new Set(answer.events.flatMap((e) => (e.kind === 'MESSAGE_DELETED' ? [e.target] : [])));
      if (fresh.length === 0 && gone.size === 0) {
        primed.current = true;
        return;
      }
      setMessages((old) => {
        const known = new Set(old.map((m) => m.seq));
        return [...old, ...fresh.filter((m) => !known.has(m.seq))].filter((m) => !gone.has(m.seq)).slice(-MESSAGES_KEPT);
      });
      // The messages that were there before the member came are not news.
      const news = primed.current ? fresh.filter((m) => isNotable(m, meId)) : [];
      primed.current = true;
      if (news.length === 0) return;
      if (feedProps?.sound !== false) chime.current.play();
      if (document.visibilityState !== 'visible') {
        unread.current += news.length;
        document.title = badgedTitle(document.title, unread.current);
        if (feedProps?.notifications !== false && permission === 'granted') {
          for (const m of news.slice(-3)) {
            try {
              new Notification(view?.title ?? 'Совместная игра', { body: notificationBody(m), tag: `blokker-${code}-${m.seq}` });
            } catch {
              // A browser that shows notifications only through a service worker: the mark in the tab stays.
            }
          }
        }
      }
    },
    [feedProps, permission, view?.title, code],
  );

  useEffect(() => {
    // PL-32 · the sound may play only after a tap of the member; a seen tab drops the mark of unread messages.
    const unlock = () => chime.current.unlock();
    const seen = () => {
      if (document.visibilityState !== 'visible') return;
      unread.current = 0;
      document.title = badgedTitle(document.title, 0);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);

  // B-29 · the lines of the journal for the block «Журнал»: asked when the member may read it, again when the game moves and every 10 s.
  useEffect(() => {
    if (!logAllowed) return;
    let stopped = false;
    const load = async () => {
      setLogLoading(true);
      try {
        const page = await api<{ items: RoomLogLine[]; more: boolean }>(`/rooms/${encodeURIComponent(code)}/log?type=${logType === 'all' ? '' : logType}&limit=${logLimit}`);
        if (stopped) return;
        setLogLines(page.items);
        setLogMore(page.more);
        setLogProblem(null);
      } catch (e) {
        if (!stopped) setLogProblem(errorText(e));
      } finally {
        if (!stopped) setLogLoading(false);
      }
    };
    void load();
    const id = window.setInterval(() => void load(), LOG_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [code, logAllowed, logType, logLimit, logSeq]);

  const journal = useMemo<RoomLogState>(
    () => ({
      allowed: logAllowed,
      lines: logLines,
      type: logType,
      more: logMore,
      loading: logLoading,
      problem: logProblem,
      setType: (type) => {
        setLogType(type);
        setLogLimit(LOG_PAGE);
      },
      showMore: () => setLogLimit((n) => Math.min(1000, n + LOG_PAGE)),
    }),
    [logAllowed, logLines, logType, logMore, logLoading, logProblem],
  );

  // B-27 · the feed of the room for the block «Лента»: what the member may see and what the member may do with it.
  const feed = useMemo<RoomFeedState>(() => {
    const path = `/rooms/${encodeURIComponent(code)}/messages`;
    const attempt = async (run: () => Promise<void>): Promise<string | null> => {
      try {
        await run();
        return null;
      } catch (e) {
        return errorText(e);
      }
    };
    return {
      messages,
      keys,
      notifications: permission,
      send: (input) =>
        attempt(async () => {
          const sent = await api<RoomMessage>(path, { method: 'POST', body: input });
          setMessages((old) => (old.some((m) => m.seq === sent.seq) ? old : [...old, sent].sort((a, b) => a.seq - b.seq).slice(-MESSAGES_KEPT)));
        }),
      remove: (seq) =>
        attempt(async () => {
          await api(`${path}/${seq}`, { method: 'DELETE' });
          setMessages((old) => old.filter((m) => m.seq !== seq));
        }),
      report: (seq, category) => attempt(() => api(`${path}/${seq}/report`, { method: 'POST', body: { category } }).then(() => undefined)),
      enableNotifications: () => {
        if (!('Notification' in window)) return;
        void Notification.requestPermission().then((p) => setPermission(p as FeedNotifications));
      },
    };
  }, [code, messages, permission, keys]);

  // B-28 · the votes for the block «Голосование»: the one ballot goes to the server, which answers the vote as this member sees it.
  const voting = useMemo(
    () => ({
      votes,
      excluded: false,
      cast: async (voteId: string, candidateId: string): Promise<string | null> => {
        try {
          const updated = await api<RoomVoteCard>(`/rooms/${encodeURIComponent(code)}/votes/${encodeURIComponent(voteId)}/ballot`, { method: 'POST', body: { candidateId } });
          setVotes((old) => old.map((v) => (v.id === updated.id ? updated : v)));
          return null;
        } catch (e) {
          return errorText(e);
        }
      },
    }),
    [votes, code],
  );

  // AC-21 · the roles by member: what the cards of the block «Участники» may say.
  const roleCards = useMemo(() => {
    const out: Record<string, { name: string; description: string }> = {};
    for (const o of roles.others) out[o.memberId] = { name: o.role.name, description: o.role.description };
    if (roles.mine && view?.me) out[view.me.id] = { name: roles.mine.name, description: roles.mine.description };
    return out;
  }, [roles, view?.me]);

  // B-26 · PL-30 · the members of the room as the block «Участники» shows them, with what its cards do.
  const cards = useMemo<RoomRenderState | null>(() => {
    if (!view) return null;
    return {
      votes: voting,
      journal,
      roles: roleCards,
      members: view.list,
      meId: view.me?.id ?? null,
      startedAt: view.startedAt,
      openCard: (memberId) => {
        // The look is only told to the room (TR-17); a lost one changes nothing for the member.
        api(`/rooms/${encodeURIComponent(code)}/profile-view`, { method: 'POST', body: { memberId } }).catch(() => undefined);
      },
      feed,
      changeAvatar: async (file) => {
        if (file && file.size > PHOTO_MAX_BYTES) return 'Фото больше 10 МБ — выберите поменьше.';
        try {
          if (file) {
            const form = new FormData();
            form.append('file', file, file.name);
            setView(await upload<RoomView>(`/rooms/${encodeURIComponent(code)}/avatar`, form));
          } else setView(await api<RoomView>(`/rooms/${encodeURIComponent(code)}/avatar`, { method: 'DELETE' }));
          return null;
        } catch (e) {
          return errorText(e);
        }
      },
    };
  }, [view, code, feed, voting, roleCards, journal]);

  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      setView(await api<RoomView>(`/rooms/${encodeURIComponent(code)}/leave`, { method: 'POST', body: {} }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (missing) {
    return (
      <main className="rm-page">
        <h1>Такой игры нет</h1>
        <p className="rm-note">Проверьте ссылку или попросите организатора показать QR-код ещё раз.</p>
      </main>
    );
  }
  if (!view) {
    return (
      <main className="rm-page" aria-busy="true">
        <p className="rm-note">Загрузка…</p>
      </main>
    );
  }

  const me = view.me;
  const finished = view.status === 'FINISHED';
  const needsPassword = view.passwordRequired === true && !proof.unlock;
  const needsAge = view.ageRequired === true && !proof.age18;
  const needsAccess = !finished && (needsPassword || needsAge);
  playing.current = me?.status === 'IN_GAME' && !finished && !needsAccess;
  if (playing.current && me && cards) {
    return (
      <div className="rm-playing" data-testid="room-page">
        <header className="rm-bar">
          <div className="rm-bar-text">
            <strong>{view.title}</strong>
            <span>
              <span data-testid="room-me">Вы в игре как «{me.name}».</span> <span data-testid="room-members-count">{memberCount(view)}</span>
            </span>
            {(stage === undefined ? view.stage : stage) && (
              <span className="rm-stage" data-testid="room-stage">
                Этап: <strong>{stage === undefined ? view.stage : stage}</strong>
              </span>
            )}
          </div>
          <button type="button" className="rm-btn rm-secondary rm-small" disabled={busy} onClick={() => void leave()} data-testid="room-leave">
            Покинуть игру
          </button>
        </header>
        {error && (
          <p role="alert" className="rm-error" data-testid="room-error">
            {error}
          </p>
        )}
        {roles.mine && (
          <section className="rm-role" data-testid="room-my-role" aria-label="Ваша роль">
            <p className="rm-kicker">Ваша роль</p>
            <strong data-testid="room-my-role-name">{roles.mine.name}</strong>
            {roles.mine.description !== '' && <span>{roles.mine.description}</span>}
            {roles.mine.secret && <small>Это тайная роль: другие её не видят, пока её не раскроют.</small>}
          </section>
        )}
        <TasksCard code={code} tasks={tasks} deadlineAt={clock.deadlineAt} skew={clock.skew} onDone={(task) => setTasks((old) => old.map((x) => (x.id === task.id ? { ...x, status: 'DONE' as const } : x)))} />
        <ScoresCard scores={scores} meId={me.id} />
        {feedProps === null && <RoomMessages messages={messages} meId={me.id} />}
        <RoomGame
          code={code}
          source={source}
          proof={proof}
          onAccessError={resetProof}
          cards={cards}
          onFeed={setFeedProps}
          onStatus={(answer) => {
            // The game ended or the member was excluded: the page shows it at once instead of the game.
            if (answer.status !== 'ACTIVE' || answer.me.status !== 'IN_GAME') void refresh();
            takeEvents(answer, me.id);
            setVotes(answer.votes ?? []);
            setRoles(answer.roles ?? { mine: null, others: [] });
            setTasks(answer.tasks ?? []);
            setScores(answer.scores ?? null);
            setKeys((old) => (JSON.stringify(old) === JSON.stringify(answer.keys ?? []) ? old : (answer.keys ?? [])));
            setStage(answer.stage ?? null);
            setLogAllowed(answer.logAllowed === true);
            setLogSeq(answer.seq);
            setClock((old) => (old.skew === (answer.skew ?? 0) && old.deadlineAt === (answer.clock?.deadlineAt ?? null) ? old : { skew: answer.skew ?? 0, deadlineAt: answer.clock?.deadlineAt ?? null }));
          }}
        />
        <details className="rm-members" open>
          <summary>Участники</summary>
          <Members view={view} roles={roleCards} />
        </details>
      </div>
    );
  }
  return (
    <main className="rm-page" data-testid="room-page">
      <p className="rm-kicker">Совместная игра</p>
      <h1>{view.title}</h1>
      <Counter n={view.members} />
      {view.stage && (
        <p className="rm-stage" data-testid="room-stage">
          Этап: <strong>{view.stage}</strong>
        </p>
      )}
      {error && (
        <p role="alert" className="rm-error" data-testid="room-error">
          {error}
        </p>
      )}

      {me?.status === 'EXCLUDED' ? (
        <ExcludedView code={code} name={me.name} meId={me.id} onBack={() => void refresh()} />
      ) : me && !needsAccess ? (
        <>
          <p className="rm-hello" data-testid="room-me">
            {finished ? `Игра завершена. Вы играли как «${me.name}».` : me.status === 'LEFT' ? `Вы вышли из игры. Ваше имя — «${me.name}».` : `Вы в игре как «${me.name}».`}
          </p>
          {!finished &&
            (me.status === 'LEFT' ? (
              <button type="button" className="rm-btn" disabled={busy} onClick={() => void join({})} data-testid="room-return">
                Вернуться в игру
              </button>
            ) : (
              <button type="button" className="rm-btn rm-secondary" disabled={busy} onClick={() => void leave()} data-testid="room-leave">
                Покинуть игру
              </button>
            ))}
          <h2>Участники</h2>
          <Members view={view} />
        </>
      ) : finished ? (
        <p className="rm-note" data-testid="room-finished">
          Игра завершена — войти в неё уже нельзя.
        </p>
      ) : view.full && !me ? (
        <p className="rm-note" data-testid="room-full">
          В игре уже {view.maxMembers} {plural(view.maxMembers, 'участник', 'участника', 'участников')} — мест больше нет.
        </p>
      ) : (
        <form
          className="rm-form"
          data-testid="room-join"
          onSubmit={(e) => {
            e.preventDefault();
            void join(me ? {} : { name, consent: agree });
          }}
        >
          {needsPassword && <label className="rm-field"><span>Пароль игры</span><input type="password" value={password} required onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>}
          {needsAge && <label className="rm-check"><input type="checkbox" checked={age18} required onChange={(e) => setAge18(e.target.checked)} />Мне есть 18 лет</label>}
          {!me && <>
          <label className="rm-field">
            <span>Как вас называть в игре</span>
            <input value={name} maxLength={NAME_MAX} autoComplete="nickname" required minLength={2} onChange={(e) => setName(e.target.value)} placeholder="Имя или ник" data-testid="room-name" />
          </label>
          <label className="rm-check">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} data-testid="room-consent" />
            <span>
              Я согласен(на) на обработку моих персональных данных (имени в игре, сообщений, голосов и действий в игре; имя и баллы видны другим участникам и на табло игры) организатором игры —{' '}
              <a href={`/g/${encodeURIComponent(code)}/consent`} target="_blank" rel="noopener">
                текст согласия
              </a>
            </span>
          </label>
          </>}
          <button type="submit" className="rm-btn" disabled={busy || (!me && (!agree || name.trim().length < 2)) || (needsPassword && !password) || (needsAge && !age18)} data-testid="room-enter">
            {busy ? 'Входим…' : 'Войти в игру'}
          </button>
          <p className="rm-note">Регистрация не нужна. Этот браузер запомнит вас: если закроете вкладку, вернётесь тем же участником.</p>
          <p className="rm-note" data-testid="room-legal">
            Как обрабатываются данные: <a href="/legal/privacy" target="_blank" rel="noopener">политика обработки персональных данных</a>,{' '}
            <a href="/legal/participant-notice" target="_blank" rel="noopener">уведомление участника</a>,{' '}
            <a href="/legal/data-request" target="_blank" rel="noopener">запрос о ваших данных</a>.
          </p>
        </form>
      )}
    </main>
  );
}
