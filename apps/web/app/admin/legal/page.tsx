'use client';
import { useState } from 'react';
import { api } from '../../../lib/api-browser';
import { Badge, Field, Notice, css, useAction, useLoad } from '../../../components/admin/ui';
import { useMe } from '../../../components/admin/AdminShell';
import { CASE_STATUS, CLAIM_STATUS, dateTime, remainingText } from '../../../lib/admin/format';

interface Claim {
  id: string;
  status: string;
  claimant: { name?: string; kind?: string; email?: string; phone?: string; document?: string; address?: string; representative?: string };
  objectDescription: string;
  urls: string[];
  projectId: string | null;
  receivedAt: string;
  remainingMs: number;
  overdue: boolean;
  open: boolean;
  strikes: number;
  resolution: string | null;
  clarifyRequestedAt: string | null;
  waitingForClaimant?: boolean;
}

interface Authority {
  id: string;
  source: string;
  number: string;
  subject: string;
  receivedAt: string;
  status: string;
  remainingMs: number;
  overdue: boolean;
  actions: Array<{ at: string; action: string }>;
}

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function ClaimCard({ c, onDone }: { c: Claim; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [mediaId, setMediaId] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  return (
    <article style={css.card} aria-label={`Заявление от ${c.claimant.name ?? ''}`} data-testid="claim">
      <div style={css.row}>
        <strong>{c.claimant.name}</strong>
        <Badge color={c.open ? (c.overdue ? '#dc2626' : '#d97706') : '#6b665d'}>{CLAIM_STATUS[c.status] ?? c.status}</Badge>
        {c.open && c.waitingForClaimant ? <span style={css.muted}>ждём уточнений от заявителя: {remainingText(c.remainingMs)}</span> : null}
        {c.open && !c.waitingForClaimant ? <span style={{ color: c.overdue ? '#dc2626' : 'inherit', fontWeight: 600 }}>{remainingText(c.remainingMs)}</span> : null}
        {c.strikes > 0 ? <span style={css.muted}>снятий по этой сборке: {c.strikes}</span> : null}
      </div>
      <p style={css.muted}>
        {[c.claimant.kind === 'ORG' ? 'организация' : c.claimant.kind === 'PERSON' ? 'человек' : '', c.claimant.email, c.claimant.phone, c.claimant.document, c.claimant.address, c.claimant.representative ? `представитель: ${c.claimant.representative}` : ''].filter(Boolean).join(' · ')}
      </p>
      <p style={{ margin: '6px 0' }}>{c.objectDescription}</p>
      <p style={css.muted}>{c.urls.join(' · ')}{c.projectId ? ` · сборка ${c.projectId}` : ''} · получено {dateTime(c.receivedAt)}</p>
      {c.resolution ? <p style={css.muted}>Ответ: {c.resolution}</p> : null}
      {c.open ? (
        <>
          <Notice error={error} ok={ok} />
          <Field label="Комментарий (обязателен для решения)">
            <textarea style={{ ...css.input, minHeight: 50 }} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field label="Файл, который снимается (если снимается файл, а не вся сборка)">
            <input style={css.input} value={mediaId} onChange={(e) => setMediaId(e.target.value)} />
          </Field>
          <div style={{ ...css.row, marginTop: 8 }}>
            {c.status === 'NEW' && !c.clarifyRequestedAt ? (
              <button type="button" style={css.btnLight} disabled={busy} onClick={() => void run(() => api(`/admin/copyright-claims/${c.id}/clarify`, { method: 'POST' }), 'Уточнение запрошено')}>Запросить уточнение (один раз)</button>
            ) : null}
            {c.status === 'CLARIFY_REQUESTED' ? (
              <button type="button" style={css.btnLight} disabled={busy} onClick={() => void run(() => api(`/admin/copyright-claims/${c.id}/clarified`, { method: 'POST' }), 'Уточнения получены: 24 часа на решение отсчитываются заново')}>Уточнения получены</button>
            ) : null}
            <button type="button" style={css.btnDanger} disabled={busy} onClick={() => void run(() => api(`/admin/copyright-claims/${c.id}/resolve`, { method: 'POST', body: { outcome: 'REMOVED', note, ...(mediaId ? { mediaId } : {}) } }), 'Материал снят')}>Снять материал</button>
            <button type="button" style={css.btnLight} disabled={busy} onClick={() => void run(() => api(`/admin/copyright-claims/${c.id}/resolve`, { method: 'POST', body: { outcome: 'REJECTED_WITH_PROOF', note } }), 'Ответ с доказательствами записан')}>Ответить с доказательствами</button>
          </div>
        </>
      ) : null}
    </article>
  );
}

interface DataRequest {
  id: string;
  kind: string;
  subjectContact: string;
  projectId: string | null;
  details: string;
  status: string;
  receivedAt: string;
  dueAt: string;
  remainingMs: number;
  overdue: boolean;
  resolution: string | null;
  extendedAt: string | null;
  extensionReason: string | null;
  confirmUserId: string | null;
  confirmRequestedAt: string | null;
  confirmedAt: string | null;
}

const DATA_KIND: Record<string, string> = { ACCESS: 'Узнать о своих данных', DELETE: 'Удалить данные', WITHDRAW: 'Отозвать согласие' };

interface Match {
  id: string;
  displayName: string;
  email: string | null;
  status: string;
  deletedAt: string | null;
  legalHold: boolean;
  createdAt: string;
}

/** P8.5 · кто найден по контакту из запроса: выгрузить его данные файлом или удалить (удаление — в два нажатия). */
function MatchList({ requestId, confirmation, onDone }: { requestId: string; confirmation: { userId: string | null; askedAt: string | null; confirmedAt: string | null }; onDone: () => void }) {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [confirm, setConfirm] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  // Review P11.7-1, В-5: the account confirms the request itself before its data is exported or deleted.
  const ask = (userId: string) => run(() => api(`/admin/data-requests/${requestId}/ask-confirm`, { method: 'POST', body: { userId } }), 'Человеку отправлена просьба подтвердить запрос в его кабинете');
  const find = () => run(async () => setMatches(await api<Match[]>(`/admin/data-requests/${requestId}/matches`)), 'Поиск выполнен');
  const download = (userId: string) =>
    run(async () => {
      const dump = await api<unknown>(`/admin/data-requests/${requestId}/export`, { method: 'POST', body: { userId } });
      const url = URL.createObjectURL(new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `dannye-${userId}.json`;
      a.click();
      URL.revokeObjectURL(url);
    }, 'Файл с данными скачан');
  const remove = (userId: string) =>
    run(async () => {
      await api(`/admin/data-requests/${requestId}/delete`, { method: 'POST', body: { userId } });
      setConfirm('');
      setMatches(await api<Match[]>(`/admin/data-requests/${requestId}/matches`));
    }, 'Данные удалены');
  return (
    <div style={{ marginTop: 8 }}>
      <button type="button" style={css.btnLight} disabled={busy} onClick={() => void find()}>Найти человека по контакту</button>
      <Notice error={error} ok={ok} />
      {matches?.length === 0 ? <p style={css.muted}>По этому контакту никого не найдено.</p> : null}
      {matches?.map((m) => (
        <div key={m.id} style={{ ...css.row, marginTop: 6 }} data-testid="data-match">
          <span>
            <strong>{m.displayName}</strong> · {m.email ?? 'почты нет'} · с {dateTime(m.createdAt)}
            {m.deletedAt ? ' · уже удалён' : ''}{m.legalHold ? ' · юридический холд' : ''}
          </span>
          {confirmation.userId === m.id && confirmation.confirmedAt ? (
            <Badge color="#16a34a">Подтверждено человеком {dateTime(confirmation.confirmedAt)}</Badge>
          ) : (
            <>
              {confirmation.userId === m.id && confirmation.askedAt ? <span style={css.muted}>Ждём подтверждения с {dateTime(confirmation.askedAt)}</span> : null}
              <button type="button" style={css.btnLight} disabled={busy} onClick={() => void ask(m.id)} data-testid="data-ask-confirm">
                {confirmation.userId === m.id ? 'Попросить ещё раз' : 'Попросить подтверждение'}
              </button>
            </>
          )}
          {confirmation.userId === m.id && confirmation.confirmedAt ? <button type="button" style={css.btnLight} disabled={busy} onClick={() => void download(m.id)}>Выгрузить данные</button> : null}
          {confirmation.userId === m.id && confirmation.confirmedAt && !m.deletedAt && !m.legalHold ? (
            confirm === m.id ? (
              <button type="button" style={css.btnDanger} disabled={busy} onClick={() => void remove(m.id)}>Да, удалить данные</button>
            ) : (
              <button type="button" style={css.btnDanger} disabled={busy} onClick={() => setConfirm(m.id)}>Удалить данные</button>
            )
          ) : null}
        </div>
      ))}
    </div>
  );
}

interface ParticipantMatch {
  projectId: string;
  projectTitle: string;
  sessions: number;
  legalHold: boolean;
}

/**
 * 05-LEGAL §4 п. 5 · ADR-131 · the request may come from a participant of somebody's project: their answers are found by the contact,
 * the request goes to the creator (the operator), and on the creator's word or by the law the answers are deleted (two clicks).
 */
function ParticipantList({ requestId }: { requestId: string }) {
  const [found, setFound] = useState<ParticipantMatch[] | null>(null);
  const [confirm, setConfirm] = useState('');
  const { busy, error, ok, run } = useAction();
  const load = async () => setFound(await api<ParticipantMatch[]>(`/admin/data-requests/${requestId}/participants`));
  const find = () => run(load, 'Поиск выполнен');
  const forward = (projectId: string) => run(async () => { await api(`/admin/data-requests/${requestId}/forward`, { method: 'POST', body: { projectId } }); }, 'Запрос отправлен создателю сборки');
  const remove = (projectId: string) =>
    run(async () => {
      await api(`/admin/data-requests/${requestId}/delete-participant`, { method: 'POST', body: { projectId } });
      setConfirm('');
      await load();
    }, 'Ответы участника удалены');
  return (
    <div style={{ marginTop: 8 }}>
      <button type="button" style={css.btnLight} disabled={busy} onClick={() => void find()}>Найти ответы участника в сборках</button>
      <Notice error={error} ok={ok} />
      {found?.length === 0 ? <p style={css.muted}>В ответах сборок этот контакт не встречается.</p> : null}
      {found?.map((m) => (
        <div key={m.projectId} style={{ ...css.row, marginTop: 6 }} data-testid="participant-match">
          <span>
            <strong>«{m.projectTitle}»</strong> · прохождений: {m.sessions}{m.legalHold ? ' · юридический холд' : ''}
          </span>
          <button type="button" style={css.btnLight} disabled={busy} onClick={() => void forward(m.projectId)}>Передать запрос создателю</button>
          {!m.legalHold ? (
            confirm === m.projectId ? (
              <button type="button" style={css.btnDanger} disabled={busy} onClick={() => void remove(m.projectId)}>Да, удалить ответы</button>
            ) : (
              <button type="button" style={css.btnDanger} disabled={busy} onClick={() => setConfirm(m.projectId)}>Удалить ответы участника</button>
            )
          ) : null}
        </div>
      ))}
    </div>
  );
}

function DataRequestCard({ r, onDone }: { r: DataRequest; onDone: () => void }) {
  const [text, setText] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  const open = r.status !== 'CLOSED';
  return (
    <article style={css.card} aria-label={`Запрос ${r.id}`} data-testid="data-request">
      <div style={css.row}>
        <strong>{DATA_KIND[r.kind] ?? r.kind}</strong>
        <Badge color={!open ? '#6b665d' : r.overdue ? '#dc2626' : '#d97706'}>{CASE_STATUS[r.status] ?? r.status}</Badge>
        {open ? <span style={{ color: r.overdue ? '#dc2626' : 'inherit', fontWeight: 600 }}>{remainingText(r.remainingMs)}</span> : null}
      </div>
      <p style={{ margin: '6px 0' }}>{r.details}</p>
      <p style={css.muted}>
        {r.subjectContact}{r.projectId ? ` · сборка ${r.projectId}` : ''} · получен {dateTime(r.receivedAt)} · ответить до {dateTime(r.dueAt)}
      </p>
      {r.extendedAt ? <p style={css.muted}>Срок продлён {dateTime(r.extendedAt)}: {r.extensionReason}</p> : null}
      {r.resolution ? <p style={css.muted}>Ответ: {r.resolution}</p> : null}
      {open ? <MatchList requestId={r.id} confirmation={{ userId: r.confirmUserId, askedAt: r.confirmRequestedAt, confirmedAt: r.confirmedAt }} onDone={onDone} /> : null}
      {open ? <ParticipantList requestId={r.id} /> : null}
      {open ? (
        <>
          <Notice error={error} ok={ok} />
          <Field label="Что отвечено человеку — или причина продления срока">
            <textarea style={{ ...css.input, minHeight: 50 }} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <div style={css.row}>
            <button type="button" style={css.btn} disabled={busy} onClick={() => void run(() => api(`/admin/data-requests/${r.id}/close`, { method: 'POST', body: { resolution: text } }), 'Запрос закрыт')}>Закрыть с ответом</button>
            {!r.extendedAt ? (
              <button type="button" style={css.btnLight} disabled={busy} onClick={() => void run(() => api(`/admin/data-requests/${r.id}/extend`, { method: 'POST', body: { reason: text } }), 'Срок продлён на 5 рабочих дней')}>Продлить на 5 рабочих дней</button>
            ) : null}
          </div>
        </>
      ) : null}
    </article>
  );
}

function AuthorityCard({ r, onDone }: { r: Authority; onDone: () => void }) {
  const [text, setText] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  return (
    <article style={css.card} aria-label={`Требование ${r.number}`} data-testid="authority">
      <div style={css.row}>
        <strong>{r.source} · № {r.number}</strong>
        <Badge color={r.status === 'CLOSED' ? '#6b665d' : r.overdue ? '#dc2626' : '#d97706'}>{CASE_STATUS[r.status] ?? r.status}</Badge>
        {r.status !== 'CLOSED' ? <span style={{ color: r.overdue ? '#dc2626' : 'inherit', fontWeight: 600 }}>{remainingText(r.remainingMs)}</span> : null}
      </div>
      <p style={{ margin: '6px 0' }}>{r.subject}</p>
      {r.actions.length > 0 ? <ul style={{ paddingLeft: 18 }}>{r.actions.map((a, i) => <li key={i}>{dateTime(a.at)} — {a.action}</li>)}</ul> : <p style={css.muted}>Действий пока нет.</p>}
      {r.status !== 'CLOSED' ? (
        <>
          <Notice error={error} ok={ok} />
          <div style={{ ...css.row, alignItems: 'flex-end' }}>
            <Field label="Что сделано">
              <input style={css.input} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <button type="button" style={css.btnLight} disabled={busy} onClick={() => void run(() => api(`/admin/authority-requests/${r.id}/actions`, { method: 'POST', body: { action: text } }), 'Записано').then((done) => done && setText(''))}>Записать действие</button>
            <button type="button" style={css.btn} disabled={busy} onClick={() => void run(() => api(`/admin/authority-requests/${r.id}/close`, { method: 'POST' }), 'Требование закрыто')}>Закрыть</button>
          </div>
        </>
      ) : null}
    </article>
  );
}

/** AD-04 · registers of the notices of copyright holders (24 hours) and of the requests of state bodies. */
export default function LegalPage() {
  const claims = useLoad(() => api<Claim[]>('/admin/copyright-claims'));
  const authority = useLoad(() => api<Authority[]>('/admin/authority-requests'));
  // Review P11.7-1, В-5: requests about personal data are handled by administrators only, not by moderators of content.
  const me = useMe();
  const dataRequests = useLoad(() => (me.role === 'ADMIN' ? api<DataRequest[]>('/admin/data-requests') : Promise.resolve(null)), [me.role]);
  const [claim, setClaim] = useState({ claimant: '', objectDescription: '', urls: '', statement: '', projectId: '' });
  const [req, setReq] = useState({ source: '', number: '', subject: '', receivedAt: toLocalInput(new Date()), dueAt: toLocalInput(new Date(Date.now() + 24 * 3_600_000)) });
  const addClaim = useAction(claims.reload);
  const addReq = useAction(authority.reload);

  return (
    <main style={css.page}>
      <h1 style={css.h1}>Заявления правообладателей</h1>
      {claims.error ? <p role="alert" style={css.error}>{claims.error}</p> : null}
      {claims.data?.length === 0 ? <p style={css.muted}>Заявлений нет.</p> : null}
      {claims.data?.map((c) => <ClaimCard key={c.id} c={c} onDone={claims.reload} />)}
      <form
        aria-label="Записать заявление"
        style={css.card}
        onSubmit={(e) => {
          e.preventDefault();
          void addClaim.run(() => api('/admin/copyright-claims', { method: 'POST', body: { ...claim, urls: claim.urls.split('\n'), projectId: claim.projectId || undefined } }), 'Заявление записано, срок — 24 часа').then((done) => done && setClaim({ claimant: '', objectDescription: '', urls: '', statement: '', projectId: '' }));
        }}
      >
        <strong>Записать заявление</strong>
        <Notice error={addClaim.error} ok={addClaim.ok} />
        <div style={css.row}>
          <Field label="Кто обращается"><input style={css.input} value={claim.claimant} onChange={(e) => setClaim({ ...claim, claimant: e.target.value })} required /></Field>
          <Field label="Сборка (идентификатор)"><input style={css.input} value={claim.projectId} onChange={(e) => setClaim({ ...claim, projectId: e.target.value })} /></Field>
        </div>
        <Field label="Что защищается"><textarea style={{ ...css.input, minHeight: 50 }} value={claim.objectDescription} onChange={(e) => setClaim({ ...claim, objectDescription: e.target.value })} required /></Field>
        <Field label="Ссылки на спорный материал, по одной в строке"><textarea style={{ ...css.input, minHeight: 50 }} value={claim.urls} onChange={(e) => setClaim({ ...claim, urls: e.target.value })} required /></Field>
        <Field label="Заявление"><textarea style={{ ...css.input, minHeight: 50 }} value={claim.statement} onChange={(e) => setClaim({ ...claim, statement: e.target.value })} required /></Field>
        <p><button type="submit" style={css.btn} disabled={addClaim.busy}>Записать</button></p>
      </form>

      <h1 style={{ ...css.h1, marginTop: 36 }}>Требования государственных органов</h1>
      {authority.error ? <p role="alert" style={css.error}>{authority.error}</p> : null}
      {authority.data?.length === 0 ? <p style={css.muted}>Требований нет.</p> : null}
      {authority.data?.map((r) => <AuthorityCard key={r.id} r={r} onDone={authority.reload} />)}
      <form
        aria-label="Записать требование"
        style={css.card}
        onSubmit={(e) => {
          e.preventDefault();
          void addReq.run(() => api('/admin/authority-requests', { method: 'POST', body: { ...req, receivedAt: new Date(req.receivedAt).toISOString(), dueAt: new Date(req.dueAt).toISOString() } }), 'Требование записано').then((done) => done && setReq({ ...req, source: '', number: '', subject: '' }));
        }}
      >
        <strong>Записать требование</strong>
        <Notice error={addReq.error} ok={addReq.ok} />
        <div style={css.row}>
          <Field label="Кто обратился"><input style={css.input} value={req.source} onChange={(e) => setReq({ ...req, source: e.target.value })} required /></Field>
          <Field label="Номер"><input style={css.input} value={req.number} onChange={(e) => setReq({ ...req, number: e.target.value })} required /></Field>
        </div>
        <Field label="Суть требования"><textarea style={{ ...css.input, minHeight: 50 }} value={req.subject} onChange={(e) => setReq({ ...req, subject: e.target.value })} required /></Field>
        <div style={css.row}>
          <Field label="Получено"><input type="datetime-local" style={css.input} value={req.receivedAt} onChange={(e) => setReq({ ...req, receivedAt: e.target.value })} required /></Field>
          <Field label="Срок исполнения"><input type="datetime-local" style={css.input} value={req.dueAt} onChange={(e) => setReq({ ...req, dueAt: e.target.value })} required /></Field>
        </div>
        <p><button type="submit" style={css.btn} disabled={addReq.busy}>Записать</button></p>
      </form>
      {me.role === 'ADMIN' ? (
        <>
          <h1 style={{ ...css.h1, marginTop: 36 }}>Запросы людей о персональных данных</h1>
          <p style={css.muted}>Приходят с формы «Запрос о персональных данных». Срок ответа — 10 рабочих дней, один раз его можно продлить на 5 с объяснением причины.</p>
          {dataRequests.error ? <p role="alert" style={css.error}>{dataRequests.error}</p> : null}
          {dataRequests.data?.length === 0 ? <p style={css.muted}>Запросов нет.</p> : null}
          {dataRequests.data?.map((r) => <DataRequestCard key={r.id} r={r} onDone={dataRequests.reload} />)}
        </>
      ) : null}
    </main>
  );
}
