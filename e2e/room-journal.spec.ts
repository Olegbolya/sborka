import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { seedProject } from './helpers/editor';

/*
 * B-29 · D-23 · блок «Журнал» с правами видимости, архив событий и входов с подсветкой одновременных входов, этап игры.
 * Участники входят с одного адреса подряд — организатор видит это в архиве; этап, названный организатором, видят все; журнал виден
 * тем, кому его открыла настройка игры, а остальным сервер отвечает отказом.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const card = { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } };

async function journalGame(page: Page, journal: 'organizer' | 'keys' | 'all'): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal, serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
    d.screens[0]!.blocks.push(
      { id: 'lenta_igry', type: 'feed', name: 'Лента', frame: { x: 12, y: 12, w: 366, h: 250 }, style: card, props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: false, notifications: false } } as never,
      { id: 'zhurnal_igry', type: 'journal', name: 'Журнал', frame: { x: 12, y: 274, w: 366, h: 540 }, style: card, props: { title: 'Журнал игры' } } as never,
    );
  }, 'Журнал игры');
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
  await expect(page.getByTestId('journal-block')).toBeAttached({ timeout: 15_000 });
  return { ctx, page };
}

/** The browser of a member asks the API itself: what the page would never let it do. */
const rawStatus = (page: Page, path: string) =>
  page.evaluate(async (p) => {
    const code = location.pathname.split('/').filter(Boolean).pop()!;
    return (await fetch(`/api/v1/rooms/${code}${p}`, { credentials: 'include', headers: { 'X-Blokum-CSRF': '1' } })).status;
  }, path);

async function startRoom(page: Page, id: string): Promise<string> {
  await page.goto(`/cabinet/projects/${id}?tab=game`);
  await page.getByTestId('room-start').click();
  const link = (await page.getByTestId('room-link').innerText()).trim();
  const toggle = page.getByTestId('room-members-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return link;
}

test.describe('B-29 · D-23 · журнал, архив и этап', () => {
  test('B-29 · участники входят подряд с одного адреса → архив подсвечивает; этап виден участникам и записан в журнале; фильтр журнала участника', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await journalGame(page, 'all');
    const link = await startRoom(page, id);
    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    const boris = await member(browser, baseURL, link, 'Борис', viewport);

    // The organizer names the stage: the members see it over the game with the next poll.
    const stage = page.getByTestId('room-stage-panel');
    await expect(stage).toBeVisible({ timeout: 15_000 });
    await stage.getByTestId('room-stage-input').fill('Знакомство');
    await stage.getByTestId('room-stage-set').click();
    await expect(stage.getByTestId('room-stage-current')).toContainText('Знакомство');
    await expect(anna.page.getByTestId('room-stage')).toContainText('Этап: Знакомство', { timeout: 15_000 });
    await expect(boris.page.getByTestId('room-stage')).toContainText('Знакомство', { timeout: 15_000 });

    // The journal of a member: the stage, the entries of the others; the filter keeps one kind.
    const lines = anna.page.getByTestId('journal-line');
    await expect(lines.filter({ hasText: 'Этап: «Знакомство»' })).toHaveCount(1, { timeout: 15_000 });
    await expect(lines.filter({ hasText: 'Борис вошёл(а) в игру' })).toHaveCount(1, { timeout: 20_000 });
    await anna.page.getByTestId('journal-filter').selectOption('entries');
    await expect(anna.page.locator('[data-testid="journal-line"][data-type="entries"]')).toHaveCount(2, { timeout: 15_000 });
    await expect(anna.page.locator('[data-testid="journal-line"]:not([data-type="entries"])')).toHaveCount(0);
    await anna.page.getByTestId('journal-block').scrollIntoViewIfNeeded();
    await anna.page.screenshot({ path: `${SHOTS}/room-journal-member-${info.project.name}.png` });

    // The archive of the organizer: both entries came from one address in a row — lit and told so.
    const archive = page.getByTestId('room-archive');
    await expect(archive).toBeVisible({ timeout: 15_000 });
    await expect(archive.getByTestId('room-archive-group')).toContainText('Аня, Борис', { timeout: 15_000 });
    await archive.getByTestId('room-archive-filter').selectOption('entries');
    const entries = archive.locator('[data-testid="room-archive-line"][data-type="entries"]');
    await expect(entries.filter({ hasText: 'вошёл(а) в игру' })).toHaveCount(2, { timeout: 15_000 });
    await expect(archive.locator('[data-simultaneous="true"]')).toHaveCount(2);
    await expect(archive.getByTestId('room-archive-simultaneous').first()).toContainText('один адрес № 1');
    await archive.scrollIntoViewIfNeeded();
    await archive.screenshot({ path: `${SHOTS}/room-archive-${info.project.name}.png` });
    await archive.getByTestId('room-archive-filter').selectOption('stage');
    await expect(archive.getByTestId('room-archive-line')).toHaveCount(1);
    await expect(archive.getByTestId('room-archive-line')).toContainText('Этап: «Знакомство»');

    // The stage is taken off: the members' pages drop it.
    await stage.getByTestId('room-stage-clear').click();
    await expect(anna.page.getByTestId('room-stage')).toHaveCount(0, { timeout: 15_000 });
    for (const p of [anna, boris]) await p.ctx.close();
  });

  test('B-29 · «только организатор»: участник не видит журнал, сервер отказывает; организатор читает архив', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await journalGame(page, 'organizer');
    const link = await startRoom(page, id);
    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    await expect(anna.page.getByTestId('journal-block')).toHaveAttribute('data-allowed', 'false', { timeout: 15_000 });
    await expect(anna.page.getByTestId('journal-line')).toHaveCount(0);
    await expect(anna.page.getByTestId('journal-filter')).toHaveCount(0);
    expect(await rawStatus(anna.page, '/log')).toBe(403);
    await expect(page.getByTestId('room-archive-line').filter({ hasText: 'Аня вошёл(а) в игру' })).toHaveCount(1, { timeout: 15_000 });
    await anna.ctx.close();
  });
});
