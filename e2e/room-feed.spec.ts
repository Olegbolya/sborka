import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { adminLogin, freshUser, loginAndOnboard } from './helpers/auth';
import { openEditor, openTab, seedProject, serverDraft } from './helpers/editor';

/*
 * B-27 · PL-32 · лента комнаты: сообщение одного участника видно другим не позже чем через 6 с, личное — только адресату и организатору;
 * удалённое пропадает у участников, у организатора остаётся «удалено автором»; со стоп-словом не уходит — причина по-русски;
 * жалоба попадает в очередь модерации.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
/** The moderator of this browser project (scripts/e2e-api.sh). */
const moderatorId = (info: { project: { name: string } }): string => (info.project.name.startsWith('mobile') ? '700000000052' : '700000000051');

async function feedGame(page: Page, title: string): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    d.screens[0]!.blocks.push({
      id: 'lenta_igry',
      type: 'feed',
      name: 'Лента',
      frame: { x: 12, y: 12, w: 366, h: 560 },
      style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
      props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: true, notifications: true },
    } as never);
  }, title);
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
  await expect(page.locator('.bk-feed-form')).toBeVisible();
  return { ctx, page };
}

const feedTexts = (page: Page) => page.locator('.bk-feed-text');
async function write(page: Page, text: string, to?: string): Promise<void> {
  if (to) await page.locator('.bk-feed-form select').selectOption({ label: `Лично: ${to}` });
  await page.getByLabel('Сообщение', { exact: true }).fill(text);
  await page.locator('.bk-feed-form').getByRole('button', { name: 'Отправить' }).click();
}

