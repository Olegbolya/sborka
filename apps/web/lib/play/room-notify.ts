import { type RoomMessage } from './room-sync';

/**
 * PL-32 · what a member is told about while the page of the game is open: a personal message from someone else and an announcement of
 * «Системы» to everybody (a vote began, a draw was made). The member's own messages and the chat of the others only fill the feed.
 */
export function isNotable(m: RoomMessage, meId: string): boolean {
  if (m.from.kind === 'MEMBER' && m.from.memberId === meId) return false;
  return m.to === meId || (m.to === null && m.from.kind === 'SYSTEM');
}

/** PL-32 · the title of the tab with the number of unread messages in front: «(2) Тридцать дней». */
export function badgedTitle(title: string, unread: number): string {
  const plain = title.replace(/^\(\d+\) /u, '');
  return unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${plain}` : plain;
}

/** PL-32 · the text of the system notification: who and what, cut to fit. */
export function notificationBody(m: RoomMessage): string {
  const text = m.text.length > 140 ? `${m.text.slice(0, 140)}…` : m.text;
  return `${m.from.name}: ${text}`;
}

/**
 * PL-32 · a short sound of a new message, made by the browser itself (two soft notes): no file, no foreign source. The context of sound
 * is made on the first tap of the member — a browser plays nothing before it.
 */
export class RoomChime {
  private ctx: AudioContext | null = null;

  /** Called from a tap: from now on the page may play. */
  unlock(): void {
    if (this.ctx || typeof window === 'undefined' || typeof window.AudioContext !== 'function') return;
    try {
      this.ctx = new window.AudioContext();
    } catch {
      this.ctx = null;
    }
  }

  play(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime;
    [880, 1175].forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      const t = start + i * 0.12;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.2);
    });
  }
}
