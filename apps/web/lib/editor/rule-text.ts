import { type Action, type Condition, type ProjectDocument, type Trigger } from '@blokum/schema';
import { PROPERTY_TITLES, allBlocks, issuedTasks } from './scenario-specs';

/** P3.8 · SC-02 · a rule told in a sentence of plain Russian: «Когда нажали на «Кнопка» → прибавить 1 к «Очки»». */
export interface Names {
  blocks: Map<string, string>;
  variables: Map<string, string>;
  screens: Map<string, string>;
  /** PL-31 · the service members of the game, who speak in the messages of the rules (AC-23). */
  services?: Map<string, string>;
  /** AC-21 · the roles of the game by id. */
  roles?: Map<string, string>;
  /** AC-25 · the tasks the rules give out, by key. */
  tasks?: Map<string, string>;
}

export function namesOf(doc: ProjectDocument): Names {
  return {
    blocks: new Map(allBlocks(doc).map(({ block }) => [block.id, block.name])),
    variables: new Map(doc.variables.map((v) => [v.id, v.name])),
    screens: new Map(doc.screens.map((s) => [s.id, s.name])),
    services: new Map((doc.settings.room?.serviceMembers ?? []).map((m) => [m.id, m.name])),
    roles: new Map((doc.settings.room?.roles ?? []).map((r) => [r.id, r.name])),
    tasks: new Map(issuedTasks(doc).map((t) => [t.key, t.text])),
  };
}

const q = (s: string) => `«${s}»`;
const block = (n: Names, id: string) => q(n.blocks.get(id) ?? 'блок удалён');
const variable = (n: Names, id: string) => q(n.variables.get(id) ?? 'переменная удалена');

function source(n: Names, s: { kind: string; blockId?: string; groupId?: string }): string {
  if (s.kind === 'block') return block(n, s.blockId!);
  if (s.kind === 'copiesOf') return `копии ${block(n, s.blockId!)}`;
  return 'группу блоков';
}
function target(n: Names, t: { kind: string; blockId?: string }): string {
  if (t.kind === 'self') return 'этот блок';
  if (t.kind === 'copiesOf') return `копии ${block(n, t.blockId!)}`;
  return block(n, t.blockId!);
}

const MOTIONS: Record<string, string> = { shake: 'встряхнули телефон', tiltLeft: 'наклонили телефон влево', tiltRight: 'наклонили телефон вправо', tiltForward: 'наклонили телефон от себя', tiltBack: 'наклонили телефон к себе' };
const DIRECTIONS: Record<string, string> = { left: 'влево', right: 'вправо', up: 'вверх', down: 'вниз' };

export function describeTrigger(t: Trigger, n: Names): string {
  switch (t.kind) {
    case 'tap':
      return `нажали на ${source(n, t.source)}`;
    case 'doubleTap':
      return `нажали дважды на ${source(n, t.source)}`;
    case 'longPress':
      return `держат нажатым ${source(n, t.source)}`;
    case 'hover':
      return t.phase === 'enter' ? `навели на ${source(n, t.source)}` : `убрали курсор с ${source(n, t.source)}`;
    case 'drag':
      return t.phase === 'start' ? `начали тащить ${source(n, t.source)}` : `отпустили ${source(n, t.source)}`;
    case 'drop':
      return `${source(n, t.source)} положили на ${source(n, t.target)}`;
    case 'collide':
      return t.phase === 'start' ? `${source(n, t.source)} коснулся ${source(n, t.target)}` : `${source(n, t.source)} разошёлся с ${source(n, t.target)}`;
    case 'swipe':
      return `смахнули ${DIRECTIONS[t.direction]!}${t.on === 'screen' ? '' : ` по ${source(n, t.on)}`}`;
    case 'screen':
      return t.phase === 'show' ? 'экран открылся' : 'экран закрывается';
    case 'timer':
      return t.mode === 'after' ? `прошло ${t.seconds ?? 0} с` : t.mode === 'every' ? `каждые ${t.seconds ?? 0} с` : `закончился таймер ${t.timerBlockId ? block(n, t.timerBlockId) : ''}`.trim();
    case 'variableChange':
      return `изменилась переменная ${variable(n, t.variableId)}`;
    case 'answer':
      return `ответили на ${block(n, t.questionBlockId)}`;
    case 'mediaEnd':
      return `закончилось ${source(n, t.source)}`;
    case 'scratched':
      return `стёрли ${t.percent}% у ${source(n, t.source)}`;
    case 'deviceMotion':
      return MOTIONS[t.motion]!;
    case 'key':
      return `нажали клавишу ${q(t.key)}`;
    case 'room':
      return `в игре: ${roomEvent(t.event, t.count, t.variableId, n, t.outcome, t.voteBlockId, t.taskKey)}`;
    case 'roomTime':
      if (t.mode === 'at') return `в игре наступило ${t.at ? t.at.replace('T', ' в ') : 'время'}`;
      if (t.mode === 'afterStart') return `через ${span(t.amount, t.unit)} после начала игры`;
      if (t.mode === 'deadline') return 'наступил общий срок комнаты';
      if (t.mode === 'afterEvent') return `через ${span(t.amount, t.unit)} после события «${t.event ? roomEvent(t.event, t.count, undefined, n) : 'событие не выбрано'}»`;
      return `каждый день в ${t.time ?? '—'}`;
  }
}

