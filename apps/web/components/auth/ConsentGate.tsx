'use client';
import { useEffect } from 'react';
import { api, isApiError } from '../../lib/api-browser';

/**
 * A-02 · review P11.7-1, В-2 · the cabinet, the editor and the admin need the accepted documents: the server refuses them with
 * `CONSENT_REQUIRED` anyway; here the person is sent to the page where the documents are accepted, before any section shows an error.
 * A person who is not signed in is left to the page itself (it sends to «/login»).
 */
export function ConsentGate() {
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // The operator's staff are not asked to accept the user agreement (ADR-154).
      const me = await api<{ role: string }>('/auth/me');
      if (me.role === 'ADMIN' || me.role === 'MODERATOR') return;
      const st = await api<{ completed: boolean }>('/auth/onboarding');
      if (!cancelled && !st.completed) window.location.replace('/onboarding');
    })()
      .catch((e: unknown) => {
        if (!isApiError(e)) throw e;
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}
