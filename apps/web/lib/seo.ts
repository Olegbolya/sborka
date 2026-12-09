import type { MetadataRoute } from 'next';
import { LEGAL_LINKS } from './landing/content';

/** Переменные окружения сервера (в тестах — обычный объект). */
export type Env = Readonly<Record<string, string | undefined>>;

/**
 * P10.1 · поисковые системы. Сайт открыт для индексации, только если на сервере `SITE_INDEXABLE=1`
 * (`infra/server.env`, деплой переносит в `.env.prod`); иначе — `noindex` на страницах и запрет в robots.txt.
 */
export function siteIndexable(env: Env = process.env): boolean {
  return env.SITE_INDEXABLE === '1';
}

/** Адрес сайта без косой черты в конце: из `PUBLIC_URL` (его ставит деплой по `DOMAIN`), иначе основной домен. */
export function siteUrl(env: Env = process.env): string {
  const raw = (env.PUBLIC_URL ?? '').trim();
  return (/^https?:\/\/[^\s/]+/.test(raw) ? raw : 'https://blokker.ru').replace(/\/+$/, '');
}

/** Страницы, которые показываются в поиске: лендинг и документы. */
export function publicPaths(): string[] {
  return ['/', '/tariffs', '/examples', '/help', ...LEGAL_LINKS.map((l) => `/legal/${l.type}`)];
}

/**
 * Разделы, которые поисковикам не нужны: кабинет, редактор, админка, вход, переписка с поддержкой,
 * служебные страницы, формы обращений и сборки пользователей (их автор делится ссылкой сам, в поиск они не попадают).
 */
export const PRIVATE_PREFIXES: readonly string[] = [
  '/api/', '/account', '/admin', '/app', '/cabinet', '/copy', '/dev', '/login', '/onboarding', '/out',
  '/b/', '/g/', '/q/', '/s/', '/t/', '/help/questions/',
  // Формы и согласия по конкретной сборке — не документы для поиска.
  '/legal/consent/', '/legal/copyright', '/legal/data-request', '/legal/report',
];

export function robotsFile(env: Env = process.env): MetadataRoute.Robots {
  if (!siteIndexable(env)) return { rules: { userAgent: '*', disallow: '/' } };
  const base = siteUrl(env);
  return {
    rules: { userAgent: '*', allow: '/', disallow: [...PRIVATE_PREFIXES] },
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}

export function sitemapFile(env: Env = process.env): MetadataRoute.Sitemap {
  if (!siteIndexable(env)) return [];
  const base = siteUrl(env);
  return publicPaths().map((path) => ({
    url: `${base}${path === '/' ? '/' : path}`,
    changeFrequency: path.startsWith('/legal/') ? 'monthly' : 'weekly',
    priority: path === '/' ? 1 : path.startsWith('/legal/') ? 0.3 : 0.7,
  }));
}
