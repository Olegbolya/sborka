import { ProjectDocument, type RuleInput, type Variable, validateDocument } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import {
  type RoomEvent,
  type RoomMemberInfo,
  createRng,
  emptyRoomState,
  fillRoomText,
  isRoomRule,
  jobsAfterEvent,
  nextDaily,
  nextJob,
  roomRulesFor,
  roomRunKey,
  runRoomRule,
  startJobs,
  zonedToUtc,
} from '../src/index.js';
import { num, rule } from './runtime-helpers.js';

/*
 * TR-17, TR-19, AC-23 · the rules of a room (ADR-183): which rules an event of the room wakes, when a rule of time is due on the clock of the
 * game, and what one run does — changes of the room's variables and messages from a service member, the organizer or «Система».
 */

const shared = (id: string, initial = 0, extra: Partial<NonNullable<Variable['room']>> = {}): Variable => ({ ...num(id, initial), room: { scope: 'shared', public: false, hidden: false, ...extra } });
const own = (id: string, initial = 0, extra: Partial<NonNullable<Variable['room']>> = {}): Variable => ({ ...num(id, initial), room: { scope: 'member', public: false, hidden: false, ...extra } });

function roomDoc(rules: RuleInput[], vars: Variable[] = [], timeZone?: string): ProjectDocument {
  return ProjectDocument.parse({
    schemaVersion: 1,
    variables: vars,
    rules,
    settings: { room: { enabled: true, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }], ...(timeZone ? { timeZone } : {}) } },
    screens: [{ id: 'ekran1', name: 'Экран 1', blocks: [], rules: [] }],
  });
}

const members: RoomMemberInfo[] = [
  { id: 'pr_m_nol', name: 'Ноль', status: 'IN_GAME', isService: true, serviceRef: 'sluzh_nol' },
  { id: 'm_anya', name: 'Аня', status: 'IN_GAME', isService: false, serviceRef: null },
  { id: 'm_boris', name: 'Борис', status: 'IN_GAME', isService: false, serviceRef: null },
  { id: 'm_vera', name: 'Вера', status: 'LEFT', isService: false, serviceRef: null },
];

const say = (text: string, to: 'feed' | 'actor' | 'subject' = 'feed', from: 'service' | 'organizer' | 'system' = 'service') => ({ kind: 'sendMessage' as const, to, from, ...(from === 'service' ? { serviceId: 'sluzh_nol' } : {}), text });
const joined = (who: string, players: number): RoomEvent => ({ kind: 'joined', actor: who, subject: who, players });
const MSK_18 = Date.UTC(2026, 11, 31, 15, 0, 0);

describe('TR-17 · события комнаты будят правила комнаты', () => {
  it('TR-17 · «вошёл», «вышел», «все в сети», «открыл карточку», «переменная изменилась» — каждое своё правило; правило участника не будится', () => {
    const doc = roomDoc(
      [
        rule({ kind: 'room', event: 'joined' }, [say('Привет')], { id: 'voshel' }),
        rule({ kind: 'room', event: 'left' }, [say('Пока')], { id: 'vyshel' }),
        rule({ kind: 'room', event: 'allOnline' }, [say('Все тут')], { id: 'pr_vse' }),
        rule({ kind: 'room', event: 'profileView' }, [say('Смотрят', 'subject')], { id: 'kartochka' }),
        rule({ kind: 'room', event: 'variableChange', variableId: 'kazna1' }, [say('Казна')], { id: 'kazna_pr' }),
        rule({ kind: 'room', event: 'variableChange' }, [say('Любая')], { id: 'lubaya' }),
        rule({ kind: 'variableChange', variableId: 'kazna1' }, [{ kind: 'wait', ms: 1 }], { id: 'uchastnika' }),
      ],
      [shared('kazna1'), shared('drugaya1')],
    );
    const ids = (e: RoomEvent) => roomRulesFor(doc, e).map((r) => r.id);
    expect(ids(joined('m_anya', 1))).toEqual(['voshel']);
    expect(ids({ kind: 'left', actor: 'm_anya', subject: 'm_anya' })).toEqual(['vyshel']);
    expect(ids({ kind: 'allOnline', actor: null, subject: null })).toEqual(['pr_vse']);
    expect(ids({ kind: 'profileView', actor: 'm_anya', subject: 'm_boris' })).toEqual(['kartochka']);
    expect(ids({ kind: 'variableChange', actor: null, subject: null, variableId: 'kazna1' })).toEqual(['kazna_pr', 'lubaya']);
    expect(ids({ kind: 'variableChange', actor: null, subject: null, variableId: 'drugaya1' })).toEqual(['lubaya']);
    expect(isRoomRule(doc.rules[0]!)).toBe(true);
    expect(isRoomRule(doc.rules[6]!)).toBe(false);
  });

  it('TR-17 · «собралось 3 участника» — вход, после которого в игре 3 или больше; срабатывает один раз на комнату', () => {
    const doc = roomDoc([rule({ kind: 'room', event: 'gathered', count: 3 }, [say('Собрались')], { id: 'sobralis' })]);
    expect(roomRulesFor(doc, joined('m_anya', 2))).toEqual([]);
    const woke = roomRulesFor(doc, joined('m_boris', 3));
    expect(woke.map((r) => r.id)).toEqual(['sobralis']);
    expect(roomRunKey(woke[0]!, joined('m_boris', 3), null)).toBe('gathered');
    expect(roomRulesFor(doc, joined('m_vera', 4)).map((r) => r.id)).toEqual(['sobralis']);
  });

  it('TR-17 · выключенное правило не срабатывает; порядок — по важности', () => {
    const doc = roomDoc([
      rule({ kind: 'room', event: 'joined' }, [say('1')], { id: 'pr_tihoe', priority: 10 }),
      rule({ kind: 'room', event: 'joined' }, [say('2')], { id: 'vazhnoe', priority: 90 }),
      rule({ kind: 'room', event: 'joined' }, [say('3')], { id: 'vyklyucheno', enabled: false }),
    ]);
    expect(roomRulesFor(doc, joined('m_anya', 1)).map((r) => r.id)).toEqual(['vazhnoe', 'pr_tihoe']);
  });
});

