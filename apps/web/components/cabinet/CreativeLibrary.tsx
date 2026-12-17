'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api-browser';

const collections = {
  themes: { title: 'Мои темы', path: '/themes', rename: 'PUT', empty: 'Создайте свою тему, чтобы использовать её в сборках.' },
  templates: { title: 'Мои шаблоны', path: '/templates/mine', rename: 'PATCH', empty: 'Сохраните сборку как шаблон в редакторе.' },
  elements: { title: 'Мои элементы', path: '/elements', rename: 'PATCH', empty: 'В редакторе можно сохранить выбранный блок как элемент.' },
  fonts: { title: 'Мои шрифты', path: '/fonts', rename: 'PATCH', empty: 'Загрузите свой шрифт через меню шрифтов в редакторе.' },
} as const;

type Collection = keyof typeof collections;
type Entry = { id: string; name?: string; family?: string; displayName?: string; isDefault?: boolean };
type EntryResponse = Entry[] | { templates: Entry[] } | { elements: Entry[] };

const nameOf = (entry: Entry) => entry.displayName ?? entry.name ?? entry.family ?? '';
const entriesOf = (response: EntryResponse) =>
  Array.isArray(response) ? response : 'templates' in response ? response.templates : response.elements;

export function CreativeLibrary({ projects }: { projects: Array<{ id: string; title: string }> }) {
  const [kind, setKind] = useState<Collection>('themes');
  const [items, setItems] = useState<Entry[] | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [projectId, setProjectId] = useState('');
  const collection = collections[kind];
  const project = projects.find((item) => item.id === projectId) ?? projects[0];

  useEffect(() => {
    let current = true;
    api<EntryResponse>(collection.path).then((data) => {
      if (current) setItems(entriesOf(data));
    }).catch((e: unknown) => {
      if (!current) return;
      setItems([]);
      setError(errorText(e));
    });
    return () => { current = false; };
  }, [collection.path, revision]);

  function select(next: Collection) {
    if (next === kind) return;
    setItems(null);
    setError('');
    setEditing(null);
    setKind(next);
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setEditing(null);
      setRevision((value) => value + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const visible = items?.filter((entry) => nameOf(entry).toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru')));
  return (
    <section aria-label="Моё творчество">
      <h2>Моё творчество</h2>
      <label>
        Раздел{' '}
        <select value={kind} disabled={busy} onChange={(e) => select(e.target.value as Collection)}>
          {Object.entries(collections).map(([id, section]) => <option key={id} value={id}>{section.title}</option>)}
        </select>
      </label>{' '}
      <input type="search" aria-label="Поиск в моём творчестве" placeholder="Поиск по названию" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p role="alert">{error}</p>}
      {items === null && <p role="status">Загрузка…</p>}
      {!error && items?.length === 0 && <p>{collection.empty}</p>}
      {items && items.length > 0 && visible?.length === 0 && <p>Ничего не найдено.</p>}
      {(kind === 'elements' || kind === 'fonts') && project && (
        <p>
          <label>Сборка{' '}
            <select value={project.id} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}
            </select>
          </label>{' '}
          <Link href={`/app/projects/${project.id}/edit`}>Открыть редактор</Link>
        </p>
      )}
      <ul aria-label={collection.title} style={{ listStyle: 'none', padding: 0 }}>
        {visible?.map((entry) => {
          const path = `/${kind}/${entry.id}`;
          const name = nameOf(entry);
          return (
            <li key={entry.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', padding: '8px 0' }}>
              {editing?.id === entry.id ? (
                <form onSubmit={(e) => {
                  e.preventDefault();
                  if (editing.name.trim()) void run(() => api(path, { method: collection.rename, body: { name: editing.name.trim() } }));
                }}>
                  <input aria-label="Новое название" value={editing.name} maxLength={kind === 'themes' ? 80 : 120} onChange={(e) => setEditing({ id: entry.id, name: e.target.value })} />
                  {' '}<button disabled={busy || !editing.name.trim()}>Сохранить</button>
                  {' '}<button type="button" disabled={busy} onClick={() => setEditing(null)}>Отмена</button>
                </form>
              ) : (
                <>
                  <strong style={{ flex: '1 1 160px' }}>{name}</strong>
                  {kind === 'themes' && <Link href={`/app/themes/${entry.id}/edit`}>Открыть тему</Link>}
                  {kind === 'templates' && (
                    <button type="button" disabled={busy} onClick={() => void run(async () => {
                      const made = await api<{ id: string }>('/projects', { method: 'POST', body: { templateId: entry.id } });
                      window.location.assign(`/app/projects/${made.id}/edit`);
                    })}>Создать сборку</button>
                  )}
                  <button type="button" disabled={busy} onClick={() => setEditing({ id: entry.id, name })}>Переименовать</button>
                  <button type="button" disabled={busy} onClick={() => {
                    if (window.confirm(`Удалить «${name}»?`)) void run(() => api(path, { method: 'DELETE' }));
                  }}>Удалить</button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
