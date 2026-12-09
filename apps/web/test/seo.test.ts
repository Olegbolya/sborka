import { describe, expect, it } from 'vitest';
import { LEGAL_LINKS } from '../lib/landing/content.js';
import { PRIVATE_PREFIXES, publicPaths, robotsFile, siteIndexable, siteUrl, sitemapFile } from '../lib/seo.js';

const open = { SITE_INDEXABLE: '1', PUBLIC_URL: 'https://blokker.ru' };
const closed = { PUBLIC_URL: 'https://blokker.ru' };

describe('P10.1 · поисковые системы: robots.txt и sitemap.xml', () => {
  it('P10.1 · без SITE_INDEXABLE=1 сайт закрыт: robots.txt запрещает всё, sitemap пуст', () => {
    expect(siteIndexable(closed)).toBe(false);
    expect(siteIndexable({ SITE_INDEXABLE: '0' })).toBe(false);
    expect(siteIndexable({ SITE_INDEXABLE: 'true' })).toBe(false);
    expect(robotsFile(closed)).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(sitemapFile(closed)).toEqual([]);
  });

  it('P10.1 · с SITE_INDEXABLE=1 robots.txt открывает сайт, закрывает кабинет, админку и сборки пользователей, указывает sitemap', () => {
    const robots = robotsFile(open);
    expect(robots.sitemap).toBe('https://blokker.ru/sitemap.xml');
    expect(robots.host).toBe('https://blokker.ru');
    const rule = Array.isArray(robots.rules) ? robots.rules[0]! : robots.rules;
    expect(rule.allow).toBe('/');
    for (const p of ['/cabinet', '/admin', '/account', '/login', '/s/', '/q/', '/b/', '/g/', '/t/', '/help/questions/', '/api/', '/legal/consent/', '/legal/report', '/legal/data-request', '/legal/copyright']) {
      expect(rule.disallow).toContain(p);
    }
  });

  it('P10.1 · sitemap перечисляет лендинг и все документы из подвала полными адресами и ни одного закрытого раздела', () => {
    const urls = sitemapFile(open).map((e) => e.url);
    expect(urls).toEqual(expect.arrayContaining(['https://blokker.ru/', 'https://blokker.ru/tariffs', 'https://blokker.ru/examples', 'https://blokker.ru/help']));
    for (const l of LEGAL_LINKS) expect(urls).toContain(`https://blokker.ru/legal/${l.type}`);
    expect(urls).toHaveLength(publicPaths().length);
    for (const u of urls) {
      const path = u.slice('https://blokker.ru'.length);
      expect(PRIVATE_PREFIXES.some((p) => path.startsWith(p))).toBe(false);
    }
  });

  it('P10.1 · адрес сайта берётся из PUBLIC_URL без косой черты в конце; без него или с мусором — основной домен', () => {
    expect(siteUrl({ PUBLIC_URL: 'https://example.test/' })).toBe('https://example.test');
    expect(siteUrl({})).toBe('https://blokker.ru');
    expect(siteUrl({ PUBLIC_URL: 'не адрес' })).toBe('https://blokker.ru');
    expect(robotsFile({ SITE_INDEXABLE: '1', PUBLIC_URL: 'https://example.test' }).sitemap).toBe('https://example.test/sitemap.xml');
  });
});
