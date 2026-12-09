import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { hit, openEditor, openTab, seedProject, serverDraft } from './helpers/editor';

/*
 * B-28 · TR-18 · AC-24 · голосование за участника и исключение: 10 голосов → итог у всех с процентами; победитель исключается правилом
 * «голосование закрылось → исключить»; исключённый видит ленту и итоги, но не голосует; в анонимном голосовании браузер участника не получает, кто за кого.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зоя', 'Игорь', 'Яна'];

async function voteGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer' };
    d.screens[0]!.blocks.push(
      {
        id: 'golosovanie',
        type: 'vote',
        name: 'Голосование',
        frame: { x: 12, y: 12, w: 366, h: 420 },
        style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
        props: { title: 'Кого исключаем?', candidates: 'inGame', role: '', anonymous: true, results: 'afterClose', durationMinutes: 0, allowSelf: false },
      } as never,
      {
        id: 'lenta_igry',
        type: 'feed',
        name: 'Лента',
        frame: { x: 12, y: 446, w: 366, h: 300 },
        style: { padding: { t: 12, r: 12, b: 12, l: 12 }, radius: { tl: 16, tr: 16, br: 16, bl: 16 }, fills: [{ kind: 'solid', color: { token: 'surface' } }], text: { size: 15, paint: { kind: 'solid', color: { token: 'text' } } } },
        props: { show: 'all', allowSend: false, allowPersonal: false, allowReplies: false, sound: false, notifications: false },
      } as never,
    );
    (d as unknown as { rules: unknown[] }).rules.push({
      id: 'pravilo_ispolnenie',
      name: 'Исключение победителя',
      enabled: true,
      priority: 0,
      once: false,
      when: { kind: 'room', event: 'voteClosed', outcome: 'winner' },
      do: [{ kind: 'excludeMember', mode: 'exclude', who: 'subject', points: 'freeze' }, { kind: 'sendMessage', to: 'feed', from: 'system', text: '{{о_ком}} исключён из игры' }],
    });
  }, 'Голосование за участника');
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

/** Who each member votes for: Яна — 6 голосов (60 %), Зоя — 3 (30 %), Аня — 1 (10 %). Яна голосует за Зою, Зоя — за Аню. */
const CHOICES: Record<string, string> = { Аня: 'Яна', Борис: 'Яна', Вера: 'Яна', Глеб: 'Яна', Дина: 'Яна', Егор: 'Яна', Жанна: 'Зоя', Зоя: 'Аня', Игорь: 'Зоя', Яна: 'Зоя' };

