import { RoomScreen } from '../../../components/room/RoomScreen';

/** PL-27 · the entry into a room of «Совместная игра» by its link or QR; not indexed (the members' names are personal data). */
export const metadata = { title: 'Совместная игра — Блоккер', robots: { index: false, follow: false } };

export default async function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <RoomScreen code={code} />;
}
