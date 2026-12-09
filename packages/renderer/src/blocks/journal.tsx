'use client';

import { type Block } from '@blokum/schema';
import { type CSSProperties, type ReactNode } from 'react';
import { type RoomLogLine, type RoomLogState, useRenderContext } from '../context.js';
import { type BlockCss } from '../style/style-to-css.js';
import { cssColor } from '../theme/color.js';
import { u } from '../units.js';
import { momentText } from './participants.js';

type Of<T extends Block['type']> = Extract<Block, { type: T }>;

/** B-29 · the kinds of lines the filter offers; the organizer's own kind («admin») is not among them: the member never reads it. */
export const JOURNAL_FILTERS: ReadonlyArray<readonly [RoomLogState['type'], string]> = [
  ['all', 'Всё'],
  ['values', 'Изменения'],
  ['entries', 'Входы и выходы'],
  ['votes', 'Голосования'],
  ['messages', 'Сообщения'],
  ['stage', 'Этапы игры'],
];

/** B-29 · one line as it is read: the time, who, what; a deleted message only says that it was deleted. */
export function lineText(l: Pick<RoomLogLine, 'who' | 'text' | 'deleted'>): string {
  const body = l.deleted ? 'сообщение удалено' : l.text;
  return l.who && !body.startsWith(l.who) ? `${l.who}: ${body}` : body;
}

/**
 * B-29 «Журнал»: the lines of the journal of a room — the changes of the variables (who, when, «было → стало», «за что»), the entries
 * and exits, the votes, the messages (a deleted one is marked «удалено»), the stages of the game — with a filter by kind. The server
 * decides who may read it by the setting of the block; a member who may not gets nothing: the block stays empty in the page. In the
 * editor the block says what it will show and to whom.
 */
export function JournalContent({ block, css }: { block: Of<'journal'>; css: BlockCss }): ReactNode {
  const ctx = useRenderContext();
  const p = block.props;
  const state = ctx.room?.journal;
  const live = ctx.mode === 'player' && state !== undefined;
  const muted = cssColor({ token: 'muted', alpha: 1 }, ctx.tokens);
  const line = cssColor({ token: 'muted', alpha: 0.35 }, ctx.tokens);
  const card = cssColor({ token: 'surface', alpha: 1 }, ctx.tokens);
  const accent = cssColor({ token: 'primary', alpha: 1 }, ctx.tokens);
  const danger = cssColor({ token: 'error', alpha: 1 }, ctx.tokens);
  const shell: CSSProperties = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: u(8), overflow: 'auto', ...css.content, ...css.text };

  // The server did not let this member read the journal: nothing is drawn, so a member does not learn that there is one.
  if (live && !state.allowed) return <div className="bk-journal" data-testid="journal-block" data-allowed="false" aria-hidden="true" style={{ position: 'absolute', inset: 0 }} />;

  const head = (
    <h3 className="bk-journal-title" style={{ margin: 0, fontSize: '1.05em', overflowWrap: 'anywhere' }}>
      {p.title}
    </h3>
  );
  if (!live) {
    return (
      <div className="bk-journal" data-testid="journal-block" role="region" aria-label={block.a11y.label ?? block.name} style={shell}>
        {head}
        <p className="bk-journal-empty" style={{ margin: 0, color: muted }}>
          {`Здесь будут события игры: изменения переменных, входы и выходы, голосования, сообщения и этапы. Кому виден журнал, задаёт настройка игры: «Логика → Совместная игра → Кто видит журнал».`}
        </p>
      </div>
    );
  }

  const field: CSSProperties = { font: 'inherit', fontSize: '0.9em', color: 'inherit', background: card, border: `${u(1)} solid ${line}`, borderRadius: u(10), padding: `${u(6)} ${u(8)}`, minWidth: 0 };
  return (
    <div className="bk-journal" data-testid="journal-block" data-allowed="true" role="region" aria-label={block.a11y.label ?? block.name} style={shell}>
      {head}
      <label style={{ display: 'flex', alignItems: 'center', gap: u(8), fontSize: '0.85em', color: muted }}>
        Показать
        <select data-testid="journal-filter" value={state.type} onChange={(e) => state.setType(e.target.value as RoomLogState['type'])} style={field}>
          {JOURNAL_FILTERS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {state.problem && (
        <p role="alert" style={{ margin: 0, fontSize: '0.85em', color: danger }}>
          {state.problem}
        </p>
      )}
      {state.lines.length === 0 && !state.loading && !state.problem && (
        <p className="bk-journal-empty" data-testid="journal-empty" style={{ margin: 0, color: muted }}>
          Записей пока нет.
        </p>
      )}
      <ol className="bk-journal-list" data-testid="journal-list" role="log" aria-live="polite" aria-label={p.title} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: u(6) }}>
        {state.lines.map((l) => (
          <li key={l.key} className="bk-journal-line" data-testid="journal-line" data-type={l.type} data-deleted={l.deleted ? 'true' : undefined} style={{ border: `${u(1)} solid ${line}`, borderRadius: u(10), background: card, padding: `${u(6)} ${u(10)}`, overflowWrap: 'anywhere' }}>
            <time dateTime={l.at} style={{ display: 'block', fontSize: '0.75em', color: muted }}>
              {momentText(l.at)}
            </time>
            <span style={{ fontStyle: l.deleted ? 'italic' : undefined, color: l.deleted ? muted : undefined }}>{lineText(l)}</span>
          </li>
        ))}
      </ol>
      {state.more && (
        <button type="button" className="bk-journal-more" data-testid="journal-more" disabled={state.loading} onClick={() => state.showMore()} style={{ font: 'inherit', fontWeight: 600, padding: `${u(8)} ${u(12)}`, borderRadius: u(10), border: `${u(1)} solid ${accent}`, background: 'transparent', color: accent, cursor: 'pointer' }}>
          Показать ещё
        </button>
      )}
    </div>
  );
}
