import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { hit, openEditor, openTab, seedProject, serverDraft, textBlock } from './helpers/editor';

/*
 * AC-21 · CN-07 · роли: раздача 2 «Заговорщиков» из 10 правилом комнаты — ровно двое, каждый видит только свою роль (на странице игры и в тексте
 * экрана `{{моя_роль}}`), чужая тайная роль не доходит до других; раскрытие после голосования видно всем; организатор видит все роли.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зоя', 'Игорь', 'Яна'];
const ROLES = [
  { id: 'zagovorshchik', name: 'Заговорщик', description: 'Вы знаете второго заговорщика.', secret: true, service: false, count: 2 },
  { id: 'mirnyi_zhitel', name: 'Мирный житель', description: 'Найдите заговорщиков.', secret: true, service: false },
];

async function roleGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer', roles: ROLES };
    d.screens[0]!.blocks.push(
      { ...textBlock('tekst_roli', 'Ваша роль', 12, 12, 366, 44), textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Игра идёт. Ваша роль: ' }, { sys: 'моя_роль' }] }] } } as never,
      {
        id: 'golosovanie',
        type: 'vote',
        name: 'Голосование',
        frame: { x: 12, y: 70, w: 366, h: 420 },
        style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
        props: { title: 'Кто заговорщик?', candidates: 'inGame', role: '', anonymous: false, results: 'afterClose', durationMinutes: 0, allowSelf: false },
      } as never,
    );
    (d as unknown as { rules: unknown[] }).rules.push(
      { id: 'pravilo_razdacha', name: 'Раздача ролей', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'gathered', count: 10 }, do: [{ kind: 'roles', command: 'deal', who: 'subject' }] },
      { id: 'pravilo_raskrytie', name: 'Раскрыть роль победителя', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed', outcome: 'winner' }, do: [{ kind: 'roles', command: 'reveal', who: 'subject' }] },
    );
  }, 'Заговор');
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  return id;
}

async function member(browser: Browser, baseURL: string, link: string, name: string, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
  return { ctx, page };
}

test.describe('AC-21 · CN-07 · роли', () => {
  test('AC-21 · раздача 2 «Заговорщиков» из 10 — ровно 2, каждый видит только свою роль; раскрытие после голосования видно всем', async ({ page, browser }, info) => {
    test.setTimeout(420_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await roleGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const people: Array<{ name: string; ctx: BrowserContext; page: Page }> = [];
    for (const name of NAMES) people.push({ name, ...(await member(browser, baseURL, link, name, viewport)) });

    // The tenth member gathers the room: the rule deals the roles on the server. Each member sees the own role on the page and in the text of the screen.
    const own = new Map<string, string>();
    for (const p of people) {
      await expect(p.page.getByTestId('room-my-role-name')).toBeVisible({ timeout: 25_000 });
      const role = (await p.page.getByTestId('room-my-role-name').innerText()).trim();
      own.set(p.name, role);
      await expect(p.page.locator('[data-block-id="tekst_roli"]')).toContainText(`Ваша роль: ${role}`, { timeout: 15_000 });
    }
    const plotters = people.filter((p) => own.get(p.name) === 'Заговорщик');
    expect(plotters).toHaveLength(2);
    expect(people.filter((p) => own.get(p.name) === 'Мирный житель')).toHaveLength(8);

    // A member never gets the secret role of another: the words of the other role are nowhere on the page, nor in the answer of the room.
    for (const p of people) {
      const other = own.get(p.name) === 'Заговорщик' ? 'Мирный житель' : 'Заговорщик';
      const answer = await p.page.evaluate(async () => {
        const code = location.pathname.split('/').filter(Boolean).pop()!;
        return (await fetch(`/api/v1/rooms/${code}/state?since=0`, { credentials: 'include' })).text();
      });
      expect(answer).not.toContain(other);
      expect(await p.page.locator('body').innerText()).not.toContain(other);
      expect(JSON.parse(answer).roles.others).toEqual([]);
    }
    await plotters[0]!.page.screenshot({ path: `${SHOTS}/room-roles-own-${info.project.name}.png` });
    await plotters[0]!.page.getByTestId('room-my-role').screenshot({ path: `${SHOTS}/room-roles-card-${info.project.name}.png` });

    // The organizer sees the roles of everybody in the cabinet.
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const panel = page.getByTestId('room-roles');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(panel.locator('select option:checked').filter({ hasText: 'Заговорщик' })).toHaveCount(2);
    await expect(panel.locator('select option:checked').filter({ hasText: 'Мирный житель' })).toHaveCount(8);

    // A vote for the first conspirator: when it closes with a winner, the rule reveals their role to everybody.
    const target = plotters[0]!;
    await page.getByTestId('room-vote-open-golosovanie').click();
    await expect(page.getByTestId('room-votes').locator('[data-status="OPEN"]')).toHaveCount(1, { timeout: 10_000 });
    for (const p of people) {
      const block = p.page.locator('[data-block-id="golosovanie"]');
      await expect(block.getByTestId('vote-state')).toContainText('Голосование идёт', { timeout: 15_000 });
      const pick = p.name === target.name ? people.find((x) => x.name !== target.name)!.name : target.name;
      await block.locator('[data-testid^="vote-candidate-"]').filter({ hasText: pick }).first().locator('input[type="radio"]').check();
      await block.getByTestId('vote-submit').click();
      await expect(block).toContainText('Ваш голос принят', { timeout: 10_000 });
    }
    await page.getByTestId('room-votes').locator('[data-testid^="room-vote-close-"]').click();
    await expect(page.getByTestId('room-votes').locator('[data-status="CLOSED"]')).toHaveCount(1, { timeout: 10_000 });

    const viewer = people.find((p) => p.name !== target.name && own.get(p.name) === 'Мирный житель')!;
    // In the list the viewer sees their own role and the revealed one of the winner — nothing else.
    const row = viewer.page.locator('[data-testid^="room-list-role-"]');
    await expect(row).toHaveCount(2, { timeout: 25_000 });
    await expect(row.filter({ hasText: 'Роль: Заговорщик' })).toHaveCount(1);
    await expect(row.filter({ hasText: 'Роль: Мирный житель' })).toHaveCount(1);
    await viewer.page.screenshot({ path: `${SHOTS}/room-roles-revealed-${info.project.name}.png` });
    // The other conspirator's role is still secret, and the organizer's journal tells who got and who revealed what.
    const second = plotters[1]!;
    expect(await viewer.page.locator('[data-testid^="room-list-role-"]').count()).toBe(2);
    expect(second.name).not.toBe(target.name);
    await expect(page.getByTestId('room-journal')).toContainText('получил(а) роль «Заговорщик»');
    await expect(page.getByTestId('room-journal')).toContainText('раскрыта всем');
    await panel.screenshot({ path: `${SHOTS}/room-roles-organizer-${info.project.name}.png` });
    for (const p of people) await p.ctx.close();
  });

  test('AC-21 · CN-07 · в редакторе: роли игры, действие «Роли» и условие «роль участника»', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer', roles: ROLES };
      d.screens[0]!.blocks.push({ id: 'knopka_a', type: 'button', name: 'Кнопка', frame: { x: 95, y: 340, w: 200, h: 56 }, textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Жми' }] }] } } as never);
    });
    await openEditor(page, id);
    await hit(page, 'Кнопка').click();
    await openTab(page, 'Сценарии');
    await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Событие в игре' });
    const rule = page.locator('[data-rule]').last();
    await rule.getByLabel('Что произошло').selectOption({ label: 'собралось N участников' });
    await rule.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
    await rule.getByLabel('Действие 1: что сделать').selectOption({ label: 'Роли: раздать, сменить, раскрыть' });
    await expect(rule).toContainText('раздать роли случайно');
    await rule.getByLabel('Что сделать', { exact: true }).selectOption({ label: 'дать роль участнику' });
    await rule.getByLabel('Какую роль дать').selectOption({ label: 'Заговорщик' });
    await expect(rule).toContainText('дать роль «Заговорщик» тому, о ком событие');
    await expect
      .poll(async () => {
        const doc = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ do: unknown[] }> }> }> };
        return JSON.stringify(doc.screens[0]!.blocks.find((b) => b.id === 'knopka_a')!.rules[0]);
      }, { timeout: 15_000 })
      .toContain('"roleId":"zagovorshchik"');
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await rule.screenshot({ path: `${SHOTS}/room-roles-editor-${width}.png` });
  });
});
