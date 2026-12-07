import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { subscribeOwner } from './helpers/plan';
import { seedProject, textBlock } from './helpers/editor';

/*
 * D-22 · таблица баллов комнаты: места по числу игры в кабинете, на странице игры и на табло `/b/{код}`; первое место подсвечено, приз показан;
 * причина начисления (в том числе скрытого) видна только организатору.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const SECRET = 'тайный бонус за ёлку';

async function scoreGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    (d as unknown as { variables: unknown[] }).variables.push({ id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } });
    d.screens[0]!.blocks.push(textBlock('privet', 'Играем', 12, 12, 366, 44));
  }, 'Адвент');
  await subscribeOwner(id, 'PRO');
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  return id;
}

async function member(browser: Browser, baseURL: string, link: string, name: string, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page; id: string }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  const joined = page.waitForResponse((r) => r.url().includes('/join') && r.request().method() === 'POST');
  await page.getByTestId('room-enter').click();
  const id = ((await (await joined).json()) as { me: { id: string } }).me.id;
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
  return { ctx, page, id };
}

test.describe('D-22 · таблица баллов комнаты', () => {
  test('D-22 · таблица на табло совпадает с числами игроков, победитель подсвечен, приз показан; причина начисления видна только организатору', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    const origin = baseURL;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await scoreGame(page);

    // The organizer switches the table on in the cabinet: by the number «очки», with a prize.
    await page.goto(`/cabinet/projects/${id}?tab=board`);
    await page.getByTestId('board-enabled').check();
    await page.getByTestId('board-group').selectOption('room');
    await page.getByTestId('board-room-variable').selectOption('ochki_igry');
    await page.getByTestId('board-prize').fill('Шоколадная ёлка');
    await page.getByTestId('board-save').click();
    await expect(page.getByTestId('board-saved')).toBeVisible();
    const link = (await page.getByTestId('board-link').innerText()).trim();
    await page.screenshot({ path: `${SHOTS}/room-scores-cabinet-${info.project.name}.png`, fullPage: true });

    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const roomLink = (await page.getByTestId('room-link').innerText()).trim();
    const roomCode = roomLink.split('/').filter(Boolean).pop()!;
    const anna = await member(browser, baseURL, roomLink, 'Аня', viewport);
    const boris = await member(browser, baseURL, roomLink, 'Борис', viewport);
    const vera = await member(browser, baseURL, roomLink, 'Вера', viewport);

    const give = async (memberId: string, value: number, note?: string) => {
      const res = await page.request.post(`/api/v1/projects/${id}/rooms/${roomCode}/vars`, { data: { variableId: 'ochki_igry', memberId, value, ...(note ? { note } : {}) }, headers: { origin } });
      expect(res.ok(), await res.text()).toBe(true);
    };
    await give(anna.id, 10);
    await give(boris.id, 30, SECRET);
    await give(vera.id, 20);

    // The page of the game: the places, the first one lit, the prize, the own row marked; the reason of the bonus is nowhere.
    for (const p of [anna.page, boris.page, vera.page]) {
      await expect(p.getByTestId('room-score')).toHaveCount(3, { timeout: 15_000 });
      await expect(p.getByTestId('room-prize')).toContainText('Шоколадная ёлка');
      await expect(p.getByTestId('room-score').nth(0)).toContainText('Борис');
      await expect(p.getByTestId('room-score').nth(0)).toHaveAttribute('data-winner', 'true');
      await expect(p.getByTestId('room-score').nth(0)).toContainText('30');
      await expect(p.getByTestId('room-score').nth(1)).toContainText('Вера');
      await expect(p.getByTestId('room-score').nth(2)).toContainText('Аня');
      expect(await p.locator('body').innerText()).not.toContain(SECRET);
    }
    await expect(anna.page.locator('[data-testid="room-score"][data-me="true"]')).toContainText('Аня');
    await anna.page.screenshot({ path: `${SHOTS}/room-scores-game-${info.project.name}.png` });

    // The board of the big screen: the same table (no names — the organizer has not asked for them), the winner lit, the prize shown.
    const screen = await browser.newContext({ baseURL, locale: 'ru-RU', viewport: { width: 1440, height: 900 } });
    const board = await screen.newPage();
    await board.goto(new URL(link).pathname);
    await expect(board.getByTestId('board-row')).toHaveCount(3, { timeout: 8000 });
    await expect(board.getByTestId('board-prize')).toContainText('Шоколадная ёлка');
    const values = await board.getByTestId('board-row').locator('.bd-value').allInnerTexts();
    expect(values.map((v) => Number(v.replace(/\s/g, '')))).toEqual([30, 20, 10]);
    await expect(board.getByTestId('board-row').nth(0)).toHaveAttribute('data-winner', 'true');
    expect(await board.locator('body').innerText()).not.toMatch(/Аня|Борис|Вера/);
    expect(await board.locator('body').innerText()).not.toContain(SECRET);
    await board.screenshot({ path: `${SHOTS}/room-scores-board-${info.project.name}.png` });

    // The organizer reads the reason in the journal of the game (and only there).
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(page.getByTestId('room-journal')).toContainText(SECRET, { timeout: 15_000 });
    for (const p of [anna, boris, vera]) await p.ctx.close();
    await screen.close();
  });
});
