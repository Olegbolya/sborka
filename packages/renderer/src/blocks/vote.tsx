'use client';

import { type Block } from '@blokum/schema';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { type RoomVoteCard, useRenderContext } from '../context.js';
import { type BlockCss } from '../style/style-to-css.js';
import { cssColor } from '../theme/color.js';
import { u } from '../units.js';
import { momentText } from './participants.js';

type Of<T extends Block['type']> = Extract<Block, { type: T }>;

/** B-28 · how a closed vote ended, as the block says it. */
export function outcomeText(v: Pick<RoomVoteCard, 'outcome' | 'winners' | 'candidates'>): string {
  const name = (id: string) => v.candidates.find((c) => c.id === id)?.name ?? 'участник';
  if (v.outcome === 'winner') return `Победитель: ${name(v.winners[0] ?? '')}`;
  if (v.outcome === 'tie') return `Ничья: ${v.winners.map(name).join(', ')}`;
  return 'Никто не проголосовал';
}

/**
 * B-28 «Голосование»: the candidates are the members of the room; each member gives one ballot (the server keeps the rule), then sees how
 * many have voted; the results with percents come at once or when the vote closes, as the block says. In an anonymous vote nobody sees
 * who voted for whom; an excluded member sees the results and does not vote. Outside a room the block says what it will be.
 */
