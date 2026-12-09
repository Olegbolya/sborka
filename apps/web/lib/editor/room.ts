import { type ProjectDocument, ROOM_ROLES_MAX, type RoomRole, type ServiceMember, SERVICE_MEMBERS_MAX, createId } from '@blokum/schema';
import { type Recipe } from './commands';
import { setSettings } from './logic';

type Room = NonNullable<ProjectDocument['settings']['room']>;

const withMembers = (change: (members: ServiceMember[]) => ServiceMember[]): Recipe =>
  setSettings((s) => {
    const room: Room = s.room ?? { enabled: true, journal: 'organizer' };
    const members = change([...(room.serviceMembers ?? [])]);
    const { serviceMembers: _drop, ...rest } = room;
    return { ...s, room: members.length > 0 ? { ...rest, serviceMembers: members } : rest };
  });

/** PL-31 · a new character of the game: «Служебный участник N», without a photo; nothing past the limit. */
export const addServiceMember = (made?: (id: string) => void): Recipe =>
  withMembers((members) => {
    if (members.length >= SERVICE_MEMBERS_MAX) return members;
    const id = createId();
    made?.(id);
    return [...members, { id, name: `Служебный участник ${members.length + 1}`, avatar: null }];
  });

/** PL-31 · the name, the photo («без фото» — null) or «создан …» (empty — the moment the room began) of a character. */
export const patchServiceMember = (id: string, change: { name?: string; avatar?: ServiceMember['avatar']; created?: string }): Recipe =>
  withMembers((members) =>
    members.map((m) => {
      if (m.id !== id) return m;
      const next: ServiceMember = { ...m, ...(change.name !== undefined ? { name: change.name.trim() } : {}), ...(change.avatar !== undefined ? { avatar: change.avatar } : {}) };
      if (change.created === undefined) return next;
      const { created: _old, ...rest } = next;
      return change.created.trim() ? { ...rest, created: change.created.trim() } : rest;
    }),
  );

export const removeServiceMember = (id: string): Recipe => withMembers((members) => members.filter((m) => m.id !== id));

const withRoles = (change: (roles: RoomRole[]) => RoomRole[]): Recipe =>
  setSettings((s) => {
    const room: Room = s.room ?? { enabled: true, journal: 'organizer' };
    const roles = change([...(room.roles ?? [])]);
    const { roles: _drop, ...rest } = room;
    return { ...s, room: roles.length > 0 ? { ...rest, roles } : rest };
  });

/** AC-21 · a new role of the game: «Роль N», secret, no number («оставшиеся»); nothing past the limit. */
export const addRole = (made?: (id: string) => void): Recipe =>
  withRoles((roles) => {
    if (roles.length >= ROOM_ROLES_MAX) return roles;
    const id = createId();
    made?.(id);
    return [...roles, { id, name: `Роль ${roles.length + 1}`, description: '', secret: true, service: false }];
  });

/** AC-21 · the name, the words, secret or explicit, service, and the number («оставшиеся» — `count` null) of a role. */
export const patchRole = (id: string, change: { name?: string; description?: string; secret?: boolean; service?: boolean; count?: number | null }): Recipe =>
  withRoles((roles) =>
    roles.map((r) => {
      if (r.id !== id) return r;
      const { count: _old, ...rest } = r;
      const count = change.count === undefined ? r.count : change.count === null ? undefined : change.count;
      return { ...rest, ...(change.name !== undefined ? { name: change.name.trim() } : {}), ...(change.description !== undefined ? { description: change.description.trim() } : {}), ...(change.secret !== undefined ? { secret: change.secret } : {}), ...(change.service !== undefined ? { service: change.service } : {}), ...(count !== undefined ? { count } : {}) };
    }),
  );

export const removeRole = (id: string): Recipe => withRoles((roles) => roles.filter((r) => r.id !== id));
