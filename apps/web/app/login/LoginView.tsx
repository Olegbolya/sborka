'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api-browser';

const s = {
  main: { minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: '32px 16px' },
  card: { maxWidth: 420, width: '100%' },
  heading: { fontSize: 'clamp(26px, 6vw, 36px)', lineHeight: 1.15, margin: '0 0 8px', letterSpacing: '-0.02em' },
  sub: { fontSize: 15, color: 'var(--muted)', margin: '0 0 28px', lineHeight: 1.5 },
  error: { margin: '0 0 20px', padding: '12px 14px', borderRadius: 10, border: '1px solid #dc2626', color: '#b91c1c', fontSize: 14, lineHeight: 1.5 },
  btn: {
    display: 'block',
    width: '100%',
    padding: '14px 0',
    marginBottom: 12,
    fontSize: 16,
    fontWeight: 600,
    textAlign: 'center' as const,
    textDecoration: 'none',
    borderRadius: 10,
    color: '#fff',
  },
  vk: { background: '#0077ff' },
  yandex: { background: '#1d1b18' },
  note: { fontSize: 13, color: 'var(--muted)', margin: '16px 0 0', lineHeight: 1.5 },
};

/** A-01: sign-in is only through VK ID or Яндекс ID (ADR-033); both buttons start the server-side flow. */
export function LoginView({ failed, notConnected = false, blocked = false }: { failed: boolean; notConnected?: boolean; blocked?: boolean }) {
  // Only the services that are connected (in production — those with the owner's keys) get a button.
  const [providers, setProviders] = useState<{ vk: boolean; yandex: boolean } | null>(null);
  useEffect(() => {
    api<{ vk: boolean; yandex: boolean }>('/auth/oauth/providers')
      .then(setProviders)
      .catch(() => setProviders({ vk: true, yandex: true }));
  }, []);

  useEffect(() => {
    // A person who is already signed in does not need this page.
    api('/auth/me')
      .then(() => window.location.replace('/onboarding'))
      .catch(() => undefined);
  }, []);

  return (
    <main style={s.main}>
      <div style={s.card}>
        <h1 style={s.heading}>Вход в Блоккер</h1>
        <p style={s.sub}>Войдите через аккаунт, который у вас уже есть. Пароль придумывать не нужно.</p>
        {failed && (
          <p role="alert" style={s.error}>
            Не получилось войти. Вход был отменён или устарел — попробуйте ещё раз.
          </p>
        )}
        {blocked && (
          <p role="alert" style={s.error}>
            Вход и регистрация с этими данными закрыты. Если вы считаете, что это ошибка, напишите в поддержку.
          </p>
        )}
        {notConnected && (
          <p role="alert" style={s.error}>
            Вход через этот сервис пока не подключён.
          </p>
        )}
        {providers?.vk && (
          <a href="/api/v1/auth/oauth/vk/init" style={{ ...s.btn, ...s.vk }}>
            Войти через VK ID
          </a>
        )}
        {providers?.yandex && (
          <a href="/api/v1/auth/oauth/yandex/init" style={{ ...s.btn, ...s.yandex }}>
            Войти через Яндекс ID
          </a>
        )}
        {providers && !providers.vk && !providers.yandex && (
          <p role="status" style={s.sub}>
            Вход пока не подключён: сервисы входа ещё настраиваются.
          </p>
        )}
        <p style={s.note}>
          Нажимая кнопку, вы переходите к сервису входа. Условия и согласия мы покажем на следующем шаге. Заранее можно прочитать{' '}
          <a href="/legal/terms" target="_blank" rel="noreferrer">Пользовательское соглашение</a> и{' '}
          <a href="/legal/privacy" target="_blank" rel="noreferrer">Политику обработки персональных данных</a>.
        </p>
      </div>
    </main>
  );
}
