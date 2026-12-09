import { describe, expect, it } from 'vitest';
import {
  Action,
  createBlock,
  createDocument,
  createRule,
  createScreen,
  createVariable,
  hasErrors,
  isEmptyBlock,
  textOf,
  validateDocument,
  type ProjectDocument,
  type Screen,
} from '../src/index.js';

/** Document with screens; each non-final screen gets a «Дальше» button unless told otherwise. */
const docWith = (screens: Screen[], withButtons = true): ProjectDocument => {
  const doc = createDocument();
  doc.screens = screens.map((s, i) => (withButtons && i < screens.length - 1 ? { ...s, blocks: [...s.blocks, createBlock('button')] } : s));
  return doc;
};
const codes = (doc: ProjectDocument) => validateDocument(doc).map((i) => i.code);

describe('L-08: проверка логики перед публикацией', () => {
  it('L-08: линейная сборка с кнопками — без замечаний', () => {
    const doc = docWith([createScreen('1'), createScreen('2'), createScreen('3')]);
    expect(validateDocument(doc)).toEqual([]);
    expect(hasErrors(validateDocument(doc))).toBe(false);
  });

  it('L-08: экран без выхода — ошибка; последний экран и экран результата выходом не обязаны', () => {
    const doc = docWith([createScreen('Первый'), createScreen('Тупик'), createScreen('Финал')], false);
    const issues = validateDocument(doc);
    expect(issues.filter((i) => i.code === 'NO_EXIT').map((i) => i.message)).toEqual([
      'С экрана «Первый» нельзя уйти: добавьте кнопку перехода, таймер или автопереход',
      'С экрана «Тупик» нельзя уйти: добавьте кнопку перехода, таймер или автопереход',
    ]);
  });

  it('L-08: таймер, автопереход вопроса и видео «дальше после окончания» считаются выходом', () => {
    const q = createBlock('singleChoice');
    if (q.type === 'singleChoice') q.props.autoAdvance = true;
    const v = createBlock('video', { props: { media: null, nextOnEnd: true } });
    const doc = docWith(
      [createScreen('Таймер', { timer: { seconds: 10, onExpire: { kind: 'next' } } }), createScreen('Вопрос', { blocks: [q] }), createScreen('Видео', { blocks: [v] }), createScreen('Финал')],
      false,
    );
    q.children.forEach((c) => (c.textLayer = textOf('Ответ')));
    expect(codes(doc)).toEqual([]);
  });

  it('L-08: недостижимый экран — ошибка', () => {
    const a = createScreen('Старт');
    const b = createScreen('Забытый');
    const c = createScreen('Финал');
    const jump = createBlock('button');
    jump.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: jump.id } }, [{ kind: 'goTo', to: 'screen', screenId: c.id }])];
    a.blocks = [jump];
    b.blocks = [createBlock('button')];
    const doc = docWith([a, b, c], false);
    const issue = validateDocument(doc).find((i) => i.code === 'UNREACHABLE_SCREEN');
    expect(issue?.message).toBe('Экран «Забытый» недостижим: на него не ведёт ни один переход');
  });

  it('L-08: ветвление делает экран достижимым; экран результата достижим через результаты', () => {
    const a = createScreen('Вопрос');
    const yes = createScreen('Да');
    const res = createScreen('Итог', { kind: 'result' });
    a.branches = [{ id: 'branch0001', if: { kind: 'chance', percent: 50, affectsResult: false }, to: { kind: 'screen', screenId: yes.id } }];
    const doc = docWith([a, createScreen('Нет', { blocks: [] }), yes, res]);
    doc.results = [{ kind: 'scoreRange', id: 'result0001', key: 'итог', screenId: res.id, min: 0, max: 10 }];
    expect(codes(doc)).not.toContain('UNREACHABLE_SCREEN');
  });

  it('L-08: круг экранов без выхода — ошибка', () => {
    const a = createScreen('А');
    const b = createScreen('Б');
    const c = createScreen('В');
    const fin = createScreen('Финал');
    const toB = createBlock('button');
    toB.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: toB.id } }, [{ kind: 'goTo', to: 'screen', screenId: b.id }])];
    const toC = createBlock('button');
    toC.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: toC.id } }, [{ kind: 'goTo', to: 'screen', screenId: c.id }])];
    const toB2 = createBlock('button');
    toB2.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: toB2.id } }, [{ kind: 'goTo', to: 'screen', screenId: b.id }])];
    a.blocks = [toB];
    b.blocks = [toC];
    c.blocks = [toB2];
    const doc = docWith([a, b, c, fin], false);
    const loop = validateDocument(doc).find((i) => i.code === 'ENDLESS_LOOP');
    expect(loop?.message).toContain('«Б»');
    expect(loop?.message).toContain('«В»');
  });

  it('L-08: круг с выходом (кнопка «завершить») — не ошибка', () => {
    const a = createScreen('А');
    const b = createScreen('Б');
    const toA = createBlock('button');
    toA.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: toA.id } }, [{ kind: 'goTo', to: 'screen', screenId: a.id }])];
    const stop = createBlock('button');
    stop.rules = [createRule({ kind: 'tap', source: { kind: 'block', blockId: stop.id } }, [{ kind: 'finish' }])];
    a.blocks = [createBlock('button')];
    b.blocks = [toA, stop];
    const doc = docWith([a, b, createScreen('Финал')], false);
    expect(codes(doc)).not.toContain('ENDLESS_LOOP');
  });

  it('L-08: пустой вариант ответа — ошибка; с текстом или картинкой — нет', () => {
    const q = createBlock('singleChoice');
    q.children[0]!.textLayer = undefined;
    q.children[1]!.textLayer = undefined;
    q.children[1]!.style.fills = [{ kind: 'media', media: { source: 'media', id: 'photo00001' }, fit: 'cover', focal: { x: 0.5, y: 0.5 }, scale: 1 }];
    const doc = docWith([createScreen('В', { blocks: [q] }), createScreen('Ф')]);
    const empty = validateDocument(doc).filter((i) => i.code === 'EMPTY_OPTION');
    expect(empty).toHaveLength(1);
    expect(empty[0]?.message).toContain('Вариант ответа 1');
    expect(isEmptyBlock(q.children[1]!)).toBe(false);
  });

  it('L-08: вариант ответа должен лежать внутри вопроса', () => {
    const q = createBlock('singleChoice');
    if (q.type === 'singleChoice') q.props.options[0]!.blockId = 'elsewhere01';
    const doc = docWith([createScreen('В', { blocks: [q] }), createScreen('Ф')]);
    expect(codes(doc)).toContain('OPTION_NOT_CHILD');
  });

  it('L-08: ветка и таймер на удалённый экран, результат на удалённый экран', () => {
    const s = createScreen('В', {
      branches: [{ id: 'branch0001', if: { kind: 'chance', percent: 10, affectsResult: false }, to: { kind: 'screen', screenId: 'deleted001' } }],
      timer: { seconds: 5, onExpire: { kind: 'screen', screenId: 'deleted002' } },
    });
    const doc = docWith([s, createScreen('Ф')]);
    doc.results = [{ kind: 'tag', id: 'result0001', key: 'снеговик', screenId: 'deleted003', tag: 'снеговик' }];
    expect(codes(doc).filter((c) => c === 'MISSING_SCREEN')).toHaveLength(3);
  });
});