describe('TR-19 · время комнаты', () => {
  it('TR-19 · «в 18:00:00 по Москве» — 15:00:00 UTC; по Калининграду — 16:00, по Владивостоку — 08:00', () => {
    expect(zonedToUtc('2026-12-31T18:00:00', 'Europe/Moscow')).toBe(MSK_18);
    expect(zonedToUtc('2026-12-31T18:00', 'Europe/Moscow')).toBe(MSK_18);
    expect(zonedToUtc('2026-12-31T18:00', 'Europe/Kaliningrad')).toBe(Date.UTC(2026, 11, 31, 16, 0));
    expect(zonedToUtc('2026-12-31T18:00', 'Asia/Vladivostok')).toBe(Date.UTC(2026, 11, 31, 8, 0));
  });

  it('TR-19 · задания от начала игры: «в момент» (прошедший — нет), «через 1 минуту», «каждый день в 09:30»', () => {
    const start = Date.UTC(2026, 11, 31, 12, 0, 0); // 15:00 по Москве
    const doc = roomDoc([
      rule({ kind: 'roomTime', mode: 'at', at: '2026-12-31T18:00:00' }, [say('Восемнадцать')], { id: 'pr_v18' }),
      rule({ kind: 'roomTime', mode: 'at', at: '2026-12-31T10:00' }, [say('Прошло')], { id: 'proshlo' }),
      rule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, [say('Минута')], { id: 'minuta' }),
      rule({ kind: 'roomTime', mode: 'afterStart', amount: 2, unit: 'hours' }, [say('Два часа')], { id: 'pr_chasy' }),
      rule({ kind: 'roomTime', mode: 'daily', time: '09:30' }, [say('Утро')], { id: 'pr_utro' }),
      rule({ kind: 'roomTime', mode: 'afterEvent', amount: 5, unit: 'minutes', event: 'joined' }, [say('Пять минут', 'actor')], { id: 'pr_posle' }),
    ]);
    expect(startJobs(doc, 'Europe/Moscow', start)).toEqual([
      { ruleId: 'pr_v18', at: MSK_18, actor: null, subject: null },
      { ruleId: 'minuta', at: start + 60_000, actor: null, subject: null },
      { ruleId: 'pr_chasy', at: start + 7_200_000, actor: null, subject: null },
      { ruleId: 'pr_utro', at: Date.UTC(2027, 0, 1, 6, 30), actor: null, subject: null },
    ]);
    expect(jobsAfterEvent(doc, joined('m_anya', 1), start)).toEqual([{ ruleId: 'pr_posle', at: start + 300_000, actor: 'm_anya', subject: 'm_anya' }]);
    expect(jobsAfterEvent(doc, { kind: 'left', actor: 'm_anya', subject: 'm_anya' }, start)).toEqual([]);
    // «Каждый день» после срабатывания — на следующий день; разовые — больше не ставятся.
    expect(nextJob(doc, 'Europe/Moscow', { ruleId: 'pr_utro', at: Date.UTC(2027, 0, 1, 6, 30), actor: null, subject: null })).toEqual({ ruleId: 'pr_utro', at: Date.UTC(2027, 0, 2, 6, 30), actor: null, subject: null });
    expect(nextJob(doc, 'Europe/Moscow', { ruleId: 'minuta', at: start + 60_000, actor: null, subject: null })).toBeNull();
    // Срабатывание времени — один раз на момент: ключ записи — момент.
    const time: RoomEvent = { kind: 'time', actor: null, subject: null, ruleId: 'pr_v18' };
    expect(roomRulesFor(doc, time).map((r) => r.id)).toEqual(['pr_v18']);
    expect(roomRunKey(doc.rules[0]!, time, MSK_18)).toBe(`t:${MSK_18}`);
  });

  it('TR-19 · «каждый день в 09:30» — ближайшие 09:30 по часам игры после данного момента', () => {
    expect(nextDaily('09:30', 'Europe/Moscow', Date.UTC(2026, 11, 31, 6, 29))).toBe(Date.UTC(2026, 11, 31, 6, 30));
    expect(nextDaily('09:30', 'Europe/Moscow', Date.UTC(2026, 11, 31, 6, 30))).toBe(Date.UTC(2027, 0, 1, 6, 30));
    expect(nextDaily('00:00', 'Asia/Kamchatka', Date.UTC(2026, 11, 31, 13, 0))).toBe(Date.UTC(2027, 0, 1, 12, 0));
  });
});