export function VoteContent({ block, css }: { block: Of<'vote'>; css: BlockCss }): ReactNode {
  const ctx = useRenderContext();
  const p = block.props;
  const state = ctx.room?.votes;
  const live = ctx.mode === 'player' && state !== undefined;
  // The newest vote of this block: the organizer may open it again after it closed.
  const vote = state?.votes.filter((v) => v.blockId === block.id).at(-1) ?? null;
  const [choice, setChoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const muted = cssColor({ token: 'muted', alpha: 1 }, ctx.tokens);
  const line = cssColor({ token: 'muted', alpha: 0.35 }, ctx.tokens);
  const card = cssColor({ token: 'surface', alpha: 1 }, ctx.tokens);
  const accent = cssColor({ token: 'primary', alpha: 1 }, ctx.tokens);
  const danger = cssColor({ token: 'error', alpha: 1 }, ctx.tokens);
  const shell: CSSProperties = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: u(8), overflow: 'auto', ...css.content, ...css.text };

  const submit = async () => {
    if (!vote || !state?.cast || choice === null || busy) return;
    setBusy(true);
    setProblem(null);
    const refused = await state.cast(vote.id, choice);
    setBusy(false);
    if (refused) setProblem(refused);
  };

  const title = vote?.title ?? p.title;
  const head = (
    <h3 className="bk-vote-title" style={{ margin: 0, fontSize: '1.05em', overflowWrap: 'anywhere' }}>
      {title}
    </h3>
  );

  if (!vote) {
    return (
      <div className="bk-vote" data-testid="vote-block" role="region" aria-label={block.a11y.label ?? block.name} style={shell}>
        {head}
        <p className="bk-vote-empty" style={{ margin: 0, color: muted }}>
          {live
            ? 'Голосование ещё не началось — организатор откроет его в нужный момент.'
            : `Здесь пройдёт голосование за участников игры: ${p.anonymous ? 'анонимно' : 'открыто'}, итоги ${p.results === 'now' ? 'сразу' : 'после закрытия'}${p.durationMinutes > 0 ? `, срок — ${p.durationMinutes} мин.` : ', пока организатор не закроет'}.`}
        </p>
      </div>
    );
  }

  const closed = vote.status === 'CLOSED';
  const canVote = live && vote.canVote && !state.excluded;
  return (
    <div className="bk-vote" data-testid="vote-block" data-status={vote.status} role="region" aria-label={block.a11y.label ?? block.name} style={shell}>
      {head}
      <p className="bk-vote-state" data-testid="vote-state" style={{ margin: 0, fontSize: '0.85em', color: muted }}>
        {closed ? 'Голосование закрыто' : vote.closesAt ? `Голосование идёт до ${momentText(vote.closesAt)}` : 'Голосование идёт'}
        {` · проголосовало: ${vote.voted}`}
        {vote.anonymous ? ' · анонимно' : ' · открыто'}
      </p>
      {live && state.excluded && (
        <p className="bk-vote-excluded" role="status" style={{ margin: 0, color: danger }}>
          Вы исключены из игры: итоги видны, голосовать нельзя.
        </p>
      )}
      {closed && (
        <p className="bk-vote-outcome" data-testid="vote-outcome" data-outcome={vote.outcome ?? 'none'} role="status" style={{ margin: 0, fontWeight: 700 }}>
          {outcomeText(vote)}
        </p>
      )}
      <ul className="bk-vote-list" role={canVote ? 'radiogroup' : 'list'} aria-label="Кандидаты" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: u(6) }}>
        {vote.candidates.map((c) => {
          const mine = vote.myVote === c.id;
          const won = closed && vote.winners.includes(c.id);
          const shown = c.percent !== null && c.votes !== null;
          return (
            <li key={c.id} className="bk-vote-candidate" data-testid={`vote-candidate-${c.id}`} data-mine={mine ? 'true' : undefined} data-winner={won ? 'true' : undefined} style={{ position: 'relative', overflow: 'hidden', border: `${u(1)} solid ${won ? accent : line}`, borderRadius: u(10), background: card }}>
              {shown && <span aria-hidden="true" className="bk-vote-bar" style={{ position: 'absolute', inset: `0 auto 0 0`, width: `${c.percent}%`, background: cssColor({ token: 'primary', alpha: won ? 0.28 : 0.14 }, ctx.tokens) }} />}
              <label style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: u(8), padding: `${u(8)} ${u(10)}`, cursor: canVote ? 'pointer' : 'default' }}>
                {canVote && <input type="radio" name={`vote-${vote.id}`} value={c.id} checked={choice === c.id} onChange={() => setChoice(c.id)} style={{ accentColor: accent }} />}
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontWeight: mine || won ? 700 : 400 }}>
                  {c.name}
                  {mine && <span className="bk-vote-mine" style={{ color: accent, fontSize: '0.8em' }}>{' · ваш голос'}</span>}
                </span>
                {shown && (
                  <span className="bk-vote-count" data-testid={`vote-count-${c.id}`} style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', fontSize: '0.9em' }}>
                    {`${c.percent} % · ${c.votes}`}
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      {!vote.resultsShown && !closed && (
        <p className="bk-vote-hidden" style={{ margin: 0, fontSize: '0.85em', color: muted }}>
          Итоги появятся, когда голосование закроется.
        </p>
      )}
      {canVote && (
        <button type="button" className="bk-vote-submit" data-testid="vote-submit" disabled={choice === null || busy} onClick={() => void submit()} style={{ font: 'inherit', fontWeight: 600, padding: `${u(10)} ${u(14)}`, borderRadius: u(10), border: 'none', background: accent, color: '#FFFFFF', cursor: choice === null ? 'default' : 'pointer', opacity: choice === null || busy ? 0.6 : 1 }}>
          Проголосовать
        </button>
      )}
      {live && !canVote && !state.excluded && vote.myVote !== null && !closed && (
        <p className="bk-vote-done" role="status" style={{ margin: 0, fontSize: '0.85em', color: muted }}>
          Ваш голос принят. Изменить его нельзя.
        </p>
      )}
      {vote.ballots.length > 0 && (
        <ul className="bk-vote-ballots" data-testid="vote-ballots" aria-label="Кто за кого" style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '0.85em', color: muted }}>
          {vote.ballots.map((b, i) => (
            <li key={`${b.voter}-${i}`}>{`${b.voter} → ${b.candidate}`}</li>
          ))}
        </ul>
      )}
      {problem && (
        <p className="bk-vote-problem" role="alert" style={{ margin: 0, fontSize: '0.85em', color: danger }}>
          {problem}
        </p>
      )}
    </div>
  );
}
