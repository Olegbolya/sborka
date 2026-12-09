import { type Block } from './blocks.js';
import { walkBlocks } from './walk.js';
import { type BranchTarget, type ProjectDocument, type Screen } from './document.js';
import { type Action, type Condition, type Rule, type Source, type Target, type Trigger } from './scenario.js';
import { GESTURE_TRIGGERS } from './scenario-limits.js';
import { plainText } from './plain-text.js';
import { parseSettableValue } from './settable-values.js';

/**
 * Pre-publish validation of logic (L-08) and scenarios (SC-07, TS-07). Errors block publishing,
 * warnings do not (SR-01). Messages are in Russian and point to the place in the document.
 */
export interface ValidationIssue {
  code:
    | 'CHILDREN_PERSONAL_DATA'
    | 'UNREACHABLE_SCREEN'
    | 'NO_EXIT'
    | 'ENDLESS_LOOP'
    | 'MISSING_BLOCK'
    | 'MISSING_VARIABLE'
    | 'MISSING_SCREEN'
    | 'MISSING_OPTION'
    | 'BLOCK_ON_OTHER_SCREEN'
    | 'EMPTY_OPTION'
    | 'OPTION_NOT_CHILD'
    | 'LINK_WITHOUT_GESTURE'
    | 'INVALID_PROPERTY_VALUE'
    | 'ROOM_RULE';
  severity: 'error' | 'warning';
  path: Array<string | number>;
  message: string;
}

type Path = Array<string | number>;

export function* walkActions(actions: readonly Action[], path: Path): Generator<[Action, Path]> {
  for (const [i, a] of actions.entries()) {
    const p = [...path, i];
    yield [a, p];
    if (a.kind === 'if') {
      yield* walkActions(a.then, [...p, 'then']);
      yield* walkActions(a.else, [...p, 'else']);
    }
    if (a.kind === 'repeat') yield* walkActions(a.do, [...p, 'do']);
  }
}

function* walkConditions(c: Condition | undefined): Generator<Condition> {
  if (!c) return;
  yield c;
  if (c.kind === 'group') for (const item of c.items) yield* walkConditions(item);
}

function* actionConditions(a: Action): Generator<Condition> {
  if (a.kind === 'if') yield* walkConditions(a.if);
  if (a.kind === 'repeat') yield* walkConditions(a.while);
}

export interface RuleSite {
  rule: Rule;
  path: Path;
  /** Screen the rule lives on; undefined for document-level rules. */
  screen?: Screen;
}

export function collectRules(doc: ProjectDocument): RuleSite[] {
  const sites: RuleSite[] = doc.rules.map((rule, i) => ({ rule, path: ['rules', i] }));
  doc.screens.forEach((screen, si) => {
    screen.rules.forEach((rule, i) => sites.push({ rule, screen, path: ['screens', si, 'rules', i] }));
    for (const b of walkBlocks(screen.blocks)) {
      b.rules.forEach((rule, i) => sites.push({ rule, screen, path: ['screens', si, 'block', b.id, 'rules', i] }));
    }
  });
  return sites;
}

const sourceBlock = (s: Source): string | undefined => (s.kind === 'group' ? undefined : s.blockId);
const targetBlock = (t: Target): string | undefined => (t.kind === 'self' ? undefined : t.blockId);

/** Block ids a trigger refers to. */
function triggerBlocks(t: Trigger): string[] {
  const ids: Array<string | undefined> = [];
  if ('source' in t) ids.push(sourceBlock(t.source));
  if ('target' in t) ids.push(sourceBlock(t.target));
  if (t.kind === 'swipe' && t.on !== 'screen') ids.push(sourceBlock(t.on));
  if (t.kind === 'timer') ids.push(t.timerBlockId);
  if (t.kind === 'answer') ids.push(t.questionBlockId);
  return ids.filter((x): x is string => Boolean(x));
}

/**
 * Ids a condition refers to. `blocks` are live blocks (must be on the same screen as the rule);
 * `questions` are answers, which stay available after their screen (L-02 branches on earlier answers).
 */
function conditionRefs(c: Condition): { blocks: string[]; questions: string[]; variables: string[]; options: string[] } {
  const none = { blocks: [], questions: [], variables: [], options: [] };
  switch (c.kind) {
    case 'variable':
      return { ...none, variables: [c.variableId] };
    case 'answer':
      return { ...none, questions: [c.questionBlockId], options: c.optionId ? [c.optionId] : [] };
    case 'blockState':
      return { ...none, blocks: [c.blockId, ...(c.zoneId ? [c.zoneId] : [])] };
    default:
      return none;
  }
}

