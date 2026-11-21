'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, uploadMedia } from '../../lib/api-browser';

/**
 * D-08 · LB-03 · ADR-133 · «Мои файлы»: everything the creator uploaded, with its kind, size and state; upload (a large video goes in
 * parts); delete — if the file is used in a project, a theme or an element, the list of places is shown and the deletion is asked again.
 */
interface FileRow {
  id: string;
  kind: string;
  status: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

interface Usage {
  kind: 'theme' | 'template' | 'library_item' | 'project' | 'element';
  id: string;
  name: string;
}

const KIND: Record<string, string> = { IMAGE: 'Картинка', GIF: 'GIF-анимация', VIDEO: 'Видео', AUDIO: 'Звук', LOTTIE: 'Анимация', FONT_SOURCE: 'Шрифт' };
const STATUS: Record<string, string> = { UPLOADED: 'ждёт обработки', PROCESSING: 'обрабатывается', READY: 'готов', REJECTED: 'не прошёл проверку', BLOCKED: 'заблокирован' };
const WHERE: Record<Usage['kind'], string> = { project: 'сборка', theme: 'тема', template: 'шаблон', library_item: 'библиотека', element: 'мой элемент' };

const size = (b: number): string => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`);
const date = (iso: string): string => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

export function MediaLibrary() {
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [asking, setAsking] = useState<{ id: string; usages: Usage[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async (cursor?: string) => {
    const page = await api<{ items: FileRow[]; nextCursor: string | null }>(`/media?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    setFiles((prev) => (cursor && prev ? [...prev, ...page.items] : page.items));
    setNext(page.nextCursor);
  }, []);

  useEffect(() => {
    load().catch((e: unknown) => setMessage(errorText(e)));
  }, [load]);

  const upload = async (list: FileList | null): Promise<void> => {
    if (!list || list.length === 0) return;
    setBusy(true);
    setMessage('');
    try {
      for (const file of Array.from(list)) {
        setProgress(0);
        await uploadMedia<FileRow>(file, file.name, setProgress);
      }
      setMessage(list.length === 1 ? 'Файл загружен. Он появится в сборках, когда пройдёт проверку.' : 'Файлы загружены. Они появятся в сборках, когда пройдут проверку.');
      await load();
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
      setProgress(null);
      if (input.current) input.current.value = '';
    }
  };

  const remove = async (id: string, confirm: boolean): Promise<void> => {
    setBusy(true);
    setMessage('');
    try {
      const res = await api<{ deleted: boolean; usages: Usage[] }>(`/media/${encodeURIComponent(id)}${confirm ? '?confirm=true' : ''}`, { method: 'DELETE' });
      if (!res.deleted) {
        setAsking({ id, usages: res.usages });
        return;
      }
      setAsking(null);
      setFiles((prev) => (prev ? prev.filter((f) => f.id !== id) : prev));
      setMessage('Файл удалён, место под файлы освободилось.');
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="media-library">
      <p className="lp-note">Картинки, GIF, видео, звуки и анимации, которые вы загрузили. Файл проверяется антивирусом и обрабатывается — до этого участники его не видят.</p>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', margin: '16px 0' }}>
        <label className="lp-btn" style={{ cursor: busy ? 'default' : 'pointer' }}>
          {busy && progress !== null ? `Загрузка… ${Math.round(progress * 100)} %` : 'Загрузить файлы'}
          <input ref={input} type="file" multiple hidden disabled={busy} accept="image/*,video/*,audio/*,.json,.lottie" onChange={(e) => void upload(e.target.files)} aria-label="Загрузить файлы" />
        </label>
      </div>
      {message ? <p role="status" className="lp-note" data-testid="media-message">{message}</p> : null}
      {asking ? (
        <div role="alertdialog" aria-label="Файл используется" style={{ border: '1px solid var(--lp-line, #e5e2dc)', borderRadius: 12, padding: 16, margin: '12px 0' }}>
          <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Файл используется — после удаления на этих местах будет пусто:</p>
          <ul style={{ margin: '0 0 12px', paddingLeft: 20 }}>
            {asking.usages.map((u) => (
              <li key={`${u.kind}-${u.id}`}>{WHERE[u.kind]}: «{u.name}»</li>
            ))}
          </ul>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="lp-btn" disabled={busy} onClick={() => void remove(asking.id, true)} style={{ background: '#dc2626' }}>Всё равно удалить</button>
            <button type="button" className="lp-btn lp-btn-ghost" disabled={busy} onClick={() => setAsking(null)}>Оставить</button>
          </div>
        </div>
      ) : null}
      {files === null ? (
        <p className="lp-note">Загрузка…</p>
      ) : files.length === 0 ? (
        <p className="lp-note" data-testid="media-empty">Пока нет ни одного файла.</p>
      ) : (
        <ul aria-label="Мои файлы" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12 }}>
          {files.map((f) => (
            <li key={f.id} data-testid="media-file" style={{ border: '1px solid var(--lp-line, #e5e2dc)', borderRadius: 12, padding: 10, display: 'grid', gap: 6 }}>
              <div style={{ aspectRatio: '4 / 3', borderRadius: 8, overflow: 'hidden', background: 'var(--lp-soft, rgba(127,127,127,.12))', display: 'grid', placeItems: 'center' }}>
                {f.kind === 'IMAGE' && f.status === 'READY' ? (
                  <img src={`/api/v1/media/${encodeURIComponent(f.id)}/file`} alt={`${KIND[f.kind]} от ${date(f.createdAt)}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" />
                ) : (
                  <span style={{ fontSize: 13, color: 'var(--muted)' }}>{KIND[f.kind] ?? 'Файл'}</span>
                )}
              </div>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{KIND[f.kind] ?? 'Файл'}{f.width && f.height ? `, ${f.width}×${f.height}` : ''}</span>
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>{size(f.bytes)} · {date(f.createdAt)} · {STATUS[f.status] ?? f.status}</span>
              <button type="button" className="lp-btn lp-btn-ghost lp-btn-small" disabled={busy} onClick={() => void remove(f.id, false)} aria-label={`Удалить: ${KIND[f.kind] ?? 'файл'} от ${date(f.createdAt)}`}>Удалить</button>
            </li>
          ))}
        </ul>
      )}
      {next ? (
        <button type="button" className="lp-btn lp-btn-ghost" style={{ marginTop: 16 }} onClick={() => void load(next).catch((e: unknown) => setMessage(errorText(e)))}>Показать ещё</button>
      ) : null}
    </div>
  );
}