/** TR-17 · the events of a room, as a rule tells them. */
export const ROOM_EVENT_TITLES: Record<string, string> = {
  joined: 'участник вошёл в игру',
  left: 'участник вышел из игры',
  gathered: 'собралось участников',
  allOnline: 'все участники в сети',
  profileView: 'открыли карточку участника',
  message: 'сообщение в ленте',
  variableChange: 'изменилась переменная комнаты',
  voteCast: 'голос подан',
  voteClosed: 'голосование закрылось',
  taskDone: 'задание выполнено',
};
const OUTCOME_TITLES: Record<string, string> = { winner: 'есть победитель', tie: 'ничья', none: 'никто не проголосовал' };

function roomEvent(event: string, count: number | undefined, variableId: string | undefined, n: Names, outcome?: string, voteBlockId?: string, taskKey?: string): string {
  if (event === 'taskDone') return taskKey ? `задание ${q(n.tasks?.get(taskKey) ?? 'задание удалено')} выполнено` : 'любое задание выполнено';
  if (event === 'voteClosed') return `голосование${voteBlockId ? ` ${block(n, voteBlockId)}` : ''} закрылось${outcome ? ` — ${OUTCOME_TITLES[outcome] ?? outcome}` : ''}`;
  if (event === 'gathered') return `собралось ${count ?? 2} ${plural(count ?? 2, 'участник', 'участника', 'участников')}`;
  if (event === 'variableChange') return variableId ? `изменилась переменная комнаты ${variable(n, variableId)}` : 'изменилась любая переменная комнаты';
  return ROOM_EVENT_TITLES[event] ?? event;
}

