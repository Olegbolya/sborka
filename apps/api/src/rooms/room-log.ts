import { type VariableValue } from '@blokum/engine';

/** D-23 · entries from one address within this time of each other are «одновременные»: one person with several browsers, or a crowd at one table. */
export const SIMULTANEOUS_MS = 10 * 60_000;

/** The part of an entry that the grouping needs. */
export interface EntryPoint {
  id: string;
  memberId: string;
  kind: string;
  ipHash: string | null;
  at: Date;
}

export interface NetworkGroup {
  /** 1, 2, … in the order the groups began; the page shows «адрес № 1», never the hash itself. */
  network: number;
  memberIds: string[];
  from: string;
  to: string;
}

/**
 * D-23 · the entries that came from one address one after another, each within `SIMULTANEOUS_MS` of the one before, by at least two
 * different members: one group each. Only entries that bring somebody in count ('JOINED', 'RETURNED'); a group of one member (the same
 * person back again and again) is not a finding. The address is a hash that changes every day (TS-13): entries of different days never meet.
 */
export function networkGroups(entries: readonly EntryPoint[]): { groups: NetworkGroup[]; networkOf: Map<string, number> } {
  const byAddress = new Map<string, EntryPoint[]>();
  for (const e of entries) {
    if ((e.kind !== 'JOINED' && e.kind !== 'RETURNED') || !e.ipHash) continue;
    const list = byAddress.get(e.ipHash) ?? [];
    list.push(e);
    byAddress.set(e.ipHash, list);
  }
  const runs: EntryPoint[][] = [];
  for (const list of byAddress.values()) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
    let run: EntryPoint[] = [];
    for (const e of list) {
      if (run.length > 0 && e.at.getTime() - run[run.length - 1]!.at.getTime() > SIMULTANEOUS_MS) {
        runs.push(run);
        run = [];
      }
      run.push(e);
    }
    if (run.length > 0) runs.push(run);
  }
  const found = runs.filter((r) => new Set(r.map((e) => e.memberId)).size >= 2).sort((a, b) => a[0]!.at.getTime() - b[0]!.at.getTime() || a[0]!.id.localeCompare(b[0]!.id));
  const networkOf = new Map<string, number>();
  const groups = found.map((run, i): NetworkGroup => {
    for (const e of run) networkOf.set(e.id, i + 1);
    return { network: i + 1, memberIds: [...new Set(run.map((e) => e.memberId))], from: run[0]!.at.toISOString(), to: run[run.length - 1]!.at.toISOString() };
  });
  return { groups, networkOf };
}

/** A value of a variable as the journal says it: «12», ««да»», ««Аня», «Борис»». */
export function valueText(v: VariableValue | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (Array.isArray(v)) return v.length === 0 ? 'пусто' : v.map(String).join(', ');
  return String(v);
}

/** What happened at an entry, as the journal says it («вошёл(а)»). */
export const ENTRY_TEXT: Record<string, string> = {
  JOINED: 'вошёл(а) в игру',
  RETURNED: 'вернулся(лась) в игру',
  LEFT: 'вышел(ла) из игры',
  AWAY: 'пропал(а) из сети — нет ответа больше двух минут',
};
