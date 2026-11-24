import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AdminShell } from '../../components/admin/AdminShell';
import { ConsentGate } from '../../components/auth/ConsentGate';

export const metadata: Metadata = { title: 'Админка — Блоккер', robots: { index: false, follow: false } };

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AdminShell>
      <ConsentGate />
      {children}
    </AdminShell>
  );
}
