'use client';

import { type Block } from '@blokum/schema';
import { pluralRu } from '@blokum/ui';
import { type CSSProperties, type ChangeEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { type RoomMemberCard, useRenderContext } from '../context.js';
import { type BlockCss } from '../style/style-to-css.js';
import { cssColor } from '../theme/color.js';
import { u } from '../units.js';

type Of<T extends Block['type']> = Extract<Block, { type: T }>;
type Filter = Of<'participants'>['props']['filter'];

const FILTERS: Array<[Filter, string]> = [
  ['all', 'Все'],
  ['inGame', 'В игре'],
  ['excluded', 'Исключённые'],
];

/** «АС» for «Анна Смирнова», «Н» for «Ноль»: the first letters of at most two words. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words
    .slice(0, 2)
    .map((w) => [...w.replace(/^[^\p{L}\p{N}]+/u, '')][0] ?? '')
    .join('')
    .toLocaleUpperCase('ru-RU');
}

/** PL-30 · the colour of a circle with initials: one for each member, the same on every phone. */
export function avatarHue(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}

/** PL-29, PL-31 · what a card says under the name. */
export function memberStatusText(m: RoomMemberCard): string {
  if (m.isService) return 'служебный участник';
  if (m.status === 'EXCLUDED') return 'исключён из игры';
  if (m.status === 'LEFT' || m.presence === 'gone') return 'вышел из игры';
  return m.presence === 'online' ? 'в сети' : 'не в сети';
}

/** B-26 · the members the filter keeps: everybody, those in the game (service ones too), the excluded ones. */
export function filterMembers(members: readonly RoomMemberCard[], filter: Filter, showService: boolean): RoomMemberCard[] {
  return members.filter((m) => (showService || !m.isService) && (filter === 'all' || (filter === 'inGame' ? m.status === 'IN_GAME' : m.status === 'EXCLUDED')));
}

const timeFormat = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dateTimeFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** «в 14:05» today, «3 декабря в 14:05» another day. */
export function momentText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toDateString() === now.toDateString() ? `в ${timeFormat.format(at)}` : dateTimeFormat.format(at).replace(/,? в? ?(\d\d:\d\d)$/u, ' в $1');
}

/** PL-30, PL-31 · the line of the card about time: when a member joined, when a service member was «создан». */
export function joinedText(m: RoomMemberCard, startedAt: string, now = new Date()): string {
  if (m.isService) return `создан ${m.created ?? momentText(startedAt, now)}`;
  return `вход ${momentText(m.joinedAt, now)}`;
}

function Avatar({ member, size }: { member: RoomMemberCard; size: number }): ReactNode {
  const ctx = useRenderContext();
  const box: CSSProperties = { width: u(size), height: u(size), minWidth: u(size), borderRadius: '50%', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: u(Math.round(size * 0.4)), fontWeight: 700, lineHeight: 1 };
  if (member.avatarUrl) return <img className="bk-member-photo" src={member.avatarUrl} alt="" style={{ ...box, objectFit: 'cover' }} />;
  // A service member «без фото» is a grey circle; a member without a photo — a coloured one with the initials.
  const background = member.isService ? cssColor({ token: 'muted', alpha: 0.55 }, ctx.tokens) : `hsl(${avatarHue(member.id)} 55% 42%)`;
  return (
    <span className="bk-member-initials" aria-hidden style={{ ...box, background, color: '#FFFFFF' }}>
      {initialsOf(member.name) || '?'}
    </span>
  );
}

/**
 * B-26 «Участники»: the cards of the members of a room with the live counter, «в сети», the grey cards of service members and the filter
 * «все / в игре / исключённые». A tap opens the card of a member (PL-30); opening another member's card is the event «просмотр профиля».
 * Outside a room (the editor, a passage played alone) the block says where the cards come from.
 */
