import { type RoomRole } from '@blokum/schema';
import { type Rng } from './random.js';

/**
 * AC-21, CN-07 · roles of a room (ADR-190): who gets which role when the roles are dealt, and who may know a role. Nothing here touches a
 * database or a clock — the server keeps the lock and the journal; it is the only one that tells a member what is in a role.
 */

/** A member as the roles see them. */
export interface RoleHolder {
  id: string;
  isService: boolean;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  /** The id of the role, null — none. */
  role: string | null;
  /** A secret role the organizer or a rule made known to everybody. */
  roleRevealed: boolean;
}

export interface RoleAssignment {
  memberId: string;
  role: string | null;
}

export interface DealResult {
  assignments: RoleAssignment[];
  problems: string[];
}

/**
 * Deals the roles by chance among the members who play and are in the game (never a service member, never an excluded one). A member who
 * holds a «служебная» role keeps it and is left out. Roles with a number take exactly that many; the ones with no number («оставшиеся»)
 * share what is left, one by one. Nobody gets two roles; more places than members leaves places empty, fewer leaves members with none.
 */
export function dealRoles(roles: readonly RoomRole[], members: readonly RoleHolder[], rng: Rng): DealResult {
  const problems: string[] = [];
  const serviceIds = new Set(roles.filter((r) => r.service).map((r) => r.id));
  const dealable = roles.filter((r) => !r.service);
  const pool = rng.shuffle(members.filter((m) => !m.isService && m.status === 'IN_GAME' && !(m.role !== null && serviceIds.has(m.role))));
  const places: string[] = [];
  for (const r of dealable) if (r.count !== undefined) for (let i = 0; i < r.count; i++) places.push(r.id);
  if (places.length > pool.length) problems.push(`Ролей с числом больше, чем участников в игре (${places.length} из ${pool.length}): лишние остались без хозяина`);
  const rest = dealable.filter((r) => r.count === undefined);
  const exact = places.slice(0, pool.length);
  const assignments: RoleAssignment[] = pool.map((m, i) => ({ memberId: m.id, role: exact[i] ?? null }));
  if (rest.length > 0) {
    let k = 0;
    for (const a of assignments) {
      if (a.role === null) {
        a.role = rest[k % rest.length]!.id;
        k += 1;
      }
    }
  }
  // The places were taken in a random order, so who gets a rarer role is by chance too.
  return { assignments: rng.shuffle(assignments), problems };
}

/** Does the member `viewer` know the role of `holder`: its holder, an explicit role, and a secret one that was revealed. The organizer reads the journal, not this. */
export function roleVisibleTo(roles: readonly RoomRole[], holder: Pick<RoleHolder, 'id' | 'role' | 'roleRevealed'>, viewerId: string | null): boolean {
  if (holder.role === null) return false;
  if (holder.id === viewerId) return true;
  const def = roles.find((r) => r.id === holder.role);
  return def !== undefined && (!def.secret || holder.roleRevealed);
}

/** What a member sees of a role. */
export interface RoleView {
  id: string;
  name: string;
  description: string;
  secret: boolean;
}

export const roleView = (def: RoomRole): RoleView => ({ id: def.id, name: def.name, description: def.description, secret: def.secret });

/** The roles `viewer` knows about the members: its own, the explicit ones and the revealed ones. */
export function visibleRoles(roles: readonly RoomRole[], holders: readonly RoleHolder[], viewerId: string | null): Array<{ memberId: string; role: RoleView }> {
  const out: Array<{ memberId: string; role: RoleView }> = [];
  for (const h of holders) {
    if (h.isService || !roleVisibleTo(roles, h, viewerId)) continue;
    const def = roles.find((r) => r.id === h.role);
    if (def) out.push({ memberId: h.id, role: roleView(def) });
  }
  return out;
}

/** The status a condition `roomMember`/`status` compares: SERVICE for a service member. */
export const memberStatusOf = (m: Pick<RoleHolder, 'isService' | 'status'>): string => (m.isService ? 'SERVICE' : m.status);