describe('SC-07: проверка сценариев перед публикацией', () => {
  it('SC-07: правило на удалённый блок, переменную, экран и вариант', () => {
    const s = createScreen('Игра');
    s.rules = [
      createRule({ kind: 'tap', source: { kind: 'block', blockId: 'deletedblk' } }, [
        { kind: 'setVariable', variableId: 'deletedvar', op: 'add', value: 1 },
        { kind: 'goTo', to: 'screen', screenId: 'deletedscr' },
        { kind: 'if', if: { kind: 'answer', questionBlockId: 'deletedq01', op: 'selected', optionId: 'deletedopt' }, then: [{ kind: 'finish' }], else: [] },
      ]),
    ];
    const doc = docWith([s, createScreen('Ф')]);
    const c = codes(doc);
    expect(c).toEqual(expect.arrayContaining(['MISSING_BLOCK', 'MISSING_VARIABLE', 'MISSING_SCREEN', 'MISSING_OPTION']));
  });

  it('SC-07: правило экрана не может управлять блоком с другого экрана', () => {
    const other = createBlock('shape');
    const s1 = createScreen('Первый');
    s1.rules = [createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'visibility', targets: [{ kind: 'block', blockId: other.id }], mode: 'show', animate: true }])];
    const doc = docWith([s1, createScreen('Второй', { blocks: [other] })]);
    expect(validateDocument(doc).find((i) => i.code === 'BLOCK_ON_OTHER_SCREEN')?.message).toBe(
      'Правило экрана «Первый» ссылается на блок с экрана «Второй»',
    );
  });

  it('SC-07: ссылки поведений (генератор, зоны, колесо, переворот) и переменные блока «Значение»', () => {
    const b = createBlock('shape', {
      behaviors: [
        { kind: 'spawner', prototypeId: 'ghost00001', area: { x: 0, y: 0, w: 390, h: 100 } },
        { kind: 'drag', snapToZones: ['ghostzone1'] },
      ],
    });
    const v = createBlock('value', { props: { variableId: 'novariable' } });
    const doc = docWith([createScreen('И', { blocks: [b, v] }), createScreen('Ф')]);
    const c = codes(doc);
    expect(c.filter((x) => x === 'MISSING_BLOCK')).toHaveLength(2);
    expect(c).toContain('MISSING_VARIABLE');
  });

  it('SC-07: существующие ссылки и переменные — без ошибок', () => {
    const score = createVariable('счёт', 'number', 0, true);
    const gift = createBlock('image');
    const s = createScreen('Игра', { blocks: [gift] });
    s.rules = [createRule({ kind: 'tap', source: { kind: 'copiesOf', blockId: gift.id } }, [{ kind: 'setVariable', variableId: score.id, op: 'add', value: 1 }, { kind: 'destroy', target: { kind: 'self' } }])];
    const doc = docWith([s, createScreen('Ф')]);
    doc.variables = [score];
    expect(validateDocument(doc)).toEqual([]);
  });

  it('TS-07: ссылка и копирование — только по жесту участника', () => {
    const s = createScreen('Ловушка');
    s.rules = [
      createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'openLink', url: 'https://example.org' }]),
      createRule({ kind: 'timer', mode: 'after', seconds: 1 }, [{ kind: 'if', if: { kind: 'chance', percent: 100, affectsResult: false }, then: [{ kind: 'copyText', text: 'x' }], else: [] }]),
    ];
    const btn = createBlock('button');
    btn.rules.push(createRule({ kind: 'tap', source: { kind: 'block', blockId: btn.id } }, [{ kind: 'openLink', url: 'https://example.org' }]));
    s.blocks = [btn];
    const doc = docWith([s, createScreen('Ф')], false);
    const gesture = validateDocument(doc).filter((i) => i.code === 'LINK_WITHOUT_GESTURE');
    expect(gesture).toHaveLength(2);
    expect(gesture[0]?.message).toContain('только по действию участника');
  });
});

