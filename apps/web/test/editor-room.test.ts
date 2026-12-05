import { describe, expect, it } from 'vitest';
import { ProjectDocument, SERVICE_MEMBERS_MAX, createDocument, toPublicDocument } from '@blokum/schema';
import { addServiceMember, patchServiceMember, removeServiceMember } from '../lib/editor/room';
import { createEditorStore } from '../lib/editor/store';

const setup = () => {
  const doc = createDocument({ title: 'Тридцать дней' });
  doc.settings.room = { enabled: true, journal: 'organizer' };
  const store = createEditorStore(doc);
  return { st: () => store.getState() };
};

describe('P13.3 · PL-31 · служебные участники в редакторе (панель «Совместная игра»)', () => {
  it('PL-31 · добавить, назвать, дать фото или «без фото», подпись «создан …»; пустая подпись — время начала игры; документ проходит схему', () => {
    const { st } = setup();
    let id = '';
    st().apply(addServiceMember((m) => (id = m)), { label: 'Добавить' });
    expect(st().doc.settings.room!.serviceMembers).toEqual([{ id, name: 'Служебный участник 1', avatar: null }]);
    st().apply(patchServiceMember(id, { name: '  Ноль ' }), { label: 'Имя' });
    st().apply(patchServiceMember(id, { created: '30 ноября' }), { label: 'Создан' });
    st().apply(patchServiceMember(id, { avatar: { source: 'media', id: 'foto_nolya' } }), { label: 'Фото' });
    expect(st().doc.settings.room!.serviceMembers![0]).toEqual({ id, name: 'Ноль', avatar: { source: 'media', id: 'foto_nolya' }, created: '30 ноября' });
    st().apply(patchServiceMember(id, { avatar: null, created: '  ' }), { label: 'Без фото' });
    expect(st().doc.settings.room!.serviceMembers![0]).toEqual({ id, name: 'Ноль', avatar: null });
    expect(() => ProjectDocument.parse(st().doc)).not.toThrow();
    // The characters are part of the game the members see: the public document keeps them.
    expect(toPublicDocument(st().doc).settings.room?.serviceMembers?.map((m) => m.name)).toEqual(['Ноль']);
  });

  it('PL-31 · пустое имя не принимается, больше предела не добавляется, удаление убирает и пустой список', () => {
    const { st } = setup();
    let id = '';
    st().apply(addServiceMember((m) => (id = m)), { label: 'Добавить' });
    st().apply(patchServiceMember(id, { name: '   ' }), { label: 'Имя' });
    expect(st().doc.settings.room!.serviceMembers![0]!.name).toBe('Служебный участник 1');
    for (let i = 1; i < SERVICE_MEMBERS_MAX + 3; i++) st().apply(addServiceMember(), { label: 'Добавить' });
    expect(st().doc.settings.room!.serviceMembers).toHaveLength(SERVICE_MEMBERS_MAX);
    for (const m of [...st().doc.settings.room!.serviceMembers!]) st().apply(removeServiceMember(m.id), { label: 'Удалить' });
    expect(st().doc.settings.room).toEqual({ enabled: true, journal: 'organizer' });
  });
});
