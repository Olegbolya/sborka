'use client';
import { QrDesigner } from '../../../../components/cabinet/QrDesigner';
import { Fragment, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ModerationNotice } from '../../../../components/admin/ModerationNotice';
import { PassOffer } from '../../../../components/billing/PassOffer';
import { AnalyticsTab } from '../../../../components/cabinet/AnalyticsTab';
import { BoardTab } from '../../../../components/cabinet/BoardTab';
import { RoomsTab } from '../../../../components/cabinet/RoomsTab';
import { CabinetHeader } from '../../../../components/cabinet/CabinetHeader';
import { WebhookCard } from '../../../../components/cabinet/WebhookCard';
import { AgeRatingPicker } from '../../../../components/shared/AgeRatingPicker';

type Tab = 'responses' | 'analytics' | 'board' | 'game' | 'access' | 'settings' | 'export' | 'operator';

interface ProjectDetail {
  id: string;
  title: string;
  slug: string;
  status: string;
  starts: number;
  completions: number;
  settings: ProjectSettings;
  updatedAt: string;
  createdAt: string;
}

interface ProjectSettings {
  maxStarts?: number | null;
  maxCompletions?: number | null;
  scheduledOpenAt?: string | null;
  scheduledCloseAt?: string | null;
  /** What is typed to set a new password (`''` removes it); the server keeps only a hash and says `hasPassword`. */
  password?: string;
  hasPassword?: boolean;
  age18?: boolean | null;
  ageRating?: number | null;
  singleAttempt?: boolean | null;
  restartOnReload?: boolean | null;
  showBack?: boolean | null;
  closedText?: string | null;
}

interface ResponseSummary {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  deviceType: string;
  score: number | null;
  resultKey: string | null;
  accessPointId: string | null;
  viewedAt: string | null;
}

/** D-04 · a row of the table: answers and saved variables by columns, and where the participant came from. */
interface ResponseRow extends ResponseSummary {
  sourceLabel: string;
  cells: Record<string, string>;
}

interface AnswerColumn {
  key: string;
  title: string;
  /** RN-02 · the values were worked out on the participant's device. */
  deviceReported: boolean;
}

interface ResponsesPage {
  items: ResponseRow[];
  nextCursor: string | null;
  columns: AnswerColumn[];
  sources: Array<{ id: string; label: string; kind: 'LINK' | 'QR' }>;
}

interface ExportJob {
  id: string;
  format: 'csv' | 'xlsx';
  status: 'PENDING' | 'RUNNING' | 'READY' | 'FAILED';
  rows: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

interface Answer {
  id: string;
  blockId: string | null;
  variableId: string | null;
  value: unknown;
  /** D-04: what the answer is about and the answer as a person reads it. */
  label?: string;
  shown?: string;
  answeredAt: string;
  /** RN-02: the value of a game was worked out on the participant's device. */
  deviceReported?: boolean;
}

interface ResponseDetail extends ResponseSummary {
  answers: Answer[];
  /** The screens the participant went through, in order. */
  path?: string[];
  source?: { kind: 'LINK' | 'QR'; label: string };
}

interface PointStats {
  opens: number;
  starts: number;
  completions: number;
  byDay: Array<{ day: string; opens: number; starts: number; completions: number }>;
}

interface AccessPoint {
  id: string;
  code: string;
  label: string | null;
  active: boolean;
  url: string;
  createdAt: string;
}

const CSRF = { 'X-Blokum-CSRF': '1', 'Content-Type': 'application/json' };
const CSRF_ONLY = { 'X-Blokum-CSRF': '1' };

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, { credentials: 'include', ...init });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: 'Ошибка сервера' })) as { message?: string; error?: { message?: string } };
    throw new Error(body.error?.message ?? body.message ?? `Ошибка ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** PL-09 · the age category is always at hand on the page of the work: one click saves it (the same choice is in «Настройки доступа»). */
function AgeRatingCard({ projectId, rating, onSaved, setError }: { projectId: string; rating: number | null | undefined; onSaved: (rating: number) => void; setError: (e: string) => void }) {
  const [busy, setBusy] = useState(false);
  const missing = rating === undefined || rating === null;
  const pick = async (next: 0 | 6 | 12 | 16 | 18): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/projects/${projectId}/access-settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Blokum-CSRF': '1' }, body: JSON.stringify({ ageRating: next }) });
      onSaved(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section data-testid="age-rating-card" style={{ border: `1px solid ${missing ? 'var(--accent, #e4572e)' : 'color-mix(in srgb, var(--fg) 15%, transparent)'}`, borderRadius: 12, padding: 14, margin: '0 0 16px', background: missing ? 'color-mix(in srgb, var(--accent, #e4572e) 8%, var(--bg))' : 'transparent', color: 'var(--fg)' }}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>Возрастная категория{missing ? ' — не выбрана, без неё сборку не опубликовать' : ''}</div>
      <AgeRatingPicker value={rating} disabled={busy} onPick={(r) => void pick(r)} />
    </section>
  );
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} с`;
  return `${Math.floor(s / 60)} мин ${s % 60} с`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const STATUS_RESPONSE: Record<string, string> = {
  IN_PROGRESS: 'В процессе',
  COMPLETED: 'Завершено',
  ABANDONED: 'Прервано',
  REJECTED: 'Отклонено',
};

const DEVICE: Record<string, string> = {
  PHONE: 'Телефон',
  TABLET: 'Планшет',
  DESKTOP: 'Компьютер',
  UNKNOWN: 'Не определено',
};

const STATUS_PROJECT: Record<string, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликована',
  CLOSED: 'Закрыта',
  BLOCKED: 'Заблокирована',
};

