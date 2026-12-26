'use client';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { api, isApiError } from '../../lib/api-browser';

const path = '/auth/account/background-export';
const isId = (id: string | null): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{16}$/.test(id);
type Job = { id: string; status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'REVOKED' };
type Snapshot = { readyId: string | null; job: Job | null };

export function BackgroundExport({ buttonStyle, rowStyle }: { buttonStyle: CSSProperties; rowStyle: CSSProperties }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const inFlight = useRef(false);
  const tracked = useRef<string | null>(null);

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const id = tracked.current;
        const data = await api<Snapshot>(isId(id) ? `${path}/${id}` : path);
        if (cancelled || inFlight.current) return;
        setSnapshot(data);
        if (data.job?.status === 'QUEUED' || data.job?.status === 'RUNNING') {
          tracked.current = data.job.id;
          timer = setTimeout(() => void read(), 2000);
        }
      } catch {
        if (cancelled || inFlight.current) return;
        setSnapshot(null);
        setMessage('Не удалось проверить состояние выгрузки.');
      }
    }
    void read();
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer); };
  }, [busy, refresh]);

  const readyId = snapshot?.readyId ?? null;
  const preparing = snapshot?.job?.status === 'QUEUED' || snapshot?.job?.status === 'RUNNING';

  async function change(method: 'POST' | 'DELETE') {
    if (!snapshot || inFlight.current) return;
    if (method === 'POST' && preparing) return;
    if (method === 'DELETE' && (!isId(readyId) || !window.confirm('Удалить сохранённую выгрузку вместе с её незавершённой заменой?'))) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (method === 'POST') {
        const job = await api<Job>(path, { method, body: { expectedReadyId: readyId } });
        tracked.current = job.id;
      } else {
        await api(`${path}/${readyId}`, { method });
        tracked.current = null;
      }
    } catch (e) {
      tracked.current = null;
      setMessage(isApiError(e) && e.status === 409
        ? 'Сохранённая выгрузка изменилась в другом сеансе. Проверьте текущее состояние.'
        : 'Не удалось подтвердить действие. Проверьте текущее состояние.');
    } finally {
      setSnapshot(null);
      inFlight.current = false;
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  }

  return (
    <div aria-label="Фоновая выгрузка данных" role="group">
      <h2>Фоновая выгрузка</h2>
      <p>Можно закрыть страницу и вернуться позже. Готовый файл доступен без срока хранения, пока вы его не замените или не удалите.</p>
      {preparing && <p role="status">Готовим файл…</p>}
      {snapshot?.job?.status === 'FAILED' && <p role="status">Не удалось подготовить файл. Попробуйте ещё раз.</p>}
      {message && <p role="alert">{message}</p>}
      {!snapshot && !busy && (message
        ? <button type="button" style={buttonStyle} onClick={() => { tracked.current = null; setMessage(null); setRefresh((n) => n + 1); }}>Проверить состояние</button>
        : <p role="status">Проверяем состояние выгрузки…</p>)}
      <div style={rowStyle}>
        {isId(readyId) && <a href={`/api/v1${path}/${readyId}/download`} download="blokum-export.json">Скачать готовый файл</a>}
        {snapshot && !preparing && (
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => void change('POST')}>
            {isId(readyId) ? 'Подготовить новую версию' : 'Подготовить файл'}
          </button>
        )}
        {isId(readyId) && (
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => void change('DELETE')}>Удалить сохранённый файл</button>
        )}
      </div>
    </div>
  );
}
