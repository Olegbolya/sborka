import { SitePage } from '../../../components/landing/SiteChrome';
import { MediaLibrary } from '../../../components/cabinet/MediaLibrary';

export const metadata = { title: 'Мои файлы — Блоккер' };

/** D-08 · LB-03 · ADR-133 · the creator's media library: upload, look, see where a file is used, delete. */
export default function MediaPage() {
  return (
    <SitePage cabinet="media">
      <section className="lp-section">
        <div className="lp-wrap">
          <h1 className="lp-page-title">Мои файлы</h1>
          <MediaLibrary />
        </div>
      </section>
    </SitePage>
  );
}
