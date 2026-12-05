import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { hit, openEditor, openTab, seedProject, serverDraft } from './helpers/editor';

/*
 * AC-22 · жеребьёвка пар: «собралось 4 → жеребьёвка пар» — каждый участник видит на экране и в личном сообщении своё имя пары, и это не
 * он сам; организатор меняет пары двух участников, и в журнале видно, кто, когда, было → стало.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб'];

async function drawGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    (d as unknown as { variables: unknown[] }).variables.push({ id: 'komu_daryu', name: 'кому_дарю', type: 'text', initial: '', saveToAnswers: false, room: { scope: 'member', public: false, hidden: false } });
    d.screens[0]!.blocks.push(
      {
        id: 'tekst_pary',
        type: 'text',
        name: 'Пара',
        frame: { x: 16, y: 16, w: 358, h: 60 },
        style: { text: { size: 20, paint: { kind: 'solid', color: { token: 'text' } } } },
        textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Ты даришь: ' }, { v: 'komu_daryu' }] }] },
      } as never,
      {
        id: 'lenta_igry',
        type: 'feed',
        name: 'Лента',
        frame: { x: 12, y: 90, w: 366, h: 480 },
        style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
        props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: false, notifications: false },
      } as never,
    );
    (d as unknown as { rules: unknown[] }).rules.push({ id: 'pravilo_santa', name: 'Тайный Санта', when: { kind: 'room', event: 'gathered', count: 4 }, do: [{ kind: 'drawPairs', variableId: 'komu_daryu', notify: true, text: 'Тебе выпал {{пара}}. Лимит подарка — 1000 ₽' }] });
  }, 'Тайный Санта');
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

/** The name a member drew, from the personal message «Тебе выпал …». */
async function drawnBy(page: Page): Promise<string> {
  await page.locator('.bk-feed-tabs').getByRole('tab', { name: /^Лично/u }).click();
  const text = page.locator('.bk-feed-text').filter({ hasText: 'Тебе выпал' }).last();
  await expect(text).toBeVisible({ timeout: 10_000 });
  return /Тебе выпал (.+?)\. Лимит/u.exec(await text.innerText())![1]!;
}

