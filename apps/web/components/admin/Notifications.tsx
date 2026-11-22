'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api-browser';
import { Badge, css, useLoad } from './ui';
import { dateTime } from '../../lib/admin/format';

interface Note {
  id: string;
  title: string;
  body: string;
  projectId: string | null;
  createdAt: string;
  read: boolean;
}

/** Messages to the creator (moderation, appeals, D-07 finished passages): new ones are on top of the cabinet until they are read; the list refreshes itself. */
export function Notifications() {
  const { data, reload } = useLoad(() => api<Note[]>('/notifications'));
  // A passage can finish while the cabinet is open: look again every half a minute.
  useEffect(() => {
    const timer = setInterval(reload, 30_000);
    return () => clearInterval(timer);
  }, [reload]);
  const [busy, setBusy] = useState(false);
  const fresh = (data ?? []).filter((n) => !n.read);
  if (fresh.length === 0) return null;
  const readAll = (): void => {
    setBusy(true);
    void api('/notifications/read-all', { method: 'POST' }).then(reload, reload).finally(() => setBusy(false));
  };
  return (
    <section aria-label="Сообщения" style={{ marginBottom: 20 }}>
      {fresh.length > 1 ? (
        <div style={{ ...css.row, justifyContent: 'space-between', marginBottom: 10 }}>
          <span style={css.muted}>Новых сообщений: {fresh.length}</span>
          <button type="button" style={css.btnLight} disabled={busy} onClick={readAll}>Прочитать все</button>
        </div>
      ) : null}
      {fresh.map((n) => (
        <article key={n.id} style={{ ...css.card, borderColor: '#d97706' }} data-testid="notification">
          <div style={css.row}>
            <strong>{n.title}</strong>
            <Badge color="#d97706">Новое</Badge>
            <span style={css.muted}>{dateTime(n.createdAt)}</span>
          </div>
          <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0' }}>{n.body}</p>
          <div style={css.row}>
            {n.projectId ? <a href={`/cabinet/projects/${n.projectId}`} style={{ color: 'var(--accent)' }}>Открыть сборку</a> : null}
            <button type="button" style={css.btnLight} onClick={() => void api(`/notifications/${n.id}/read`, { method: 'POST' }).then(reload)}>Прочитано</button>
          </div>
        </article>
      ))}
    </section>
  );
}
