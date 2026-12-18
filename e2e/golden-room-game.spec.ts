import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createDb, runRoomEvent } from '../packages/db/dist/index.js';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { subscribeOwner } from './helpers/plan';
import { openEditor, openTab, seedProject, serverDraft } from './helpers/editor';
import { openRule, rule } from './helpers/build';

/*
 * GS-03 · «Игра на десятерых» — совместная игра, собранная из инструментов §17 в редакторе, без системных шаблонов (P13.14).
 * Роли «Мирный» и тайная «Заговорщик» (2), служебный участник «Ноль», переменные «баллы» (у каждого своя), «бюджет» (общая, с журналом)
 * и «пара»; четыре правила; десять браузеров шириной 390: роли и баллы, жеребьёвка, голосование с исключением, ключ «Ноль», табло, XLSX.
 */

/** Everything the editor must have made, read from the saved draft: the check that the game is built from the tools, not seeded. */
interface Built {
  settings: { room?: { enabled?: boolean; roles?: Array<{ id: string; name: string; secret: boolean; count?: number }>; serviceMembers?: Array<{ id: string; name: string; avatar: unknown }> } };
  variables: Array<{ id: string; name: string; type: string; room?: { scope: string } }>;
  rules?: Array<{ id: string; when: { kind: string; event?: string } }>;
  screens: Array<{ rules?: Array<{ id: string; when: { kind: string; event?: string; amount?: number }; do: Array<{ kind: string }> }>; blocks: Array<{ id: string; type: string; name: string }> }>;
}

interface GameState {
  seq: number;
  me: { id: string; status: string };
  roles: { mine: { name: string } | null; others: Array<{ role: { name: string } }> };
  values: { mine: Record<string, number | string> };
  events: Array<{ text?: string }>;
  votes: Array<{ id: string; status: string; winners: string[]; candidates: Array<{ id: string; votes: number | null }> }>;
}