describe('AC-02 · значения свойств в «Изменить свойство»', () => {
  const withValue = (property: 'style.effects' | 'frame.x' | 'textLayer' | 'props.media', value: unknown) => {
    const s = createScreen('Экран');
    const btn = createBlock('button');
    btn.rules.push(createRule({ kind: 'tap', source: { kind: 'block', blockId: btn.id } }, [{ kind: 'setProperty', target: { kind: 'block', blockId: btn.id }, property, value, durationMs: 0 }]));
    s.blocks = [btn];
    return docWith([s, createScreen('Ф')]);
  };

  it('AC-02: подходящее значение (прозрачность, сдвиг, текст, пустое медиа) — без замечаний', () => {
    expect(codes(withValue('style.effects', { opacity: 0.5 }))).not.toContain('INVALID_PROPERTY_VALUE');
    expect(codes(withValue('frame.x', 40))).not.toContain('INVALID_PROPERTY_VALUE');
    expect(codes(withValue('textLayer', textOf('Привет')))).not.toContain('INVALID_PROPERTY_VALUE');
    expect(codes(withValue('props.media', null))).not.toContain('INVALID_PROPERTY_VALUE');
  });

  it('AC-02: неподходящее значение — ошибка публикации с русским пояснением', () => {
    for (const [property, value] of [['style.effects', { opacity: 7 }], ['frame.x', 'влево'], ['textLayer', 'просто строка'], ['props.media', { kind: 'нет' }]] as const) {
      const issues = validateDocument(withValue(property, value)).filter((i) => i.code === 'INVALID_PROPERTY_VALUE');
      expect(issues, property).toHaveLength(1);
      expect(issues[0]?.severity).toBe('error');
      expect(issues[0]?.message).toContain(property);
    }
  });
});

