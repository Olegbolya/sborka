import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { subscribeOwner } from './helpers/plan';
import { nextButton, openEditor, seedProject, serverDraft, textBlock } from './helpers/editor';

/*
 * PL-28 · VR-05 · VR-06 · общее состояние комнаты: двое участников играют одну сборку на своих телефонах. Кнопка «В общий котёл»
 * прибавляет 10 к общей переменной «котёл» — у другого участника число меняется не позже чем через 6 с (опрос раз в 3 с); личные
 * «мои монеты» видит только их хозяин; организатор в кабинете видит журнал «кто, когда, было → стало, за что».
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };

async function roomGame(page: Page, timed = false): Promise<string> {
  const origin = new URL(page.url()).origin;
  const tap = (blockId: string) => ({ kind: 'tap', source: { kind: 'block', blockId } });
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    if (timed) {
      const timedDoc = d as typeof d & { rules?: unknown[] };
      (timedDoc.rules ??= []).push({
        id: 'kotyol_timer',
        when: { kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' },
        do: [{ kind: 'setVariable', variableId: 'kotyol_var', op: 'add', value: 7, note: 'прошла минута' }],
      });
    }
    d.variables.push(
      { id: 'kotyol_var', name: 'котёл', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'shared', public: false, hidden: false } },
      { id: 'monety_var', name: 'мои_монеты', type: 'number', initial: 5, saveToAnswers: false, room: { scope: 'member', public: false, hidden: false } },
    );
    d.screens[0]!.blocks.push(
      { ...textBlock('kotyol_t', 'Котёл', 20, 20, 340, 40), textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'В котле: ' }, { v: 'kotyol_var' }] }] } },
      { ...textBlock('monety_t', 'Монеты', 20, 70, 340, 40), textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Мои монеты: ' }, { v: 'monety_var' }] }] } },
      {
        ...nextButton('vklad_1', 'В общий котёл', 140),
        rules: [{ id: 'vklad_pravilo', when: tap('vklad_1'), do: [{ kind: 'setVariable', variableId: 'kotyol_var', op: 'add', value: 10, note: 'вклад в котёл' }, { kind: 'setVariable', variableId: 'monety_var', op: 'sub', value: 1 }] }],
      },
    );
  }, 'Общий котёл');
  if (timed) await subscribeOwner(id, 'PRO');
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  return id;
}

async function member(browser: Browser, baseURL: string, link: string, name: string, viewport = PHONE): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
  await expect(page.getByTestId('room-game')).toBeVisible();
  return { ctx, page };
}

test.describe('PL-28 · общее состояние комнаты', () => {
  test('PL-28 · VR-05 · VR-06 · изменение общей переменной у одного участника видно у другого не позже чем через 6 с; личная — только своя; журнал у организатора', async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await roomGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    const boris = await member(browser, baseURL, link, 'Борис', viewport);
    await expect(anna.page.getByText('В котле: 0')).toBeVisible();
    await expect(boris.page.getByText('В котле: 0')).toBeVisible();
    await expect(boris.page.getByText('Мои монеты: 5')).toBeVisible();

    await anna.page.getByRole('button', { name: 'В общий котёл' }).click();
    const tapped = Date.now();
    // У нажавшей — сразу после ответа сервера; у второго — с очередным опросом, не позже 6 с.
    await expect(anna.page.getByText('В котле: 10')).toBeVisible({ timeout: 6000 });
    await expect(boris.page.getByText('В котле: 10')).toBeVisible({ timeout: 6000 });
    expect(Date.now() - tapped).toBeLessThanOrEqual(6000);
    await expect(anna.page.getByText('Мои монеты: 4')).toBeVisible();
    // Личная переменная Ани у Бориса не меняется.
    await expect(boris.page.getByText('Мои монеты: 5')).toBeVisible();

    await boris.page.getByRole('button', { name: 'В общий котёл' }).click();
    await expect(anna.page.getByText('В котле: 20')).toBeVisible({ timeout: 6000 });
    await anna.page.screenshot({ path: `${SHOTS}/room-state-member-${info.project.name}.png`, fullPage: true });

    // Перезагрузка: значения комнаты приходят с сервера заново.
    await boris.page.reload();
    await expect(boris.page.getByText('В котле: 20')).toBeVisible({ timeout: 6000 });
    await expect(boris.page.getByText('Мои монеты: 4')).toBeVisible({ timeout: 6000 });

    // Журнал у организатора: кто, было → стало, за что.
    const journal = page.getByTestId('room-journal');
    await expect(journal.getByTestId('room-value-kotyol_var')).toContainText('котёл: 20', { timeout: 10_000 });
    const events = journal.getByTestId('room-journal-events').locator('li');
    await expect(events).toHaveCount(4);
    await expect(events.filter({ hasText: 'Аня (участник) · котёл' })).toContainText('0 → 10 · за что: вклад в котёл');
    await expect(events.filter({ hasText: 'Борис (участник) · котёл' })).toContainText('10 → 20');
    await expect(events.filter({ hasText: 'мои_монеты у «Аня»' })).toContainText('5 → 4');
    await page.screenshot({ path: `${SHOTS}/room-state-cabinet-${info.project.name}.png`, fullPage: true });
    expect(await anna.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await anna.ctx.close();
    await boris.ctx.close();
  });

  test('P13.14 · таймер комнаты проходит через очередь и один раз меняет значение в браузере', async ({ page, browser }, info) => {
    test.setTimeout(120_000);
    await loginAndOnboard(page, freshUser('Таймер'));
    const id = await roomGame(page, true);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();
    const anna = await member(browser, info.project.use.baseURL!, link, 'Аня', info.project.use.viewport ?? PHONE);
    try {
      await expect(anna.page.getByText('В котле: 0', { exact: true })).toBeVisible();
      // Real elapsed time and the regular isolated worker. No direct handler,
      // job injection, clock override, or substituted HTTP reply.
      await expect(anna.page.getByText('В котле: 7', { exact: true })).toBeVisible({ timeout: 80_000 });
      const events = page.getByTestId('room-journal-events').locator('li').filter({ hasText: 'прошла минута' });
      await expect(events).toHaveCount(1, { timeout: 10_000 });
      await expect(events).toContainText('0 → 7');
      await anna.page.reload();
      await expect(anna.page.getByText('В котле: 7', { exact: true })).toBeVisible();
      await expect(events).toHaveCount(1);
    } finally { await anna.ctx.close(); }
  });

  test('VR-05 · в редакторе переменная становится общей на всю игру или у каждого своей, скрытой от участников; «за что» — у действия', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    // Редактор проверяется и на 1024 — ширине небольшого ноутбука.
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      d.variables.push({ id: 'byudzhet_v', name: 'бюджет', type: 'number', initial: 0, saveToAnswers: false });
    });
    await openEditor(page, id);
    await page.getByRole('button', { name: 'Сценарии', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Сценарии сборки' });
    await dialog.getByRole('tab', { name: 'Переменные' }).click();
    await dialog.getByLabel('«бюджет» в совместной игре').selectOption('member');
    await dialog.getByLabel('Значение «бюджет» видно всем участникам').check();
    await dialog.getByLabel('Скрыть значение «бюджет» от участников (видит организатор)').check();
    await expect(dialog).toContainText('Меняется только на сервере игры');
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.variables), { timeout: 15_000 }).toContain('"hidden":true');
    expect((await serverDraft(page, id)).doc.variables).toEqual([expect.objectContaining({ id: 'byudzhet_v', room: { scope: 'member', public: true, hidden: true } })]);
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await dialog.screenshot({ path: `${SHOTS}/room-variables-${width}.png` });
  });
});