test.describe('B-28 · TR-18 · AC-24 · голосование за участника', () => {
  test('B-28 · AC-24 · 10 голосов → итог у всех с процентами; победитель исключён, видит ленту и итоги и не голосует; кто за кого — только у организатора', async ({ page, browser }, info) => {
    test.setTimeout(420_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await voteGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const people: Array<{ name: string; ctx: BrowserContext; page: Page }> = [];
    for (const name of NAMES) people.push({ name, ...(await member(browser, baseURL, link, name, viewport)) });

    // The organizer opens the vote from the cabinet.
    await page.reload();
    const toggle = page.getByTestId('room-members-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await page.getByTestId('room-vote-open-golosovanie').click();
    await expect(page.getByTestId('room-votes').locator('[data-status="OPEN"]')).toHaveCount(1, { timeout: 10_000 });

    // Every member sees the vote block, picks a candidate and sends the ballot — a second ballot is impossible.
    for (const p of people) {
      const block = p.page.locator('[data-block-id="golosovanie"]');
      await expect(block.getByTestId('vote-state')).toContainText('Голосование идёт', { timeout: 15_000 });
      const row = block.locator('[data-testid^="vote-candidate-"]').filter({ hasText: CHOICES[p.name]! }).first();
      await row.locator('input[type="radio"]').check();
      await block.getByTestId('vote-submit').click();
      await expect(block).toContainText('Ваш голос принят', { timeout: 10_000 });
      await expect(block.getByTestId('vote-submit')).toHaveCount(0);
      // Results «after close»: nobody sees percents while the vote is open.
      await expect(block.locator('[data-testid^="vote-count-"]')).toHaveCount(0);
    }
    await people[0]!.page.screenshot({ path: `${SHOTS}/room-vote-open-${info.project.name}.png` });

    // The organizer sees who voted for whom (the vote is anonymous only for the participants) and closes the vote.
    const panel = page.getByTestId('room-votes');
    await expect(panel.locator('[data-status="OPEN"]')).toContainText('проголосовало 10', { timeout: 15_000 });
    const closeButton = panel.locator('[data-testid^="room-vote-close-"]');
    await closeButton.click();
    await expect(panel.locator('[data-status="CLOSED"]')).toHaveCount(1, { timeout: 10_000 });
    const closed = panel.locator('[data-status="CLOSED"]');
    await expect(closed).toContainText('Яна: 6 (60 %)');
    await expect(closed).toContainText('Зоя: 3 (30 %)');
    await expect(closed).toContainText('Аня: 1 (10 %)');
    await expect(closed.locator('[data-testid^="room-vote-ballots-"]')).toContainText('Борис → Яна');

    // Everybody sees the result with percents; nobody sees who voted for whom (anonymous).
    const proofs: string[] = [];
    for (const p of people) {
      if (p.name === 'Яна') continue; // The winner is excluded by the rule — checked below.
      const block = p.page.locator('[data-block-id="golosovanie"]');
      await expect(block.getByTestId('vote-outcome')).toContainText('Яна', { timeout: 15_000 });
      const candidates = block.locator('[data-testid^="vote-candidate-"]');
      await expect(candidates.filter({ hasText: 'Яна' }).locator('[data-testid^="vote-count-"]')).toHaveText('60 % · 6');
      await expect(candidates.filter({ hasText: 'Зоя' }).locator('[data-testid^="vote-count-"]')).toHaveText('30 % · 3');
      await expect(candidates.filter({ hasText: 'Аня' }).locator('[data-testid^="vote-count-"]')).toHaveText('10 % · 1');
      await expect(block.getByTestId('vote-ballots')).toHaveCount(0);
      proofs.push(p.name);
    }
    expect(proofs).toHaveLength(9);

    // The browser of a member never got the ballots of an anonymous vote: neither in the answer of the room nor anywhere in the page.
    const answer = await people[1]!.page.evaluate(async () => {
      const code = location.pathname.split('/').filter(Boolean).pop()!;
      const r = await fetch(`/api/v1/rooms/${code}/state?since=0`, { credentials: 'include' });
      return r.text();
    });
    const votes = (JSON.parse(answer) as { votes: Array<{ ballots: unknown[] }> }).votes;
    expect(votes).toHaveLength(1);
    expect(votes[0]!.ballots).toEqual([]);
    expect(answer).not.toContain('voterId');
    expect(answer).not.toContain('Борис → Яна');

    // The winner is excluded by the rule: a spectator who sees the feed and the result but cannot vote.
    const yana = people.find((p) => p.name === 'Яна')!;
    await expect(yana.page.getByTestId('room-excluded')).toBeVisible({ timeout: 20_000 });
    await expect(yana.page.getByTestId('room-excluded-vote')).toContainText('Яна');
    await expect(yana.page.getByTestId('room-excluded-vote')).toContainText('60 % · 6');
    await expect(yana.page.getByTestId('room-excluded-feed')).toContainText('исключён из игры');
    await expect(yana.page.getByTestId('vote-submit')).toHaveCount(0);
    await yana.page.screenshot({ path: `${SHOTS}/room-vote-excluded-${info.project.name}.png` });
    await people[1]!.page.screenshot({ path: `${SHOTS}/room-vote-result-${info.project.name}.png` });

    // The organizer sees the member excluded and can return them: the game comes back to them.
    await expect(page.getByTestId('room-members')).toContainText('исключён', { timeout: 15_000 });
    await page.getByTestId('room-members').locator('[data-testid^="room-return-"]').click();
    await expect(yana.page.getByTestId('room-excluded')).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId('room-votes').screenshot({ path: `${SHOTS}/room-vote-organizer-${info.project.name}.png` });
    for (const p of people) await p.ctx.close();
  });

  test('B-28 · TR-18 · AC-24 · в редакторе: блок «Голосование» со свойствами, событие «голосование закрылось → есть победитель» и действие «исключить»', async ({ page }, info) => {
    mkdirSync(SHOTS, { recursive: true });
    if (info.project.name === 'desktop-1440') await page.setViewportSize({ width: 1024, height: 768 });
    await loginAndOnboard(page, freshUser('Автор'));
    const { id } = await seedProject(page, (d) => {
      (d.settings as { room?: unknown }).room = { enabled: true, journal: 'organizer' };
      d.screens[0]!.blocks.push(
        { id: 'golosovanie', type: 'vote', name: 'Голосование', frame: { x: 12, y: 12, w: 366, h: 300 }, props: { title: 'Кого исключаем?', candidates: 'inGame', role: '', anonymous: true, results: 'afterClose', durationMinutes: 0, allowSelf: false } } as never,
        { id: 'knopka_a', type: 'button', name: 'Кнопка', frame: { x: 95, y: 340, w: 200, h: 56 }, textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Жми' }] }] } } as never,
      );
    });
    await openEditor(page, id);
    await hit(page, 'Кнопка').click();
    await openTab(page, 'Сценарии');
    await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Событие в игре' });
    const rule = page.locator('[data-rule]').last();
    await rule.getByLabel('Что произошло').selectOption({ label: 'голосование закрылось' });
    await rule.getByLabel('Чем закончилось голосование').selectOption({ label: 'есть победитель' });
    await rule.getByRole('checkbox', { name: 'Какое голосование (пусто — любое): задать' }).check();
    await rule.getByRole('combobox', { name: 'Какое голосование (пусто — любое)' }).selectOption({ label: 'Голосование' });
    await rule.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
    await rule.getByLabel('Действие 1: что сделать').selectOption({ label: 'Исключить участника или вернуть' });
    await rule.getByLabel('Что с баллами при исключении').selectOption({ label: 'обнулить — вернуть начальные' });
    await expect(rule).toContainText('голосование «Голосование» закрылось — есть победитель');
    await expect(rule).toContainText('исключить из игры (баллы обнулить) того, о ком событие');
    await expect
      .poll(async () => {
        const doc = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ when: unknown; do: unknown[] }> }> }> };
        return JSON.stringify(doc.screens[0]!.blocks.find((b) => b.id === 'knopka_a')!.rules[0]);
      }, { timeout: 15_000 })
      .toContain('"kind":"excludeMember"');
    const saved = (await serverDraft(page, id)).doc as unknown as { screens: Array<{ blocks: Array<{ id: string; rules: Array<{ when: unknown; do: unknown[] }> }> }> };
    expect(saved.screens[0]!.blocks.find((b) => b.id === 'knopka_a')!.rules[0]).toMatchObject({
      when: { kind: 'room', event: 'voteClosed', outcome: 'winner', voteBlockId: 'golosovanie' },
      do: [{ kind: 'excludeMember', mode: 'exclude', who: 'subject', points: 'reset' }],
    });
    const width = info.project.name === 'desktop-1440' ? 'editor-1024' : info.project.name;
    await rule.screenshot({ path: `${SHOTS}/room-vote-editor-${width}.png` });

    // The block itself: its properties are in the panel.
    await hit(page, 'Голосование').click();
    await openTab(page, 'Содержимое');
    await expect(page.getByLabel('Вопрос голосования')).toHaveValue('Кого исключаем?');
    await page.screenshot({ path: `${SHOTS}/room-vote-props-${width}.png` });
  });
});