describe('L-02 · L-05: ссылки на ответы и переменные', () => {
  it('L-02: ветка по ответу на вопрос с прошлого экрана — не ошибка', () => {
    const q = createBlock('singleChoice');
    const opt = q.type === 'singleChoice' ? q.props.options[0]!.id : '';
    const s1 = createScreen('Вопрос', { blocks: [q] });
    const s2 = createScreen('Развилка', {
      branches: [{ id: 'branch0001', if: { kind: 'answer', questionBlockId: q.id, op: 'selected', optionId: opt }, to: { kind: 'finish' } }],
    });
    const doc = docWith([s1, s2, createScreen('Финал')]);
    expect(codes(doc)).toEqual([]);
  });

  it('L-05: текст подставляет удалённую переменную или ответ на удалённый вопрос — ошибка', () => {
    const t = createBlock('text', { name: 'Итог', textLayer: { paragraphs: [{ runs: [{ t: 'Вы набрали ' }, { sys: 'баллы' }, { v: 'deletedvar' }, { answer: 'deletedq01' }] }] } });
    const doc = docWith([createScreen('Э', { blocks: [t] }), createScreen('Ф')]);
    const issues = validateDocument(doc);
    expect(issues.map((i) => i.code)).toEqual(['MISSING_VARIABLE', 'MISSING_BLOCK']);
    expect(issues[1]?.message).toBe('Текст блока «Итог» подставляет ответ на удалённый вопрос');
  });
});


describe('PL-09 · аудитория «дети» (05-LEGAL §2.4)', () => {
  it('PL-09 · в сборке для детей нельзя спрашивать контакты и поля имя/телефон/почта/город; обычное текстовое поле можно', () => {
    const contacts = createBlock('contacts');
    const phone = createBlock('textInput');
    if (phone.type === 'textInput') phone.props.semantic = 'phone';
    const plain = createBlock('textInput');
    const doc = docWith([{ ...createScreen('Анкета'), blocks: [contacts, phone, plain] }, createScreen('Финал')]);
    expect(codes(doc)).not.toContain('CHILDREN_PERSONAL_DATA');
    doc.settings.audience = 'children';
    const found = validateDocument(doc).filter((i) => i.code === 'CHILDREN_PERSONAL_DATA');
    expect(found.map((i) => i.path.at(-1))).toEqual([contacts.id, phone.id]);
    expect(found.every((i) => i.severity === 'error')).toBe(true);
  });
});

