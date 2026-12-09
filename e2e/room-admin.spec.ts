import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { seedProject } from './helpers/editor';

/*
 * D-23 · D-24 · ключи служебного участника и блокировка: ключ «Ноль» выдан — сообщение игрока подписано «Ноль», в журнале организатора —
 * «ключом: <имя>»; после отзыва сервер отказывает; заблокированный не входит и не пишет.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };

async function adminGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
    d.screens[0]!.blocks.push({
      id: 'lenta_igry',
      type: 'feed',
      name: 'Лента',
      frame: { x: 12, y: 12, w: 366, h: 560 },
      style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
      props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: false, notifications: false },
    } as never);
  }, 'Ключ Ноля');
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
  await expect(page.locator('.bk-feed-form')).toBeVisible({ timeout: 15_000 });
  return { ctx, page };
}

/** The browser of a member asks the API itself: what the page would never let it do. */
const raw = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const code = location.pathname.split('/').filter(Boolean).pop()!;
      const res = await fetch(`/api/v1/rooms/${code}${p}`, { method: m as string, credentials: 'include', headers: { 'content-type': 'application/json', 'X-Blokum-CSRF': '1' }, ...(b ? { body: JSON.stringify(b) } : {}) });
      return res.status;
    },
    [method, path, body] as const,
  );

/** The id of the service member «Ноль» of the game, from the panel of the organizer. */
async function nolId(page: Page, projectId: string): Promise<string> {
  const rooms = (await (await page.request.get(`/api/v1/projects/${projectId}/rooms`)).json()) as Array<{ code: string }> | { rooms: Array<{ code: string }> };
  const code = (Array.isArray(rooms) ? rooms : rooms.rooms)[0]!.code;
  const keys = (await (await page.request.get(`/api/v1/projects/${projectId}/rooms/${code}/keys`)).json()) as { services: Array<{ id: string; name: string }> };
  return keys.services.find((x) => x.name === 'Ноль')!.id;
}

test.describe('D-23 · D-24 · ключи и блокировка', () => {
  test('D-24 · ключ «Ноль» выдан → сообщение подписано «Ноль», в журнале «ключом: Аня»; после отзыва — отказ на сервере; D-23 · заблокированный не входит и не пишет', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await adminGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();
    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    const boris = await member(browser, baseURL, link, 'Борис', viewport);

    // Without a key the page offers no «От имени», and the server would refuse anyway.
    await expect(anna.page.getByTestId('feed-as')).toHaveCount(0);
    expect(await raw(anna.page, 'POST', '/messages', { text: 'Я Ноль', asService: await nolId(page, id) })).toBe(403);

    // The organizer gives the key of «Ноль» to Аня.
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const panel = page.getByTestId('room-keys-panel');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await panel.getByTestId('room-key-holder').selectOption({ label: 'Аня' });
    await panel.getByTestId('room-key-issue').click();
    await expect(panel.locator('[data-testid^="room-key-row-"]')).toContainText('ключ у «Аня»');
    await panel.screenshot({ path: `${SHOTS}/room-admin-keys-${info.project.name}.png` });

    // Аня writes in the name of «Ноль»; Борис reads «Ноль» and no word about Аня.
    await expect(anna.page.getByTestId('feed-as')).toBeVisible({ timeout: 15_000 });
    await anna.page.getByTestId('feed-as').selectOption({ label: 'Ноль' });
    await anna.page.locator('.bk-feed-input').fill('Нас уже двое. Продолжаем.');
    await anna.page.locator('.bk-feed-form').getByRole('button', { name: 'Отправить' }).click();
    const seen = boris.page.locator('.bk-feed-message').filter({ hasText: 'Нас уже двое. Продолжаем.' });
    await expect(seen).toBeVisible({ timeout: 10_000 });
    await expect(seen.locator('.bk-feed-from')).toHaveText('Ноль');
    expect(await boris.page.locator('body').innerText()).not.toMatch(/ключом/);
    await anna.page.screenshot({ path: `${SHOTS}/room-admin-as-${info.project.name}.png` });

    // The journal of the organizer signs it with the key.
    await expect(page.getByTestId('room-journal')).toContainText('Нас уже двое. Продолжаем.', { timeout: 15_000 });
    await expect(page.getByTestId('room-journal-via')).toContainText('ключом: Аня');

    // The key is taken back: the server refuses at once, the page stops offering the choice.
    await page.waitForTimeout(2200);
    await panel.locator('[data-testid^="room-key-revoke-"]').click();
    await expect(panel.locator('[data-revoked="true"]')).toHaveCount(1);
    expect(await raw(anna.page, 'POST', '/messages', { text: 'Ещё раз от Ноля', asService: await nolId(page, id) })).toBe(403);
    await expect(anna.page.getByTestId('feed-as')).toHaveCount(0, { timeout: 15_000 });

    // The organizer shuts Борис out: no state, no message, no way back with the same browser.
    await panel.getByText('Закрыть вход игроку').click();
    await panel.locator('[data-testid^="room-block-row-"]').filter({ hasText: 'Борис' }).locator('button').click();
    await expect(panel.locator('[data-testid^="room-block-row-"][data-blocked="true"]')).toContainText('Борис');
    expect(await raw(boris.page, 'GET', '/state?since=0')).toBe(403);
    expect(await raw(boris.page, 'POST', '/messages', { text: 'Пишу' })).toBe(403);
    expect(await raw(boris.page, 'POST', '/join', { name: 'Борис', consent: true })).toBe(403);
    // The others carry on.
    expect(await raw(anna.page, 'GET', '/state?since=0')).toBe(200);
    for (const p of [anna, boris]) await p.ctx.close();
  });
});
