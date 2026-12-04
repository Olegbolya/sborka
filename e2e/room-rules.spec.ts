import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { hit, openEditor, openTab, seedProject, serverDraft } from './helpers/editor';

/*
 * TR-17 · AC-23 · правила комнаты: «собралось 3 участника → сообщение от „Ноль“» — его видят все участники не позже чем через 6 с; открытая
 * карточка — личное сообщение тому, чью карточку открыли; организатор видит сообщения в журнале игры. В редакторе такое правило
 * собирается из «Событие в игре» и «Отправить сообщение в игре», часы игры выбираются в «Логика → Результаты».
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };

async function roomGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
    d.screens[0]!.blocks.push({
      id: 'uchastniki',
      type: 'participants',
      name: 'Участники',
      frame: { x: 16, y: 16, w: 358, h: 420 },
      style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
      props: { filter: 'all', showFilter: true, showCounter: true, showService: true, layout: 'grid' },
    } as never);
    (d as unknown as { rules: unknown[] }).rules.push(
      { id: 'sobralis_tri', name: 'Собрались', when: { kind: 'room', event: 'gathered', count: 3 }, do: [{ kind: 'sendMessage', to: 'feed', from: 'service', serviceId: 'sluzh_nol', text: 'Нас уже {{участников}}. {{кто}}, добро пожаловать — игра начинается.' }] },
      { id: 'kartochka_pr', name: 'Карточка', when: { kind: 'room', event: 'profileView' }, do: [{ kind: 'sendMessage', to: 'subject', from: 'system', text: '{{кто}} открыл(а) вашу карточку.' }] },
    );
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
  return { ctx, page };
}

const messagesOf = (page: Page) => page.getByTestId('room-message');

test.describe('TR-17 · AC-23 · правила комнаты', () => {
  test('TR-17 · AC-23 · «собралось 3 участника» → сообщение от «Ноль» видно всем ≤ 6 с; открытая карточка — личное сообщение; организатор видит их в журнале', async ({ page, browser }, info) => {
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
    const boris = await member(browser, baseURL, link, 'Борис', viewport);
    // Двое — правило ещё молчит.
    await anna.page.waitForTimeout(3500);
    await expect(anna.page.getByTestId('room-messages')).toHaveCount(0);

    const vera = await member(browser, baseURL, link, 'Вера', viewport);
    const joinedAt = Date.now();
    const text = 'Нас уже 3. Вера, добро пожаловать — игра начинается.';
    for (const p of [anna.page, boris.page, vera.page]) {
      await expect(messagesOf(p).first()).toContainText(text, { timeout: 6000 });
      await expect(messagesOf(p).first().locator('.rm-message-from')).toHaveText('Ноль');
    }
    expect(Date.now() - joinedAt).toBeLessThanOrEqual(6000);

    // Борис открывает карточку Ани: Аня получает личное сообщение, Борис и Вера его не видят.
    await boris.page.locator('.bk-member-card').filter({ has: boris.page.locator('.bk-member-name', { hasText: /^Аня$/ }) }).click();
    await boris.page.keyboard.press('Escape');
    const personal = messagesOf(anna.page).filter({ hasText: 'Борис открыл(а) вашу карточку.' });
    await expect(personal).toBeVisible({ timeout: 6000 });
    await expect(personal.locator('.rm-message-tag')).toHaveText('лично вам');
    await expect(personal.locator('.rm-message-from')).toHaveText('Система');
    await boris.page.waitForTimeout(3500);
    await expect(messagesOf(boris.page).filter({ hasText: 'открыл(а) вашу карточку' })).toHaveCount(0);
    await expect(messagesOf(vera.page).filter({ hasText: 'открыл(а) вашу карточку' })).toHaveCount(0);

    await anna.page.screenshot({ path: `${SHOTS}/room-rules-${info.project.name}.png`, fullPage: true });
    expect(await anna.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Организатор: оба сообщения в журнале игры — кто, кому, что.
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const journal = page.getByTestId('room-journal-events');
    await expect(journal.locator('li[data-kind="MESSAGE"]').filter({ hasText: 'сообщение от «Ноль» (служебный участник) всем' })).toContainText(text, { timeout: 10_000 });
    await expect(journal.locator('li[data-kind="MESSAGE"]').filter({ hasText: 'сообщение от «Системы» лично «Аня»' })).toContainText('Борис открыл(а) вашу карточку.');
    await page.getByTestId('room-journal').screenshot({ path: `${SHOTS}/room-rules-journal-${info.project.name}.png` });

    await anna.ctx.close();
    await boris.ctx.close();
    await vera.ctx.close();
  });

  test('TR-17 · TR-19 · AC-23 · в редакторе правило «собралось 3 → сообщение от „Ноль“» собирается из списков; часы игры — в «Логика → Результаты»', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] };
      d.screens[0]!.blocks.push({ id: 'knopka_a', type: 'button', name: 'Кнопка', frame: { x: 95, y: 300, w: 200, h: 56 }, textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Жми' }] }] } } as never);
    });
    await openEditor(page, id);
    await hit(page, 'Кнопка').click();
    await openTab(page, 'Сценарии');
    await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Событие в игре' });
    const rule = page.locator('[data-rule]').last();
    await rule.getByLabel('Что произошло').selectOption({ label: 'собралось N участников' });
    await rule.getByLabel('Сколько участников собралось').fill('3');
    await rule.getByLabel('Сколько участников собралось').press('Tab');
    await rule.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
    await rule.getByLabel('Действие 1: что сделать').selectOption({ label: 'Отправить сообщение в игре' });
    await expect(rule.getByLabel('Служебный участник')).toHaveValue('sluzh_nol');
    await rule.getByLabel('Текст сообщения').fill('Нас уже {{участников}}!');
    await expect(rule).toContainText('Когда в игре: собралось 3 участника');
    await expect
      .poll(async () => {
        const doc = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ when: unknown; do: unknown[] }> }> }> };
        return JSON.stringify(doc.screens[0]!.blocks.find((b) => b.id === 'knopka_a')!.rules);
      }, { timeout: 15_000 })
      .toContain('"text":"Нас уже {{участников}}!"');
    const saved = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ when: unknown; do: unknown[] }> }> }> };
    expect(saved.screens[0]!.blocks.find((b) => b.id === 'knopka_a')!.rules[0]).toMatchObject({ when: { kind: 'room', event: 'gathered', count: 3 }, do: [{ kind: 'sendMessage', to: 'feed', from: 'service', serviceId: 'sluzh_nol', text: 'Нас уже {{участников}}!' }] });
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await rule.screenshot({ path: `${SHOTS}/room-rule-editor-${width}.png` });

    // TR-19 · «Время игры → каждый день в» и часы игры.
    await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Время игры' });
    const timed = page.locator('[data-rule]').last();
    await timed.getByLabel('Как считать время').selectOption({ label: 'каждый день в' });
    await timed.getByLabel('Время дня по часам игры').fill('09:30');
    await expect(timed).toContainText('Когда каждый день в 09:30');
    await page.getByRole('button', { name: 'Логика', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Логика сборки' });
    await dialog.getByRole('tab', { name: /^Результаты/ }).click();
    await dialog.getByLabel('Часы игры (для правил «Время игры»)').selectOption({ label: 'Владивосток (МСК+7)' });
    await expect.poll(async () => JSON.stringify((await serverDraft(page, id)).doc.settings), { timeout: 15_000 }).toContain('"timeZone":"Asia/Vladivostok"');
  });
});
