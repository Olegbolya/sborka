import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { subscribeOwner } from './helpers/plan';
import { seedProject, textBlock } from './helpers/editor';

/*
 * AC-23, TPL-05, Q-06 · «Новая игра»: кнопка-ссылка в сообщении правила ведёт на страницу шаблона `/t/{адрес}`, «Собрать такую же» делает
 * сборку с комнатой; организатор после игры начинает новую; вход по QR с меткой точки доступа попадает в статистику этой точки.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const dbUrl = process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test';

async function sql(text: string, params: unknown[] = []) {
  const { Client } = createRequire(resolve('packages/db/package.json'))('pg') as { Client: new (o: { connectionString: string }) => { connect(): Promise<void>; end(): Promise<void>; query(t: string, p: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> } };
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  try {
    return await client.query(text, params);
  } finally {
    await client.end();
  }
}

/** A published game; with `slug` its rule sends a message with the button «Собрать такую же» to the template of that address. */
async function publishedGame(page: Page, slug: string | null): Promise<{ id: string; document: Record<string, unknown> }> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    d.screens[0]!.blocks.push(textBlock('privet', 'Играем', 12, 12, 366, 44));
    (d as unknown as { rules: unknown[] }).rules = [
      {
        id: 'pravilo_privet',
        name: 'Привет с кнопкой',
        enabled: true,
        priority: 0,
        once: false,
        when: { kind: 'room', event: 'joined' },
        do: [{ kind: 'sendMessage', to: 'actor', from: 'system', text: 'Понравилась игра? Соберите такую же.', ...(slug ? { templateSlug: slug, linkLabel: 'Собрать такую же' } : {}) }],
      },
    ];
  }, 'Офисный квест');
  await subscribeOwner(id, 'PRO');
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  const project = (await (await page.request.get(`/api/v1/projects/${id}`)).json()) as { document: Record<string, unknown> };
  return { id, document: project.document };
}

async function enter(page: Page, name: string): Promise<void> {
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
}

test.describe('AC-23, TPL-05 · кнопка «Собрать такую же» в сообщении игры', () => {
  test('AC-23, TPL-05 · участник нажимает кнопку в сообщении и попадает на страницу шаблона; «Собрать такую же» создаёт сборку с комнатой и правилом', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    const tag = `${info.project.name.replace(/[^a-z0-9]/g, '')}${Date.now().toString(36)}`;
    const slug = `e2e-ng-${tag}`;
    await loginAndOnboard(page, freshUser('Организатор'));
    const game = await publishedGame(page, slug);
    const made = await sql(`insert into templates (id, name, category, document, is_system, sort, published_at, slug, example_project_id) values ($1, $2, 'Праздники', $3, true, 1, now(), $4, $5) returning id`, [`tpl${tag}`, `Офисный квест ${tag}`, JSON.stringify(game.document), slug, game.id]);
    try {
      await page.goto(`/cabinet/projects/${game.id}?tab=game`);
      await page.getByTestId('room-start').click();
      const roomLink = (await page.getByTestId('room-link').innerText()).trim();

      const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
      const guest = await ctx.newPage();
      await guest.goto(roomLink);
      await enter(guest, 'Аня');
      // The message of the rule comes with its button; the button is a plain link — nothing opens by itself.
      const button = guest.getByTestId('room-message-link').first();
      await expect(button).toHaveText('Собрать такую же', { timeout: 15_000 });
      await expect(button).toHaveAttribute('href', `/t/${slug}`);
      expect(guest.url()).toContain('/g/');
      await guest.screenshot({ path: `${SHOTS}/room-new-game-message-${info.project.name}.png` });

      await button.click();
      await guest.waitForURL(new RegExp(`/t/${slug}$`));
      await expect(guest.getByTestId('template-title')).toHaveText(`Офисный квест ${tag}`);
      await guest.getByTestId('template-build').click();
      await guest.waitForURL(/\/login/);
      await guest.getByRole('link', { name: 'Войти через VK ID' }).click();
      const viewer = freshUser('Зритель');
      await guest.getByLabel('ID пользователя').fill(viewer.id);
      await guest.getByLabel('Имя').fill(viewer.name);
      await guest.getByRole('button', { name: 'Войти через VK ID' }).click();
      await guest.waitForURL(/\/onboarding/);
      await guest.getByLabel('Принимаю').check();
      await guest.getByLabel(/обработку персональных данных/).check();
      await guest.getByLabel(/18 лет/).check();
      await guest.getByRole('button', { name: 'Продолжить' }).click();
      await guest.waitForURL(/\/app\/projects\/[^/]+\/edit/, { timeout: 30_000 });
      const copyId = guest.url().match(/projects\/([^/]+)\/edit/)![1]!;
      expect(copyId).not.toBe(game.id);
      const copy = (await (await guest.request.get(`/api/v1/projects/${copyId}`)).json()) as { document: { settings: { room?: { enabled?: boolean } }; rules: Array<{ id: string }> } };
      expect(copy.document.settings.room?.enabled).toBe(true);
      expect(copy.document.rules.map((r) => r.id)).toContain('pravilo_privet');
      await ctx.close();
    } finally {
      await sql(`delete from templates where id = $1`, [made.rows[0]!.id]);
    }
  });

  test('AC-23 · сообщение без кнопки приходит без ссылки', async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const game = await publishedGame(page, null);
    await page.goto(`/cabinet/projects/${game.id}?tab=game`);
    await page.getByTestId('room-start').click();
    const roomLink = (await page.getByTestId('room-link').innerText()).trim();
    const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport });
    const guest = await ctx.newPage();
    await guest.goto(roomLink);
    await enter(guest, 'Боря');
    await expect(guest.getByTestId('room-message').first()).toContainText('Понравилась игра?', { timeout: 15_000 });
    await expect(guest.getByTestId('room-message-link')).toHaveCount(0);
    await ctx.close();
  });
});