function plural(k: number, one: string, few: string, many: string): string {
  const m10 = k % 10;
  const m100 = k % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

const UNITS = { minutes: ['минуту', 'минуты', 'минут'], hours: ['час', 'часа', 'часов'] } as const;
const span = (amount: number | undefined, unit: 'minutes' | 'hours' | undefined) => {
  const k = amount ?? 1;
  const [one, few, many] = UNITS[unit ?? 'minutes'];
  return `${k} ${plural(k, one, few, many)}`;
};

const OPS: Record<string, string> = { eq: '=', ne: '≠', gt: '>', lt: '<', gte: '≥', lte: '≤', contains: 'содержит', empty: 'пусто' };

export function describeCondition(c: Condition, n: Names): string {
  switch (c.kind) {
    case 'variable':
      return `${c.of === 'actor' ? 'у того, кто это сделал: ' : ''}${variable(n, c.variableId)} ${OPS[c.op]!}${c.op === 'empty' || c.value === undefined ? '' : ` ${String(c.value)}`}`;
    case 'roomMember': {
      const who = c.of === 'actor' ? 'у того, кто это сделал' : 'у того, о ком событие';
      const value = c.field === 'role' ? (c.value === 'none' ? 'без роли' : q(n.roles?.get(c.value) ?? 'роль удалена')) : ({ IN_GAME: 'в игре', EXCLUDED: 'исключён', LEFT: 'вышел', SERVICE: 'служебный' }[c.value] ?? c.value);
      return `${who} ${c.field === 'role' ? 'роль' : 'статус'} ${c.op === 'eq' ? '=' : '≠'} ${value}`;
    }
    case 'roomDate':
      return `сейчас ${c.op === 'after' ? 'позже' : 'раньше'} ${c.at.replace('T', ' ')}`;
    case 'answer':
      return `ответ на ${block(n, c.questionBlockId)}: ${c.op === 'correct' ? 'верный' : c.op === 'wrong' ? 'неверный' : c.op === 'empty' ? 'пусто' : c.op === 'selected' ? 'выбран вариант' : c.op === 'notSelected' ? 'вариант не выбран' : c.op === 'taken' ? 'вариант занят' : c.op === 'free' ? 'в варианте есть места' : `${c.op === 'eq' ? '=' : c.op === 'contains' ? 'содержит' : c.op === 'scoreGte' ? 'баллов ≥' : 'баллов ≤'} ${String(c.value ?? '')}`}`;
    case 'blockState':
      return `${block(n, c.blockId)}: ${{ visible: 'виден', hidden: 'скрыт', selected: 'выбран', onZone: 'на зоне', dragging: 'тащат', copiesCount: 'число копий' }[c.state]}${c.op ? ` ${OPS[c.op]!} ${c.value ?? 0}` : ''}`;
    case 'ruleCount':
      return `правило сработало ${OPS[c.op]!} ${c.value} раз`;
    case 'chance':
      return `случайно, ${c.percent}%`;
    case 'group': {
      const joiner = c.op === 'and' ? ' и ' : c.op === 'or' ? ' или ' : ' и не ';
      return `${c.op === 'not' ? 'не ' : ''}(${c.items.map((i) => describeCondition(i, n)).join(joiner)})`;
    }
  }
}

const VAR_OPS: Record<string, string> = { set: 'записать', add: 'прибавить', sub: 'вычесть', mul: 'умножить', div: 'разделить', random: 'случайное число', pickRandom: 'случайный элемент', append: 'добавить в список', remove: 'убрать из списка', toggle: 'переключить' };
const EFFECTS: Record<string, string> = { confetti: 'конфетти', burst: 'взрыв', shake: 'тряска', flash: 'вспышка', vibrate: 'вибрация' };

export function describeAction(a: Action, n: Names): string {
  switch (a.kind) {
    case 'visibility':
      return `${{ show: 'показать', hide: 'скрыть', toggle: 'переключить' }[a.mode]} ${a.targets.map((t) => target(n, t)).join(', ')}`;
    case 'setProperty':
      return `изменить «${PROPERTY_TITLES[a.property].toLowerCase()}» у ${target(n, a.target)}`;
    case 'animateProperty':
      return `плавно изменить «${a.property}» у ${target(n, a.target)}`;
    case 'move':
      return `переместить ${target(n, a.target)}`;
    case 'setVariable':
      return `${VAR_OPS[a.op]!} ${variable(n, a.variableId)}${a.value === undefined ? '' : ` (${String(a.value)})`}${a.who === 'all' ? ` у всех${a.filter ? `, у кого ${describeCondition(a.filter, n)}` : ', кто играет'}` : ''}`;
    case 'goTo':
      return a.to === 'next' ? 'перейти дальше' : a.to === 'back' ? 'вернуться назад' : a.to === 'branch' ? 'перейти по ветвлению' : `перейти на экран ${q(n.screens.get(a.screenId ?? '') ?? 'экран удалён')}`;
    case 'media':
      return `${{ play: 'включить', pause: 'поставить на паузу', stop: 'остановить', restart: 'запустить сначала' }[a.command]} ${target(n, a.target)}`;
    case 'effect':
      return `эффект «${EFFECTS[a.effect]!}»`;
    case 'mediaOverlay':
      return 'вставка на весь экран';
    case 'spawn':
      return `создать копию ${block(n, a.prototypeId)}`;
    case 'destroy':
      return `удалить ${target(n, a.target)}`;
    case 'wait':
      return `подождать ${a.ms} мс`;
    case 'timer':
      return `${{ start: 'запустить', stop: 'остановить', reset: 'сбросить' }[a.command]} таймер ${block(n, a.timerBlockId)}`;
    case 'record':
      return `записать в ответы «${a.label}»`;
    case 'finish':
      return 'завершить прохождение';
    case 'openLink':
      return `открыть ссылку ${a.url}`;
    case 'copyText':
      return 'скопировать текст';
    case 'interaction':
      return `${a.enabled ? 'включить' : 'выключить'} нажатия на ${target(n, a.target)}`;
    case 'answer':
      return `${a.command === 'select' ? 'выбрать вариант' : 'очистить ответ'} в ${block(n, a.questionBlockId)}`;
    case 'shuffle':
      return `перемешать ${a.blockIds.length} блоков`;
    case 'playSound':
      return 'сыграть звук';
    case 'sendMessage': {
      const from = a.from === 'service' ? q(n.services?.get(a.serviceId ?? '') ?? 'служебный участник не выбран') : a.from === 'organizer' ? 'организатора' : 'Системы';
      const to = a.to === 'feed' ? 'в ленту' : a.to === 'actor' ? 'лично тому, кто это сделал' : a.to === 'leader' ? `лично лидеру (больше всего ${variable(n, a.variableId ?? '')})` : 'лично тому, о ком событие';
      return `сообщение ${to} от ${from}: ${q(a.text.length > 40 ? `${a.text.slice(0, 40)}…` : a.text)}${a.templateSlug && a.linkLabel ? ` с кнопкой ${q(a.linkLabel)}` : ''}`;
    }
    case 'drawPairs':
      return `жеребьёвка пар в ${variable(n, a.variableId)}${a.filter ? ` среди тех, у кого ${describeCondition(a.filter, n)}` : ''}${a.notify ? ', каждому лично' : ''}`;
    case 'roles':
      return a.command === 'deal'
        ? 'раздать роли случайно'
        : a.command === 'change'
          ? `дать роль ${q(n.roles?.get(a.roleId ?? '') ?? 'роль не выбрана')} ${a.who === 'actor' ? 'тому, кто это сделал' : 'тому, о ком событие'}`
          : `раскрыть роль ${a.who === 'all' ? 'всех участников' : a.who === 'actor' ? 'того, кто это сделал' : 'того, о ком событие'}`;
    case 'task': {
      if (a.command === 'complete') return `отметить выполненным задание ${q(n.tasks?.get(a.key) ?? 'задание удалено')} ${a.who === 'all' ? 'у всех' : a.who === 'actor' ? 'у того, кто это сделал' : 'у того, о ком событие'}`;
      const to = a.to === 'all' ? 'всем' : a.to === 'role' ? `участникам с ролью ${q(n.roles?.get(a.roleId ?? '') ?? 'роль не выбрана')}` : a.to === 'actor' ? 'тому, кто это сделал' : 'тому, о ком событие';
      const due = a.due === 'deadline' ? ', срок — общий срок комнаты' : a.due === 'after' ? `, срок — через ${span(a.amount, a.unit)}` : a.due === 'at' ? `, срок — ${a.at?.replace('T', ' ') ?? 'не выбран'}` : '';
      const pts = a.points ? `, ${a.points > 0 ? '+' : ''}${a.points} за выполнение` : '';
      const text = a.text ?? '';
      return `выдать ${to} задание ${q(text.length > 40 ? `${text.slice(0, 40)}…` : text)}${due}${pts}`;
    }
    case 'excludeMember':
      return `${a.mode === 'return' ? 'вернуть в игру' : `исключить из игры (баллы ${a.points === 'reset' ? 'обнулить' : 'заморозить'})`} ${a.who === 'actor' ? 'того, кто это сделал' : 'того, о ком событие'}`;
    case 'if':
      return `если ${describeCondition(a.if, n)}`;
    case 'repeat':
      return a.times !== undefined ? `повторить ${a.times} раз` : `повторять, пока ${a.while ? describeCondition(a.while, n) : ''}`;
  }
}