describe('AC-23 · один запуск правила комнаты', () => {
  const rng = createRng(7);

  it('AC-23 · «собралось 3» → сообщение «Ноля» в ленту с подстановками {{кто}} и {{участников}}', () => {
    const doc = roomDoc([rule({ kind: 'room', event: 'gathered', count: 2 }, [say('{{кто}} пришла. Нас уже {{участников}}.')], { id: 'sobralis' })]);
    const out = runRoomRule({ doc, rule: doc.rules[0]!, event: joined('m_anya', 2), state: emptyRoomState(), members, rng });
    expect(out.messages).toEqual([{ ruleId: 'sobralis', from: 'service', speakerId: 'pr_m_nol', to: null, text: 'Аня пришла. Нас уже 2.' }]);
    expect(out.problems).toEqual([]);
  });

  it('AC-23 · личное сообщение тому, о ком событие, от организатора; «Система» — без говорящего', () => {
    const doc = roomDoc([rule({ kind: 'room', event: 'profileView' }, [say('{{кто}} открыл(а) вашу карточку', 'subject', 'organizer'), say('Вы смотрите карточку «{{о_ком}}»', 'actor', 'system')], { id: 'smotryat' })]);
    const out = runRoomRule({ doc, rule: doc.rules[0]!, event: { kind: 'profileView', actor: 'm_boris', subject: 'm_anya' }, state: emptyRoomState(), members, rng });
    expect(out.messages).toEqual([
      { ruleId: 'smotryat', from: 'organizer', speakerId: null, to: 'm_anya', text: 'Борис открыл(а) вашу карточку' },
      { ruleId: 'smotryat', from: 'system', speakerId: null, to: 'm_boris', text: 'Вы смотрите карточку «Аня»' },
    ]);
  });

  it('AC-23 · в текст подставляются только видимые значения: скрытая и чужая закрытая личная переменная — пусто, открытая — видна всем', () => {
    const vars = [shared('kazna1', 100), shared('taina1', 7, { hidden: true }), own('ochki1', 0), own('otkrytye1', 0, { public: true })];
    const state = { shared: { kazna1: 150 }, members: { m_anya: { ochki1: 12, otkrytye1: 3 } } };
    const event: RoomEvent = { kind: 'variableChange', actor: null, subject: 'm_anya', variableId: 'ochki1' };
    const fill = (to: string | null) => fillRoomText('{{kazna1}}|{{taina1}}|{{ochki1}}|{{otkrytye1}}|{{netakoy}}', { variables: vars, state, members, event, to });
    expect(fill(null)).toBe('150|||3|');
    expect(fill('m_anya')).toBe('150||12|3|');
    expect(fill('m_boris')).toBe('150|||3|');
  });

  it('AC-04 · правило комнаты меняет общую переменную и личную — у того, о ком событие; изменение — новое событие «переменная изменилась»', () => {
    const doc = roomDoc(
      [rule({ kind: 'room', event: 'joined' }, [{ kind: 'setVariable', variableId: 'prishli', op: 'add', value: 1, note: 'вход' }, { kind: 'setVariable', variableId: 'bonus1', op: 'set', value: 10 }], { id: 'pr_vhod' })],
      [shared('prishli'), own('bonus1')],
    );
    const out = runRoomRule({ doc, rule: doc.rules[0]!, event: joined('m_anya', 1), state: emptyRoomState(), members, rng });
    expect(out.state).toEqual({ shared: { prishli: 1 }, members: { m_anya: { bonus1: 10 } } });
    expect(out.changes).toEqual([
      { ruleId: 'pr_vhod', variableId: 'prishli', memberId: null, before: 0, after: 1, note: 'вход', noteHidden: false },
      { ruleId: 'pr_vhod', variableId: 'bonus1', memberId: 'm_anya', before: 0, after: 10, note: null, noteHidden: false },
    ]);
    expect(out.events).toEqual([
      { kind: 'variableChange', actor: null, subject: null, variableId: 'prishli' },
      { kind: 'variableChange', actor: null, subject: 'm_anya', variableId: 'bonus1' },
    ]);
  });

  it('CN-01 · условие и «Если» правила комнаты читают значения комнаты; «Повторить» ограничено шагами SC-04', () => {
    const doc = roomDoc(
      [
        rule({ kind: 'room', event: 'joined' }, [say('Казна полна')], { id: 'pr_polna', if: { kind: 'variable', variableId: 'kazna1', op: 'gte', value: 100 } }),
        rule({ kind: 'room', event: 'joined' }, [{ kind: 'if', if: { kind: 'variable', variableId: 'kazna1', op: 'lt', value: 100 }, then: [say('Мало')], else: [say('Много')] }], { id: 'pr_esli' }),
        rule({ kind: 'room', event: 'joined' }, [{ kind: 'repeat', times: 5000, do: [{ kind: 'setVariable', variableId: 'kazna1', op: 'add', value: 1 }] }], { id: 'pr_mnogo' }),
      ],
      [shared('kazna1', 50)],
    );
    const run = (i: number, kazna1: number) => runRoomRule({ doc, rule: doc.rules[i]!, event: joined('m_anya', 1), state: { shared: { kazna1 }, members: {} }, members, rng });
    expect(run(0, 50).messages).toEqual([]);
    expect(run(0, 100).messages.map((m) => m.text)).toEqual(['Казна полна']);
    expect(run(1, 50).messages.map((m) => m.text)).toEqual(['Мало']);
    expect(run(1, 150).messages.map((m) => m.text)).toEqual(['Много']);
    const looped = run(2, 0);
    expect(looped.problems).toEqual(['Правило сделало слишком много шагов и остановлено']);
    expect(looped.state.shared.kazna1).toBeLessThan(1000);
  });

  it('AC-23 · служебного участника нет в игре, личное без участника, пусто после подстановки — не отправляется, причина — для журнала организатора', () => {
    const doc = roomDoc([rule({ kind: 'room', event: 'allOnline' }, [{ kind: 'sendMessage', to: 'feed', from: 'service', serviceId: 'drugoi1', text: 'А' }, say('Б', 'actor'), say('{{taina1}}')], { id: 'oshibki' })], [shared('taina1', 1, { hidden: true })]);
    const out = runRoomRule({ doc, rule: doc.rules[0]!, event: { kind: 'allOnline', actor: null, subject: null }, state: emptyRoomState(), members, rng });
    expect(out.messages).toEqual([]);
    expect(out.problems).toEqual(['Служебного участника, от которого сообщение, в игре нет', 'Личное сообщение некому отправить: у события нет участника', 'Сообщение оказалось пустым после подстановок']);
  });
});

