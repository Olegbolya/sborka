'use client';
import { useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api-browser';
import { dateTime } from '../../lib/admin/format';
import { Notice, css, useAction, useLoad } from './ui';

interface Status {
  configured: boolean;
  linked: boolean;
  linkedAt: string | null;
}

/**
 * P0.6 · ADR-149 · «Тревоги во ВКонтакте»: администратор подключает свой диалог с сообществом Блоккера для тревог о сбоях.
 * Это отдельная привязка: диалог для сообщений о прохождениях (аккаунт → «Уведомления во ВКонтакте») тревог не получает.
 */
export function AlertsVk() {
  const { data: status, error, reload } = useLoad(() => api<Status>('/admin/alerts/vk'));
  const [link, setLink] = useState<{ url: string; code: string } | null>(null);
  const action = useAction(reload);
  const [linkError, setLinkError] = useState('');
  const connect = async (): Promise<void> => {
    setLinkError('');
    try {
      setLink(await api<{ url: string; code: string }>('/admin/alerts/vk/link', { method: 'POST' }));
    } catch (e) {
      setLinkError(errorText(e));
    }
  };

  // While the link is open the dialog may be linked any moment: ask again every few seconds.
  useEffect(() => {
    if (!link || status?.linked) return;
    const timer = window.setInterval(reload, 3000);
    return () => window.clearInterval(timer);
  }, [link, status?.linked, reload]);

  return (
    <div style={css.card} aria-label="Тревоги во ВКонтакте" data-testid="alerts-vk">
      <strong>Тревоги во ВКонтакте</strong>
      <p style={css.muted}>Сообщения о сбоях: сайт или база не отвечают, кончается место на диске, не сделалась резервная копия, ошибки сервера. Приходят только администраторам, которые подключились здесь.</p>
      {error ? <p role="alert" style={css.error}>{error}</p> : null}
      <Notice error={action.error || linkError} ok={action.ok} />
      {!status ? null : !status.configured ? (
        <p style={{ color: '#dc2626', margin: '6px 0 0' }} data-testid="alerts-vk-off">
          На сервере не задан ключ сообщества ВКонтакте — тревоги пишутся только в журнал сервера.
        </p>
      ) : status.linked ? (
        <>
          <p style={{ margin: '6px 0 10px' }} data-testid="alerts-vk-linked">
            Подключено{status.linkedAt ? ` ${dateTime(status.linkedAt)}` : ''}: тревоги приходят вам в диалог с сообществом Блоккера.
          </p>
          <div style={css.row}>
            <button type="button" style={css.btn} disabled={action.busy} onClick={() => void action.run(() => api('/admin/alerts/vk/test', { method: 'POST' }), 'Проверочная тревога отправлена — посмотрите сообщения ВКонтакте.')} data-testid="alerts-vk-test">
              Отправить проверочную тревогу
            </button>
            <button type="button" style={css.btnLight} disabled={action.busy} onClick={() => void action.run(async () => { await api('/admin/alerts/vk', { method: 'DELETE' }); setLink(null); }, 'Тревоги во ВКонтакте отключены.')} data-testid="alerts-vk-unlink">
              Отключить
            </button>
          </div>
        </>
      ) : link ? (
        <>
          <p style={{ margin: '6px 0 10px' }}>Откройте диалог с сообществом Блоккера в том аккаунте ВКонтакте, куда должны приходить тревоги, и нажмите «Начать». Ссылка работает 15 минут.</p>
          <a href={link.url} target="_blank" rel="noopener noreferrer" style={{ ...css.btn, display: 'inline-block', textDecoration: 'none' }} data-testid="alerts-vk-open">
            Открыть ВКонтакте
          </a>
          <p style={css.muted}>
            Если диалог открылся, но подключение не произошло, отправьте сообществу этот код: <code data-testid="alerts-vk-code">{link.code}</code>
          </p>
        </>
      ) : (
        <button type="button" style={{ ...css.btn, marginTop: 6 }} disabled={action.busy} onClick={() => void connect()} data-testid="alerts-vk-connect">
          Подключить ВКонтакте для тревог
        </button>
      )}
    </div>
  );
}