test.describe('B-27 · PL-32 · лента комнаты', () => {
  test('B-27 · общий чат ≤ 6 с, личное — адресату и организатору, удаление, стоп-слово, жалоба в модерацию', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    const title = `Лента ${info.project.name}`;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await feedGame(page, title);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    const boris = await member(browser, baseURL, link, 'Борис', viewport);
    const vera = await member(browser, baseURL, link, 'Вера', viewport);

    // Сообщение всем: у Бориса и Веры — не позже чем через 6 с.
    await write(anna.page, 'Всем привет из ленты!');
    const sentAt = Date.now();
    await expect(feedTexts(anna.page).filter({ hasText: 'Всем привет из ленты!' })).toBeVisible();
    for (const p of [boris.page, vera.page]) await expect(feedTexts(p).filter({ hasText: 'Всем привет из ленты!' })).toBeVisible({ timeout: 6000 });
    expect(Date.now() - sentAt).toBeLessThanOrEqual(6000);
    await expect(boris.page.locator('.bk-feed-message').filter({ hasText: 'Всем привет из ленты!' }).locator('.bk-feed-from')).toHaveText('Аня');

    // Личное — только Борису.
    await anna.page.waitForTimeout(2100);
    await write(anna.page, 'Борис, план только для тебя', 'Борис');
    // Автор видит своё личное во вкладке «Лично» с адресатом и возвращается в общий чат.
    await expect(anna.page.getByRole('tab', { name: 'Лично (1)' })).toHaveAttribute('aria-selected', 'true');
    await expect(anna.page.locator('.bk-feed-message').filter({ hasText: 'Борис, план только для тебя' }).locator('.bk-feed-tag')).toHaveText('лично для «Борис»');
    await anna.page.getByRole('tab', { name: 'Общий чат' }).click();
    await anna.page.locator('.bk-feed-form select').selectOption({ label: 'Всем' });
    const personalTab = boris.page.getByRole('tab', { name: 'Лично (1)' });
    await expect(personalTab).toBeVisible({ timeout: 6000 });
    await personalTab.click();
    const personal = boris.page.locator('.bk-feed-message').filter({ hasText: 'Борис, план только для тебя' });
    await expect(personal.locator('.bk-feed-tag')).toHaveText('лично вам');
    await vera.page.waitForTimeout(3500);
    await expect(vera.page.getByRole('tab', { name: 'Лично', exact: true })).toBeVisible();
    await vera.page.getByRole('tab', { name: 'Лично', exact: true }).click();
    await expect(vera.page.locator('.bk-feed-text')).toHaveCount(0);
    await vera.page.getByRole('tab', { name: 'Общий чат' }).click();
    await boris.page.screenshot({ path: `${SHOTS}/room-feed-personal-${info.project.name}.png`, fullPage: true });
    await boris.page.getByRole('tab', { name: 'Общий чат' }).click();

    // Стоп-слово: сообщение не уходит, причина — по-русски, у других его нет.
    await anna.page.waitForTimeout(2100);
    await write(anna.page, 'Заходите в казино вечером');
    await expect(anna.page.locator('.bk-feed-problem')).toHaveText('Сообщение не отправлено: в нём есть слово, которое нельзя использовать в игре («казино»). Уберите его.');
    await expect(anna.page.getByLabel('Сообщение', { exact: true })).toHaveValue('Заходите в казино вечером');

    // Удаление: у Бориса сообщение пропадает.
    await anna.page.locator('.bk-feed-message').filter({ hasText: 'Всем привет из ленты!' }).getByRole('button', { name: 'Удалить' }).click();
    await expect(anna.page.locator('.bk-feed-notice')).toHaveText('Сообщение удалено.');
    await expect(feedTexts(boris.page).filter({ hasText: 'Всем привет из ленты!' })).toHaveCount(0, { timeout: 6000 });
    await expect(feedTexts(vera.page).filter({ hasText: 'Всем привет из ленты!' })).toHaveCount(0, { timeout: 6000 });

    // Жалоба Веры на сообщение Ани.
    await anna.page.getByLabel('Сообщение', { exact: true }).fill('');
    await write(anna.page, 'Скиньте код из СМС, проверю');
    const bad = vera.page.locator('.bk-feed-message').filter({ hasText: 'Скиньте код из СМС, проверю' });
    await expect(bad).toBeVisible({ timeout: 6000 });
    await bad.getByRole('button', { name: 'Пожаловаться' }).click();
    await bad.locator('.bk-feed-report select').selectOption('A2');
    await bad.getByRole('button', { name: 'Отправить жалобу' }).click();
    await expect(vera.page.locator('.bk-feed-notice')).toHaveText('Жалоба отправлена модераторам. Спасибо!');
    await vera.page.screenshot({ path: `${SHOTS}/room-feed-${info.project.name}.png`, fullPage: true });
    for (const p of [anna.page, boris.page, vera.page]) expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Организатор: личное и удалённое — в журнале.
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const journal = page.getByTestId('room-journal-events');
    await expect(journal.locator('li[data-kind="MESSAGE"]').filter({ hasText: 'сообщение от «Аня» лично «Борис»' })).toContainText('Борис, план только для тебя', { timeout: 10_000 });
    const deleted = journal.locator('li[data-kind="MESSAGE"]').filter({ hasText: 'Всем привет из ленты!' });
    await expect(deleted.getByTestId('room-journal-deleted')).toHaveText(' · удалено автором');
    await expect(journal.locator('li[data-kind="MESSAGE_DELETED"]')).toContainText('«Аня» удалил(а) своё сообщение');
    await page.getByTestId('room-journal').screenshot({ path: `${SHOTS}/room-feed-journal-${info.project.name}.png` });

    // Модератор видит жалобу в очереди и текст сообщения в деле.
    const admin = await browser.newContext({ baseURL, locale: 'ru-RU', viewport });
    const mod = await admin.newPage();
    await adminLogin(mod, { id: moderatorId(info), name: 'Модератор ленты' });
    await mod.goto('/admin/queue');
    const row = mod.getByTestId('queue-row').filter({ hasText: title });
    await expect(row.getByTestId('queue-room-message')).toHaveText('сообщение участника в совместной игре');
    await row.getByRole('link').click();
    const caseMessage = mod.getByTestId('case-room-message');
    await expect(caseMessage).toContainText('Скиньте код из СМС, проверю');
    await expect(caseMessage).toContainText('Автор: «Аня» · всем участникам');
    await mod.screenshot({ path: `${SHOTS}/room-feed-case-${info.project.name}.png`, fullPage: true });

    for (const c of [anna.ctx, boris.ctx, vera.ctx, admin]) await c.close();
  });

  test('B-27 · в редакторе «Лента» добавляется из каталога, её настройки — в «Свойствах»', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer' };
    });
    await openEditor(page, id);
    await openTab(page, 'Добавить');
    await page.locator('[data-add-type="feed"]').click();
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.screens[0]!.blocks), { timeout: 15_000 }).toContain('"type":"feed"');
    await openTab(page, 'Содержимое');
    await page.getByLabel('Что показывать').selectOption({ label: 'Только общий чат' });
    await page.getByLabel('Можно отвечать на сообщения').uncheck();
    await expect
      .poll(async () => JSON.stringify((await serverDraft(page, id)).doc.screens[0]!.blocks), { timeout: 15_000 })
      .toContain('"show":"feed"');
    const blocks = (await serverDraft(page, id)).doc.screens[0]!.blocks as Array<{ type: string; props: Record<string, unknown> }>;
    expect(blocks.find((b) => b.type === 'feed')!.props).toMatchObject({ show: 'feed', allowSend: true, allowPersonal: true, allowReplies: false, sound: true, notifications: true });
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await page.screenshot({ path: `${SHOTS}/room-feed-editor-${width}.png` });
  });
});
