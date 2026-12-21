import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { nextButton, openEditor, seedProject, serverDraft, textBlock } from './helpers/editor';

/*
 * PL-27 · PL-29 · комната «Совместной игры» (§17): организатор начинает игру в кабинете, люди входят по ссылке с телефона без
 * регистрации — с именем и согласием, у организатора растёт счётчик; тот же браузер — тот же участник; одиннадцатому — отказ;
 * «Покинуть игру» и «Вернуться»; после завершения вход закрыт, а комната читается.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };

async function publishedGame(page: Page, title = 'Тридцать дней до предательства'): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    d.screens[0]!.blocks.push(textBlock('zagolovok_1', 'Тридцать дней', 20, 40, 340, 60), nextButton('dalshe_1', 'Дальше', 200));
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
  }, title);
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  return id;
}

async function phone(browser: Browser, baseURL: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport: PHONE, hasTouch: true, isMobile: true });
  return { ctx, page: await ctx.newPage() };
}

async function enter(page: Page, link: string, name: string): Promise<void> {
  await page.goto(link);
  await expect(page.getByTestId('room-join')).toBeVisible();
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
}

test.describe('PL-27 · PL-29 · комната совместной игры', () => {
  test('PL-08 · PL-09 · пароль и подтверждение возраста открывают комнату и запускают игру', async ({ page, browser }, info) => {
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await publishedGame(page, 'Игра с ограниченным доступом');
    const origin = new URL(page.url()).origin;
    const access = await page.request.patch(`/api/v1/projects/${id}/access-settings`, { headers: { origin }, data: { password: 'Пароль тестовой игры', age18: true } });
    expect(access.ok(), await access.text()).toBe(true);
    const started = await page.request.post(`/api/v1/projects/${id}/rooms`, { headers: { origin } });
    expect(started.ok(), await started.text()).toBe(true);
    const { code } = await started.json() as { code: string };
    const viewport = info.project.use.viewport ?? PHONE;
    const ctx = await browser.newContext({
      baseURL: info.project.use.baseURL!, locale: 'ru-RU', viewport,
      hasTouch: viewport.width === PHONE.width, isMobile: viewport.width === PHONE.width,
    });
    const guest = { ctx, page: await ctx.newPage() };
    await guest.page.goto(`/g/${code}`);
    await guest.page.getByTestId('room-name').fill('Участник');
    await guest.page.getByTestId('room-consent').check();
    const enter = guest.page.getByTestId('room-enter');
    const password = guest.page.getByLabel('Пароль игры');
    await expect(enter).toBeDisabled();
    await password.fill('Неверный тестовый пароль');
    await expect(enter).toBeDisabled();
    await guest.page.getByLabel('Мне есть 18 лет').check();
    const refused = guest.page.waitForResponse(response => response.url().endsWith(`/rooms/${code}/join`) && response.request().method() === 'POST');
    await enter.click();
    expect((await refused).ok()).toBe(false);
    await expect(guest.page.getByTestId('room-error')).toContainText(/парол/i);
    await expect(guest.page.getByTestId('room-members-count')).toHaveText('0 участников');
    await expect(guest.page.getByTestId('room-game')).toHaveCount(0);
    await password.fill('Пароль тестовой игры');
    const passage = guest.page.waitForResponse((response) => response.url().endsWith(`/play/${id}/sessions`) && response.request().method() === 'POST');
    await guest.page.getByTestId('room-enter').click();
    expect((await passage).status()).toBe(201);
    await expect(guest.page.getByTestId('room-game')).toBeVisible();
    await guest.page.reload();
    await expect(guest.page.getByTestId('room-game')).toBeVisible();
    await guest.ctx.close();
  });

  test('PL-27 · PL-29 · организатор начинает игру, 10 телефонов входят по ссылке — счётчик 10; тот же браузер — тот же участник; 11-й — отказ; после завершения вход закрыт', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    const baseURL = info.project.use.baseURL!;
    mkdirSync(SHOTS, { recursive: true });
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await publishedGame(page);

    // «Начать игру» в кабинете — как человек.
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await expect(page.getByTestId('rooms-tab')).toBeVisible();
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();
    expect(link).toMatch(/\/g\/[a-z0-9]{10}$/);
    await expect(page.getByTestId('room-qr')).toBeVisible();
    await expect(page.getByTestId('room-counter')).toHaveText('0 участников');

    const names = ['Аня', 'Аня', 'Вера', 'Глеб', 'Даша', 'Егор', 'Женя', 'Зоя', 'Илья', 'Катя'];
    const phones: Array<{ ctx: BrowserContext; page: Page }> = [];
    for (const name of names) {
      const p = await phone(browser, baseURL);
      phones.push(p);
      await enter(p.page, link, name);
    }
    await page.screenshot({ path: `${SHOTS}/room-cabinet-${info.project.name}.png`, fullPage: true });
    // Опрос раз в 3 с: счётчик организатора догоняет без перезагрузки.
    await expect(page.getByTestId('room-counter')).toHaveText('10 участников', { timeout: 10_000 });
    // Только что начатая игра открыта сразу со списком участников.
    await expect(page.getByTestId('room-members-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('room-members').locator('li')).toHaveCount(10);
    await expect(page.getByTestId('room-members')).toContainText('в сети');

    // Тот же браузер после перезагрузки — тот же участник; второй «Аня» с другого телефона — отдельный участник.
    const first = phones[0]!.page;
    await first.reload();
    await expect(first.getByTestId('room-me')).toHaveText('Вы в игре как «Аня».');
    await expect(first.getByTestId('room-members-count')).toHaveText('10 участников');
    await expect(first.getByTestId('room-list').getByText('Аня', { exact: false })).toHaveCount(2);
    await first.screenshot({ path: `${SHOTS}/room-member-${info.project.name}.png`, fullPage: true });

    // Одиннадцатый при лимите 10 — понятный отказ по-русски.
    const late = await phone(browser, baseURL);
    await late.page.goto(link);
    await expect(late.page.getByTestId('room-full')).toHaveText('В игре уже 10 участников — мест больше нет.');

    // «Покинуть игру» — у организатора «вышел из игры» и 9; «Вернуться в игру» — снова 10.
    const vera = phones[2]!.page;
    await vera.getByTestId('room-leave').click();
    await expect(vera.getByTestId('room-me')).toHaveText('Вы вышли из игры. Ваше имя — «Вера».');
    await expect(page.getByTestId('room-counter')).toHaveText('9 участников', { timeout: 10_000 });
    await expect(page.getByTestId('room-members').locator('li', { hasText: 'Вера' })).toContainText('вышел из игры');
    await vera.getByTestId('room-return').click();
    await expect(vera.getByTestId('room-me')).toHaveText('Вы в игре как «Вера».');
    await expect(page.getByTestId('room-counter')).toHaveText('10 участников', { timeout: 10_000 });

    // Завершение: вход закрыт, участники видят комнату только для чтения.
    await page.getByTestId('room-finish').click();
    await page.getByTestId('room-finish-confirm').click();
    await expect(page.getByTestId(/^room-/).getByText(/завершена/).first()).toBeVisible();
    await expect(first.getByTestId('room-me')).toHaveText('Игра завершена. Вы играли как «Аня».', { timeout: 10_000 });
    await expect(first.getByTestId('room-list').locator('li')).toHaveCount(10);
    await expect(first.getByTestId('room-leave')).toHaveCount(0);
    await late.page.reload();
    await expect(late.page.getByTestId('room-finished')).toHaveText('Игра завершена — войти в неё уже нельзя.');

    for (const p of [...phones, late]) await p.ctx.close();
  });

  test('PL-27 · B-20 · вход: имя и согласие обязательны, ссылка ведёт на текст согласия с оператором; страница входа на телефоне и компьютере', async ({ page, browser }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await publishedGame(page);
    const origin = new URL(page.url()).origin;
    const room = (await (await page.request.post(`/api/v1/projects/${id}/rooms`, { headers: { origin } })).json()) as { code: string };

    const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, locale: 'ru-RU', viewport: info.project.use.viewport ?? PHONE });
    const guest = await ctx.newPage();
    await guest.goto(`/g/${room.code}`);
    await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Тридцать дней до предательства');
    await expect(guest.getByTestId('room-members-count')).toHaveText('0 участников');
    const enterButton = guest.getByTestId('room-enter');
    await expect(enterButton).toBeDisabled();
    await guest.getByTestId('room-name').fill('Ноль');
    await expect(enterButton).toBeDisabled();
    await guest.screenshot({ path: `${SHOTS}/room-join-${info.project.name}.png`, fullPage: true });
    const consentLink = guest.getByRole('link', { name: 'текст согласия' });
    await expect(consentLink).toHaveAttribute('href', `/g/${room.code}/consent`);
    // Страница не шире экрана — нет прокрутки вбок.
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const text = await ctx.newPage();
    await text.goto(`/g/${room.code}/consent`);
    const body = text.getByTestId('room-consent-text');
    await expect(body.getByRole('heading', { level: 1 })).toHaveText('Согласие на обработку персональных данных — «Тридцать дней до предательства»');
    for (const piece of ['ИП Петрова Анна Сергеевна', 'anna@studio.ru', 'Проведение игры', 'имя', '1 месяц']) await expect(body).toContainText(piece);
    await expect(body).not.toContainText('{{');

    await guest.getByTestId('room-consent').check();
    await enterButton.click();
    await expect(guest.getByTestId('room-me')).toHaveText('Вы в игре как «Ноль».');
    await expect(guest.getByTestId('room-list')).toContainText('Ноль (вы)');
    await expect(guest.getByTestId('room-list')).toContainText('в сети');
    await ctx.close();
  });

  test('PL-27 · в редакторе: «Совместная игра» включается в окне «Логика», число участников и журнал сохраняются в сборке', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page);
    await openEditor(page, id);
    await page.getByRole('button', { name: 'Логика', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Логика сборки' });
    await dialog.getByRole('tab', { name: /^Результаты/ }).click();
    const room = dialog.getByTestId('room-settings');
    await room.getByLabel(/^Совместная игра/).check();
    await room.getByLabel(/^Ограничить число участников/).check();
    await room.getByLabel('Кто видит журнал игры').selectOption('all');
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.settings), { timeout: 15_000 }).toContain('"journal":"all"');
    expect((await serverDraft(page, id)).doc.settings).toMatchObject({ room: { enabled: true, maxMembers: 10, journal: 'all' } });
    await room.screenshot({ path: `${SHOTS}/room-editor-${info.project.name}.png` });
  });
});