describe('TR-17 · TR-19 · AC-23 · правила комнаты перед публикацией', () => {
  const roomDoc = (enabled = true): { doc: ProjectDocument; screen: Screen; shared: string; mine: string; own: string } => {
    const screen = createScreen('Игра');
    const doc = docWith([screen]);
    doc.settings.room = { enabled, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
    const shared = createVariable('Казна', 'number', 0);
    shared.room = { scope: 'shared', public: false, hidden: false };
    const mine = createVariable('Очки', 'number', 0);
    mine.room = { scope: 'member', public: false, hidden: false };
    const own = createVariable('Своё', 'number', 0);
    doc.variables = [shared, mine, own];
    return { doc, screen: doc.screens[0]!, shared: shared.id, mine: mine.id, own: own.id };
  };
  const say = { kind: 'sendMessage', to: 'feed', from: 'system', text: 'Объявление' } as const;
  const roomIssues = (doc: ProjectDocument) => validateDocument(doc).filter((i) => i.code === 'ROOM_RULE').map((i) => i.message);

  it('TR-17 · AC-23: верное правило «собралось 3 → сообщение от „Ноль“ и +1 в казну» проходит', () => {
    const { doc, screen, shared, mine } = roomDoc();
    screen.rules = [
      createRule({ kind: 'room', event: 'gathered', count: 3 }, [
        { kind: 'setVariable', variableId: shared, op: 'add', value: 1 },
        { kind: 'setVariable', variableId: mine, op: 'add', value: 1 },
        { kind: 'if', if: { kind: 'group', op: 'and', items: [{ kind: 'variable', variableId: mine, op: 'gt', value: 0 }, { kind: 'chance', percent: 50, affectsResult: false }] }, then: [{ kind: 'sendMessage', to: 'actor', from: 'system', text: 'Вам повезло' }], else: [] },
        { kind: 'sendMessage', to: 'feed', from: 'service', serviceId: 'sluzh_nol', text: 'Нас уже {{участников}}' },
      ]),
    ];
    expect(roomIssues(doc)).toEqual([]);
  });

  it('TR-18 · AC-24: правило «голосование закрылось → исключить победителя» проходит; исключать некого после «все в сети»; вне правила комнаты — отклоняется', () => {
    const { doc, screen } = roomDoc();
    const out = { kind: 'excludeMember', mode: 'exclude', who: 'subject', points: 'freeze' } as const;
    screen.rules = [createRule({ kind: 'room', event: 'voteClosed', outcome: 'winner' }, [out], { name: 'Итог' })];
    expect(roomIssues(doc)).toEqual([]);
    screen.rules = [createRule({ kind: 'room', event: 'allOnline' }, [out], { name: 'Все' })];
    expect(roomIssues(doc).join('\n')).toContain('некого исключить');
    screen.rules = [createRule({ kind: 'room', event: 'joined', outcome: 'tie' } as never, [say], { name: 'Итог не там' })];
    expect(roomIssues(doc).length).toBeGreaterThan(0);
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [out], { name: 'Не комната' })];
    expect(roomIssues(doc).join('\n')).toContain('Исключает участника только правило комнаты');
  });

  it('GS-03 · AC-04 · AC-23: «для всех, кто подходит» и сообщение лидеру проходят в правиле комнаты; ошибки названы по-русски', () => {
    const { doc, screen, shared, mine, own } = roomDoc();
    doc.settings.room!.roles = [{ id: 'mirnyi', name: 'Мирный', description: '', secret: true, service: false }];
    const mirnyj = { kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'mirnyi' } as const;
    // «Время игры» — события нет ни о каком участнике: «для всех» и «лидеру» всё равно работают.
    screen.rules = [
      createRule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, [
        { kind: 'setVariable', variableId: mine, op: 'add', value: 10, who: 'all', filter: mirnyj },
        { kind: 'sendMessage', to: 'leader', variableId: mine, from: 'service', serviceId: 'sluzh_nol', text: 'Вы впереди!' },
      ], { name: 'Итог' }),
    ];
    expect(roomIssues(doc)).toEqual([]);
    // Общая переменная и обычная одного участника для «для всех» не годятся; фильтр без «для всех» — тоже.
    screen.rules = [createRule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, [{ kind: 'setVariable', variableId: shared, op: 'add', value: 1, who: 'all' }], { name: 'Казна' })];
    expect(roomIssues(doc).join('\n')).toContain('общая на всю комнату');
    screen.rules = [createRule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, [{ kind: 'setVariable', variableId: mine, op: 'add', value: 1, filter: mirnyj }], { name: 'Без всех' })];
    expect(roomIssues(doc).join('\n')).toContain('«кто подходит» работает вместе с «для всех');
    screen.rules = [createRule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, [{ kind: 'sendMessage', to: 'leader', variableId: own, from: 'system', text: 'Вы впереди' }], { name: 'Лидер' })];
    expect(roomIssues(doc).join('\n')).toContain('лидера определяют по числу «у каждого своя»');
    screen.rules = [createRule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, [{ kind: 'sendMessage', to: 'leader', from: 'system', text: 'Вы впереди' }], { name: 'Без числа' })];
    expect(roomIssues(doc).join('\n')).toContain('выберите число, по которому определяется лидер');
    // Вне правила комнаты сообщение не отправляют вообще.
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'sendMessage', to: 'leader', variableId: mine, from: 'system', text: 'Нет' }], { name: 'Не комната' })];
    expect(roomIssues(doc).join('\n')).toContain('Сообщение в игре отправляет только правило комнаты');
  });

  it('AC-21, CN-07 · правило с ролями: раздать, сменить, раскрыть и условия по роли и дате проходят; без ролей в игре, с чужой ролью, вне комнаты — отклоняются', () => {
    const { doc, screen } = roomDoc();
    doc.settings.room!.roles = [
      { id: 'zagovor', name: 'Заговорщик', description: '', secret: true, service: false, count: 2 },
      { id: 'mirnyi', name: 'Мирный', description: '', secret: true, service: false },
    ];
    const gate = { kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'zagovor' } as const;
    screen.rules = [
      createRule({ kind: 'room', event: 'gathered', count: 10 }, [{ kind: 'roles', command: 'deal', who: 'subject' }], { name: 'Раздача' }),
      createRule({ kind: 'room', event: 'voteClosed', outcome: 'winner' }, [{ kind: 'roles', command: 'reveal', who: 'subject' }, { kind: 'roles', command: 'change', roleId: 'mirnyi', who: 'actor' }], { name: 'Итог', if: { kind: 'group', op: 'and', items: [gate, { kind: 'roomDate', op: 'after', at: '2026-12-24T00:00' }] } }),
    ];
    expect(roomIssues(doc)).toEqual([]);
    // No such role, no role at all in the game, a role changed for «all», a member that the event is not about.
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 3 }, [{ kind: 'roles', command: 'change', roleId: 'net_takoi', who: 'subject' }], { name: 'Чужая' })];
    expect(roomIssues(doc).join('\n')).toContain('выберите роль');
    screen.rules = [createRule({ kind: 'room', event: 'allOnline' }, [{ kind: 'roles', command: 'reveal', who: 'subject' }], { name: 'Все в сети' })];
    expect(roomIssues(doc).join('\n')).toContain('некому раскрыть роль');
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 3 }, [{ kind: 'roles', command: 'change', roleId: 'mirnyi', who: 'all' }], { name: 'Всем' })];
    expect(roomIssues(doc).join('\n')).toContain('роль меняют одному участнику');
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 3 }, [say], { name: 'Нет роли', if: { kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'net_takoi' } })];
    expect(roomIssues(doc).join('\n')).toContain('роль, которой нет в списке');
    screen.rules = [createRule({ kind: 'room', event: 'allOnline' }, [say], { name: 'Без участника', if: gate })];
    expect(roomIssues(doc).join('\n')).toContain('событие ни о каком участнике');
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'roles', command: 'deal', who: 'subject' }], { name: 'Не комната', if: gate })];
    const outside = roomIssues(doc).join('\n');
    expect(outside).toContain('Роли раздаёт только правило комнаты');
    expect(outside).toContain('Роль, статус и значение');
    doc.settings.room!.roles = [];
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 3 }, [{ kind: 'roles', command: 'deal', who: 'subject' }], { name: 'Нет ролей' })];
    expect(roomIssues(doc).join('\n')).toContain('ролей нет');
  });

  it('AC-25 · задание: выдать и отметить, срок комнаты, правило «в срок комнаты», таймеры до срока и окно по дате; без срока, без ключа, без баллов в переменную — отклоняются', () => {
    const { doc, screen, mine } = roomDoc();
    doc.settings.room!.deadline = { mode: 'afterStart', amount: 2, unit: 'hours' };
    const issue = { kind: 'task', command: 'issue', key: 'yolochka', text: 'Найдите ёлку', to: 'all', due: 'deadline', points: 5, variableId: mine, selfComplete: true, who: 'subject' } as const;
    screen.rules = [
      createRule({ kind: 'room', event: 'gathered', count: 2 }, [issue], { name: 'Выдать' }),
      createRule({ kind: 'room', event: 'taskDone', taskKey: 'yolochka' }, [{ kind: 'task', command: 'complete', key: 'yolochka', to: 'all', due: 'none', selfComplete: true, who: 'subject' }], { name: 'Готово' }),
      createRule({ kind: 'roomTime', mode: 'deadline' }, [say], { name: 'Время вышло' }),
    ];
    screen.timer = { seconds: 60, onExpire: { kind: 'finish' }, toRoomDeadline: true };
    screen.rules.push(createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'goTo', to: 'next' }], { name: 'Окно', if: { kind: 'roomDate', op: 'after', at: '2026-12-24T00:00' } }));
    expect(roomIssues(doc)).toEqual([]);
    // No deadline in the game: a task, a rule, a timer of the screen and a block that count to it are refused.
    delete doc.settings.room!.deadline;
    expect(roomIssues(doc).join('\n')).toContain('срок комнаты');
    doc.settings.room!.deadline = { mode: 'afterStart', amount: 2, unit: 'hours' };
    screen.timer = undefined;
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 2 }, [{ ...issue, points: 5, variableId: undefined }], { name: 'Нет переменной' })];
    expect(roomIssues(doc).join('\n')).toContain('выберите переменную');
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 2 }, [{ ...issue, to: 'role', roleId: 'net_takoi' }], { name: 'Нет роли' })];
    expect(roomIssues(doc).join('\n')).toContain('выберите роль');
    screen.rules = [createRule({ kind: 'room', event: 'gathered', count: 2 }, [{ kind: 'task', command: 'complete', key: 'nikakoe', to: 'all', due: 'none', selfComplete: true, who: 'subject' }], { name: 'Нет задания' })];
    expect(roomIssues(doc).join('\n')).toContain('нигде в правилах не выдаётся');
    screen.rules = [createRule({ kind: 'room', event: 'allOnline' }, [{ ...issue, to: 'subject' }], { name: 'Некому' })];
    expect(roomIssues(doc).join('\n')).toContain('некому выдать');
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [issue], { name: 'Не комната' })];
    expect(roomIssues(doc).join('\n')).toContain('Задания выдаёт и отмечает только правило комнаты');
    // The window by date asks for a game, and for a date that is in the calendar.
    doc.settings.room!.enabled = false;
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'goTo', to: 'next' }], { name: 'Окно', if: { kind: 'roomDate', op: 'after', at: '2026-02-31T00:00' } })];
    expect(roomIssues(doc).join('\n')).toContain('только в совместной игре');
    expect(roomIssues(doc).join('\n')).toContain('нет в календаре');
  });

  it('AC-21 · у ролей игры разные названия', () => {
    const { doc } = roomDoc();
    doc.settings.room!.roles = [
      { id: 'a', name: 'Мафия', description: '', secret: true, service: false },
      { id: 'b', name: 'мафия', description: '', secret: true, service: false },
    ];
    expect(roomIssues(doc).join('\n')).toContain('названа дважды');
  });

  it('TR-17: совместная игра выключена, «собралось» без числа, изменение не своей переменной', () => {
    const { doc, screen, own } = roomDoc(false);
    screen.rules = [
      createRule({ kind: 'room', event: 'gathered' }, [say], { name: 'Сбор' }),
      createRule({ kind: 'room', event: 'variableChange', variableId: own }, [say]),
    ];
    const m = roomIssues(doc);
    expect(m).toContain('Правило «Сбор» ждёт событие совместной игры, а она не включена: Логика → Прохождение → Совместная игра');
    expect(m).toContain('Правило «Сбор»: укажите, сколько участников должно собраться');
    expect(m).toContain('Правило комнаты ждёт изменения переменной, которая не принадлежит комнате');
  });

  it('TR-19: «Время игры» — нет даты, нет такой даты, нет срока, нет события, нет числа, нет времени дня', () => {
    const { doc, screen } = roomDoc();
    screen.rules = [
      createRule({ kind: 'roomTime', mode: 'at' }, [say]),
      createRule({ kind: 'roomTime', mode: 'at', at: '2026-02-31T10:00' }, [say]),
      createRule({ kind: 'roomTime', mode: 'afterStart', amount: 5 }, [say]),
      createRule({ kind: 'roomTime', mode: 'afterEvent', amount: 5, unit: 'minutes' }, [say]),
      createRule({ kind: 'roomTime', mode: 'afterEvent', amount: 5, unit: 'minutes', event: 'gathered' }, [say]),
      createRule({ kind: 'roomTime', mode: 'daily' }, [say]),
      createRule({ kind: 'roomTime', mode: 'at', at: '2026-12-31T23:59' }, [say]),
      createRule({ kind: 'roomTime', mode: 'daily', time: '09:30' }, [say]),
    ];
    expect(roomIssues(doc)).toEqual([
      'Правило комнаты: укажите дату и время',
      'Правило комнаты: такой даты нет в календаре',
      'Правило комнаты: укажите, через сколько минут или часов',
      'Правило комнаты: укажите, от какого события отсчитывать',
      'Правило комнаты: укажите, сколько участников должно собраться',
      'Правило комнаты: укажите время дня',
    ]);
  });

  it('TR-19 · AC-23: правило по времени не знает участника — «у каждого своя» и личное сообщение отклоняются; «через N после входа» знает', () => {
    const { doc, screen, mine } = roomDoc();
    screen.rules = [
      createRule({ kind: 'roomTime', mode: 'daily', time: '09:30' }, [
        { kind: 'setVariable', variableId: mine, op: 'add', value: 1 },
        { kind: 'sendMessage', to: 'subject', from: 'organizer', text: 'Лично' },
      ], { if: { kind: 'variable', variableId: mine, op: 'gt', value: 0 } }),
      createRule({ kind: 'roomTime', mode: 'afterEvent', amount: 1, unit: 'hours', event: 'joined' }, [
        { kind: 'setVariable', variableId: mine, op: 'add', value: 1 },
        { kind: 'sendMessage', to: 'actor', from: 'system', text: 'Час в игре' },
      ]),
    ];
    const m = roomIssues(doc);
    expect(m).toEqual([
      'Правило комнаты: переменная «Очки» у каждого своя, а событие ни о каком участнике',
      'Правило комнаты: переменная «Очки» у каждого своя, а событие ни о каком участнике — неясно, у кого её менять',
      'Правило комнаты: личное сообщение некому отправить — событие ни о каком участнике. Отправьте его в ленту',
    ]);
  });

  it('AC-23 · TPL-05: кнопка-ссылка в сообщении — адрес шаблона и подпись только вместе, адрес — латиницей', () => {
    const { doc, screen } = roomDoc();
    const withButton = (extra: Record<string, unknown>) => [createRule({ kind: 'room', event: 'joined' }, [{ ...say, ...extra }])];
    screen.rules = withButton({ templateSlug: 'ofis-kvest', linkLabel: 'Собрать такую же' });
    expect(roomIssues(doc)).toEqual([]);
    expect(validateDocument(doc).filter((i) => i.severity === 'error')).toEqual([]);
    screen.rules = withButton({ templateSlug: 'ofis-kvest' });
    expect(roomIssues(doc)).toContain('Правило комнаты: у кнопки-ссылки в сообщении нужны и адрес шаблона, и подпись кнопки');
    screen.rules = withButton({ linkLabel: 'Собрать такую же' });
    expect(roomIssues(doc)).toContain('Правило комнаты: у кнопки-ссылки в сообщении нужны и адрес шаблона, и подпись кнопки');
    expect(Action.safeParse({ ...say, templateSlug: 'Офис', linkLabel: 'x' }).success).toBe(false);
    expect(Action.safeParse({ ...say, templateSlug: 'https://evil.example/', linkLabel: 'x' }).success).toBe(false);
  });

  it('TR-17: правило комнаты не меняет экран одного участника и не смотрит на его ответы и переменные', () => {
    const { doc, screen, own } = roomDoc();
    screen.rules = [
      createRule({ kind: 'room', event: 'joined' }, [
        { kind: 'finish' },
        { kind: 'setVariable', variableId: own, op: 'add', value: 1 },
        { kind: 'repeat', times: 2, do: [{ kind: 'sendMessage', to: 'feed', from: 'service', text: 'Без имени' }] },
      ], { if: { kind: 'group', op: 'or', items: [{ kind: 'variable', variableId: own, op: 'gt', value: 0 }, { kind: 'answer', questionBlockId: 'vopros_aa', op: 'empty' }] } }),
    ];
    const m = roomIssues(doc);
    expect(m).toContain('Правило комнаты смотрит на переменную «Своё» одного участника — на сервере есть только переменные комнаты');
    expect(m).toContain('В правиле комнаты условие может смотреть только на переменные комнаты и случайность: ответов и блоков одного участника на сервере нет');
    expect(m).toContain('Правило комнаты работает на сервере для всей игры: оно может менять переменные комнаты и отправлять сообщения, а это действие меняет экран одного участника');
    expect(m).toContain('Правило комнаты меняет переменную «Своё» одного участника — на сервере меняются только переменные комнаты');
    expect(m).toContain('Правило комнаты: выберите служебного участника, от имени которого сообщение');
  });

  it('AC-23: сообщение в игре из правила одного участника отклоняется', () => {
    const { doc, screen } = roomDoc();
    screen.rules = [createRule({ kind: 'screen', phase: 'show' }, [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Привет' }])];
    expect(roomIssues(doc)).toEqual(['Сообщение в игре отправляет только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»']);
  });
});
