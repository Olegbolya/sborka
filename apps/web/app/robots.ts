import type { MetadataRoute } from 'next';
import { robotsFile } from '../lib/seo';

// Значение SITE_INDEXABLE читается на сервере при каждом запросе, а не замораживается при сборке.
export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return robotsFile();
}
