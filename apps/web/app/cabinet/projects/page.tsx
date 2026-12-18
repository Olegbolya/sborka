'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Notifications } from '../../../components/admin/Notifications';
import { CabinetHeader } from '../../../components/cabinet/CabinetHeader';
import { CreativeLibrary } from '../../../components/cabinet/CreativeLibrary';
import { CoverThumb } from '../../../components/editor/CoverThumb';

type ProjectStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'BLOCKED';

interface Project {
  id: string;
  title: string;
  slug: string;
  status: ProjectStatus;
  starts: number;
  completions: number;
  opens?: number;
  maxStarts?: number | null;
  maxCompletions?: number | null;
  previewMediaId?: string | null;
  updatedAt: string;
  createdAt: string;
  deletedAt?: string;
}

const STATUS_LABEL: Record<ProjectStatus, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликована',
  CLOSED: 'Закрыта',
  BLOCKED: 'Заблокирована',
};

const STATUS_COLOR: Record<ProjectStatus, string> = {
  DRAFT: 'var(--muted)',
  PUBLISHED: '#16a34a',
  CLOSED: '#dc2626',
  BLOCKED: '#dc2626',
};

const CSRF = { 'X-Blokum-CSRF': '1', 'Content-Type': 'application/json' };

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, { credentials: 'include', ...init });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: 'Ошибка сервера' })) as { message?: string };
    throw new Error(body.message ?? `Ошибка ${res.status}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const s = {
  wrap: { minHeight: '100dvh', padding: '48px 16px', maxWidth: 900, margin: '0 auto' },
  heading: { fontSize: 'clamp(22px, 4vw, 30px)', lineHeight: 1.2, margin: '0 0 24px', letterSpacing: '-0.02em' },
  toolbar: { display: 'flex', gap: 10, marginBottom: 20, flexWrap: 'wrap' as const, alignItems: 'center' },
  input: { flex: '1 1 200px', padding: '8px 12px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' },
  select: { padding: '8px 12px', fontSize: 14, borderRadius: 8, border: '1px solid var(--border, #ddd)', background: 'transparent', color: 'inherit' },
  btn: { padding: '9px 18px', fontSize: 14, fontWeight: 600, borderRadius: 8, border: 'none', cursor: 'pointer', background: 'var(--accent)', color: '#fff', whiteSpace: 'nowrap' as const },
  btnSm: { padding: '6px 12px', fontSize: 12, fontWeight: 600, borderRadius: 6, border: 'none', cursor: 'pointer', background: 'var(--accent)', color: '#fff', whiteSpace: 'nowrap' as const },
  btnSecondary: { padding: '6px 12px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border, #ddd)', cursor: 'pointer', background: 'transparent', color: 'inherit', whiteSpace: 'nowrap' as const },
  btnDanger: { padding: '6px 12px', fontSize: 12, borderRadius: 6, border: '1px solid #dc2626', cursor: 'pointer', background: 'transparent', color: '#dc2626', whiteSpace: 'nowrap' as const },
  card: { padding: '14px 18px', borderRadius: 10, border: '1px solid var(--border, #eee)', marginBottom: 10, display: 'flex', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap' as const },
  cardInfo: { flex: '1 1 200px', minWidth: 0 },
  title: { fontSize: 15, fontWeight: 600, margin: '0 0 6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const },
  meta: { fontSize: 12, color: 'var(--muted)', display: 'flex', gap: 10, flexWrap: 'wrap' as const, alignItems: 'center' },
  badge: (status: ProjectStatus) => ({
    fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 999,
    background: STATUS_COLOR[status] + '22', color: STATUS_COLOR[status],
  }),
  actions: { display: 'flex', gap: 6, flexWrap: 'wrap' as const, alignItems: 'center' },
  empty: { textAlign: 'center' as const, padding: '48px 0', color: 'var(--muted)' },
  error: { padding: '10px 14px', borderRadius: 8, background: '#fff5f5', color: '#dc2626', fontSize: 14, marginBottom: 14, border: '1px solid #fca5a5' },
  sectionTitle: { fontSize: 12, fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.08em', color: 'var(--muted)', margin: '32px 0 12px' },
  divider: { borderTop: '1px solid var(--border, #eee)', margin: '32px 0' },
  emptyHint: { fontSize: 13, color: 'var(--muted)', fontStyle: 'italic' },
};

const projectSorters = {
  updated: (a: Project, b: Project) => b.updatedAt.localeCompare(a.updatedAt),
  created: (a: Project, b: Project) => b.createdAt.localeCompare(a.createdAt),
  title: (a: Project, b: Project) => a.title.localeCompare(b.title, 'ru'),
  completions: (a: Project, b: Project) => b.completions - a.completions,
};

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sort, setSort] = useState<keyof typeof projectSorters>('updated');
  const [creating, setCreating] = useState(false);
  const [trash, setTrash] = useState<Project[]>([]);
  const [version, setVersion] = useState(0);
  const [editId, setEditId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    apiFetch<Project[]>('/projects')
      .then((data) => { if (active) setProjects(data); })
      .catch((e: Error) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);

  useEffect(() => {
    let active = true;
    apiFetch<Project[]>('/projects?deleted=1')
      .then((data) => { if (active) setTrash(data); })
      .catch(() => { if (active) setTrash([]); });
    return () => { active = false; };
  }, [version]);

  async function createProject() {
    setCreating(true);
    try {
      await apiFetch<Project>('/projects', { method: 'POST', headers: CSRF, body: JSON.stringify({}) });
      reload();
    } catch (e) { setError((e as Error).message); }
    finally { setCreating(false); }
  }

  async function saveTitle(id: string) {
    if (!editTitle.trim()) return;
    try {
      await apiFetch(`/projects/${id}`, { method: 'PATCH', headers: CSRF, body: JSON.stringify({ title: editTitle }) });
      setEditId(null);
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  async function deleteProject(id: string, title: string) {
    if (!confirm(`Удалить «${title}»? Вернуть её можно в течение 30 дней в разделе «Удалённые сборки» внизу этой страницы.`)) return;
    try {
      await apiFetch(`/projects/${id}`, { method: 'DELETE', headers: { 'X-Blokum-CSRF': '1' } });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  async function restoreProject(id: string) {
    try {
      await apiFetch(`/projects/${id}/restore`, { method: 'POST', headers: CSRF, body: '{}' });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  async function duplicateProject(id: string) {
    try {
      await apiFetch(`/projects/${id}/duplicate`, { method: 'POST', headers: CSRF, body: '{}' });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  async function setStatus(id: string, status: ProjectStatus) {
    try {
      await apiFetch(`/projects/${id}/status`, { method: 'POST', headers: CSRF, body: JSON.stringify({ status }) });
      reload();
    } catch (e) { setError((e as Error).message); }
  }

  // Search and status apply to this list only; «Моё творчество» needs all projects for its editor links.
  const searchTerm = search.toLowerCase();
  const visibleProjects = projects.filter((project) =>
    (!statusFilter || project.status === statusFilter) && project.title.toLowerCase().includes(searchTerm),
  );

  return (
    <>
    <CabinetHeader current="projects" />
    <main style={s.wrap}>
      <h1 style={s.heading}>Мои сборки</h1>
      <Notifications />

      {error && <div style={s.error}>{error}</div>}

      <div style={s.toolbar}>
        <input
          style={s.input}
          type="search"
          placeholder="Поиск по названию"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Поиск по названию"
        />
        <select
          style={s.select}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Фильтр по статусу"
        >
          <option value="">Все статусы</option>
          <option value="DRAFT">Черновики</option>
          <option value="PUBLISHED">Опубликованные</option>
          <option value="CLOSED">Закрытые</option>
          <option value="BLOCKED">Заблокированные</option>
        </select>
        <select style={s.select} value={sort} aria-label="Сортировка сборок" onChange={(e) => setSort(e.target.value as keyof typeof projectSorters)}>
          <option value="updated">По обновлению</option>
          <option value="created">По созданию</option>
          <option value="title">По названию</option>
          <option value="completions">По прохождениям</option>
        </select>
        <Link href="/app/new" style={{ ...s.btnSecondary, padding: '9px 18px', fontSize: 14, textDecoration: 'none' }}>
          Мастер: за три минуты
        </Link>
        <button style={s.btn} onClick={() => { void createProject(); }} disabled={creating}>
          {creating ? 'Создание...' : '+ Создать сборку'}
        </button>
      </div>

      {loading && <p style={s.empty}>Загрузка...</p>}
      {!loading && visibleProjects.length === 0 && (
        <p style={s.empty}>
          {search || statusFilter ? 'Ничего не найдено' : 'Сборок нет — создайте первую в мастере или сразу в редакторе.'}
        </p>
      )}

      {visibleProjects.toSorted(projectSorters[sort]).map((p) => (
        <div key={p.id} style={s.card}>
          <CoverThumb id={p.previewMediaId ?? null} />
          <div style={s.cardInfo}>
            {editId === p.id ? (
              <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <input
                  style={{ ...s.input, flex: 1, fontSize: 14 }}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void saveTitle(p.id)}
                  aria-label="Название сборки"
                  autoFocus
                />
                <button style={s.btnSm} onClick={() => void saveTitle(p.id)}>Сохранить</button>
                <button style={s.btnSecondary} onClick={() => setEditId(null)}>Отмена</button>
              </div>
            ) : (
              <p style={s.title} title={p.title}>{p.title}</p>
            )}
            <div style={s.meta}>
              <span style={s.badge(p.status)}>{STATUS_LABEL[p.status]}</span>
              <span>Открытий по ссылкам: {p.opens ?? 0}</span>
              <span>Начато: {p.starts}{typeof p.maxStarts === 'number' ? ` из ${p.maxStarts}` : ''}</span>
              <span>Завершено: {p.completions}{typeof p.maxCompletions === 'number' ? ` из ${p.maxCompletions}` : ''}</span>
              <span>Обновлена: {new Date(p.updatedAt).toLocaleDateString('ru-RU')}</span>
            </div>
          </div>
          <div style={s.actions}>
            <Link href={`/app/projects/${p.id}/edit`} style={{ ...s.btnSm, textDecoration: 'none' }}>Редактор</Link>
            <Link href={`/app/projects/${p.id}/edit?preview=1`} style={{ ...s.btnSecondary, textDecoration: 'none' }}>Предпросмотр</Link>
            <Link href={`/cabinet/projects/${p.id}`} style={{ ...s.btnSm, textDecoration: 'none' }}>Ответы и доступ</Link>
            {p.status === 'PUBLISHED' && (
              <Link href={`/cabinet/projects/${p.id}?tab=access`} style={{ ...s.btnSecondary, textDecoration: 'none' }}>Поделиться</Link>
            )}
            <button style={s.btnSecondary} onClick={() => { setEditId(p.id); setEditTitle(p.title); }}>
              Переименовать
            </button>
            <button style={s.btnSecondary} onClick={() => void duplicateProject(p.id)}>Дублировать</button>
            {p.status === 'DRAFT' && (
              <button style={s.btnSecondary} onClick={() => void setStatus(p.id, 'PUBLISHED')}>
                Опубликовать
              </button>
            )}
            {p.status === 'PUBLISHED' && (
              <button style={s.btnSecondary} onClick={() => void setStatus(p.id, 'CLOSED')}>
                Закрыть
              </button>
            )}
            {p.status === 'CLOSED' && (
              <button style={s.btnSecondary} onClick={() => void setStatus(p.id, 'PUBLISHED')}>
                Открыть снова
              </button>
            )}
            <button style={s.btnDanger} onClick={() => void deleteProject(p.id, p.title)}>
              Удалить
            </button>
          </div>
        </div>
      ))}

      {trash.length > 0 && (
        <section data-testid="trash">
          <p style={s.sectionTitle}>Удалённые сборки</p>
          <p style={s.emptyHint}>Удалённую сборку можно вернуть в течение 30 дней, потом она исчезнет насовсем.</p>
          {trash.map((p) => {
            const left = Math.max(0, 30 - Math.floor((Date.now() - new Date(p.deletedAt ?? Date.now()).getTime()) / 86_400_000));
            return (
              <div key={p.id} style={s.card} data-testid="trash-item">
                <div style={s.cardInfo}>
                  <p style={s.title} title={p.title}>{p.title}</p>
                  <div style={s.meta}>
                    <span>Удалена: {new Date(p.deletedAt ?? Date.now()).toLocaleDateString('ru-RU')}</span>
                    <span>Осталось дней: {left}</span>
                  </div>
                </div>
                <div style={s.actions}>
                  <button style={s.btnSm} data-testid="trash-restore" onClick={() => void restoreProject(p.id)}>Восстановить</button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      <div style={s.divider} />

      <CreativeLibrary projects={projects} />
    </main>
    </>
  );
}