function actionRefs(a: Action): { blocks: string[]; variables: string[]; screens: string[]; options: string[] } {
  const r = { blocks: [] as string[], variables: [] as string[], screens: [] as string[], options: [] as string[] };
  const t = (x: Target | undefined) => {
    const id = x ? targetBlock(x) : undefined;
    if (id) r.blocks.push(id);
  };
  switch (a.kind) {
    case 'visibility':
      a.targets.forEach(t);
      break;
    case 'setProperty':
    case 'animateProperty':
    case 'media':
    case 'destroy':
    case 'interaction':
      t(a.target);
      break;
    case 'move':
      t(a.target);
      if (a.to.kind === 'block') r.blocks.push(a.to.blockId);
      break;
    case 'effect':
      t(a.at);
      break;
    case 'setVariable':
    case 'drawPairs':
      r.variables.push(a.variableId);
      break;
    case 'sendMessage':
      if (a.variableId) r.variables.push(a.variableId);
      break;
    case 'goTo':
      if (a.to === 'screen' && a.screenId) r.screens.push(a.screenId);
      break;
    case 'spawn':
      r.blocks.push(a.prototypeId);
      if (a.at.kind === 'block') r.blocks.push(a.at.blockId);
      break;
    case 'timer':
      r.blocks.push(a.timerBlockId);
      break;
    case 'task':
      if (a.variableId) r.variables.push(a.variableId);
      break;
    case 'record':
      if ('variableId' in a.value) r.variables.push(a.value.variableId);
      break;
    case 'answer':
      r.blocks.push(a.questionBlockId);
      if (a.optionId) r.options.push(a.optionId);
      break;
    case 'shuffle':
      r.blocks.push(...a.blockIds);
      break;
    default:
      break;
  }
  return r;
}

/** Screen-to-screen edges used for reachability and loop checks. `finish` ends the pass. */
function screenEdges(doc: ProjectDocument): { edges: Map<string, Set<string>>; finishing: Set<string>; exits: Set<string> } {
  const index = new Map(doc.screens.map((s, i) => [s.id, i]));
  const edges = new Map<string, Set<string>>(doc.screens.map((s) => [s.id, new Set<string>()]));
  const finishing = new Set<string>();
  const exits = new Set<string>();
  const nextOf = (s: Screen): string | undefined => doc.screens[(index.get(s.id) ?? -1) + 1]?.id;
  const addTarget = (s: Screen, target: BranchTarget) => {
    exits.add(s.id);
    if (target.kind === 'finish') finishing.add(s.id);
    else if (target.kind === 'screen') edges.get(s.id)?.add(target.screenId);
    else {
      const n = nextOf(s);
      if (n) edges.get(s.id)?.add(n);
      else finishing.add(s.id);
    }
  };
  /** Leaving with «next» (or «branch») evaluates the screen's branches first (L-02). */
  const leaveNext = (s: Screen) => {
    for (const b of s.branches) addTarget(s, b.to);
    addTarget(s, { kind: 'next' });
  };
  const applyActions = (s: Screen, actions: readonly Action[]) => {
    for (const [a] of walkActions(actions, [])) {
      if (a.kind === 'goTo') {
        if (a.to === 'screen' && a.screenId) addTarget(s, { kind: 'screen', screenId: a.screenId });
        else if (a.to === 'next' || a.to === 'branch') leaveNext(s);
        else exits.add(s.id); // «back» is an exit, its target is wherever the participant came from
      }
      if (a.kind === 'finish') {
        exits.add(s.id);
        finishing.add(s.id);
      }
    }
  };
  for (const s of doc.screens) {
    if (s.timer) addTarget(s, s.timer.onExpire);
    for (const r of s.rules) applyActions(s, r.do);
    for (const r of doc.rules) applyActions(s, r.do);
    for (const b of walkBlocks(s.blocks)) {
      for (const r of b.rules) applyActions(s, r.do);
      if (b.type === 'singleChoice' && b.props.autoAdvance) leaveNext(s);
      if (b.type === 'video' && b.props.nextOnEnd) leaveNext(s);
    }
  }
  return { edges, finishing, exits };
}

/** Tarjan's strongly connected components. */
function stronglyConnected(nodes: string[], edges: Map<string, Set<string>>): string[][] {
  let counter = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      out.push(comp);
    }
  };
  for (const n of nodes) if (!idx.has(n)) visit(n);
  return out;
}