describe('AC-23, TPL-05 · кнопка-ссылка в сообщении правила', () => {
  const withLink = (label: string) => ({ ...say('Понравилась игра?', 'actor', 'system'), templateSlug: 'ofis-kvest', linkLabel: label });

  it('AC-23, TPL-05 · сообщение несёт адрес шаблона и подпись кнопки; в подписи работают подстановки; без кнопки поля нет', () => {
    const doc = roomDoc([rule({ kind: 'room', event: 'joined' }, [withLink('{{кто}}, собери такую же'), say('Просто текст', 'feed', 'system')], { id: 'ssylka' })]);
    const out = runRoomRule({ doc, rule: doc.rules[0]!, event: joined('m_anya', 2), state: emptyRoomState(), members, rng: createRng(7) });
    expect(out.messages.map((m) => m.link)).toEqual([{ slug: 'ofis-kvest', label: 'Аня, собери такую же' }, undefined]);
    expect(out.messages[1]).not.toHaveProperty('link');
  });
});

describe('TR-17, TR-19, AC-23 · проверка правил комнаты перед публикацией', () => {
  const issues = (rules: RuleInput[], vars: Variable[] = [], room = true) => {
    const doc = roomDoc(rules, vars);
    if (!room) doc.settings.room = undefined;
    return validateDocument(doc).filter((i) => i.code === 'ROOM_RULE').map((i) => i.message);
  };

  it('TR-17 · правило комнаты без включённой совместной игры — ошибка', () => {
    expect(issues([rule({ kind: 'room', event: 'joined' }, [say('Привет')])], [], false)[0]).toContain('совместной игры, а она не включена');
  });

  it('TR-19 · у каждого вида времени свои обязательные поля; 31 февраля — ошибка', () => {
    const list = issues([
      rule({ kind: 'roomTime', mode: 'at' }, [say('1')], { name: 'Без даты' }),
      rule({ kind: 'roomTime', mode: 'at', at: '2027-02-31T10:00' }, [say('1')], { name: 'Февраль' }),
      rule({ kind: 'roomTime', mode: 'afterStart' }, [say('1')], { name: 'Без срока' }),
      rule({ kind: 'roomTime', mode: 'afterEvent', amount: 1, unit: 'minutes' }, [say('1')], { name: 'Без события' }),
      rule({ kind: 'roomTime', mode: 'daily' }, [say('1')], { name: 'Без часа' }),
      rule({ kind: 'room', event: 'gathered' }, [say('1')], { name: 'Без числа' }),
    ]);
    expect(list).toEqual([
      'Правило «Без даты»: укажите дату и время',
      'Правило «Февраль»: такой даты нет в календаре',
      'Правило «Без срока»: укажите, через сколько минут или часов',
      'Правило «Без события»: укажите, от какого события отсчитывать',
      'Правило «Без часа»: укажите время дня',
      'Правило «Без числа»: укажите, сколько участников должно собраться',
    ]);
  });

  it('AC-23 · правило комнаты не меняет экран участника и переменные участника; личное без участника и сообщение из правила участника — ошибки', () => {
    const list = issues(
      [
        rule({ kind: 'room', event: 'joined' }, [{ kind: 'goTo', to: 'next' }], { name: 'Экран' }),
        rule({ kind: 'room', event: 'joined' }, [{ kind: 'setVariable', variableId: 'mestnaya', op: 'add', value: 1 }], { name: 'Местная' }),
        rule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, [{ kind: 'setVariable', variableId: 'svoya1', op: 'add', value: 1 }, say('Тебе', 'subject')], { name: 'Ничья' }),
        rule({ kind: 'room', event: 'joined' }, [{ kind: 'sendMessage', to: 'feed', from: 'service', text: 'Кто?' }], { name: 'Без служебного' }),
        rule({ kind: 'screen', phase: 'show' }, [say('Из браузера')], { name: 'Экранное' }),
        rule({ kind: 'room', event: 'joined' }, [say('Да')], { name: 'Ответ', if: { kind: 'ruleCount', op: 'gt', value: 1 } }),
      ],
      [num('mestnaya'), own('svoya1')],
    );
    expect(list).toEqual([
      'Правило «Экран» работает на сервере для всей игры: оно может менять переменные комнаты и отправлять сообщения, а это действие меняет экран одного участника',
      'Правило «Местная» меняет переменную «mestnaya» одного участника — на сервере меняются только переменные комнаты',
      'Правило «Ничья»: переменная «svoya1» у каждого своя, а событие ни о каком участнике — неясно, у кого её менять',
      'Правило «Ничья»: личное сообщение некому отправить — событие ни о каком участнике. Отправьте его в ленту',
      'Правило «Без служебного»: выберите служебного участника, от имени которого сообщение',
      'Сообщение в игре отправляет только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»',
      'В правиле «Ответ» условие может смотреть только на переменные комнаты и случайность: ответов и блоков одного участника на сервере нет',
    ]);
  });

  it('TR-17 · верные правила комнаты проходят проверку', () => {
    expect(
      issues(
        [
          rule({ kind: 'room', event: 'gathered', count: 3 }, [say('Собрались'), { kind: 'setVariable', variableId: 'svoya1', op: 'add', value: 1 }]),
          rule({ kind: 'roomTime', mode: 'daily', time: '09:00' }, [say('Доброе утро', 'feed', 'system')]),
          rule({ kind: 'roomTime', mode: 'afterEvent', amount: 2, unit: 'hours', event: 'profileView' }, [say('Прошло два часа', 'actor')]),
        ],
        [own('svoya1')],
      ),
    ).toEqual([]);
  });
});