const s = {
  wrap: { minHeight: '100dvh', padding: '32px 16px', maxWidth: 1000, margin: '0 auto' },
  nav: { fontSize: 14, marginBottom: 24, display: 'flex', gap: 12, alignItems: 'center', color: 'var(--muted)' },
  heading: { fontSize: 'clamp(18px, 3vw, 26px)', lineHeight: 1.2, margin: '0 0 4px', letterSpacing: '-0.02em' },
  subHeading: { fontSize: 13, color: 'var(--muted)', margin: '0 0 24px' },
  tabs: { display: 'flex', flexWrap: 'wrap' as const, gap: 2, marginBottom: 24, borderBottom: '2px solid var(--border, #eee)' },
  tab: (active: boolean) => ({
    padding: '10px 18px', fontSize: 14, fontWeight: active ? 600 : 400,
    border: 'none', cursor: 'pointer', background: 'transparent', color: active ? 'var(--accent)' : 'var(--muted)',
    borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent', marginBottom: -2,
  }),
  btn: { padding: '9px 18px', fontSize: 14, fontWeight: 600, borderRadius: 8, border: 'none', cursor: 'pointer', background: 'var(--accent)', color: '#fff' },
  btnSm: { padding: '5px 10px', fontSize: 12, fontWeight: 600, borderRadius: 6, border: 'none', cursor: 'pointer', background: 'var(--accent)', color: '#fff' },
  btnSecondary: { padding: '5px 10px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border, #ddd)', cursor: 'pointer', background: 'transparent', color: 'inherit' },
  btnDanger: { padding: '5px 10px', fontSize: 12, borderRadius: 6, border: '1px solid #dc2626', cursor: 'pointer', background: 'transparent', color: '#dc2626' },
  error: { padding: '10px 14px', borderRadius: 8, background: '#fff5f5', color: '#dc2626', fontSize: 14, marginBottom: 14 },
  empty: { textAlign: 'center' as const, padding: '32px 0', color: 'var(--muted)', fontSize: 14 },
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: 13 },
  th: { textAlign: 'left' as const, padding: '8px 10px', fontWeight: 600, color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' as const, letterSpacing: '0.06em', borderBottom: '1px solid var(--border, #eee)' },
  td: { padding: '8px 10px', borderBottom: '1px solid var(--border, #f5f5f5)', verticalAlign: 'top' as const },
  form: { display: 'grid', gap: 16, maxWidth: 480 },
  label: { fontSize: 14, fontWeight: 600, display: 'block', marginBottom: 4 },
  inputFull: { width: '100%', padding: '8px 12px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', boxSizing: 'border-box' as const },
  textarea: { width: '100%', padding: '8px 12px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', resize: 'vertical' as const, minHeight: 80, boxSizing: 'border-box' as const },
  hint: { fontSize: 12, color: 'var(--muted)', marginTop: 4 },
  apCard: { padding: '12px 16px', borderRadius: 8, border: '1px solid var(--border, #eee)', marginBottom: 8 },
  apRow: { display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' as const },
  apInfo: { flex: '1 1 200px', minWidth: 0 },
  code: { fontFamily: 'monospace', fontSize: 13, background: 'var(--bg)', padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border, #eee)' },
  exportBox: { display: 'flex', flexDirection: 'column' as const, gap: 12, maxWidth: 400 },
  exportBtn: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderRadius: 10, border: '1px solid var(--border, #eee)', textDecoration: 'none', color: 'inherit', fontSize: 14, fontWeight: 600 },
  qrRow: { display: 'flex', gap: 6, flexWrap: 'wrap' as const, marginTop: 8 },
};

function ResponseCard({ detail }: { detail: ResponseDetail }) {
  return (
    <div style={{ fontSize: 13 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 24px', marginBottom: 12, color: 'var(--muted)' }}>
        <span>Начало: {formatDate(detail.startedAt)}</span>
        <span>Завершение: {detail.completedAt ? formatDate(detail.completedAt) : '—'}</span>
        <span>Длительность: {formatDuration(detail.durationMs)}</span>
        <span>Устройство: {DEVICE[detail.deviceType] ?? detail.deviceType}</span>
        {detail.source && <span data-testid="response-source">Источник: {detail.source.kind === 'QR' ? `QR-код · ${detail.source.label}` : detail.source.label}</span>}
        {detail.path && detail.path.length > 0 && <span data-testid="response-path">Пройденные экраны: {detail.path.join(' → ')}</span>}
      </div>
      {detail.answers.length === 0 ? (
        <p style={{ margin: 0, color: 'var(--muted)', fontStyle: 'italic' }}>Ответов нет</p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' as const }}>
          <thead>
            <tr>
              <th style={{ ...s.th, fontSize: 11 }}>Блок / переменная</th>
              <th style={{ ...s.th, fontSize: 11 }}>Ответ</th>
              <th style={{ ...s.th, fontSize: 11 }}>Время</th>
            </tr>
          </thead>
          <tbody>
            {detail.answers.map((a) => (
              <tr key={a.id}>
                <td style={{ ...s.td, fontSize: 13 }}>{a.label ?? a.blockId ?? a.variableId ?? '—'}</td>
                <td style={{ ...s.td, maxWidth: 400, wordBreak: 'break-word' as const }}>{a.shown ?? JSON.stringify(a.value)}{a.deviceReported ? <div style={{ fontSize: 11, color: 'var(--muted)' }} data-testid="device-reported">посчитано на устройстве участника</div> : null}</td>
                <td style={{ ...s.td, whiteSpace: 'nowrap' as const, color: 'var(--muted)' }}>{formatDate(a.answeredAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ResponsesTab({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [responses, setResponses] = useState<ResponseRow[]>([]);
  const [columns, setColumns] = useState<AnswerColumn[]>([]);
  const [sources, setSources] = useState<ResponsesPage['sources']>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Map<string, ResponseDetail>>(new Map());

  // D-04 · the search starts a moment after typing stops, not on every letter.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 400);
    return () => clearTimeout(timer);
  }, [search]);

  const paramsFor = useCallback((cursor?: string) => {
    const params = new URLSearchParams({ limit: '50' });
    if (cursor) params.set('cursor', cursor);
    if (statusFilter) params.set('status', statusFilter);
    if (sourceFilter) params.set('source', sourceFilter);
    if (query) params.set('q', query);
    return params;
  }, [statusFilter, sourceFilter, query]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<ResponsesPage>(`/projects/${projectId}/responses?${paramsFor()}`)
      .then((data) => {
        if (!active) return;
        setResponses(data.items);
        setColumns(data.columns);
        setSources(data.sources);
        setNextCursor(data.nextCursor);
      })
      .catch((e: Error) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, paramsFor, version, setError]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const data = await apiFetch<ResponsesPage>(`/projects/${projectId}/responses?${paramsFor(nextCursor)}`);
      setResponses((prev) => [...prev, ...data.items]);
      setNextCursor(data.nextCursor);
    } catch (e) { setError((e as Error).message); }
    finally { setLoadingMore(false); }
  }

  async function deleteResponse(id: string) {
    if (!confirm('Удалить этот ответ?')) return;
    try {
      await apiFetch(`/projects/${projectId}/responses/${id}`, { method: 'DELETE', headers: CSRF_ONLY });
      setVersion((v) => v + 1);
    } catch (e) { setError((e as Error).message); }
  }

  async function markViewed(id: string) {
    try {
      await apiFetch(`/projects/${projectId}/responses/${id}/viewed`, { method: 'POST', headers: CSRF });
      setResponses((prev) => prev.map((r) => r.id === id ? { ...r, viewedAt: new Date().toISOString() } : r));
    } catch (e) { setError((e as Error).message); }
  }

  async function toggleCard(id: string) {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    if (details.has(id)) return;
    try {
      const data = await apiFetch<ResponseDetail>(`/projects/${projectId}/responses/${id}`);
      setDetails((prev) => new Map(prev).set(id, data));
    } catch (e) { setError((e as Error).message); }
  }

  const filtered = Boolean(statusFilter || sourceFilter || query);
  const select = { padding: '7px 12px', fontSize: 13, borderRadius: 7, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit', maxWidth: '100%' };
  const span = 9 + columns.length;

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 10, marginBottom: 16, alignItems: 'center' }}>
        <input
          type="search"
          style={{ ...select, flex: '1 1 220px', minWidth: 0 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по ответам и результату"
          aria-label="Поиск по ответам"
          maxLength={200}
        />
        <select style={select} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Фильтр по статусу">
          <option value="">Все прохождения</option>
          <option value="COMPLETED">Завершённые</option>
          <option value="IN_PROGRESS">В процессе</option>
          <option value="ABANDONED">Прерванные</option>
          <option value="REJECTED">Отклонённые</option>
        </select>
        <select style={select} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="Фильтр по источнику">
          <option value="">Все источники</option>
          <option value="link">Прямая ссылка</option>
          {sources.map((x) => <option key={x.id} value={x.id}>{x.kind === 'QR' ? `QR-код · ${x.label}` : x.label}</option>)}
        </select>
      </div>

      {loading && <p style={s.empty}>Загрузка...</p>}
      {!loading && responses.length === 0 && <p style={s.empty}>{filtered ? 'Ничего не нашлось' : 'Ответов пока нет'}</p>}
      {!loading && responses.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={s.table} data-testid="responses-table">
            <thead>
              <tr>
                <th style={s.th}>Статус</th>
                <th style={s.th}>Начало</th>
                <th style={s.th}>Длительность</th>
                <th style={s.th}>Источник</th>
                <th style={s.th}>Устройство</th>
                <th style={s.th}>Баллы</th>
                <th style={s.th}>Результат</th>
                {columns.map((c) => (
                  <th key={c.key} style={{ ...s.th, minWidth: 120 }} title={c.deviceReported ? 'Посчитано на устройстве участника' : undefined}>
                    {c.title}{c.deviceReported ? <span style={{ textTransform: 'none' as const, fontWeight: 400 }}> · на устройстве</span> : null}
                  </th>
                ))}
                <th style={s.th}>Просмотрен</th>
                <th style={s.th}></th>
              </tr>
            </thead>
            <tbody>
              {responses.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    <td style={s.td}>{STATUS_RESPONSE[r.status] ?? r.status}</td>
                    <td style={{ ...s.td, whiteSpace: 'nowrap' as const }}>{formatDate(r.startedAt)}</td>
                    <td style={{ ...s.td, whiteSpace: 'nowrap' as const }}>{formatDuration(r.durationMs)}</td>
                    <td style={s.td}>{r.sourceLabel}</td>
                    <td style={s.td}>{DEVICE[r.deviceType] ?? r.deviceType}</td>
                    <td style={s.td}>{r.score !== null ? r.score : '—'}</td>
                    <td style={s.td}>{r.resultKey ?? '—'}</td>
                    {columns.map((c) => (
                      <td key={c.key} style={{ ...s.td, maxWidth: 240, wordBreak: 'break-word' as const }}>{r.cells[c.key] || '—'}</td>
                    ))}
                    <td style={s.td}>{r.viewedAt ? '✓' : '—'}</td>
                    <td style={{ ...s.td, whiteSpace: 'nowrap' as const }}>
                      <button style={{ ...s.btnSecondary, marginRight: 4 }} onClick={() => void toggleCard(r.id)}>
                        {expandedId === r.id ? 'Скрыть' : 'Карточка'}
                      </button>
                      {!r.viewedAt && (
                        <button style={{ ...s.btnSecondary, marginRight: 4 }} onClick={() => void markViewed(r.id)}>
                          Просмотрено
                        </button>
                      )}
                      <button style={s.btnDanger} onClick={() => void deleteResponse(r.id)}>
                        Удалить
                      </button>
                    </td>
                  </tr>
                  {expandedId === r.id && (
                    <tr>
                      <td colSpan={span} style={{ ...s.td, background: 'var(--bg)', padding: '12px 16px' }}>
                        {!details.has(r.id) ? (
                          <span style={{ fontSize: 13, color: 'var(--muted)' }}>Загрузка...</span>
                        ) : (
                          <ResponseCard detail={details.get(r.id)!} />
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <button style={s.btnSecondary} onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? 'Загрузка...' : 'Загрузить ещё'}
          </button>
        </div>
      )}
    </div>
  );
}

/** Q-06 · opens, starts and completions of one access point and a bar per day for the last 30 days. */
function PointNumbers({ stats }: { stats: PointStats | undefined }) {
  if (!stats) return null;
  const top = Math.max(1, ...stats.byDay.map((d) => d.opens + d.starts));
  return (
    <div data-testid="point-stats" style={{ marginTop: 10, fontSize: 12 }}>
      <div style={{ color: 'var(--muted)' }}>
        За 30 дней: открытий {stats.opens} · начали {stats.starts} · прошли до конца {stats.completions}
      </div>
      {stats.byDay.length > 0 && (
        <div role="img" aria-label={`Открытия и начатые прохождения по дням: ${stats.byDay.map((d) => `${d.day} — ${d.opens} и ${d.starts}`).join('; ')}`} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 36, marginTop: 6 }}>
          {stats.byDay.map((d) => (
            <div key={d.day} title={`${d.day}: открытий ${d.opens}, начали ${d.starts}, прошли ${d.completions}`} style={{ flex: '1 1 0', maxWidth: 14, height: `${Math.max(6, ((d.opens + d.starts) / top) * 100)}%`, background: 'var(--accent, #e4572e)', opacity: 0.75, borderRadius: 2 }} />
          ))}
        </div>
      )}
    </div>
  );
}

function AccessTab({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [points, setPoints] = useState<AccessPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [newLabel, setNewLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState(0);
  const [designing, setDesigning] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, PointStats>>({});
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  // Q-06: the numbers of every access point for the last 30 days.
  useEffect(() => {
    let active = true;
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    apiFetch<{ byAccessPoint: Array<PointStats & { id: string }> }>(`/projects/${projectId}/analytics?from=${from}&to=${to}`)
      .then((data) => { if (active) setStats(Object.fromEntries(data.byAccessPoint.map((p) => [p.id, p]))); })
      .catch(() => { /* the numbers are a nice-to-have here: the tab works without them */ });
    return () => { active = false; };
  }, [projectId, version]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<AccessPoint[]>(`/projects/${projectId}/access-points`)
      .then((data) => { if (active) setPoints(data); })
      .catch((e: Error) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, version, setError]);

  async function createPoint() {
    setCreating(true);
    try {
      await apiFetch(`/projects/${projectId}/access-points`, {
        method: 'POST', headers: CSRF,
        body: JSON.stringify({ label: newLabel.trim() || null }),
      });
      setNewLabel('');
      reload();
    } catch (e) { setError((e as Error).message); }
    finally { setCreating(false); }
  }

  async function toggleActive(pointId: string, active: boolean) {
    try {
      await apiFetch(`/projects/${projectId}/access-points/${pointId}/active`, {
        method: 'POST', headers: CSRF,
        body: JSON.stringify({ active }),
      });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  async function deletePoint(pointId: string) {
    if (!confirm('Удалить эту точку доступа?')) return;
    try {
      await apiFetch(`/projects/${projectId}/access-points/${pointId}`, { method: 'DELETE', headers: CSRF_ONLY });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <div>
      {loading && <p style={s.empty}>Загрузка...</p>}
      {!loading && (
        <>
          {points.map((ap) => (
            <div key={ap.id} style={s.apCard}>
              <div style={s.apRow}>
                <div style={s.apInfo}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={s.code}>/q/{ap.code}</span>
                    {ap.label && <span style={{ fontSize: 13 }}>{ap.label}</span>}
                    <span style={{ fontSize: 11, padding: '2px 7px', borderRadius: 999, background: ap.active ? '#dcfce7' : 'color-mix(in srgb, var(--fg) 10%, transparent)', color: ap.active ? '#15803d' : 'var(--muted)' }}>
                      {ap.active ? 'Активна' : 'Отключена'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8, wordBreak: 'break-all' as const }}>{ap.url}</div>
                  <div style={s.qrRow}>
                    <a href={`/api/v1/projects/${projectId}/access-points/${ap.id}/qr.png?size=1024`} download={`qr-${ap.code}-1024.png`} style={{ ...s.btnSecondary, textDecoration: 'none', fontSize: 11 }}>
                      QR PNG 1024
                    </a>
                    <a href={`/api/v1/projects/${projectId}/access-points/${ap.id}/qr.png?size=2048`} download={`qr-${ap.code}-2048.png`} style={{ ...s.btnSecondary, textDecoration: 'none', fontSize: 11 }}>
                      QR PNG 2048
                    </a>
                    <a href={`/api/v1/projects/${projectId}/access-points/${ap.id}/qr.png?size=4096`} download={`qr-${ap.code}-4096.png`} style={{ ...s.btnSecondary, textDecoration: 'none', fontSize: 11 }}>
                      QR PNG 4096
                    </a>
                    <a href={`/api/v1/projects/${projectId}/access-points/${ap.id}/qr.svg`} download={`qr-${ap.code}.svg`} style={{ ...s.btnSecondary, textDecoration: 'none', fontSize: 11 }}>
                      QR SVG
                    </a>
                    {([['a4', 'PDF: лист A4'], ['a6', 'PDF: 4 листа A6'], ['cards', 'PDF: визитки 10 шт.']] as const).map(([layout, label]) => (
                      <a key={layout} href={`/api/v1/projects/${projectId}/access-points/${ap.id}/qr.pdf?layout=${layout}`} download={`qr-${ap.code}-${layout}.pdf`} style={{ ...s.btnSecondary, textDecoration: 'none', fontSize: 11 }}>
                        {label}
                      </a>
                    ))}
                    <button style={{ ...s.btnSecondary, fontSize: 11 }} onClick={() => setDesigning(designing === ap.id ? null : ap.id)} aria-expanded={designing === ap.id}>
                      Оформление QR
                    </button>
                    <button style={{ ...s.btnSecondary, fontSize: 11 }} onClick={() => void navigator.clipboard.writeText(ap.url)}>
                      Скопировать ссылку
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button style={s.btnSecondary} onClick={() => void toggleActive(ap.id, !ap.active)}>
                    {ap.active ? 'Отключить' : 'Включить'}
                  </button>
                  <button style={s.btnDanger} onClick={() => void deletePoint(ap.id)}>Удалить</button>
                </div>
              </div>
              <PointNumbers stats={stats[ap.id]} />
              {designing === ap.id && <QrDesigner projectId={projectId} pointId={ap.id} />}
            </div>
          ))}

          <div style={{ display: 'flex', gap: 8, marginTop: 16, alignItems: 'center' }}>
            <input
              style={{ ...s.inputFull, maxWidth: 300 }}
              placeholder="Метка точки доступа (необязательно)"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void createPoint()}
              aria-label="Метка новой точки доступа"
            />
            <button style={s.btn} onClick={() => void createPoint()} disabled={creating}>
              {creating ? 'Создание...' : '+ Добавить точку'}
            </button>
          </div>

          {(() => {
            const firstUrl = points[0]?.url;
            if (!firstUrl) return null;
            return (
              <div style={{ marginTop: 24, padding: '14px 16px', borderRadius: 8, border: '1px solid var(--border, #eee)', fontSize: 13, color: 'var(--muted)' }}>
                Поделиться в:{' '}
                <a href={`https://vk.com/share.php?url=${encodeURIComponent(firstUrl)}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', marginRight: 12 }}>VK</a>
                <a href={`https://t.me/share/url?url=${encodeURIComponent(firstUrl)}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', marginRight: 12 }}>Telegram</a>
                <a href={`https://wa.me/?text=${encodeURIComponent(firstUrl)}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', marginRight: 12 }}>WhatsApp</a>
                <a href={`mailto:?body=${encodeURIComponent(firstUrl)}`} style={{ color: 'var(--accent)' }}>Почта</a>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}

interface AdMarking {
  advertiser: string;
  inn?: string;
  erid: string;
}

/** PL-18 · «Это реклама»: the player shows «Реклама · рекламодатель · erid» on every screen. */
function AdSection({ projectId }: { projectId: string }) {
  const [error, setError] = useState('');
  const [on, setOn] = useState(false);
  const [advertiser, setAdvertiser] = useState('');
  const [inn, setInn] = useState('');
  const [erid, setErid] = useState('');
  const [saved, setSaved] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    apiFetch<{ ad: AdMarking | null }>(`/projects/${projectId}/advertising`)
      .then(({ ad }) => {
        setOn(ad !== null);
        setAdvertiser(ad?.advertiser ?? '');
        setInn(ad?.inn ?? '');
        setErid(ad?.erid ?? '');
        setLoaded(true);
      })
      .catch((e: Error) => setError(e.message));
  }, [projectId]);

  async function save() {
    setSaved(false);
    setError('');
    try {
      await apiFetch(`/projects/${projectId}/advertising`, { method: 'PATCH', headers: CSRF, body: JSON.stringify(on ? { advertiser, inn, erid } : {}) });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <div data-testid="ad-section">
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
        <input type="checkbox" checked={on} disabled={!loaded} onChange={(e) => setOn(e.target.checked)} aria-label="Это реклама" />
        Это реклама
      </label>
      <p style={s.hint}>Если сборка рекламная, закон требует пометки «Реклама», сведений о рекламодателе и токена erid. Они будут показаны участникам на каждом экране.</p>
      {on && (
        <>
          <label style={s.label} htmlFor="adAdvertiser">Рекламодатель (наименование или ФИО)</label>
          <input id="adAdvertiser" style={s.inputFull} value={advertiser} maxLength={200} onChange={(e) => setAdvertiser(e.target.value)} aria-label="Рекламодатель" />
          <label style={s.label} htmlFor="adInn">ИНН (если есть)</label>
          <input id="adInn" style={s.inputFull} value={inn} maxLength={12} inputMode="numeric" onChange={(e) => setInn(e.target.value)} aria-label="ИНН рекламодателя" />
          <label style={s.label} htmlFor="adErid">Токен рекламы (erid)</label>
          <input id="adErid" style={s.inputFull} value={erid} maxLength={64} onChange={(e) => setErid(e.target.value)} aria-label="erid" />
        </>
      )}
      {error && <div style={s.error} role="alert">{error}</div>}
      <button style={s.btn} onClick={() => void save()}>{saved ? 'Сохранено!' : 'Сохранить пометку'}</button>
    </div>
  );
}

/** D-07 · how often the creator hears about passages. One choice saves at once; what is offered depends on the plan. */
const NOTICE_MODE_TEXT: Record<string, string> = { instant: 'Сразу, о каждом прохождении', hourly: 'Сводка раз в час', daily: 'Сводка раз в день', off: 'Не уведомлять' };

function SlugCard({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [info, setInfo] = useState<{ slug: string; allowed: boolean; planTitle: string } | null>(null);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    apiFetch<{ slug: string; allowed: boolean; planTitle: string }>(`/projects/${projectId}/slug`)
      .then((r) => { setInfo(r); setValue(r.slug); })
      .catch((e: Error) => setError(e.message));
  }, [projectId, setError]);
  if (!info) return null;
  async function save() {
    setSaving(true);
    setMessage('');
    try {
      const saved = await apiFetch<{ slug: string }>(`/projects/${projectId}/slug`, { method: 'PATCH', headers: CSRF, body: JSON.stringify({ slug: value }) });
      setInfo((prev) => (prev ? { ...prev, slug: saved.slug } : prev));
      setValue(saved.slug);
      setMessage('Адрес сохранён. QR-коды и точки доступа продолжают работать.');
    } catch (e) { setMessage((e as Error).message); }
    finally { setSaving(false); }
  }
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return (
    <div>
      <label style={s.label} htmlFor="slug">Адрес ссылки {info.allowed ? '' : '🔒'}</label>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={s.hint}>{origin}/s/</span>
        <input id="slug" style={{ ...s.inputFull, flex: 1, minWidth: 160 }} value={value} disabled={!info.allowed || saving} maxLength={40} onChange={(e) => setValue(e.target.value.toLowerCase())} aria-label="Адрес ссылки" />
        <button type="button" style={s.btn} disabled={!info.allowed || saving || value === info.slug} onClick={() => void save()}>{saving ? 'Сохранение...' : 'Сменить адрес'}</button>
      </div>
      <p style={s.hint}>
        {info.allowed
          ? 'От 3 до 40 символов: строчные латинские буквы, цифры и дефис. Старая ссылка перестанет открываться, QR-коды продолжат работать.'
          : `Свой адрес недоступен на тарифе «${info.planTitle}». Он открывается с пропуском «Праздник» или подпиской.`}
      </p>
      {message ? <p role="status" style={s.hint}>{message}</p> : null}
    </div>
  );
}

/**
 * ADR-120 · «Разрешить копировать сборку»: off by default; on «Автор» and up. On, anybody who opens the published project sees
 * «Скопировать себе» and gets a whole copy in their cabinet (the answers of the participants are not copied).
 */
function CopyCard({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [state, setState] = useState<{ on: boolean; allowed: boolean } | null>(null);
  useEffect(() => {
    apiFetch<{ allowCopy?: boolean; copyAllowed: boolean }>(`/projects/${projectId}/access-settings`)
      .then((r) => setState({ on: r.allowCopy === true, allowed: r.copyAllowed }))
      .catch((e: Error) => setError(e.message));
  }, [projectId, setError]);
  if (!state) return null;
  async function change(on: boolean) {
    setState((prev) => (prev ? { ...prev, on } : prev));
    try {
      await apiFetch(`/projects/${projectId}/access-settings`, { method: 'PATCH', headers: CSRF, body: JSON.stringify({ allowCopy: on }) });
    } catch (e) {
      setState((prev) => (prev ? { ...prev, on: !on } : prev));
      setError((e as Error).message);
    }
  }
  return (
    <div data-testid="copy-card" style={{ border: '1px solid var(--border, #e5e2dc)', borderRadius: 12, padding: 16 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: state.allowed ? 'pointer' : 'default', fontSize: 15, fontWeight: 600 }}>
        <input type="checkbox" checked={state.on && state.allowed} disabled={!state.allowed} onChange={(e) => void change(e.target.checked)} aria-label="Разрешить копировать сборку" />
        Разрешить копировать сборку {state.allowed ? '' : '🔒'}
      </label>
      <p style={s.hint}>
        {state.allowed
          ? 'Под опубликованной сборкой появится кнопка «Скопировать себе»: любой человек получит полную копию в свой кабинет — экраны, сценарии, тему, правильные ответы и файлы. Ответы участников и статистика не копируются. Сборку под паролем скопировать нельзя.'
          : 'Доступно на тарифах «Автор», «Плюс» и «Про».'}
      </p>
    </div>
  );
}

function IndexingCard({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [state, setState] = useState<{ on: boolean; allowed: boolean } | null>(null);
  useEffect(() => {
    apiFetch<{ allowIndexing?: boolean; indexingAllowed: boolean }>(`/projects/${projectId}/access-settings`)
      .then((r) => setState({ on: r.allowIndexing === true, allowed: r.indexingAllowed }))
      .catch((e: Error) => setError(e.message));
  }, [projectId, setError]);
  if (!state) return null;
  async function change(on: boolean) {
    setState((prev) => (prev ? { ...prev, on } : prev));
    try {
      await apiFetch(`/projects/${projectId}/access-settings`, { method: 'PATCH', headers: CSRF, body: JSON.stringify({ allowIndexing: on }) });
    } catch (e) {
      setState((prev) => (prev ? { ...prev, on: !on } : prev));
      setError((e as Error).message);
    }
  }
  return (
    <div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
        <input type="checkbox" checked={state.on && state.allowed} disabled={!state.allowed} onChange={(e) => void change(e.target.checked)} aria-label="Разрешить поиск по сборке" />
        Разрешить поиск по сборке {state.allowed ? '' : '🔒'}
      </label>
      <p style={s.hint}>{state.allowed ? 'Поисковики смогут показывать эту сборку в результатах. По умолчанию она скрыта от поиска.' : 'Доступно на тарифе «Про». Пока сборка скрыта от поисковиков.'}</p>
    </div>
  );
}

function NoticeModeCard({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [modes, setModes] = useState<{ allowed: string[]; effective: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiFetch<{ noticeModes: { allowed: string[]; effective: string } }>(`/projects/${projectId}/access-settings`)
      .then((s) => setModes(s.noticeModes))
      .catch((e: Error) => setError(e.message));
  }, [projectId, setError]);
  if (!modes) return null;
  const pick = async (passage: string): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const saved = await apiFetch<{ noticeModes: { allowed: string[]; effective: string } }>(`/projects/${projectId}/access-settings`, { method: 'PATCH', headers: CSRF, body: JSON.stringify({ notifications: { passage } }) });
      setModes(saved.noticeModes);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <label style={s.label} htmlFor="noticeMode">Уведомления о прохождениях</label>
      <select id="noticeMode" style={s.inputFull} value={modes.effective} disabled={busy} onChange={(e) => void pick(e.target.value)} aria-label="Уведомления о прохождениях">
        {['instant', 'hourly', 'daily', 'off'].map((m) => (
          <option key={m} value={m} disabled={!modes.allowed.includes(m)}>
            {NOTICE_MODE_TEXT[m]}{modes.allowed.includes(m) ? '' : ' — на платных тарифах'}
          </option>
        ))}
      </select>
      <p style={s.hint}>Сообщения приходят в кабинет на сайте и во ВКонтакте, если он подключён в «Настройках» (платные тарифы). Выбор сохраняется сразу.</p>
    </div>
  );
}

function SettingsTab({ projectId, settings: initialSettings, setError }: { projectId: string; settings: ProjectSettings; setError: (e: string) => void }) {
  const [settings, setSettings] = useState<ProjectSettings>(initialSettings);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      const updated = await apiFetch<ProjectSettings>(`/projects/${projectId}/access-settings`, {
        method: 'PATCH', headers: CSRF,
        // The password goes only when it was typed (or cleared): the page never has the saved one.
        body: JSON.stringify(passwordTouched ? settings : { ...settings, password: undefined }),
      });
      setSettings(updated);
      setPasswordTouched(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  function update(key: keyof ProjectSettings, value: unknown) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  return (
    <div style={s.form}>
      <CopyCard projectId={projectId} setError={setError} />

      <div>
        <label style={s.label} htmlFor="maxStarts">Максимум начатых прохождений</label>
        <input
          id="maxStarts"
          type="number"
          min={1}
          style={s.inputFull}
          placeholder="Без ограничений"
          value={settings.maxStarts ?? ''}
          onChange={(e) => update('maxStarts', e.target.value ? Number(e.target.value) : null)}
          aria-label="Максимум начатых прохождений"
        />
        <p style={s.hint}>Когда начато столько прохождений, новые не принимаются — участники увидят «Сборка закрыта»</p>
      </div>

      <div>
        <label style={s.label} htmlFor="maxCompletions">Максимум завершённых прохождений</label>
        <input
          id="maxCompletions"
          type="number"
          min={1}
          style={s.inputFull}
          placeholder="Без ограничений"
          value={settings.maxCompletions ?? ''}
          onChange={(e) => update('maxCompletions', e.target.value ? Number(e.target.value) : null)}
          aria-label="Максимум завершённых прохождений"
        />
        <p style={s.hint}>Незавершённые прохождения занимают место, пока человек проходит (до суток без действий), поэтому завершённых не будет больше лимита</p>
      </div>

      <div>
        <label style={s.label} htmlFor="scheduledOpenAt">Открыть по расписанию</label>
        <input
          id="scheduledOpenAt"
          type="datetime-local"
          style={s.inputFull}
          value={settings.scheduledOpenAt ? settings.scheduledOpenAt.slice(0, 16) : ''}
          onChange={(e) => update('scheduledOpenAt', e.target.value ? new Date(e.target.value).toISOString() : null)}
          aria-label="Дата и время открытия"
        />
      </div>

      <div>
        <label style={s.label} htmlFor="scheduledCloseAt">Закрыть по расписанию</label>
        <input
          id="scheduledCloseAt"
          type="datetime-local"
          style={s.inputFull}
          value={settings.scheduledCloseAt ? settings.scheduledCloseAt.slice(0, 16) : ''}
          onChange={(e) => update('scheduledCloseAt', e.target.value ? new Date(e.target.value).toISOString() : null)}
          aria-label="Дата и время закрытия"
        />
      </div>

      <div>
        <label style={s.label} htmlFor="password">Пароль для входа</label>
        <input
          id="password"
          type="password"
          autoComplete="new-password"
          style={s.inputFull}
          placeholder={settings.hasPassword ? 'Пароль задан — введите новый, чтобы заменить' : 'Без пароля'}
          value={settings.password ?? ''}
          onChange={(e) => {
            setPasswordTouched(true);
            update('password', e.target.value);
          }}
          aria-label="Пароль для входа"
        />
        {settings.hasPassword && (
          <p style={s.hint}>
            Пароль задан.{' '}
            <button type="button" style={{ ...s.btnSecondary, padding: '2px 8px' }} onClick={() => { setPasswordTouched(true); update('password', ''); }}>
              Убрать пароль
            </button>{' '}
            Сохранить настройки, чтобы применить. Не используйте здесь пароль от других сервисов.
          </p>
        )}
      </div>

      <div>
        <label style={s.label} htmlFor="age-rating">Возрастная категория</label>
        <select
          id="age-rating"
          style={{ ...s.inputFull, maxWidth: 300 }}
          value={settings.ageRating ?? ''}
          onChange={(e) => {
            const rating = e.target.value === '' ? null : Number(e.target.value);
            update('ageRating', rating);
            if (rating === 18) update('age18', true);
          }}
        >
          <option value="">Не выбрана</option>
          <option value="0">0+ — для всех</option>
          <option value="6">6+</option>
          <option value="12">12+</option>
          <option value="16">16+</option>
          <option value="18">18+ — только для взрослых</option>
        </select>
        <p style={s.hint}>Без категории сборку нельзя опубликовать. Знак показывается участнику внизу экрана. Для 18+ вопрос про возраст включается сам.</p>
      </div>

      <div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
          <input
            type="checkbox"
            disabled={settings.ageRating === 18}
            checked={settings.age18 ?? false}
            onChange={(e) => update('age18', e.target.checked)}
            aria-label="Вопрос про возраст 18+"
          />
          Спрашивать «Вам есть 18 лет?» перед началом
        </label>
        <p style={s.hint}>До подтверждения участник не видит содержимое</p>
      </div>

      <div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
          <input
            type="checkbox"
            checked={settings.singleAttempt ?? false}
            onChange={(e) => update('singleAttempt', e.target.checked)}
            aria-label="Одна попытка"
          />
          Одна попытка на участника
        </label>
        <p style={s.hint}>Участник не сможет пройти повторно с того же устройства</p>
      </div>

      <div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
          <input
            type="checkbox"
            checked={settings.restartOnReload ?? false}
            onChange={(e) => update('restartOnReload', e.target.checked)}
            aria-label="После перезагрузки начинать заново"
          />
          После перезагрузки страницы проходить заново с первого экрана
        </label>
        <p style={s.hint}>Если выключено, участник продолжит с того места, где остановился</p>
      </div>

      <div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
          <input type="checkbox" checked={settings.showBack ?? false} onChange={(e) => update('showBack', e.target.checked)} aria-label="Показывать кнопку «Назад»" />
          Показывать участнику кнопку «← Назад»
        </label>
        <p style={s.hint}>Кнопка лежит поверх экрана и может испортить ваш дизайн. Если выключена, возвращаться можно только вашими кнопками</p>
      </div>

      <div>
        <label style={s.label} htmlFor="closedText">Текст экрана «Закрыто»</label>
        <textarea
          id="closedText"
          style={s.textarea}
          placeholder="Сборка временно недоступна"
          value={settings.closedText ?? ''}
          onChange={(e) => update('closedText', e.target.value || null)}
          aria-label="Текст экрана закрыто"
        />
      </div>

      <SlugCard projectId={projectId} setError={setError} />

      <IndexingCard projectId={projectId} setError={setError} />

      <NoticeModeCard projectId={projectId} setError={setError} />

      <WebhookCard projectId={projectId} setError={setError} />

      <div>
        <button style={s.btn} onClick={() => void save()} disabled={saving}>
          {saving ? 'Сохранение...' : saved ? 'Сохранено!' : 'Сохранить настройки'}
        </button>
      </div>

      <section style={{ borderTop: '1px solid var(--border, #eee)', paddingTop: 20 }} aria-labelledby="pass-title">
        <h3 id="pass-title" style={{ fontSize: 16, margin: '0 0 8px' }}>Платные возможности для этой сборки</h3>
        <PassOffer projectId={projectId} where="cabinet" />
      </section>

      <AdSection projectId={projectId} />
    </div>
  );
}

interface OperatorInfo {
  name: string;
  email: string;
  inn?: string;
  purpose: string;
  retentionPeriod: string;
}

function OperatorTab({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [info, setInfo] = useState<OperatorInfo | null>(null);
  const [dpaAcceptedAt, setDpaAcceptedAt] = useState<string | null>(null);
  const [ackAt, setAckAt] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [form, setForm] = useState<OperatorInfo>({ name: '', email: '', inn: '', purpose: '', retentionPeriod: '' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<{ operatorInfo: OperatorInfo | null; dpaAcceptedAt: string | null; operatorAckAt: string | null }>(`/projects/${projectId}/operator-info`)
      .then((res) => {
        if (res.operatorInfo) {
          setInfo(res.operatorInfo);
          setForm(res.operatorInfo);
        }
        setDpaAcceptedAt(res.dpaAcceptedAt);
        setAckAt(res.operatorAckAt);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [projectId, setError]);

  async function saveInfo() {
    setSaving(true);
    try {
      const updated = await apiFetch<OperatorInfo>(`/projects/${projectId}/operator-info`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Blokum-CSRF': '1' },
        body: JSON.stringify(form),
      });
      setInfo(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function acknowledge() {
    setSaving(true);
    try {
      const res = await apiFetch<{ acknowledgedAt: string }>(`/projects/${projectId}/operator-ack`, {
        method: 'POST',
        headers: { 'X-Blokum-CSRF': '1' },
      });
      setAckAt(res.acknowledgedAt);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function acceptDpa() {
    setSaving(true);
    try {
      const res = await apiFetch<{ acceptedAt: string }>(`/projects/${projectId}/dpa-accept`, {
        method: 'POST',
        headers: { 'X-Blokum-CSRF': '1' },
      });
      setDpaAcceptedAt(res.acceptedAt);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p style={{ fontSize: 14, color: 'var(--muted)' }}>Загрузка...</p>;

  if (!ackAt) {
    return (
      <div style={{ maxWidth: 540 }} data-testid="operator-ack">
        <h2 style={{ fontSize: 20, margin: '0 0 12px' }}>Вы становитесь оператором персональных данных</h2>
        <p style={{ fontSize: 14, lineHeight: 1.6, marginBottom: 12 }}>
          Когда ваша сборка собирает имя, телефон или email участников, <strong>оператором этих данных являетесь вы</strong>, а не «Блоккер». Мы только храним данные по вашему поручению.
        </p>
        <ul style={{ fontSize: 14, lineHeight: 1.6, margin: '0 0 12px', paddingLeft: 20 }}>
          <li>До начала сбора данных нужно подать уведомление об обработке персональных данных в Роскомнадзор на сайте pd.rkn.gov.ru. Это бесплатно.</li>
          <li>Участник должен дать отдельное согласие — его текст мы покажем в сборке автоматически из ваших сведений об операторе.</li>
          <li>Вы отвечаете за цель сбора, срок хранения и за ответы на обращения участников.</li>
          <li>Если данные утекут, о происшествии нужно сообщить в Роскомнадзор в течение 24 часов.</li>
        </ul>
        <label style={{ display: 'flex', gap: 8, fontSize: 14, margin: '16px 0', alignItems: 'flex-start' }}>
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} style={{ marginTop: 3 }} />
          <span>Я понимаю, что становлюсь оператором персональных данных, и сам(а) подам уведомление в Роскомнадзор до начала сбора</span>
        </label>
        <button
          onClick={() => void acknowledge()}
          disabled={!understood || saving}
          style={{ padding: '10px 20px', borderRadius: 8, border: 'none', background: 'var(--accent, #0066ff)', color: '#fff', cursor: understood ? 'pointer' : 'not-allowed', opacity: understood ? 1 : 0.5, fontSize: 14 }}
        >
          {saving ? 'Сохранение...' : 'Продолжить'}
        </button>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 540 }}>
      <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 24 }}>
        Если в сборке есть блок «Контакты» (сбор имени, телефона, email), заполните сведения об операторе персональных данных и примите условия поручения обработки. Без этого публикация сборки невозможна.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 12, marginBottom: 24 }}>
        {([
          { key: 'name', label: 'Имя или название организации *', type: 'text' },
          { key: 'email', label: 'Email для обращений по ПД *', type: 'email' },
          { key: 'inn', label: 'ИНН (для ИП и юрлиц)', type: 'text' },
          { key: 'purpose', label: 'Цель обработки *', type: 'text' },
          { key: 'retentionPeriod', label: 'Срок хранения данных *', type: 'text' },
        ] as Array<{ key: keyof OperatorInfo; label: string; type: string }>).map(({ key, label, type }) => (
          <label key={key} style={{ display: 'flex', flexDirection: 'column' as const, gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--muted)' }}>{label}</span>
            <input
              type={type}
              value={form[key] ?? ''}
              onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border, #ddd)', fontSize: 14 }}
            />
          </label>
        ))}
      </div>

      <button
        onClick={() => void saveInfo()}
        disabled={saving || !form.name || !form.email || !form.purpose || !form.retentionPeriod}
        style={{ padding: '10px 20px', borderRadius: 8, border: 'none', background: 'var(--accent, #0066ff)', color: '#fff', cursor: 'pointer', fontSize: 14, marginBottom: 24 }}
      >
        {saving ? 'Сохранение...' : 'Сохранить сведения об операторе'}
      </button>

      {info && (
        <div style={{ padding: 16, background: 'var(--surface, #f8f9fa)', borderRadius: 8, marginBottom: 24 }}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 600 }}>
            {dpaAcceptedAt ? '✓ Условия поручения обработки ПД приняты' : 'Условия поручения обработки ПД не приняты'}
          </p>
          {dpaAcceptedAt && <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Принято: {new Date(dpaAcceptedAt).toLocaleString('ru')}</p>}
          {!dpaAcceptedAt && (
            <>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
                Ознакомьтесь с{' '}
                <a href="/legal/dpa" target="_blank" style={{ color: 'var(--accent, #0066ff)' }}>
                  условиями поручения обработки ПД (D6)
                </a>{' '}
                и примите их для возможности публикации сборки.
              </p>
              <button
                onClick={() => void acceptDpa()}
                disabled={saving}
                style={{ padding: '8px 16px', borderRadius: 6, border: '1px solid var(--accent, #0066ff)', background: '#fff', color: 'var(--accent, #0066ff)', cursor: 'pointer', fontSize: 13 }}
              >
                Принять условия поручения обработки ПД
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const EXPORT_STATUS: Record<ExportJob['status'], string> = {
  PENDING: 'В очереди',
  RUNNING: 'Готовим файл',
  READY: 'Готово',
  FAILED: 'Не получилось',
};

/**
 * D-06 · export of answers: only the formats of the plan are offered (review P11.7-3, М-6). A small file downloads at once; a big one is
 * built in the background — the tab shows its progress and keeps the file for a day.
 */
function ExportTab({ projectId, setError }: { projectId: string; setError: (e: string) => void }) {
  const [formats, setFormats] = useState<Array<'csv' | 'xlsx'> | null>(null);
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [busy, setBusy] = useState(false);
  const fileUrl = (job: ExportJob) => `/api/v1/projects/${projectId}/responses/exports/${job.id}/file`;

  const load = useCallback(() => apiFetch<{ formats: Array<'csv' | 'xlsx'>; jobs: ExportJob[] }>(`/projects/${projectId}/responses/exports`).then((data) => {
    setFormats(data.formats);
    setJobs(data.jobs);
    return data.jobs;
  }), [projectId]);

  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load, setError]);

  // While a file is being built, the tab asks every two seconds.
  const going = jobs.some((j) => j.status === 'PENDING' || j.status === 'RUNNING');
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => { load().catch(() => undefined); }, 2000);
    return () => clearInterval(timer);
  }, [going, load]);

  async function start(format: 'csv' | 'xlsx') {
    setBusy(true);
    try {
      const job = await apiFetch<ExportJob>(`/projects/${projectId}/responses/exports`, { method: 'POST', headers: CSRF, body: JSON.stringify({ format }) });
      await load();
      if (job.status === 'READY') window.location.assign(fileUrl(job));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const label = { csv: 'CSV (UTF-8, с BOM)', xlsx: 'XLSX' } as const;
  const hint = { csv: 'Excel, МойОфис, LibreOffice', xlsx: 'Microsoft Excel, МойОфис' } as const;

  return (
    <div style={s.exportBox}>
      <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--muted)' }}>
        Скачайте все ответы на сборку. В файле — статус, время, источник, баллы, результат и ответ на каждый вопрос отдельной колонкой, словами, как их видел участник. Если прохождений больше 2 000, файл готовится в фоне — его можно скачать здесь в течение суток.
      </p>
      {formats === null && <p style={s.empty}>Загрузка...</p>}
      {formats !== null && formats.length === 0 && (
        <p style={{ margin: 0, fontSize: 14 }}>Выгрузка ответов доступна на платных тарифах. <Link href="/tariffs">Тарифы</Link></p>
      )}
      {formats?.map((f) => (
        <button key={f} type="button" style={{ ...s.exportBtn, background: 'transparent', cursor: busy || going ? 'default' : 'pointer', textAlign: 'left' as const }} disabled={busy || going} onClick={() => void start(f)}>
          <span>{label[f]}</span>
          <span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 400 }}>{hint[f]}</span>
        </button>
      ))}
      {formats !== null && !formats.includes('xlsx') && formats.length > 0 && (
        <p style={s.hint}>XLSX — на тарифе «Про».</p>
      )}
      {jobs.length > 0 && (
        <div style={{ marginTop: 8 }} data-testid="export-jobs">
          <p style={{ ...s.label, marginBottom: 8 }}>Последние выгрузки</p>
          {jobs.map((j) => (
            <div key={j.id} style={{ ...s.apCard, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' as const, fontSize: 13 }}>
              <span style={{ fontWeight: 600 }}>{j.format.toUpperCase()}</span>
              <span style={{ color: 'var(--muted)' }}>{formatDate(j.createdAt)}</span>
              <span role="status">{EXPORT_STATUS[j.status]}{j.status === 'READY' ? ` · прохождений: ${j.rows}` : ''}</span>
              {j.status === 'FAILED' && j.error ? <span style={{ color: '#dc2626' }}>{j.error}</span> : null}
              {j.status === 'READY' ? <a href={fileUrl(j)} style={{ marginLeft: 'auto' }}>Скачать</a> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const projectId = params.id;
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('responses');

  // E-16: the «Настройки» button of the editor leads here, to the tab it names (`?tab=settings`).
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    if (wanted === 'responses' || wanted === 'analytics' || wanted === 'board' || wanted === 'game' || wanted === 'access' || wanted === 'settings' || wanted === 'export' || wanted === 'operator') setTab(wanted);
  }, []);

  useEffect(() => {
    apiFetch<ProjectDetail>(`/projects/${projectId}`)
      .then(setProject)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [projectId]);

  if (loading) {
    return <main style={s.wrap}><p style={s.empty}>Загрузка...</p></main>;
  }

  if (error || !project) {
    return (
      <main style={s.wrap}>
        <div style={s.error}>{error || 'Сборка не найдена'}</div>
        <Link href="/cabinet/projects" style={{ fontSize: 14, color: 'var(--accent)' }}>← Вернуться к списку</Link>
      </main>
    );
  }

  const tabs: { key: Tab; label: string }[] = [
    { key: 'responses', label: `Ответы (${project.completions})` },
    { key: 'analytics', label: 'Аналитика' },
    { key: 'board', label: 'Табло' },
    { key: 'game', label: 'Совместная игра' },
    { key: 'access', label: 'Точки доступа' },
    { key: 'settings', label: 'Настройки доступа' },
    { key: 'operator', label: 'Оператор ПД' },
    { key: 'export', label: 'Экспорт' },
  ];

  return (
    <>
    <CabinetHeader current="projects" />
    <main style={s.wrap}>
      <nav style={s.nav}>
        <Link href="/cabinet/projects" style={{ color: 'var(--muted)', textDecoration: 'none' }}>Мои сборки</Link>
        <span>/</span>
        <span style={{ color: 'var(--fg)' }}>{project.title}</span>
      </nav>
      <h1 style={s.heading}>{project.title}</h1>
      <p style={s.subHeading}>
        {STATUS_PROJECT[project.status] ?? project.status}
        {' · '}Открытий: {project.settings.maxStarts ? <span data-testid="starts-counter">{project.starts} из {project.settings.maxStarts}</span> : project.starts}
        {' · '}Прохождений: {project.completions}
      </p>

      <ModerationNotice projectId={projectId} />

      <AgeRatingCard projectId={projectId} rating={project.settings.ageRating} setError={setError} onSaved={(ageRating) => setProject({ ...project, settings: { ...project.settings, ageRating, ...(ageRating === 18 ? { age18: true } : {}) } })} />

      {error && <div style={s.error}>{error}</div>}

      <div style={s.tabs}>
        {tabs.map(({ key, label }) => (
          <button key={key} style={s.tab(tab === key)} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'responses' && <ResponsesTab projectId={projectId} setError={setError} />}
      {tab === 'analytics' && <AnalyticsTab projectId={projectId} setError={setError} />}
      {tab === 'board' && <BoardTab projectId={projectId} setError={setError} />}
      {tab === 'game' && <RoomsTab projectId={projectId} setError={setError} />}
      {tab === 'access' && <AccessTab projectId={projectId} setError={setError} />}
      {tab === 'settings' && <SettingsTab projectId={projectId} settings={project.settings} setError={setError} />}
      {tab === 'operator' && <OperatorTab projectId={projectId} setError={setError} />}
      {tab === 'export' && <ExportTab projectId={projectId} setError={setError} />}
    </main>
    </>
  );
}