export function validateDocument(doc: ProjectDocument): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (code: ValidationIssue['code'], path: Path, message: string, severity: ValidationIssue['severity'] = 'error') =>
    issues.push({ code, severity, path, message });

  const roleNames = new Set<string>();
  (doc.settings.room?.roles ?? []).forEach((r, i) => {
    const key = r.name.toLocaleLowerCase('ru-RU');
    if (roleNames.has(key)) err('ROOM_RULE', ['settings', 'room', 'roles', i, 'name'], `Роль «${r.name}» названа дважды — у ролей должны быть разные названия`);
    roleNames.add(key);
  });
  const deadline = doc.settings.room?.deadline;
  if (deadline) {
    const p: Path = ['settings', 'room', 'deadline'];
    if (deadline.mode === 'at' && (!deadline.at || !validMoment(deadline.at))) err('ROOM_RULE', p, 'Общий срок комнаты: укажите дату и время, существующие в календаре');
    if (deadline.mode === 'afterStart' && (deadline.amount === undefined || deadline.unit === undefined)) err('ROOM_RULE', p, 'Общий срок комнаты: укажите, через сколько минут или часов после начала игры он наступает');
  }
  const screenIds = new Set(doc.screens.map((s) => s.id));
  const variables = new Set(doc.variables.map((v) => v.id));
  const blockScreen = new Map<string, string>();
  const blocks = new Map<string, Block>();
  const optionIds = new Set<string>();
  for (const s of doc.screens) {
    for (const b of walkBlocks(s.blocks)) {
      blockScreen.set(b.id, s.id);
      blocks.set(b.id, b);
      if (b.type === 'singleChoice' || b.type === 'multiChoice') b.props.options.forEach((o) => optionIds.add(o.id));
    }
  }
  const screenName = (id: string) => doc.screens.find((s) => s.id === id)?.name ?? id;

  // ── References (L-08, SC-07) ────────────────────────────────────────────────
  const checkBlock = (id: string, path: Path, screen?: Screen) => {
    if (!blocks.has(id)) err('MISSING_BLOCK', path, `Правило ссылается на удалённый блок (${id})`);
    else if (screen && blockScreen.get(id) !== screen.id)
      err('BLOCK_ON_OTHER_SCREEN', path, `Правило экрана «${screen.name}» ссылается на блок с экрана «${screenName(blockScreen.get(id)!)}»`);
  };
  const checkVariable = (id: string, path: Path) => {
    if (!variables.has(id)) err('MISSING_VARIABLE', path, `Ссылка на удалённую переменную (${id})`);
  };
  const checkCondition = (c: Condition | undefined, path: Path, screen?: Screen) => {
    for (const cond of walkConditions(c)) {
      // CN-07 · «сейчас позже / раньше даты» is read by the clock of the server in a game: a window of a calendar, a screen, a rule.
      if (cond.kind === 'roomDate') {
        if (!doc.settings.room?.enabled) err('ROOM_RULE', path, 'Дату игры проверяют только в совместной игре — включите её: Логика → Прохождение → Совместная игра');
        if (!validMoment(cond.at)) err('ROOM_RULE', path, 'Такой даты нет в календаре');
      }
      const refs = conditionRefs(cond);
      refs.blocks.forEach((id) => checkBlock(id, path, screen));
      refs.questions.forEach((id) => checkBlock(id, path));
      refs.variables.forEach((id) => checkVariable(id, path));
      refs.options.forEach((id) => {
        if (!optionIds.has(id)) err('MISSING_OPTION', path, `Ссылка на удалённый вариант ответа (${id})`);
      });
    }
  };

  for (const { rule, path } of collectRules(doc)) checkRoomRule(doc, rule, path, err);

  for (const { rule, path, screen } of collectRules(doc)) {
    triggerBlocks(rule.when).forEach((id) => checkBlock(id, [...path, 'when'], screen));
    if (rule.when.kind === 'variableChange') checkVariable(rule.when.variableId, [...path, 'when']);
    checkCondition(rule.if, [...path, 'if'], screen);
    const gesture = GESTURE_TRIGGERS.includes(rule.when.kind);
    for (const [a, p] of walkActions(rule.do, [...path, 'do'])) {
      const refs = actionRefs(a);
      refs.blocks.forEach((id) => checkBlock(id, p, screen));
      refs.variables.forEach((id) => checkVariable(id, p));
      refs.screens.forEach((id) => {
        if (!screenIds.has(id)) err('MISSING_SCREEN', p, `Переход на удалённый экран (${id})`);
      });
      refs.options.forEach((id) => {
        if (!optionIds.has(id)) err('MISSING_OPTION', p, `Ссылка на удалённый вариант ответа (${id})`);
      });
      for (const c of actionConditions(a)) checkCondition(c, p, screen);
      if (a.kind === 'setProperty' && !parseSettableValue(a.property, a.value).ok) {
        err('INVALID_PROPERTY_VALUE', p, `Значение для свойства «${a.property}» не подходит: проверьте, что оно записано так же, как в настройках блока`);
      }
      if ((a.kind === 'openLink' || a.kind === 'copyText') && !gesture) {
        err(
          'LINK_WITHOUT_GESTURE',
          p,
          a.kind === 'openLink'
            ? 'Ссылку можно открыть только по действию участника (нажатие, свайп, перетаскивание), а не автоматически'
            : 'Скопировать текст можно только по действию участника',
        );
      }
    }
  }

  doc.screens.forEach((s, si) => {
    s.branches.forEach((b, bi) => {
      checkCondition(b.if, ['screens', si, 'branches', bi, 'if'], s);
      if (b.to.kind === 'screen' && !screenIds.has(b.to.screenId))
        err('MISSING_SCREEN', ['screens', si, 'branches', bi], `Ветка ведёт на удалённый экран (${b.to.screenId})`);
    });
    if (s.timer?.onExpire.kind === 'screen' && !screenIds.has(s.timer.onExpire.screenId))
      err('MISSING_SCREEN', ['screens', si, 'timer'], 'Таймер экрана ведёт на удалённый экран');
    if (s.timer?.toRoomDeadline && !doc.settings.room?.deadline)
      err('ROOM_RULE', ['screens', si, 'timer'], 'Таймер экрана считает до срока комнаты, а он не задан: Логика → Прохождение → Совместная игра → Общий срок');
    if (s.mediaByAnswer && !blocks.has(s.mediaByAnswer.questionBlockId))
      err('MISSING_BLOCK', ['screens', si, 'mediaByAnswer'], 'Медиа-переход по ответу ссылается на удалённый вопрос');

    for (const b of walkBlocks(s.blocks)) {
      const bp: Path = ['screens', si, 'block', b.id];
      // 05-LEGAL §2.4: сборка для детей не собирает персональные данные — ни контактов, ни полей «имя/телефон/почта/город».
      if (doc.settings.audience === 'children' && (b.type === 'contacts' || (b.type === 'textInput' && b.props.semantic !== 'none')))
        err('CHILDREN_PERSONAL_DATA', bp, `Сборка для детей не может спрашивать персональные данные: уберите блок «${b.name}» или поменяйте аудиторию в настройках сборки`);
      checkCondition(b.visibleIf, [...bp, 'visibleIf'], s);
      if (b.type === 'timer' && b.props.mode === 'roomDeadline' && !doc.settings.room?.deadline)
        err('ROOM_RULE', bp, `Таймер «${b.name}» считает до срока комнаты, а он не задан: Логика → Прохождение → Совместная игра → Общий срок`);
      for (const run of b.textLayer?.paragraphs.flatMap((p) => p.runs) ?? []) {
        if ('v' in run) checkVariable(run.v, [...bp, 'textLayer']);
        if ('answer' in run && !blocks.has(run.answer))
          err('MISSING_BLOCK', [...bp, 'textLayer'], `Текст блока «${b.name}» подставляет ответ на удалённый вопрос`);
      }
      if (b.type === 'singleChoice' || b.type === 'multiChoice') {
        const childIds = new Set(b.children.map((c) => c.id));
        b.props.options.forEach((o, oi) => {
          const child = b.children.find((c) => c.id === o.blockId);
          if (!childIds.has(o.blockId))
            err('OPTION_NOT_CHILD', [...bp, 'props', 'options', oi], `Вариант ответа ${oi + 1} вопроса «${b.name}» не найден внутри вопроса`);
          else if (child && isEmptyBlock(child))
            err('EMPTY_OPTION', [...bp, 'props', 'options', oi], `Вариант ответа ${oi + 1} вопроса «${b.name}» пустой: добавьте текст, картинку или блоки`);
        });
      }
      if ((b.type === 'value' || b.type === 'progress') && b.props.variableId) checkVariable(b.props.variableId, [...bp, 'props']);
      for (const bh of b.behaviors) {
        if (bh.kind === 'spawner') checkBlock(bh.prototypeId, [...bp, 'behaviors'], s);
        if (bh.kind === 'drag') bh.snapToZones.forEach((z) => checkBlock(z, [...bp, 'behaviors'], s));
        if (bh.kind === 'wheel') bh.sectors.forEach((sec) => checkBlock(sec.blockId, [...bp, 'behaviors'], s));
        if (bh.kind === 'flip') [bh.frontId, bh.backId].forEach((id) => checkBlock(id, [...bp, 'behaviors'], s));
      }
    }
  });

  doc.results.forEach((r, ri) => {
    if (!screenIds.has(r.screenId)) err('MISSING_SCREEN', ['results', ri], `Результат «${r.key}» показывает удалённый экран`);
    if (r.kind === 'variable') checkCondition(r.if, ['results', ri, 'if']);
  });

  // ── Graph of screens (L-08) ─────────────────────────────────────────────────
  const graph = analyzeScreenGraph(doc);
  doc.screens.forEach((s, si) => {
    if (graph.noExit.has(s.id)) {
      err('NO_EXIT', ['screens', si], `С экрана «${s.name}» нельзя уйти: добавьте кнопку перехода, таймер или автопереход`);
    }
  });
  doc.screens.forEach((s, si) => {
    if (graph.unreachable.has(s.id)) {
      err('UNREACHABLE_SCREEN', ['screens', si], `Экран «${s.name}» недостижим: на него не ведёт ни один переход`);
    }
  });
  for (const comp of graph.endlessLoops) {
    const names = comp.map((id) => `«${screenName(id)}»`).join(', ');
    err('ENDLESS_LOOP', ['screens'], `Экраны ${names} ведут только друг на друга — из этого круга нет выхода`);
  }

  return issues;
}

