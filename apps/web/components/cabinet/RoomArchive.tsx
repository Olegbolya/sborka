'use client';
import { useState } from 'react';

/** B-29, D-23 · the type of a line of the archive; 'admin' (keys, roles, blocks, rules' problems) is for the organizer only. */
export type ArchiveType = 'entries' | 'values' | 'messages' | 'votes' | 'stage' | 'admin';

export interface ArchiveLine {
  key: string;
  at: string;
  type: ArchiveType;
  who: string | null;
  text: string;
  deleted: boolean;
  via: string | null;
  network: number | null;
}

/** What `GET …/rooms/{код}/archive` answers (apps/api/src/rooms/room-log.service.ts). */
export interface Archive {
  items: ArchiveLine[];
  more: boolean;
  limit: number;
  type: ArchiveType | 'all';
  stage: { name: string | null; at: string | null };
  groups: Array<{ network: number; memberIds: string[]; names: string[]; from: string; to: string }>;
  stages: string[];
}

export const ARCHIVE_FILTERS: ReadonlyArray<readonly [ArchiveType | 'all', string]> = [
  ['all', 'Всё'],
  ['entries', 'Входы и выходы'],
  ['values', 'Изменения'],
  ['votes', 'Голосования'],
  ['messages', 'Сообщения'],
  ['stage', 'Этапы игры'],
  ['admin', 'Служебное (ключи, роли, задания, блокировки)'],
];

const note = { fontSize: 13, color: 'var(--muted)', margin: '6px 0 0', lineHeight: 1.5 } as const;
const btn = { padding: '7px 12px', fontSize: 13, borderRadius: 8, border: '1px solid var(--border, #ddd)', cursor: 'pointer', background: 'transparent', color: 'inherit' } as const;
const field = { padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, minWidth: 0 } as const;
const moment = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const clock = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** D-23 · «Этап игры»: the organizer names the stage the members see on their page, or clears it. */
export function RoomStage({ stage, quick, active, onSet }: { stage: string | null; quick: readonly string[]; active: boolean; onSet: (name: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (name: string) => {
    setBusy(true);
    try {
      await onSet(name);
      setText('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="room-stage-panel" style={{ marginTop: 12, borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Этап игры</h4>
      <p style={{ ...note, margin: '0 0 6px' }} data-testid="room-stage-current">
        {stage ? (
          <>
            Сейчас: <strong>{stage}</strong>. Участники видят этап над игрой.
          </>
        ) : (
          'Этап не назван. Назовите его («Знакомство», «Голосование», «Финал»…) — участники увидят название над игрой.'
        )}
      </p>
      {active ? (
        <form
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() !== '') void run(text);
          }}
        >
          <input aria-label="Название этапа" data-testid="room-stage-input" value={text} maxLength={40} placeholder="Название этапа, до 40 знаков" onChange={(e) => setText(e.target.value)} style={{ ...field, flex: '1 1 180px' }} />
          <button type="submit" style={btn} disabled={busy || text.trim() === ''} data-testid="room-stage-set">
            Назначить этап
          </button>
          {stage && (
            <button type="button" style={btn} disabled={busy} data-testid="room-stage-clear" onClick={() => void run('')}>
              Снять этап
            </button>
          )}
        </form>
      ) : (
        <p style={note}>Игра завершена — этап больше не меняется.</p>
      )}
      {active && quick.length > 0 && (
        <p style={{ ...note, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          Уже были:
          {quick.map((q) => (
            <button key={q} type="button" style={btn} disabled={busy || q === stage} data-testid="room-stage-choice" onClick={() => void run(q)}>
              {q}
            </button>
          ))}
        </p>
      )}
    </div>
  );
}

/**
 * D-23 · «Архив событий и входов»: every change, entry, vote, message and stage of the game, newest first, with a filter. An entry
 * from an address several members came from at the same time is lit and told «один адрес № N» — a sign of one person with several
 * browsers or of a crowd at one table, nothing more: the organizer decides what to do (block an entrance, exclude).
 */
export function RoomArchive({ archive, onType, onMore }: { archive: Archive; onType: (type: ArchiveType | 'all') => void; onMore: () => void }) {
  return (
    <div data-testid="room-archive" style={{ marginTop: 12, borderTop: '1px solid var(--border, #eee)', paddingTop: 8 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Архив событий и входов</h4>
      {archive.groups.length > 0 && (
        <div role="note" data-testid="room-archive-groups" style={{ margin: '0 0 8px', padding: '8px 10px', borderRadius: 8, background: 'color-mix(in srgb, #f59e0b 14%, transparent)', fontSize: 13 }}>
          <strong>Одновременные входы.</strong> Несколько участников вошли с одного адреса подряд (шаг до 10 минут):
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {archive.groups.map((g) => (
              <li key={g.network} data-testid="room-archive-group">
                адрес № {g.network}: {g.names.join(', ')} — с {clock(g.from)} до {clock(g.to)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <label style={{ ...note, display: 'block', margin: '0 0 6px' }}>
        Показать{' '}
        <select data-testid="room-archive-filter" value={archive.type} onChange={(e) => onType(e.target.value as ArchiveType | 'all')} style={field}>
          {ARCHIVE_FILTERS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {archive.items.length === 0 ? (
        <p style={note} data-testid="room-archive-empty">
          Записей пока нет.
        </p>
      ) : (
        <ol style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 13 }} data-testid="room-archive-lines">
          {archive.items.map((l) => (
            <li
              key={l.key}
              data-testid="room-archive-line"
              data-type={l.type}
              data-simultaneous={l.network !== null ? 'true' : undefined}
              style={{ padding: '5px 6px', borderTop: '1px solid var(--border, #eee)', overflowWrap: 'anywhere', background: l.network !== null ? 'color-mix(in srgb, #f59e0b 14%, transparent)' : undefined }}
            >
              <time dateTime={l.at} style={{ color: 'var(--muted)', marginRight: 8 }}>
                {moment(l.at)}
              </time>
              {l.who && !l.text.startsWith(l.who) ? <strong>{l.who}: </strong> : null}
              <span style={l.deleted ? { fontStyle: 'italic' } : undefined}>{l.text}</span>
              {l.deleted && <em data-testid="room-archive-deleted"> · удалено автором</em>}
              {l.via && <span data-testid="room-archive-via"> · {l.via === 'организатор' ? 'написал организатор' : l.via}</span>}
              {l.network !== null && (
                <strong data-testid="room-archive-simultaneous" style={{ color: '#b45309' }}>
                  {' '}
                  · один адрес № {l.network}
                </strong>
              )}
            </li>
          ))}
        </ol>
      )}
      {archive.more && (
        <button type="button" style={{ ...btn, marginTop: 8 }} data-testid="room-archive-more" onClick={onMore}>
          Показать ещё
        </button>
      )}
    </div>
  );
}