test.describe('AC-22 · жеребьёвка пар', () => {
  test('AC-22 · каждый видит своё имя пары (не себя), организатор меняет пары — в журнале «кто, когда, было → стало»', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await drawGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const people = [];
    for (const name of NAMES) people.push({ name, ...(await member(browser, baseURL, link, name, viewport)) });
    const drawn = new Map<string, string>();
    for (const p of people) {
      // The personal message from «Система» names the pair; the text on the screen shows the same name from the own variable.
      const pair = await drawnBy(p.page);
      expect(NAMES).toContain(pair);
      expect(pair).not.toBe(p.name);
      await expect(p.page.locator('[data-block-id="tekst_pary"]')).toHaveText(`Ты даришь: ${pair}`, { timeout: 10_000 });
      drawn.set(p.name, pair);
    }
    expect(new Set(drawn.values()).size).toBe(4);
    await people[0]!.page.screenshot({ path: `${SHOTS}/room-draw-member-${info.project.name}.png` });

    // The organizer sees the pairs and exchanges them for two members whose exchange leaves nobody with themselves.
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const panel = page.getByTestId('room-draw-komu_daryu');
    await expect(panel.getByTestId('room-draw-pairs').locator('li')).toHaveCount(4);
    for (const [giver, pair] of drawn) await expect(panel.getByTestId('room-draw-pairs')).toContainText(`${giver} → ${pair}`);
    const [a, b] = NAMES.flatMap((x, i) => NAMES.slice(i + 1).map((y) => [x, y] as const)).find(([x, y]) => drawn.get(y) !== x && drawn.get(x) !== y)!;
    await panel.getByTestId('room-draw-a').selectOption({ label: a });
    await panel.getByTestId('room-draw-b').selectOption({ label: b });
    await panel.getByTestId('room-draw-swap').click();
    await expect(panel.getByTestId('room-draw-pairs')).toContainText(`${a} → ${drawn.get(b)!}`);
    await expect(panel.getByTestId('room-draw-pairs')).toContainText(`${b} → ${drawn.get(a)!}`);

    // The journal: the organizer, the time, was → became.
    const journal = page.getByTestId('room-journal-events');
    const line = journal.locator('li[data-kind="VARIABLE"]').filter({ hasText: `у «${a}»: ${drawn.get(a)!} → ${drawn.get(b)!}` });
    await expect(line).toContainText('организатор', { timeout: 10_000 });
    await expect(line).toContainText('за что: Замена получателя');
    await expect(line).toContainText(/\d{1,2}:\d{2}:\d{2}/u);
    // The first draw wrote into an empty variable: «пусто → имя», not a blank.
    await expect(journal.locator('li[data-kind="VARIABLE"]').filter({ hasText: 'за что: Жеребьёвка' }).first()).toContainText('пусто →');
    await expect(journal.locator('li[data-kind="VARIABLE"]').filter({ hasText: `у «${b}»: ${drawn.get(b)!} → ${drawn.get(a)!}` })).toContainText('организатор');

    // The member whose pair changed sees the new name on the screen.
    const pa = people.find((p) => p.name === a)!;
    await expect(pa.page.locator('[data-block-id="tekst_pary"]')).toHaveText(`Ты даришь: ${drawn.get(b)!}`, { timeout: 10_000 });
    await page.getByTestId('room-draws').screenshot({ path: `${SHOTS}/room-draw-organizer-${info.project.name}.png` });
    await page.getByTestId('room-journal').screenshot({ path: `${SHOTS}/room-draw-journal-${info.project.name}.png` });
    for (const p of people) await p.ctx.close();
  });

  test('AC-22 · в редакторе «Жеребьёвка пар» собирается из списков: переменная, кто участвует, сообщение с {{пара}}', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer' };
      (d as unknown as { variables: unknown[] }).variables.push({ id: 'komu_daryu', name: 'кому_дарю', type: 'text', initial: '', saveToAnswers: false, room: { scope: 'member', public: false, hidden: false } });
      d.screens[0]!.blocks.push({ id: 'knopka_a', type: 'button', name: 'Кнопка', frame: { x: 95, y: 300, w: 200, h: 56 }, textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Жми' }] }] } } as never);
    });
    await openEditor(page, id);
    await hit(page, 'Кнопка').click();
    await openTab(page, 'Сценарии');
    await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Время игры' });
    const rule = page.locator('[data-rule]').last();
    await rule.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
    await rule.getByLabel('Действие 1: что сделать').selectOption({ label: 'Жеребьёвка пар' });
    await expect(rule.getByLabel('Текст сообщения ({{пара}} — кто выпал)')).toHaveValue('Тебе выпал {{пара}}');
    await rule.getByLabel('Текст сообщения ({{пара}} — кто выпал)').fill('Тебе выпал {{пара}}. Лимит — 1000 ₽');
    await expect(rule).toContainText('жеребьёвка пар в «кому_дарю», каждому лично');
    const drawOf = async () => {
      const doc = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ do: unknown[] }> }> }> };
      return doc.screens[0]!.blocks.find((x) => x.id === 'knopka_a')!.rules[0]?.do[0];
    };
    await expect.poll(drawOf, { timeout: 15_000 }).toEqual({ kind: 'drawPairs', variableId: 'komu_daryu', notify: true, text: 'Тебе выпал {{пара}}. Лимит — 1000 ₽' });
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await rule.screenshot({ path: `${SHOTS}/room-draw-editor-${width}.png` });
    // «Сообщить каждому лично» off — the text of the message is hidden.
    await rule.getByLabel('Сообщить каждому лично').uncheck();
    await expect(rule.getByLabel('Текст сообщения ({{пара}} — кто выпал)')).toHaveCount(0);
  });
});
