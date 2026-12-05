import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { openEditor, openTab, seedProject, serverDraft } from './helpers/editor';

/*
 * B-26 · PL-30 · PL-31 · блок «Участники»: организатор начинает игру со служебным участником «Ноль»; участники входят по ссылке один за
 * другим — у каждого в блоке карточки появляются по мере входа, «Ноль» — серая карточка без фото. Нажатие открывает карточку участника;
 * своё фото загружается через обычную загрузку медиа и после проверки видно другим.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQYlWN4Ea71Hx9mGBkKAGqpmgH833wPAAAAAElFTkSuQmCC', 'base64');

async function roomGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null, created: '30 ноября' }] };
    d.screens[0]!.blocks.push({
      id: 'uchastniki',
      type: 'participants',
      name: 'Участники',
      frame: { x: 16, y: 16, w: 358, h: 520 },
      style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
      props: { filter: 'all', showFilter: true, showCounter: true, showService: true, layout: 'grid' },
    });
  }, 'Тридцать дней');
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
  await expect(page.locator('.bk-participants')).toBeVisible();
  return { ctx, page };
}

const cards = (page: Page) => page.locator('.bk-participants .bk-member-name');
const cardOf = (page: Page, name: string) => page.locator('.bk-member-card').filter({ has: page.locator('.bk-member-name', { hasText: new RegExp(`^${name}$`) }) });

test.describe('B-26 · блок «Участники»', () => {
  test('B-26 · PL-30 · PL-31 · карточки появляются по мере входа, «Ноль» — серая без фото, карточка открывается, своё фото видно другим', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await roomGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    await expect(cards(anna.page)).toHaveText(['Ноль', 'Аня']);
    await expect(anna.page.locator('.bk-participants-count')).toHaveText('2 участника · в сети 1');
    // PL-31 · «Ноль» — серая карточка без фото: буква вместо снимка, подпись «служебный участник».
    const nol = cardOf(anna.page, 'Ноль');
    await expect(nol).toHaveAttribute('data-service', 'true');
    await expect(nol.locator('img')).toHaveCount(0);
    await expect(nol.locator('.bk-member-initials')).toHaveText('Н');
    await expect(nol.locator('.bk-member-status')).toHaveText('служебный участник');
    expect(await nol.evaluate((el) => getComputedStyle(el).filter)).toBe('grayscale(1)');

    // Новые участники появляются у Ани сами, без перезагрузки (опрос раз в 5 с).
    const boris = await member(browser, baseURL, link, 'Борис', viewport);
    await expect(cards(anna.page)).toHaveText(['Ноль', 'Аня', 'Борис'], { timeout: 8000 });
    const vera = await member(browser, baseURL, link, 'Вера', viewport);
    await expect(cards(anna.page)).toHaveText(['Ноль', 'Аня', 'Борис', 'Вера'], { timeout: 8000 });
    await expect(cards(boris.page)).toHaveText(['Ноль', 'Аня', 'Борис', 'Вера'], { timeout: 8000 });
    await expect(anna.page.locator('.bk-participants-count')).toHaveText(/^4 участника · в сети [1-3]$/);

    // Фильтр «Исключённые» — никого.
    await anna.page.getByRole('button', { name: 'Исключённые' }).click();
    await expect(anna.page.locator('.bk-participants-empty')).toHaveText('Никого не исключили.');
    await anna.page.getByRole('button', { name: 'Все', exact: true }).click();

    // PL-30 · чужая карточка: имя, «служебный участник», «создан 30 ноября».
    await nol.click();
    const nolCard = anna.page.getByRole('dialog', { name: 'Карточка участника «Ноль»' });
    await expect(nolCard).toContainText('создан 30 ноября');
    await nolCard.getByRole('button', { name: 'Закрыть' }).click();
    await expect(nolCard).toHaveCount(0);

    // PL-30 · своя карточка: фото через загрузку медиа; другие видят его после проверки.
    await cardOf(anna.page, 'Аня').click();
    const own = anna.page.getByRole('dialog', { name: 'Карточка участника «Аня»' });
    await expect(own).toContainText(/вход (в |\d+ \S+ в )\d\d:\d\d/);
    await own.locator('input[type="file"]').setInputFiles({ name: 'ya.png', mimeType: 'image/png', buffer: PNG });
    await expect(own.getByRole('status')).toHaveText('Фото загружено. Оно появится у всех после проверки.');
    await own.screenshot({ path: `${SHOTS}/room-member-card-${info.project.name}.png` });
    await own.getByRole('button', { name: 'Закрыть' }).click();
    await expect(cardOf(boris.page, 'Аня').locator('img.bk-member-photo')).toBeVisible({ timeout: 30_000 });
    const photo = await cardOf(boris.page, 'Аня').locator('img.bk-member-photo').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(photo).toBe(true);

    await anna.page.screenshot({ path: `${SHOTS}/room-members-${info.project.name}.png`, fullPage: true });
    expect(await anna.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Организатор видит служебного участника в счётчике и списке игры.
    await expect(page.getByTestId('room-counter')).toContainText('4', { timeout: 10_000 });
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(page.getByTestId('room-members').locator('li').filter({ hasText: 'Ноль' })).toContainText('служебный участник');

    await anna.ctx.close();
    await boris.ctx.close();
    await vera.ctx.close();
  });

  test('PL-31 · в редакторе служебные участники задаются в окне «Логика» → «Совместная игра»: имя, «без фото», подпись «создан …»', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer' };
    });
    await openEditor(page, id);
    await page.getByRole('button', { name: 'Логика', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Логика сборки' });
    await dialog.getByRole('tab', { name: /^Результаты/ }).click();
    const panel = dialog.getByTestId('service-members');
    await panel.getByRole('button', { name: 'Добавить служебного участника' }).click();
    await panel.getByLabel('Служебный участник 1: имя').fill('Ноль');
    await panel.getByLabel('Служебный участник 1: подпись «создан …»').fill('30 ноября');
    await expect(panel.getByText('Без фото — серая карточка с первой буквой имени.')).toBeVisible();
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.settings), { timeout: 15_000 }).toContain('30 ноября');
    expect((await serverDraft(page, id)).doc.settings).toMatchObject({ room: { serviceMembers: [{ name: 'Ноль', avatar: null, created: '30 ноября' }] } });
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await panel.screenshot({ path: `${SHOTS}/room-service-members-${width}.png` });

    // B-26 · блок «Участники» есть в «Добавить» и его свойства правятся в инспекторе.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await openTab(page, 'Добавить');
    await page.locator('[data-add-type="participants"]').click();
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.screens[0]!.blocks), { timeout: 15_000 }).toContain('"type":"participants"');
    await openTab(page, 'Содержимое');
    await page.getByLabel('Раскладка карточек').selectOption('list');
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.screens[0]!.blocks), { timeout: 15_000 }).toContain('"layout":"list"');
    await page.screenshot({ path: `${SHOTS}/room-participants-editor-${width}.png` });
  });
});
