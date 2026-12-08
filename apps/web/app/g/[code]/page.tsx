import { RoomScreen } from '../../../components/room/RoomScreen';

/** PL-27 · the entry into a room of «Совместная игра» by its link or QR; not indexed (the members' names are personal data). */
export const metadata = { title: 'Совместная игра — Блоккер', robots: { index: false, follow: false } };

/** Q-06 · `?s=` is the code of the access point of the QR the member scanned: the entries and the passages are counted for it. */
export default async function RoomPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ s?: string | string[] }> }) {
  const { code } = await params;
  const { s } = await searchParams;
  const source = typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(s) ? s : null;
  return <RoomScreen code={code} source={source} />;
}