export function ParticipantsContent({ block, css }: { block: Of<'participants'>; css: BlockCss }): ReactNode {
  const ctx = useRenderContext();
  const p = block.props;
  const [filter, setFilter] = useState<Filter>(p.filter);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => setFilter(p.filter), [p.filter]);
  const room = ctx.room;
  const live = ctx.mode === 'player' && room !== undefined;
  const members = room?.members ?? [];
  const shown = filterMembers(members, filter, p.showService);
  const inGame = members.filter((m) => m.status === 'IN_GAME' && (p.showService || !m.isService));
  const online = inGame.filter((m) => !m.isService && m.presence === 'online').length;
  const muted = cssColor({ token: 'muted', alpha: 1 }, ctx.tokens);
  const line = cssColor({ token: 'muted', alpha: 0.35 }, ctx.tokens);
  const card = cssColor({ token: 'surface', alpha: 1 }, ctx.tokens);
  const accent = cssColor({ token: 'primary', alpha: 1 }, ctx.tokens);
  const openedMember = opened ? members.find((m) => m.id === opened) : undefined;

  const open = (m: RoomMemberCard) => {
    setOpened(m.id);
    if (m.id !== room?.meId) room?.openCard?.(m.id);
  };

  return (
    <div className="bk-participants" role="region" aria-label={block.a11y.label ?? block.name} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: u(8), overflow: 'hidden', ...css.content, ...css.text }}>
      {p.showCounter && (
        <div className="bk-participants-count" role="status" aria-live="polite" style={{ fontWeight: 700 }}>
          {`${inGame.length} ${pluralRu(inGame.length, ['участник', 'участника', 'участников'])}`}
          {room && <span style={{ fontWeight: 400, color: muted }}>{` · в сети ${online}`}</span>}
        </div>
      )}
      {p.showFilter && (
        <div className="bk-participants-filter" role="group" aria-label="Кого показать" style={{ display: 'flex', gap: u(6), flexWrap: 'wrap' }}>
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              disabled={!live}
              onClick={() => setFilter(value)}
              style={{ font: 'inherit', fontSize: '0.85em', padding: `${u(4)} ${u(10)}`, borderRadius: u(999), border: `${u(1)} solid ${filter === value ? accent : line}`, background: filter === value ? accent : 'transparent', color: filter === value ? '#FFFFFF' : 'inherit', cursor: live ? 'pointer' : 'default' }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {!room ? (
        <p className="bk-participants-empty" style={{ margin: 0, color: muted }}>
          Здесь появятся карточки участников, когда организатор начнёт совместную игру.
        </p>
      ) : shown.length === 0 ? (
        <p className="bk-participants-empty" style={{ margin: 0, color: muted }}>
          {filter === 'excluded' ? 'Никого не исключили.' : 'Пока никого нет.'}
        </p>
      ) : (
        <ul className="bk-participants-list" data-layout={p.layout} style={{ listStyle: 'none', margin: 0, padding: 0, overflowY: 'auto', display: 'grid', gap: u(8), gridTemplateColumns: p.layout === 'grid' ? `repeat(auto-fill, minmax(${u(96)}, 1fr))` : '1fr', alignContent: 'start' }}>
          {shown.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                className="bk-member-card"
                data-member-id={m.id}
                data-service={m.isService ? 'true' : undefined}
                data-presence={m.presence}
                disabled={!live}
                onClick={() => open(m)}
                aria-label={`${m.name}${m.id === room.meId ? ' (вы)' : ''}, ${memberStatusText(m)}`}
                style={{
                  font: 'inherit',
                  color: 'inherit',
                  width: '100%',
                  display: 'flex',
                  flexDirection: p.layout === 'grid' ? 'column' : 'row',
                  alignItems: 'center',
                  gap: u(6),
                  padding: u(8),
                  borderRadius: u(12),
                  border: `${u(1)} solid ${m.id === room.meId ? accent : line}`,
                  background: m.isService ? cssColor({ token: 'muted', alpha: 0.18 }, ctx.tokens) : card,
                  filter: m.isService ? 'grayscale(1)' : undefined,
                  opacity: m.status === 'IN_GAME' ? 1 : 0.6,
                  cursor: live ? 'pointer' : 'default',
                  textAlign: p.layout === 'grid' ? 'center' : 'left',
                }}
              >
                <span style={{ position: 'relative', display: 'inline-flex' }}>
                  <Avatar member={m} size={p.layout === 'grid' ? 48 : 36} />
                  {!m.isService && m.presence === 'online' && m.status === 'IN_GAME' && (
                    <span aria-hidden className="bk-member-online" style={{ position: 'absolute', right: 0, bottom: 0, width: u(12), height: u(12), borderRadius: '50%', background: cssColor({ token: 'success', alpha: 1 }, ctx.tokens), border: `${u(2)} solid ${card}` }} />
                  )}
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, maxWidth: '100%' }}>
                  <span className="bk-member-name" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.name}
                  </span>
                  <span className="bk-member-status" style={{ fontSize: '0.75em', color: muted }}>
                    {memberStatusText(m)}
                  </span>
                  {live && room?.roles?.[m.id] && (
                    <span className="bk-member-role" style={{ fontSize: '0.75em', color: accent, fontWeight: 600 }}>
                      {`Роль: ${room.roles[m.id]!.name}`}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {live && openedMember && room && <MemberCardDialog member={openedMember} mine={openedMember.id === room.meId} startedAt={room.startedAt} onClose={() => setOpened(null)} />}
    </div>
  );
}

/**
 * PL-30 · the card of a member: the photo or the initials, the name, «в игре с …» or «создан …», the state. A member changes the photo on
 * the own card: the file goes through the usual upload of media with its checks; until it is checked the initials stay.
 */
function MemberCardDialog({ member, mine, startedAt, onClose }: { member: RoomMemberCard; mine: boolean; startedAt: string; onClose: () => void }): ReactNode {
  const ctx = useRenderContext();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const change = ctx.room?.changeAvatar;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // The dialog lives in the top layer: the scale of the artboard does not shrink or move it.
    if (typeof d.showModal === 'function' && !d.open) d.showModal();
    else d.setAttribute('open', '');
  }, []);
  const send = async (file: File | null) => {
    if (!change) return;
    setBusy(true);
    setMessage(null);
    const problem = await change(file);
    setBusy(false);
    setMessage(problem ?? (file ? 'Фото загружено. Оно появится у всех после проверки.' : 'Фото убрано.'));
  };
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void send(file);
  };
  const surface = cssColor({ token: 'surface', alpha: 1 }, ctx.tokens);
  const text = cssColor({ token: 'text', alpha: 1 }, ctx.tokens);
  const muted = cssColor({ token: 'muted', alpha: 1 }, ctx.tokens);
  const accent = cssColor({ token: 'primary', alpha: 1 }, ctx.tokens);
  const button: CSSProperties = { font: 'inherit', fontSize: 15, padding: '8px 14px', borderRadius: 10, border: `1px solid ${accent}`, background: 'transparent', color: accent, cursor: 'pointer' };
  return (
    <dialog
      ref={ref}
      className="bk-member-dialog"
      aria-label={`Карточка участника «${member.name}»`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ border: 'none', borderRadius: 18, padding: 20, width: 'min(320px, calc(100vw - 32px))', background: surface, color: text, fontFamily: 'inherit', textAlign: 'center' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, ['--u' as string]: '1px' }}>
        <Avatar member={member} size={96} />
        <strong style={{ fontSize: 20, overflowWrap: 'anywhere' }}>{member.name}</strong>
        <span className="bk-member-dialog-status" style={{ color: muted, fontSize: 14 }}>
          {memberStatusText(member)}
        </span>
        <span className="bk-member-dialog-time" style={{ color: muted, fontSize: 14 }}>
          {joinedText(member, startedAt)}
        </span>
        {ctx.room?.roles?.[member.id] && (
          <span className="bk-member-dialog-role" style={{ fontSize: 14 }}>
            <strong>{`Роль: ${ctx.room.roles[member.id]!.name}`}</strong>
            {ctx.room.roles[member.id]!.description !== '' && <span style={{ display: 'block', color: muted }}>{ctx.room.roles[member.id]!.description}</span>}
          </span>
        )}
        {mine && change && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 4 }}>
            <label style={{ ...button, opacity: busy ? 0.6 : 1 }}>
              {member.avatarUrl ? 'Сменить фото' : 'Загрузить фото'}
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={picked} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
            </label>
            {member.avatarUrl && (
              <button type="button" disabled={busy} style={button} onClick={() => void send(null)}>
                Убрать фото
              </button>
            )}
          </div>
        )}
        {message && (
          <p role="status" style={{ margin: 0, fontSize: 14 }}>
            {message}
          </p>
        )}
        <button type="button" autoFocus style={{ ...button, background: accent, color: '#FFFFFF', marginTop: 8 }} onClick={onClose}>
          Закрыть
        </button>
      </div>
    </dialog>
  );
}
