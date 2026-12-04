'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, isApiError } from '../../lib/api-browser';
import { askCaptcha } from '../../lib/play/smart-captcha';
import './room.css';

type Presence = 'online' | 'offline' | 'gone';
interface RoomView {
  code: string;
  title: string;
  status: 'ACTIVE' | 'FINISHED';
  maxMembers: number;
  members: number;
  full: boolean;
  me: { id: string; name: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED' } | null;
  list: Array<{ id: string; name: string; status: string; presence: Presence; isService: boolean }>;
}

/** PL-28 · a member asks every 3 s while the tab is seen, every 15 s while it is hidden; the same question keeps it «в сети» (PL-29). */
const POLL_VISIBLE_MS = 3000;
const POLL_HIDDEN_MS = 15000;
const NAME_MAX = 30;
const PRESENCE: Record<Presence, string> = { online: 'в сети', offline: 'не в сети', gone: 'вышел из игры' };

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

function Counter({ n }: { n: number }) {
  return (
    <p className="rm-counter" data-testid="room-members-count" aria-live="polite">
      <strong>{n}</strong> {plural(n, 'участник', 'участника', 'участников')}
    </p>
  );
}

function Members({ view }: { view: RoomView }) {
  return (
    <ul className="rm-list" data-testid="room-list">
      {view.list.map((m) => (
        <li key={m.id} className={m.id === view.me?.id ? 'rm-me' : undefined}>
          <span className="rm-avatar" aria-hidden>
            {initials(m.name)}
          </span>
          <span className="rm-name">
            {m.name}
            {m.id === view.me?.id ? ' (вы)' : ''}
          </span>
          <span className={`rm-presence rm-${m.presence}`}>{PRESENCE[m.presence]}</span>
        </li>
      ))}
    </ul>
  );
}

/** PL-27, PL-29 · the page `/g/{code}`: the entry with a nick and the consent, then the room with the others and «Покинуть игру». */
export function RoomScreen({ code }: { code: string }) {
  const [view, setView] = useState<RoomView | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      setView(await api<RoomView>(`/rooms/${encodeURIComponent(code)}`));
    } catch (e) {
      if (isApiError(e) && e.status === 404) setMissing(true);
    }
  }, [code]);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      await refresh();
      if (!stopped) timer.current = window.setTimeout(() => void tick(), document.visibilityState === 'visible' ? POLL_VISIBLE_MS : POLL_HIDDEN_MS);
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
    const payload: Record<string, unknown> = { ...body };
    try {
      for (;;) {
        try {
          setView(await api<RoomView>(`/rooms/${encodeURIComponent(code)}/join`, { method: 'POST', body: payload }));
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
          if (isApiError(e) && (e.code === 'ROOM_FULL' || e.code === 'ROOM_FINISHED')) void refresh();
          return;
        }
      }
    } finally {
      setBusy(false);
    }
  };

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
  return (
    <main className="rm-page" data-testid="room-page">
      <p className="rm-kicker">Совместная игра</p>
      <h1>{view.title}</h1>
      <Counter n={view.members} />
      {error && (
        <p role="alert" className="rm-error" data-testid="room-error">
          {error}
        </p>
      )}

      {me?.status === 'EXCLUDED' ? (
        <p className="rm-note" data-testid="room-excluded">
          Вас исключили из этой игры.
        </p>
      ) : me ? (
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
      ) : view.full ? (
        <p className="rm-note" data-testid="room-full">
          В игре уже {view.maxMembers} {plural(view.maxMembers, 'участник', 'участника', 'участников')} — мест больше нет.
        </p>
      ) : (
        <form
          className="rm-form"
          data-testid="room-join"
          onSubmit={(e) => {
            e.preventDefault();
            void join({ name, consent: agree });
          }}
        >
          <label className="rm-field">
            <span>Как вас называть в игре</span>
            <input value={name} maxLength={NAME_MAX} autoComplete="nickname" required minLength={2} onChange={(e) => setName(e.target.value)} placeholder="Имя или ник" data-testid="room-name" />
          </label>
          <label className="rm-check">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} data-testid="room-consent" />
            <span>
              Я согласен(на) на обработку моих персональных данных (имени в игре) организатором игры —{' '}
              <a href={`/g/${encodeURIComponent(code)}/consent`} target="_blank" rel="noopener">
                текст согласия
              </a>
            </span>
          </label>
          <button type="submit" className="rm-btn" disabled={busy || !agree || name.trim().length < 2} data-testid="room-enter">
            {busy ? 'Входим…' : 'Войти в игру'}
          </button>
          <p className="rm-note">Регистрация не нужна. Этот браузер запомнит вас: если закроете вкладку, вернётесь тем же участником.</p>
        </form>
      )}
    </main>
  );
}
