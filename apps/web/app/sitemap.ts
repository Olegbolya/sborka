import type { MetadataRoute } from 'next';
import { sitemapFile } from '../lib/seo';

// Значение SITE_INDEXABLE читается на сервере при каждом запросе, а не замораживается при сборке.
export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapFile();
}
