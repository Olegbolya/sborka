import { Editor } from '../../../../../components/editor/Editor';

export const metadata = { title: 'Редактор — Блоккер' };

export default async function EditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ preview?: string }> }) {
  const { id } = await params;
  const { preview } = await searchParams;
  return <Editor projectId={id} initialPreview={preview === '1'} />;
}
