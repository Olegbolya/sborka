import { expect, test, type Page } from '@playwright/test';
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
  screens: Array<{ rules?: Array<{ when: { kind: string; event?: string }; do: Array<{ kind: string }> }>; blocks: Array<{ type: string; name: string }> }>;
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
  for (const [name, type] of [['баллы', 'Число'], ['бюджет', 'Число'], ['пара', 'Текст']] as const) {
    await dialog.getByLabel('Имя новой переменной').fill(name);
    await dialog.getByLabel('Тип новой переменной').selectOption({ label: type });
    await dialog.getByRole('button', { name: 'Добавить переменную' }).click();
  }
  await dialog.getByLabel('«баллы» в совместной игре').selectOption({ label: 'у каждого участника своя' });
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
  await act(r, 1, 'Отправить сообщение в игре');
  await r.getByLabel('Кому', { exact: true }).selectOption({ label: 'лично лидеру — у кого больше всего' });
  await r.getByLabel('По какому числу определяется лидер («у каждого своя»)').selectOption({ label: 'баллы' });
  await r.getByLabel('Текст сообщения', { exact: true }).fill('Ты лидер по баллам — берегись');
  await expect.poll(async () => ((await serverDraft(page, id)).doc as unknown as Built).screens[0]!.rules?.length ?? 0, { timeout: 15_000 }).toBe(4);
  const draft = (await serverDraft(page, id)).doc as unknown as Built;
  return draft;
}

test.describe('GS-03 · «Игра на десятерых»', () => {
  test('GS-03 · сборка в редакторе', async ({ page }) => {
    test.setTimeout(100_000);
    page.setDefaultTimeout(15_000);
    await loginAndOnboard(page, freshUser('Организатор'));
    const { id } = await seedProject(page, undefined, 'Игра на десятерых');
    await subscribeOwner(id, 'PRO');
    const built = await buildGame(page, id);
    expect(built.settings.room?.roles?.map((x) => x.name)).toEqual(['Мирный', 'Заговорщик']);
    const rules = built.screens[0]!.rules!;
    expect(rules.map((x) => x.when.kind)).toEqual(['room', 'roomTime', 'room', 'roomTime']);
    // Правило 3: если исключённый — «Заговорщик», то всем мирным +10 (GS-03: «для всех, кто подходит» с фильтром по роли).
    expect(JSON.stringify(rules[2]!.do)).toContain('"who":"all"');
    // Правило 4: лично лидеру по баллам.
    expect(JSON.stringify(rules[3]!.do)).toContain('"to":"leader"');
  });
});