test.describe('P13.12 · «Начать новую игру» и метки входа (Q-06)', () => {
  test('AC-23 · после завершения игры организатор начинает новую из той же сборки: новая ссылка, прежняя игра остаётся', async ({ page }, info) => {
    test.setTimeout(180_000);
    await loginAndOnboard(page, freshUser('Организатор'));
    const game = await publishedGame(page, null);
    await page.goto(`/cabinet/projects/${game.id}?tab=game`);
    await expect(page.getByTestId('room-new-game')).toHaveCount(0);
    await page.getByTestId('room-start').click();
    const first = (await page.getByTestId('room-link').innerText()).trim();
    // While the game goes there is no second button: it appears after the end.
    await expect(page.getByTestId('room-new-game')).toHaveCount(0);
    await page.getByTestId('room-finish').click();
    await page.getByTestId('room-finish-confirm').click();
    await expect(page.getByTestId('room-new-game')).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/room-new-game-cabinet-${info.project.name}.png`, fullPage: true });
    await page.getByTestId('room-new-game').click();
    await expect(page.getByTestId('room-link')).toBeVisible({ timeout: 15_000 });
    const second = (await page.getByTestId('room-link').innerText()).trim();
    expect(second).not.toBe(first);
    await expect(page.getByTestId('room-new-game')).toHaveCount(0);
  });

  test('Q-06 · вход по QR с меткой точки доступа попадает в статистику этой точки, а не соседней', async ({ page, browser }, info) => {
    test.setTimeout(180_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    const origin = new URL(baseURL).origin;
    await loginAndOnboard(page, freshUser('Организатор'));
    const game = await publishedGame(page, null);
    const post = async (data: unknown) => (await (await page.request.post(`/api/v1/projects/${game.id}/access-points`, { data, headers: { origin } })).json()) as { id: string; code: string };
    const office = await post({ label: 'serial-office-3', kind: 'QR' });
    const other = await post({ label: 'serial-office-4', kind: 'QR' });

    await page.goto(`/cabinet/projects/${game.id}?tab=game`);
    await page.getByTestId('room-start').click();
    const plain = (await page.getByTestId('room-link').innerText()).trim();
    await page.getByTestId('room-place').selectOption(office.code);
    const link = (await page.getByTestId('room-link').innerText()).trim();
    expect(link).toBe(`${plain}?s=${office.code}`);
    await expect(page.getByTestId('room-qr')).toHaveAttribute('src', new RegExp(`qr\\.svg\\?point=${office.code}$`));
    await page.screenshot({ path: `${SHOTS}/room-new-game-place-${info.project.name}.png`, fullPage: true });

    const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport });
    const guest = await ctx.newPage();
    await guest.goto(link);
    await enter(guest, 'Аня');
    await ctx.close();

    const stats = async () => (await (await page.request.get(`/api/v1/projects/${game.id}/analytics`)).json()) as { totals: { opens: number }; byAccessPoint: Array<{ id: string; label: string; opens: number }> };
    const got = await stats();
    expect(got.byAccessPoint.find((p) => p.id === office.id)?.opens).toBe(1);
    expect(got.byAccessPoint.find((p) => p.id === other.id)?.opens ?? 0).toBe(0);
    expect(got.totals.opens).toBe(1);
  });
});
