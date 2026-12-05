import { type ProjectDocument, type ServiceMember, SERVICE_MEMBERS_MAX, createId } from '@blokum/schema';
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
