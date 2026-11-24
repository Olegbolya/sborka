import type { ReactNode } from 'react';
import { ConsentGate } from '../../components/auth/ConsentGate';

/** A-02 · the documents are accepted before the section is used (review P11.7-1, В-2). */
export default function SectionLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ConsentGate />
      {children}
    </>
  );
}
