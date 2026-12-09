'use client';

import { type Block, CHAT_MESSAGE_MAX, REPORT_CATEGORIES } from '@blokum/schema';
import { type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { type RoomFeedMessage, type RoomMemberCard, useRenderContext } from '../context.js';
import { type BlockCss } from '../style/style-to-css.js';
import { cssColor } from '../theme/color.js';
import { u } from '../units.js';
import { momentText } from './participants.js';

type Of<T extends Block['type']> = Extract<Block, { type: T }>;
type Tab = 'feed' | 'personal';

/** B-27 · the messages of one tab: the chat of the room, or the personal ones (to the member or from the member). */
export function feedMessagesOf(messages: readonly RoomFeedMessage[], tab: Tab): RoomFeedMessage[] {
  return messages.filter((m) => (tab === 'feed' ? m.to === null : m.to !== null));
}

/** B-27 · whom a personal message is between, as the member reads it: «лично вам» or «лично для Бориса». */
export function personalTag(m: RoomFeedMessage, meId: string | null, members: readonly RoomMemberCard[]): string | null {
  if (m.to === null) return null;
  if (m.to === meId) return 'лично вам';
  return `лично для «${members.find((x) => x.id === m.to)?.name ?? 'участника'}»`;
}

/** B-27 · a message a member may answer: a message of the chat, or a personal one of another member (the answer goes back to that one). */
export const canReply = (m: RoomFeedMessage, meId: string | null): boolean => m.to === null || (m.from.kind === 'MEMBER' && m.from.memberId !== null && (m.from.memberId !== meId || m.to !== meId));

/**
 * B-27 «Лента»: the chat of a room and the personal messages — the sender, the time, the answers; the member deletes the own message and
 * complains about another's. The server checks every message (stop words, links, 1000 знаков, one in 2 s) and answers in Russian; the
 * block shows that answer. Outside a room (the editor, a passage played alone) the block says where the messages come from.
 */
export function FeedContent({ block, css }: { block: Of<'feed'>; css: BlockCss }): ReactNode {
  const ctx = useRenderContext();
  const p = block.props;
  const room = ctx.room;
  const feed = room?.feed;
  const live = ctx.mode === 'player' && feed !== undefined;
  const meId = room?.meId ?? null;
  const members = room?.members ?? [];
  const [tab, setTab] = useState<Tab>(p.show === 'personal' ? 'personal' : 'feed');
  useEffect(() => setTab(p.show === 'personal' ? 'personal' : 'feed'), [p.show]);
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [as, setAs] = useState('');
  const [replyTo, setReplyTo] = useState<RoomFeedMessage | null>(null);
  const [reporting, setReporting] = useState<number | null>(null);
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const all = feed?.messages ?? [];
  const shown = feedMessagesOf(all, tab);
  const personalCount = feedMessagesOf(all, 'personal').length;
  const last = shown.at(-1)?.seq ?? 0;
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [last, tab]);

  const muted = cssColor({ token: 'muted', alpha: 1 }, ctx.tokens);
  const line = cssColor({ token: 'muted', alpha: 0.35 }, ctx.tokens);
  const card = cssColor({ token: 'surface', alpha: 1 }, ctx.tokens);
  const accent = cssColor({ token: 'primary', alpha: 1 }, ctx.tokens);
  const danger = cssColor({ token: 'error', alpha: 1 }, ctx.tokens);
  const small: CSSProperties = { font: 'inherit', fontSize: '0.8em', padding: `${u(2)} ${u(6)}`, border: 'none', background: 'transparent', color: accent, cursor: 'pointer' };
  const field: CSSProperties = { font: 'inherit', fontSize: '0.9em', color: 'inherit', background: card, border: `${u(1)} solid ${line}`, borderRadius: u(10), padding: `${u(6)} ${u(8)}`, minWidth: 0 };

  const personalAllowed = p.allowPersonal && p.show !== 'feed';
  const addressees = members.filter((m) => !m.isService && m.id !== meId && m.status === 'IN_GAME');
  // An answer to a personal message goes back to its other member: the choice «Кому» is not offered then.
  const fixedTo = replyTo && replyTo.to !== null ? (replyTo.from.memberId === meId ? replyTo.to : replyTo.from.memberId) : null;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!feed?.send || busy) return;
    const body = text.trim();
    if (body === '') {
      setProblem('Напишите сообщение.');
      return;
    }
    setBusy(true);
    setProblem(null);
    // D-24 · in the name of a service member the message goes to everybody (the server refuses a personal one).
    const mine = as !== '' && (feed.keys ?? []).some((k) => k.serviceId === as);
    const refused = await feed.send({ text: body, to: mine ? null : (fixedTo ?? (personalAllowed && to !== '' ? to : null)), replyTo: replyTo?.seq ?? null, ...(mine ? { asService: as } : {}) });
    setBusy(false);
    if (refused) {
      setProblem(refused);
      return;
    }
    setText('');
    setReplyTo(null);
    if (to !== '' || fixedTo) setTab(p.show === 'feed' ? 'feed' : 'personal');
  };
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
  };
  const remove = async (m: RoomFeedMessage) => {
    if (!feed?.remove) return;
    const refused = await feed.remove(m.seq);
    setNotice(refused ?? 'Сообщение удалено.');
  };
  const sendReport = async () => {
    if (!feed?.report || reporting === null || category === '') return;
    const refused = await feed.report(reporting, category);
    setNotice(refused ?? 'Жалоба отправлена модераторам. Спасибо!');
    if (!refused) {
      setReporting(null);
      setCategory('');
    }
  };

  return (
    <div className="bk-feed" role="region" aria-label={block.a11y.label ?? block.name} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: u(8), overflow: 'hidden', ...css.content, ...css.text }}>
      {p.show === 'all' && (
        <div className="bk-feed-tabs" role="tablist" aria-label="Сообщения" style={{ display: 'flex', gap: u(6) }}>
          {(
            [
              ['feed', 'Общий чат'],
              ['personal', personalCount > 0 ? `Лично (${personalCount})` : 'Лично'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              disabled={!live}
              onClick={() => setTab(value)}
              style={{ font: 'inherit', fontSize: '0.85em', padding: `${u(4)} ${u(10)}`, borderRadius: u(999), border: `${u(1)} solid ${tab === value ? accent : line}`, background: tab === value ? accent : 'transparent', color: tab === value ? '#FFFFFF' : 'inherit', cursor: live ? 'pointer' : 'default' }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {live && p.notifications && feed.notifications === 'default' && feed.enableNotifications && (
        <button type="button" className="bk-feed-notify" onClick={feed.enableNotifications} style={{ ...small, alignSelf: 'flex-start', padding: 0 }}>
          Включить уведомления о новых сообщениях
        </button>
      )}
      {!feed ? (
        <p className="bk-feed-empty" style={{ margin: 0, color: muted }}>
          Здесь появятся сообщения игры, когда организатор начнёт совместную игру.
        </p>
      ) : (
        <ol ref={listRef} className="bk-feed-list" role="log" aria-live="polite" aria-label={tab === 'feed' ? 'Общий чат' : 'Личные сообщения'} style={{ listStyle: 'none', margin: 0, padding: 0, flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: u(6) }}>
          {shown.length === 0 && <li style={{ color: muted }}>{tab === 'feed' ? 'Сообщений пока нет.' : 'Личных сообщений пока нет.'}</li>}
          {shown.map((m) => {
            const mine = m.from.kind === 'MEMBER' && m.from.memberId === meId;
            const tag = personalTag(m, meId, members);
            return (
              <li key={m.seq} className="bk-feed-message" data-seq={m.seq} data-mine={mine ? 'true' : undefined} data-from={m.from.kind} style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '88%', background: mine ? cssColor({ token: 'primary', alpha: 0.14 }, ctx.tokens) : card, border: `${u(1)} solid ${line}`, borderRadius: u(12), padding: `${u(6)} ${u(10)}` }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: `0 ${u(6)}`, alignItems: 'baseline', fontSize: '0.8em' }}>
                  <strong className="bk-feed-from">{mine ? 'Вы' : m.from.name}</strong>
                  <time dateTime={m.at} style={{ color: muted }}>{momentText(m.at)}</time>
                  {tag && <span className="bk-feed-tag" style={{ color: accent, fontWeight: 600 }}>{tag}</span>}
                </div>
                {m.replyTo && (
                  <blockquote className="bk-feed-quote" style={{ margin: `${u(4)} 0`, padding: `${u(2)} ${u(8)}`, borderLeft: `${u(3)} solid ${accent}`, color: muted, fontSize: '0.85em', overflowWrap: 'anywhere' }}>
                    {m.replyTo.text === null ? `«${m.replyTo.name}»: сообщение удалено` : `«${m.replyTo.name}»: ${m.replyTo.text.length > 120 ? `${m.replyTo.text.slice(0, 120)}…` : m.replyTo.text}`}
                  </blockquote>
                )}
                <div className="bk-feed-text" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {m.text}
                </div>
                {m.link && (
                  <a className="bk-feed-link" href={`/t/${encodeURIComponent(m.link.slug)}`} style={{ ...small, display: 'inline-block', margin: `${u(4)} 0`, textDecoration: 'none', color: accent, border: `${u(1)} solid ${accent}`, borderRadius: u(8) }}>
                    {m.link.label}
                  </a>
                )}
                {live && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: u(2), marginLeft: `-${u(6)}` }}>
                    {p.allowReplies && p.allowSend && feed.send && canReply(m, meId) && (
                      <button type="button" style={small} onClick={() => setReplyTo(m)}>
                        Ответить
                      </button>
                    )}
                    {mine && feed.remove && (
                      <button type="button" style={small} onClick={() => void remove(m)}>
                        Удалить
                      </button>
                    )}
                    {!mine && m.from.kind === 'MEMBER' && feed.report && (
                      <button type="button" style={small} onClick={() => setReporting(m.seq)}>
                        Пожаловаться
                      </button>
                    )}
                  </div>
                )}
                {reporting === m.seq && (
                  <div className="bk-feed-report" style={{ display: 'flex', flexDirection: 'column', gap: u(6), marginTop: u(4) }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: u(2), fontSize: '0.85em' }}>
                      Что не так с сообщением
                      <select value={category} onChange={(e) => setCategory(e.target.value)} style={field}>
                        <option value="">Выберите…</option>
                        {REPORT_CATEGORIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div style={{ display: 'flex', gap: u(6) }}>
                      <button type="button" disabled={category === ''} onClick={() => void sendReport()} style={{ ...small, background: danger, color: '#FFFFFF', borderRadius: u(8), padding: `${u(4)} ${u(10)}`, opacity: category === '' ? 0.5 : 1 }}>
                        Отправить жалобу
                      </button>
                      <button type="button" style={small} onClick={() => setReporting(null)}>
                        Отмена
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {notice && (
        <p className="bk-feed-notice" role="status" style={{ margin: 0, fontSize: '0.85em', color: muted }}>
          {notice}
        </p>
      )}
      {live && p.allowSend && feed.send && (
        <form className="bk-feed-form" onSubmit={(e) => void submit(e)} style={{ display: 'flex', flexDirection: 'column', gap: u(6) }}>
          {replyTo && (
            <div className="bk-feed-replying" style={{ display: 'flex', gap: u(6), alignItems: 'center', fontSize: '0.8em', color: muted }}>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{`Ответ «${replyTo.from.memberId === meId ? 'себе' : replyTo.from.name}»: ${replyTo.text}`}</span>
              <button type="button" style={small} onClick={() => setReplyTo(null)}>
                Отменить
              </button>
            </div>
          )}
          {(feed.keys?.length ?? 0) > 0 && !fixedTo && (
            <label style={{ display: 'flex', alignItems: 'center', gap: u(6), fontSize: '0.85em' }}>
              От имени
              <select value={as} onChange={(e) => setAs(e.target.value)} style={{ ...field, flex: 1 }} data-testid="feed-as">
                <option value="">Меня</option>
                {feed.keys!.map((k) => (
                  <option key={k.serviceId} value={k.serviceId}>
                    {k.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {personalAllowed && !fixedTo && as === '' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: u(6), fontSize: '0.85em' }}>
              Кому
              <select value={to} onChange={(e) => setTo(e.target.value)} style={{ ...field, flex: 1 }}>
                <option value="">Всем</option>
                {addressees.map((m) => (
                  <option key={m.id} value={m.id}>
                    {`Лично: ${m.name}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div style={{ display: 'flex', gap: u(6), alignItems: 'flex-end' }}>
            <textarea
              className="bk-feed-input"
              aria-label="Сообщение"
              placeholder="Сообщение…"
              value={text}
              maxLength={CHAT_MESSAGE_MAX}
              rows={2}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={keys}
              style={{ ...field, flex: 1, resize: 'none' }}
            />
            <button type="submit" disabled={busy} style={{ font: 'inherit', fontSize: '0.9em', fontWeight: 600, padding: `${u(8)} ${u(12)}`, borderRadius: u(10), border: 'none', background: accent, color: '#FFFFFF', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
              Отправить
            </button>
          </div>
          {text.length > CHAT_MESSAGE_MAX - 200 && <span style={{ fontSize: '0.75em', color: muted }}>{`${text.length} из ${CHAT_MESSAGE_MAX}`}</span>}
          {problem && (
            <p className="bk-feed-problem" role="alert" style={{ margin: 0, fontSize: '0.85em', color: danger }}>
              {problem}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