const ROOM_ACTIONS: ReadonlySet<Action['kind']> = new Set(['setVariable', 'sendMessage', 'drawPairs', 'excludeMember', 'roles', 'task', 'if', 'repeat']);
const ROOM_CONDITIONS: ReadonlySet<Condition['kind']> = new Set(['variable', 'chance', 'group', 'roomMember', 'roomDate']);
/** TR-17 · the events that are about a member: a rule of such an event may change «у каждого своя» and write to that member. */
const MEMBER_EVENTS: ReadonlySet<string> = new Set(['joined', 'left', 'gathered', 'profileView', 'message', 'variableChange', 'voteCast', 'voteClosed', 'taskDone']);

/**
 * TR-17, TR-19, AC-23 · a rule of a room runs on the server for the whole room (ADR-183): it may change the variables of the room, send
 * messages, and branch on the values of the room and on a chance. A screen of one member is not there to change, so other actions are
 * refused before publishing, as are a message sent by a rule of one member and a value «у каждого своя» with nobody to change it for.
 */
function checkRoomRule(doc: ProjectDocument, rule: Rule, path: Path, err: (code: ValidationIssue['code'], path: Path, message: string) => void): void {
  const t = rule.when;
  const room = t.kind === 'room' || t.kind === 'roomTime';
  const variables = new Map(doc.variables.map((v) => [v.id, v]));
  const services = new Set((doc.settings.room?.serviceMembers ?? []).map((m) => m.id));
  const name = rule.name ? `«${rule.name}»` : 'комнаты';
  const roles = new Map((doc.settings.room?.roles ?? []).map((r) => [r.id, r]));
  const issued = issuedTasks(doc);
  if (!room) {
    const memberOnly = (c: Condition | undefined, p: Path) => {
      for (const cond of walkConditions(c)) {
        if (cond.kind === 'roomMember' || (cond.kind === 'variable' && cond.of !== undefined)) err('ROOM_RULE', p, 'Роль, статус и значение другого участника проверяет только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      }
    };
    memberOnly(rule.if, [...path, 'if']);
    for (const [a, p] of walkActions(rule.do, [...path, 'do'])) {
      if (a.kind === 'sendMessage') err('ROOM_RULE', p, 'Сообщение в игре отправляет только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      if (a.kind === 'drawPairs') err('ROOM_RULE', p, 'Жеребьёвку проводит только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      if (a.kind === 'excludeMember') err('ROOM_RULE', p, 'Исключает участника только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      if (a.kind === 'roles') err('ROOM_RULE', p, 'Роли раздаёт только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      if (a.kind === 'task') err('ROOM_RULE', p, 'Задания выдаёт и отмечает только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»');
      for (const c of actionConditions(a)) memberOnly(c, p);
    }
    return;
  }
  const w: Path = [...path, 'when'];
  if (!doc.settings.room?.enabled) err('ROOM_RULE', w, `Правило ${name} ждёт событие совместной игры, а она не включена: Логика → Прохождение → Совместная игра`);
  let aboutMember = false;
  if (t.kind === 'room') {
    aboutMember = MEMBER_EVENTS.has(t.event);
    if (t.event !== 'voteClosed' && (t.outcome !== undefined || t.voteBlockId !== undefined)) err('ROOM_RULE', w, `Правило ${name}: итог и блок голосования указывают только для события «Голосование закрылось»`);
    if (t.event === 'gathered' && t.count === undefined) err('ROOM_RULE', w, `Правило ${name}: укажите, сколько участников должно собраться`);
    if (t.event !== 'taskDone' && t.taskKey !== undefined) err('ROOM_RULE', w, `Правило ${name}: задание указывают только для события «Задание выполнено»`);
    if (t.event === 'taskDone' && t.taskKey !== undefined && !issued.has(t.taskKey)) err('ROOM_RULE', w, `Правило ${name}: такое задание нигде в правилах не выдаётся`);
    if (t.event === 'variableChange' && t.variableId !== undefined && !variables.get(t.variableId)?.room) err('ROOM_RULE', w, `Правило ${name} ждёт изменения переменной, которая не принадлежит комнате`);
  } else {
    if (t.mode === 'at' && !t.at) err('ROOM_RULE', w, `Правило ${name}: укажите дату и время`);
    if (t.mode === 'at' && t.at && !validMoment(t.at)) err('ROOM_RULE', w, `Правило ${name}: такой даты нет в календаре`);
    if ((t.mode === 'afterStart' || t.mode === 'afterEvent') && (t.amount === undefined || t.unit === undefined)) err('ROOM_RULE', w, `Правило ${name}: укажите, через сколько минут или часов`);
    if (t.mode === 'afterEvent' && !t.event) err('ROOM_RULE', w, `Правило ${name}: укажите, от какого события отсчитывать`);
    if (t.mode === 'afterEvent' && t.event === 'gathered' && t.count === undefined) err('ROOM_RULE', w, `Правило ${name}: укажите, сколько участников должно собраться`);
    if (t.mode === 'daily' && !t.time) err('ROOM_RULE', w, `Правило ${name}: укажите время дня`);
    if (t.mode === 'deadline' && !doc.settings.room?.deadline) err('ROOM_RULE', w, `Правило ${name} ждёт срока комнаты, а он не задан: Логика → Прохождение → Совместная игра → Общий срок`);
    aboutMember = t.mode === 'afterEvent' && t.event !== undefined && MEMBER_EVENTS.has(t.event);
  }
  const conditions = (c: Condition | undefined, p: Path) => {
    for (const cond of walkConditions(c)) {
      if (!ROOM_CONDITIONS.has(cond.kind)) err('ROOM_RULE', p, `В правиле ${name} условие может смотреть только на переменные комнаты и случайность: ответов и блоков одного участника на сервере нет`);
      else if (cond.kind === 'roomMember') {
        if (cond.of === 'subject' && !aboutMember) err('ROOM_RULE', p, `Правило ${name}: условие смотрит на участника, о котором событие, а событие ни о каком участнике`);
        if (cond.field === 'role' && cond.value !== 'none' && !roles.has(cond.value)) err('ROOM_RULE', p, `Правило ${name}: условие смотрит на роль, которой нет в списке ролей игры`);
        if (cond.field === 'status' && !['IN_GAME', 'EXCLUDED', 'LEFT', 'SERVICE'].includes(cond.value)) err('ROOM_RULE', p, `Правило ${name}: у участника бывает статус «в игре», «исключён», «вышел» или «служебный»`);
      } else if (cond.kind === 'variable') {
        const v = variables.get(cond.variableId);
        if (cond.of === 'subject' && v?.room?.scope === 'member' && !aboutMember) err('ROOM_RULE', p, `Правило ${name}: событие ни о каком участнике — значение «${v.name}» чужого взять неоткуда`);
        if (v && !v.room) err('ROOM_RULE', p, `Правило ${name} смотрит на переменную «${v.name}» одного участника — на сервере есть только переменные комнаты`);
        else if (v?.room?.scope === 'member' && !aboutMember) err('ROOM_RULE', p, `Правило ${name}: переменная «${v.name}» у каждого своя, а событие ни о каком участнике`);
      }
    }
  };
  conditions(rule.if, [...path, 'if']);
  for (const [a, p] of walkActions(rule.do, [...path, 'do'])) {
    for (const c of actionConditions(a)) conditions(c, p);
    if (!ROOM_ACTIONS.has(a.kind)) {
      err('ROOM_RULE', p, `Правило ${name} работает на сервере для всей игры: оно может менять переменные комнаты и отправлять сообщения, а это действие меняет экран одного участника`);
      continue;
    }
    if (a.kind === 'setVariable') {
      const v = variables.get(a.variableId);
      if (v && !v.room) err('ROOM_RULE', p, `Правило ${name} меняет переменную «${v.name}» одного участника — на сервере меняются только переменные комнаты`);
      else if (v?.room?.scope === 'member' && !aboutMember && a.who !== 'all') err('ROOM_RULE', p, `Правило ${name}: переменная «${v.name}» у каждого своя, а событие ни о каком участнике — неясно, у кого её менять`);
    }
    if (a.kind === 'setVariable' && (a.who !== undefined || a.filter !== undefined)) {
      const v = variables.get(a.variableId);
      if (v?.room && v.room.scope !== 'member') err('ROOM_RULE', p, `Правило ${name}: «для всех» и «кто подходит» относятся к числу «у каждого своя», а «${v.name}» общая на всю комнату`);
      if (a.filter !== undefined && a.who !== 'all') err('ROOM_RULE', p, `Правило ${name}: «кто подходит» работает вместе с «для всех, кто подходит» — выберите «Для кого» → «для всех, кто подходит»`);
      // Read for each member with their own values, role and status, so «у каждого своя» and the role are fine whatever the event.
      for (const cond of walkConditions(a.filter)) {
        if (!ROOM_CONDITIONS.has(cond.kind)) err('ROOM_RULE', p, `Правило ${name}: кто подходит, решают только переменные комнаты, роль, статус и случайность`);
        else if (cond.kind === 'variable' && variables.get(cond.variableId) && !variables.get(cond.variableId)?.room) err('ROOM_RULE', p, `Правило ${name}: «кто подходит» смотрит на переменную одного участника — на сервере читаются только переменные комнаты`);
      }
    }
    if (a.kind === 'sendMessage' && a.to === 'leader') {
      const v = a.variableId ? variables.get(a.variableId) : undefined;
      if (!v) err('ROOM_RULE', p, `Правило ${name}: выберите число, по которому определяется лидер`);
      else if (v.room?.scope !== 'member' || v.type !== 'number') err('ROOM_RULE', p, `Правило ${name}: лидера определяют по числу «у каждого своя», а «${v.name}» не такое`);
    }
    if (a.kind === 'drawPairs') {
      const v = variables.get(a.variableId);
      if (!v) err('ROOM_RULE', p, `Правило ${name}: выберите переменную, куда записать пару`);
      else if (v.room?.scope !== 'member') err('ROOM_RULE', p, `Правило ${name}: пару жеребьёвки пишут в переменную комнаты «у каждого своя», а «${v.name}» не такая`);
      else if (v.type !== 'text') err('ROOM_RULE', p, `Правило ${name}: в переменную «${v.name}» пишется имя — нужен тип «текст»`);
      // The filter is read for each member with that member's values, so «у каждого своя» is fine in it whatever the event.
      for (const cond of walkConditions(a.filter)) {
        if (!ROOM_CONDITIONS.has(cond.kind)) err('ROOM_RULE', p, `Правило ${name}: кто участвует в жеребьёвке, решают только переменные комнаты и случайность`);
        else if (cond.kind === 'variable' && variables.get(cond.variableId) && !variables.get(cond.variableId)?.room) err('ROOM_RULE', p, `Правило ${name}: фильтр жеребьёвки смотрит на переменную одного участника — на сервере есть только переменные комнаты`);
      }
    }
    if (a.kind === 'roles') {
      const list = doc.settings.room?.roles ?? [];
      if (list.length === 0) err('ROOM_RULE', p, `Правило ${name} работает с ролями, а в настройках игры ролей нет: Логика → Прохождение → Совместная игра → Роли`);
      if (a.command === 'change' && (!a.roleId || !roles.has(a.roleId))) err('ROOM_RULE', p, `Правило ${name}: выберите роль, которую получит участник`);
      if (a.command !== 'deal' && a.who !== 'all' && !(a.who === 'actor' ? t.kind === 'room' && t.event !== 'allOnline' : aboutMember)) err('ROOM_RULE', p, `Правило ${name}: некому ${a.command === 'reveal' ? 'раскрыть роль' : 'сменить роль'} — событие ни о каком участнике`);
      if (a.command === 'change' && a.who === 'all') err('ROOM_RULE', p, `Правило ${name}: роль меняют одному участнику — тому, о ком событие, или тому, кто его сделал`);
    }
    if (a.kind === 'task') {
      const who = (w: 'actor' | 'subject') => (w === 'actor' ? t.kind === 'room' && t.event !== 'allOnline' : aboutMember);
      if (a.command === 'issue') {
        if (!a.text) err('ROOM_RULE', p, `Правило ${name}: напишите, в чём задание`);
        if (a.to === 'role' && (!a.roleId || !roles.has(a.roleId))) err('ROOM_RULE', p, `Правило ${name}: выберите роль, участникам которой выдаётся задание`);
        if ((a.to === 'subject' || a.to === 'actor') && !who(a.to)) err('ROOM_RULE', p, `Правило ${name}: задание некому выдать — событие ни о каком участнике. Выдайте его всем или роли`);
        if (a.due === 'deadline' && !doc.settings.room?.deadline) err('ROOM_RULE', p, `Правило ${name}: срок задания — срок комнаты, а он не задан: Логика → Прохождение → Совместная игра → Общий срок`);
        if (a.due === 'after' && (a.amount === undefined || a.unit === undefined)) err('ROOM_RULE', p, `Правило ${name}: укажите, через сколько минут или часов срок задания`);
        if (a.due === 'at' && (!a.at || !validMoment(a.at))) err('ROOM_RULE', p, `Правило ${name}: укажите дату и время срока задания, существующие в календаре`);
        if (a.points !== undefined && a.points !== 0 && !a.variableId) err('ROOM_RULE', p, `Правило ${name}: за задание начисляются баллы — выберите переменную, куда их записать`);
        if (a.variableId) {
          const v = variables.get(a.variableId);
          if (!v?.room || v.room.scope !== 'member' || v.type !== 'number') err('ROOM_RULE', p, `Правило ${name}: баллы за задание пишут в числовую переменную комнаты «у каждого своя»`);
        }
      } else {
        if (!issued.has(a.key)) err('ROOM_RULE', p, `Правило ${name}: такое задание нигде в правилах не выдаётся`);
        if (a.who !== 'all' && !who(a.who)) err('ROOM_RULE', p, `Правило ${name}: некому отметить задание — событие ни о каком участнике`);
      }
    }
    if (a.kind === 'excludeMember') {
      const who = a.who === 'actor' ? t.kind === 'room' && t.event !== 'allOnline' : aboutMember;
      if (!who) err('ROOM_RULE', p, `Правило ${name}: некого ${a.mode === 'return' ? 'вернуть' : 'исключить'} — событие ни о каком участнике. Выберите событие «Голосование закрылось» или «Участник вышел»`);
    }
    if (a.kind === 'sendMessage') {
      if (a.to !== 'feed' && a.to !== 'leader' && !aboutMember) err('ROOM_RULE', p, `Правило ${name}: личное сообщение некому отправить — событие ни о каком участнике. Отправьте его в ленту`);
      if (a.from === 'service' && (!a.serviceId || !services.has(a.serviceId))) err('ROOM_RULE', p, `Правило ${name}: выберите служебного участника, от имени которого сообщение`);
      if (!a.templateSlug !== !a.linkLabel) err('ROOM_RULE', p, `Правило ${name}: у кнопки-ссылки в сообщении нужны и адрес шаблона, и подпись кнопки`);
    }
  }
}

/** AC-25 · the keys of the tasks the rules of the document give out. */
function issuedTasks(doc: ProjectDocument): Set<string> {
  const keys = new Set<string>();
  for (const { rule, path } of collectRules(doc)) for (const [a] of walkActions(rule.do, [...path, 'do'])) if (a.kind === 'task' && a.command === 'issue') keys.add(a.key);
  return keys;
}

/** A date of «в момент» that is in the calendar (no 31 февраля). */
function validMoment(at: string): boolean {
  const [date = ''] = at.split('T');
  const [y = 0, m = 0, d = 0] = date.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

/** What the graph of screens says (L-02, L-08): where one can get from the first screen, which screens are in a loop. */
export interface ScreenGraph {
  /** Transitions between screens: «следующий», ветки, таймер, переходы правил. */
  edges: Array<[from: string, to: string]>;
  /** Screens the participant can reach from the first one (or through a result rule). */
  reached: Set<string>;
  unreachable: Set<string>;
  /** Screens with no way out that are not final. */
  noExit: Set<string>;
  /** Screens that end the passage. */
  finals: Set<string>;
  /** Groups of screens that can reach only each other (no way out of the loop). */
  endlessLoops: string[][];
  /** Screens that are in any loop (it may have a way out). */
  inLoop: Set<string>;
}

export function analyzeScreenGraph(doc: ProjectDocument): ScreenGraph {
  const { edges, finishing, exits } = screenEdges(doc);
  const last = doc.screens[doc.screens.length - 1]?.id;
  const isFinal = (s: Screen) => s.kind === 'result' || s.id === last || finishing.has(s.id);
  const noExit = new Set(doc.screens.filter((s) => !isFinal(s) && !exits.has(s.id)).map((s) => s.id));
  const reached = new Set<string>();
  const queue = doc.screens[0] ? [doc.screens[0].id] : [];
  while (queue.length) {
    const v = queue.shift()!;
    if (reached.has(v)) continue;
    reached.add(v);
    for (const w of edges.get(v) ?? []) queue.push(w);
  }
  const resultScreens = new Set(doc.results.map((r) => r.screenId));
  const unreachable = new Set(doc.screens.filter((s) => !reached.has(s.id) && !resultScreens.has(s.id)).map((s) => s.id));
  const finals = new Set(doc.screens.filter(isFinal).map((s) => s.id));
  const endlessLoops: string[][] = [];
  const inLoop = new Set<string>();
  for (const comp of stronglyConnected([...reached], edges)) {
    const set = new Set(comp);
    const looped = comp.length > 1 || (edges.get(comp[0]!)?.has(comp[0]!) ?? false);
    if (!looped) continue;
    comp.forEach((v) => inLoop.add(v));
    const leaves = comp.some((v) => [...(edges.get(v) ?? [])].some((w) => !set.has(w)));
    if (!leaves && !comp.some((v) => finals.has(v))) endlessLoops.push(comp);
  }
  return { edges: [...edges].flatMap(([from, tos]) => [...tos].map((to) => [from, to] as [string, string])), reached, unreachable, noExit, finals, endlessLoops, inLoop };
}

/** A block that shows nothing: no text, no media fill or media props, no children. */
export function isEmptyBlock(b: Block): boolean {
  const hasText = b.textLayer ? plainText(b.textLayer).trim().length > 0 : false;
  const hasFill = (b.style.fills ?? []).some((f) => f.kind === 'media');
  const hasMedia = 'media' in b.props && (b.props as { media?: unknown }).media !== null && (b.props as { media?: unknown }).media !== undefined;
  return !hasText && !hasFill && !hasMedia && b.children.length === 0;
}

export const hasErrors = (issues: readonly ValidationIssue[]): boolean => issues.some((i) => i.severity === 'error');