async function runTimedRule(code: string, ruleId: string, minutes: number): Promise<void> {
  const connection = createDb(process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test');
  try {
    const { rows: [room] } = await connection.pool.query<{ id: string; startedAt: Date }>('select id, started_at as "startedAt" from rooms where code = $1', [code]);
    if (!room) throw new Error('Не найдена тестовая комната');
    const at = room.startedAt.getTime() + minutes * 60_000;
    await runRoomEvent(connection.db, room.id, { kind: 'time', actor: null, subject: null, ruleId }, { at });
  } finally {
    await connection.close();
  }
}

async function buildGame(page: Page, id: string): Promise<Built> {
  await openEditor(page, id);
  // ── 1 · Логика → Результаты: «Совместная игра», 10 участников, роли, служебный участник «Ноль».
  await page.getByRole('button', { name: 'Логика', exact: true }).click();
  const logic = page.getByRole('dialog', { name: 'Логика сборки' });
  await logic.getByRole('tab', { name: /^Результаты/ }).click();
  const room = logic.getByTestId('room-settings');
  await room.getByLabel(/^Совместная игра/).check();
  await room.getByLabel(/^Ограничить число участников/).check();
  const roles = logic.getByTestId('room-roles');
  await roles.getByRole('button', { name: 'Добавить роль' }).click();
  await roles.getByLabel('Роль 1: название').fill('Мирный');
  await roles.getByLabel('Роль 1: тайная (другие её не видят)').uncheck();
  await roles.getByRole('button', { name: 'Добавить роль' }).click();
  await roles.getByLabel('Роль 2: название').fill('Заговорщик');
  await roles.getByLabel('Роль 2: достаётся оставшимся').uncheck();
  await roles.getByLabel('Роль 2: сколько участников получат').fill('2');
  const service = logic.getByTestId('service-members');
  await service.getByRole('button', { name: 'Добавить служебного участника' }).click();
  await service.getByLabel('Служебный участник 1: имя').fill('Ноль');
  await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.settings), { timeout: 15_000 }).toContain('Заговорщик');
  await page.keyboard.press('Escape');
  await expect(logic).toHaveCount(0);
  // ── 2 · Сценарии → Переменные: «баллы» (у каждого своя, видны всем), «бюджет» (общая), «пара» (текст, у каждого своя).
  await page.getByRole('button', { name: 'Сценарии', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Сценарии сборки' });
  await dialog.getByRole('tab', { name: 'Переменные' }).click();
  for (const [name, type] of [['баллы', 'Число'], ['бюджет', 'Число'], ['пара', 'Текст'], ['резерв', 'Число']] as const) {
    await dialog.getByLabel('Имя новой переменной').fill(name);
    await dialog.getByLabel('Тип новой переменной').selectOption({ label: type });
    await dialog.getByRole('button', { name: 'Добавить переменную' }).click();
  }
  await dialog.getByLabel('«баллы» в совместной игре').selectOption({ label: 'у каждого участника своя' });
  await dialog.getByLabel('«резерв» в совместной игре').selectOption({ label: 'у каждого участника своя' });
  await dialog.getByLabel('Значение «резерв» видно всем участникам').uncheck();
  await dialog.getByLabel('Значение «баллы» видно всем участникам').check();
  await dialog.getByLabel('«бюджет» в совместной игре').selectOption({ label: 'общая на всю игру' });
  await dialog.getByLabel('Начальное значение «бюджет»', { exact: true }).fill('100');
  await dialog.getByLabel('«пара» в совместной игре').selectOption({ label: 'у каждого участника своя' });
  await dialog.getByLabel('Значение «пара» видно всем участникам').check();
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  // ── 3 · Блоки экрана: «Участники», «Лента», «Голосование».
  for (const type of ['participants', 'feed', 'vote']) {
    await openTab(page, 'Добавить');
    await page.locator(`[data-add-type="${type}"]`).click();
    if (type === 'participants') {
      // GS-03: счётчик игроков в B-26; общий счётчик комнаты включает «Ноль» (PL-31).
      await openTab(page, /^Содержимое$/);
      await page.getByTestId('props-inspector').getByLabel('Показывать служебных участников', { exact: true }).uncheck();
    }
  }
  await expect.poll(async () => (await serverDraft(page, id)).doc.screens[0]!.blocks.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  // ── 4 · Сценарии → Правила экрана: четыре правила.
  await page.getByRole('button', { name: 'Сценарии', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Правила экрана' }).click();
  const when = dialog.getByLabel('Добавить правило: когда');
  const act = async (r: ReturnType<typeof rule>, n: number, label: string) => {
    if (n === 1) await r.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
    else await r.getByLabel('Сделать: добавить действие').selectOption({ label });
    if (n === 1) await r.getByLabel('Действие 1: что сделать').selectOption({ label });
  };
  // 1 · собралось 10 → раздать роли, сообщение от «Ноль» в ленту.
  await when.selectOption({ label: 'Событие в игре' });
  let r = await openRule(page, 0);
  await r.getByLabel('Что произошло').selectOption({ label: 'собралось N участников' });
  await r.getByLabel('Сколько участников собралось').fill('10');
  await act(r, 1, 'Роли: раздать, сменить, раскрыть');
  await act(r, 2, 'Отправить сообщение в игре');
  await r.getByLabel('Текст сообщения', { exact: true }).fill('Наконец-то вы все собрались');
  // 2 · через 1 минуту от начала → жеребьёвка пар.
  await when.selectOption({ label: 'Время игры' });
  r = await openRule(page, 1);
  await r.getByLabel('Как считать время').selectOption({ label: 'через время после начала игры' });
  await act(r, 1, 'Жеребьёвка пар');
  await r.getByLabel('Куда записать пару (переменная «у каждого своя», текст)').selectOption({ label: 'пара' });
  // 3 · голосование закрылось → исключить победителя, раскрыть роль; если он «Заговорщик» — всем мирным +10.
  await when.selectOption({ label: 'Событие в игре' });
  r = await openRule(page, 2);
  await r.getByLabel('Что произошло').selectOption({ label: 'голосование закрылось' });
  await r.getByLabel('Чем закончилось голосование').selectOption({ label: 'есть победитель' });
  await act(r, 1, 'Исключить участника или вернуть');
  await act(r, 2, 'Роли: раздать, сменить, раскрыть');
  await r.getByLabel('Что сделать', { exact: true }).last().selectOption({ label: 'раскрыть роль всем' });
  await act(r, 3, 'Если … то … иначе');
  await r.getByLabel('Если: что проверяем').first().selectOption({ label: 'Роль или статус участника (в игре)' });
  await r.getByLabel('Если: значение').selectOption({ label: 'Заговорщик' });
  await r.getByLabel('То: добавить действие').selectOption({ label: 'Изменить переменную' });
  await r.getByLabel('Какую переменную').last().selectOption({ label: 'баллы' });
  await r.getByLabel('Что сделать', { exact: true }).last().selectOption({ label: 'прибавить' });
  await r.getByLabel('Значение: число').last().fill('10');
  await r.getByLabel('Для кого').last().selectOption({ label: 'для всех, кто подходит' });
  await r.getByLabel('Кто подходит (пусто — все, кто играет): задать').check();
  await r.getByLabel('Кто подходит (пусто — все, кто играет): что проверяем').selectOption({ label: 'Роль или статус участника (в игре)' });
  await r.getByLabel('Кто подходит (пусто — все, кто играет): значение').selectOption({ label: 'Мирный' });
  // 4 · через 5 минут от начала → сообщение от «Ноль» лично лидеру по баллам.
  await when.selectOption({ label: 'Время игры' });
  r = await openRule(page, 3);
  await r.getByLabel('Как считать время').selectOption({ label: 'через время после начала игры' });
  await r.getByLabel('Через сколько').fill('5');
  await act(r, 1, 'Отправить сообщение в игре');
  await r.getByLabel('Кому', { exact: true }).selectOption({ label: 'лично лидеру — у кого больше всего' });
  await r.getByLabel('По какому числу определяется лидер («у каждого своя»)').selectOption({ label: 'баллы' });
  await r.getByLabel('Текст сообщения', { exact: true }).fill('Ты лидер по баллам — берегись');
  await expect.poll(async () => ((await serverDraft(page, id)).doc as unknown as Built).screens[0]!.rules?.length ?? 0, { timeout: 15_000 }).toBe(4);
  const draft = (await serverDraft(page, id)).doc as unknown as Built;
  return draft;
}

const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зоя', 'Игорь', 'Яна'];
const PHONE = { width: 390, height: 844 };

async function publishGame(page: Page, id: string): Promise<void> {
  const origin = new URL(page.url()).origin;
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
}

async function enter(browser: Browser, baseURL: string, link: string, name: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
  return { ctx, page };
}

test.describe('GS-03 · «Игра на десятерых»', () => {
  test('GS-03 · собрано в редакторе и сыграно десятью участниками: роли, сообщение от «Ноль», чужая тайная роль не доходит', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    page.setDefaultTimeout(15_000);
    const baseURL = info.project.use.baseURL!;
    await loginAndOnboard(page, freshUser('Организатор'));
    const { id } = await seedProject(page, undefined, 'Игра на десятерых');
    await subscribeOwner(id, 'PRO');
    const built = await buildGame(page, id);
    expect(built.settings.room?.roles?.map((x) => x.name)).toEqual(['Мирный', 'Заговорщик']);
    const rules = built.screens[0]!.rules!;
    expect(rules.map((x) => x.when.kind)).toEqual(['room', 'roomTime', 'room', 'roomTime']);
    expect([rules[1]!.when.amount, rules[3]!.when.amount]).toEqual([1, 5]);
    // Правило 3: если исключённый — «Заговорщик», то всем мирным +10 (GS-03: «для всех, кто подходит» с фильтром по роли).
    expect(JSON.stringify(rules[2]!.do)).toContain('"who":"all"');
    // Правило 4: лично лидеру по баллам.
    expect(JSON.stringify(rules[3]!.do)).toContain('"to":"leader"');

    await publishGame(page, id);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();
    await expect(page.getByTestId('room-qr')).toBeVisible();
    const roomCode = new URL(link, baseURL).pathname.split('/').filter(Boolean).pop()!;
    const roomPath = `/api/v1/rooms/${roomCode}`;
    const creatorPath = `/api/v1/projects/${id}/rooms/${roomCode}`;
    const state = async (member: Page): Promise<GameState> => await (await member.request.get(`${roomPath}/state?since=0`, { maxRetries: 1 })).json();
    const ownerPost = (suffix: string, data: object = {}) => page.request.post(`${creatorPath}${suffix}`, { data, headers: { origin: baseURL } });
    const people: Array<{ name: string; ctx: BrowserContext; page: Page }> = [];
    for (const name of NAMES) people.push({ name, ...(await enter(browser, baseURL, link, name)) });

    // Оба видимых счётчика догоняют за 6 с, одновременно с проверкой списка по API.
    await Promise.all([
      expect.poll(async () => Promise.all(people.map(async ({ page: member }) => {
        const view = await (await member.request.get(roomPath)).json() as { list: Array<{ status: string; isService: boolean }> };
        return view.list.filter((entry) => !entry.isService && entry.status === 'IN_GAME').length;
      })), { timeout: 6_000 }).toEqual(NAMES.map(() => 10)),
      ...people.flatMap(({ page: member }) => [
        expect(member.locator('.bk-participants-count:visible')).toHaveText(/^10 участников · в сети \d+$/, { timeout: 6_000 }),
        expect(member.getByTestId('room-members-count').filter({ visible: true })).toHaveText('11 участников · 10 игроков и 1 служебный участник', { timeout: 6_000 }),
      ]),
    ]);

    // Десятый участник собирает комнату: правило 1 раздаёт роли на сервере и пишет в ленту от «Ноль».
    const gatheredAt = Date.now();
    for (const p of people) {
      const line = p.page.getByRole('log', { name: 'Общий чат' }).getByRole('listitem').filter({ hasText: 'Наконец-то вы все собрались' });
      await expect(line).toHaveCount(1, { timeout: 15_000 });
      await expect(line.locator('strong').first()).toHaveText('Ноль');
    }
    expect(Date.now() - gatheredAt).toBeLessThanOrEqual(15_000);

    // Роли: ровно двое «Заговорщиков», остальные — «Мирные»; чужая тайная роль до участника не доходит.
    const own = new Map<string, string>();
    for (const p of people) {
      await expect(p.page.getByTestId('room-my-role-name')).toBeVisible({ timeout: 25_000 });
      own.set(p.name, (await p.page.getByTestId('room-my-role-name').innerText()).trim());
    }
    expect(people.filter((p) => own.get(p.name) === 'Заговорщик')).toHaveLength(2);
    expect(people.filter((p) => own.get(p.name) === 'Мирный')).toHaveLength(8);
    for (const p of people) {
      const { roles } = await state(p.page);
      expect(roles.mine?.name).toBe(own.get(p.name));
      expect(roles.others.some((other) => other.role.name === 'Заговорщик')).toBe(false);
      if (own.get(p.name) !== 'Мирный') continue;
      const answer = await p.page.evaluate(async () => {
        const code = location.pathname.split('/').filter(Boolean).pop()!;
        return (await fetch(`/api/v1/rooms/${code}/state?since=0`, { credentials: 'include' })).text();
      });
      expect(answer).not.toContain('Заговорщик');
      expect(await p.page.locator('body').innerText()).not.toContain('Заговорщик');
    }

    const privateId = built.variables.find((variable) => variable.name === 'резерв')!.id;
    const recipient = (await state(people[0]!.page)).me.id;
    const reserve = await ownerPost('/vars', { variableId: privateId, memberId: recipient, value: 732491 });
    expect(reserve.ok(), await reserve.text()).toBe(true);
    await expect.poll(async () => (await state(people[0]!.page)).values.mine[privateId]).toBe(732491);
    const updatedSeq = (await state(people[0]!.page)).seq;
    await Promise.all(people.slice(1).map(async (other) => {
      await expect.poll(async () => (await state(other.page)).seq).toBeGreaterThanOrEqual(updatedSeq);
      expect(JSON.stringify(await state(other.page))).not.toMatch(/:732491(?=[,}])/);
    }));

    // Прогоняем тот же обработчик, который вызывает воркер, с исходным ключом расписания.
    await runTimedRule(roomCode, rules[1]!.id, 1);
    type Pair = { memberId: string; name: string; pair: string };
    const draws = await (await page.request.get(`${creatorPath}/draws`)).json() as { draws: Array<{ variableId: string; pairs: Pair[] }> };
    const draw = draws.draws[0]!;
    expect(draw.pairs.map((entry) => entry.pair).sort()).toEqual([...NAMES].sort());
    expect(draw.pairs.every((entry) => entry.pair !== entry.name)).toBe(true);
    const first = draw.pairs[0]!;
    const second = draw.pairs.find((entry) => entry !== first && entry.name !== first.pair && entry.pair !== first.name)!;
    const swapped = await ownerPost('/draws/swap', { variableId: draw.variableId, a: first.memberId, b: second.memberId });
    expect(swapped.ok(), await swapped.text()).toBe(true);
    const swappedPairs = (await swapped.json() as typeof draws).draws[0]!.pairs;
    expect(swappedPairs.find((entry) => entry.memberId === first.memberId)?.pair).toBe(second.pair);
    const journal = await (await page.request.get(`${creatorPath}/archive?type=values`)).json() as { items: Array<{ at: string; who: string; text: string }> };
    expect(journal.items.some((entry) => entry.who === 'Организатор' && Number.isFinite(Date.parse(entry.at)) && entry.text.includes(first.pair) && entry.text.includes(second.pair))).toBe(true);

    // Ключ служебного участника «Ноль»: у Ани его нет — сервер отказывает; после выдачи она пишет от «Ноль», остальные видят только «Ноль»; после отзыва — снова отказ.
    const raw = (pg: Page, method: string, path: string, body?: unknown) =>
      pg.evaluate(
        async ([m, pa, b]) => {
          const code = location.pathname.split('/').filter(Boolean).pop()!;
          const res = await fetch(`/api/v1/rooms/${code}${pa}`, { method: m as string, credentials: 'include', headers: { 'content-type': 'application/json', 'X-Blokum-CSRF': '1' }, ...(b ? { body: JSON.stringify(b) } : {}) });
          return res.status;
        },
        [method, path, body] as const,
      );
    const anna = people[0]!;
    const boris = people[1]!;
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const panel = page.getByTestId('room-keys-panel');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(anna.page.getByTestId('feed-as')).toHaveCount(0);
    await panel.getByTestId('room-key-holder').selectOption({ label: 'Аня' });
    await panel.getByTestId('room-key-issue').click();
    await expect(panel.locator('[data-testid^="room-key-row-"]')).toContainText('ключ у «Аня»');
    await expect(anna.page.getByTestId('feed-as')).toBeVisible({ timeout: 15_000 });
    await anna.page.getByTestId('feed-as').selectOption({ label: 'Ноль' });
    const asService = await anna.page.getByTestId('feed-as').inputValue();
    expect(asService).toBeTruthy();
    await anna.page.locator('.bk-feed-input').fill('Слово от Нуля');
    await anna.page.locator('.bk-feed-form').getByRole('button', { name: 'Отправить' }).dispatchEvent('click');
    const seen = boris.page.locator('.bk-feed-message').filter({ hasText: 'Слово от Нуля' });
    await expect(seen).toBeVisible({ timeout: 10_000 });
    await expect(seen.locator('.bk-feed-from')).toHaveText('Ноль');
    expect(await boris.page.locator('body').innerText()).not.toMatch(/ключом/);
    const archive = await (await page.request.get(`${creatorPath}/archive?type=messages`)).json() as { items: Array<{ text: string; via: string | null }> };
    expect(archive.items).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Слово от Нуля', via: 'ключом: Аня' })]));
    await page.waitForTimeout(2200);
    await panel.locator('[data-testid^="room-key-revoke-"]').click();
    await expect(panel.locator('[data-revoked="true"]')).toHaveCount(1);
    await expect(anna.page.getByTestId('feed-as')).toHaveCount(0, { timeout: 15_000 });

    expect(await raw(anna.page, 'POST', '/messages', { asService, text: 'После отзыва' })).toBe(403);

    const voteBlock = built.screens[0]!.blocks.find((block) => block.type === 'vote')!;
    const opened = await ownerPost('/votes', { blockId: voteBlock.id });
    expect(opened.ok(), await opened.text()).toBe(true);
    const vote = (await opened.json() as { votes: GameState['votes'] }).votes[0]!;
    const players = await Promise.all(people.map(async (person) => ({ ...person, memberId: (await state(person.page)).me.id })));
    const winner = players.find((person) => own.get(person.name) === 'Заговорщик')!;
    const leader = players.find((person) => own.get(person.name) === 'Мирный')!;
    for (const voter of players) {
      expect(await raw(voter.page, 'POST', `/votes/${vote.id}/ballot`, { candidateId: voter === winner ? leader.memberId : winner.memberId })).toBe(200);
    }
    const closed = await ownerPost(`/votes/${vote.id}/close`);
    expect(closed.ok(), await closed.text()).toBe(true);
    expect((await closed.json() as { ballots: unknown[] }).ballots).toHaveLength(10);
    for (const voter of players) {
      const result = (await state(voter.page)).votes.find((item) => item.id === vote.id)!;
      expect(result.winners).toEqual([winner.memberId]);
      expect(result.candidates.find((item) => item.id === winner.memberId)?.votes).toBe(9);
      expect(await raw(voter.page, 'GET', '/log')).toBe(403);
    }
    await expect(winner.page.getByTestId('room-excluded')).toBeVisible({ timeout: 15_000 });
    await expect(winner.page.getByTestId('room-excluded-vote')).toHaveCount(1);
    expect(await raw(winner.page, 'POST', `/votes/${vote.id}/ballot`, { candidateId: leader.memberId })).toBe(403);

    const scoreId = built.variables.find((variable) => variable.name === 'баллы')!.id;
    for (const person of players.filter((player) => own.get(player.name) === 'Мирный')) {
      await expect.poll(async () => (await state(person.page)).values.mine[scoreId]).toBe(10);
    }
    const give = await ownerPost('/vars', { variableId: scoreId, memberId: leader.memberId, value: 20 });
    expect(give.ok(), await give.text()).toBe(true);
    await runTimedRule(roomCode, rules[3]!.id, 5);
    let leaderState: GameState | undefined;
    await expect.poll(async () => {
      leaderState = await state(leader.page);
      return leaderState.events.some((event) => event.text === 'Ты лидер по баллам — берегись');
    }).toBe(true);
    const another = players.find((person) => person !== leader && person !== winner)!;
    await expect.poll(async () => (await state(another.page)).seq).toBeGreaterThanOrEqual(leaderState!.seq);
    expect((await state(another.page)).events.some((event) => event.text === 'Ты лидер по баллам — берегись')).toBe(false);

    const board = await page.request.put(`/api/v1/projects/${id}/board`, {
      data: { enabled: true, groupBy: 'room', metricVariableId: scoreId, prizeText: 'Приз за первое место' }, headers: { origin: baseURL },
    });
    expect(board.ok(), await board.text()).toBe(true);
    const boardPage = await page.context().newPage();
    await boardPage.goto(`/b/${(await board.json() as { code: string }).code}`);
    await expect(boardPage.getByTestId('board-row')).toHaveCount(9);
    const boardValues = await boardPage.getByTestId('board-row').locator('.bd-value').allInnerTexts();
    const expected = await Promise.all(players.filter((person) => person !== winner).map(async (person) => Number((await state(person.page)).values.mine[scoreId])));
    expect(boardValues.map((value) => Number(value.replace(/\s/g, '')))).toEqual(expected.sort((a, b) => b - a));
    await boardPage.close();
    const xlsx = await page.request.get(`${creatorPath}/export.xlsx`);
    expect(xlsx.ok(), await xlsx.text()).toBe(true);
    const { Workbook } = createRequire(resolve('apps/api/package.json'))('exceljs') as {
      Workbook: new () => { xlsx: { load(data: Buffer): Promise<void> }; getWorksheet(name: string): { getSheetValues(): unknown[][] } };
    };
    const workbook = new Workbook();
    await workbook.xlsx.load(await xlsx.body());
    const [, header, ...rows] = workbook.getWorksheet('Игра').getSheetValues();
    expect(rows.map((row) => row[1]).sort()).toEqual([...NAMES].sort());
    const column = header!.indexOf('баллы');
    expect(column).toBeGreaterThan(0);
    for (const person of players) {
      const row = rows.find((entry) => entry[1] === person.name)!;
      expect(row[5]).toBe(own.get(person.name));
      expect(row[column]).toBe(person === leader ? 20 : own.get(person.name) === 'Мирный' ? 10 : 0);
    }

    // Организатор завершает игру: страница игры остаётся только для чтения — писать и входить нельзя, состояние читается.
    await page.getByTestId('room-finish').click();
    await page.getByTestId('room-finish-confirm').click();
    await expect(page.getByTestId('room-new-game')).toBeVisible({ timeout: 15_000 });
    expect(await raw(boris.page, 'POST', '/messages', { text: 'Уже после конца' })).toBe(403);
    expect(await raw(boris.page, 'GET', '/state?since=0')).toBe(200);
    mkdirSync('e2e/__screenshots__', { recursive: true });
    await page.screenshot({ path: `e2e/__screenshots__/gs03-organizer-${info.project.name}.png`, fullPage: true });
    for (const p of people) await p.ctx.close();
  });
});
