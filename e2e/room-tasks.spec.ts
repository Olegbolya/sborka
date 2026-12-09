import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { seedProject, textBlock } from './helpers/editor';

/*
 * AC-25 · CN-07 · задания и общий обратный отсчёт: «Найдите ёлку до конца дня» — у двух участников отсчёт отличается не больше чем на 1 с
 * (даже при сдвинутых часах телефона), по истечении срока срабатывает правило комнаты; окно календаря с датой в будущем не открывается,
 * сколько бы ни были переведены часы телефона.
 */
const SHOTS = 'e2e/__screenshots__';
const PHONE = { width: 390, height: 844 };

async function taskGame(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  const { id } = await seedProject(page, (d) => {
    (d.settings as { room?: unknown }).room = { enabled: true, maxMembers: 10, journal: 'organizer', deadline: { mode: 'afterStart', amount: 1, unit: 'minutes' } };
    d.screens[0]!.blocks.push(
      { id: 'knopka_okna', type: 'button', name: 'Проверить окна', frame: { x: 12, y: 200, w: 200, h: 48 }, textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Проверить окна' }] }] } } as never,
      { ...textBlock('okno_kalendarya', 'Окно календаря', 12, 12, 366, 44), textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Окно календаря открыто' }] }] }, initiallyHidden: true } as never,
      { ...textBlock('okno_proshlo', 'Окно прошлого', 12, 70, 366, 44), textLayer: { paragraphs: [{ kind: 'p', runs: [{ t: 'Окно прошлого открыто' }] }] }, initiallyHidden: true } as never,
    );
    (d as unknown as { rules: unknown[] }).rules.push(
      { id: 'otkryt_budushchee', name: 'Окно календаря', enabled: true, priority: 0, once: false, when: { kind: 'tap', source: { kind: 'block', blockId: 'knopka_okna' } }, if: { kind: 'roomDate', op: 'after', at: '2099-01-01T00:00' }, do: [{ kind: 'visibility', targets: [{ kind: 'block', blockId: 'okno_kalendarya' }], mode: 'show', animate: false }] },
      { id: 'otkryt_proshloe', name: 'Окно прошлого', enabled: true, priority: 0, once: false, when: { kind: 'tap', source: { kind: 'block', blockId: 'knopka_okna' } }, if: { kind: 'roomDate', op: 'after', at: '2000-01-01T00:00' }, do: [{ kind: 'visibility', targets: [{ kind: 'block', blockId: 'okno_proshlo' }], mode: 'show', animate: false }] },
      { id: 'vydat_elku', name: 'Найдите ёлку', enabled: true, priority: 0, once: true, when: { kind: 'room', event: 'gathered', count: 2 }, do: [{ kind: 'task', command: 'issue', key: 'naidite_elku', text: 'Найдите ёлку до конца дня', to: 'all', due: 'deadline', selfComplete: true, who: 'subject' }] },
      { id: 'vremya_vyshlo', name: 'Срок вышел', enabled: true, priority: 0, once: true, when: { kind: 'roomTime', mode: 'deadline' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Время вышло — ёлку не нашли.' }] },
    );
  }, 'Ёлка до конца дня');
  const call = (path: string, data?: unknown) => page.request.fetch(`/api/v1/projects/${id}${path}`, { method: data === undefined ? 'POST' : 'PATCH', headers: { origin }, ...(data === undefined ? {} : { data }) });
  expect((await call('/operator-info', { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', purpose: 'Проведение игры', retentionPeriod: '1 месяц' })).ok()).toBe(true);
  expect((await call('/dpa-accept')).ok()).toBe(true);
  expect((await call('/operator-ack')).ok()).toBe(true);
  const published = await page.request.post(`/api/v1/projects/${id}/publish`, { data: {}, headers: { origin } });
  expect(published.ok(), await published.text()).toBe(true);
  return id;
}

/** `shiftMs` — the clock of this phone is set wrong by that much. */
async function member(browser: Browser, baseURL: string, link: string, name: string, viewport: { width: number; height: number }, shiftMs = 0): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL, locale: 'ru-RU', viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  if (shiftMs !== 0) {
    await ctx.addInitScript((shift: number) => {
      const RealDate = Date;
      const shifted = (): number => RealDate.now() + shift;
      class FakeDate extends RealDate {
        constructor(...args: unknown[]) {
          if (args.length === 0) super(shifted());
          else super(...(args as [number]));
        }
        static override now(): number {
          return shifted();
        }
      }
      (window as unknown as { Date: typeof Date }).Date = FakeDate as unknown as typeof Date;
    }, shiftMs);
  }
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('room-name').fill(name);
  await page.getByTestId('room-consent').check();
  await page.getByTestId('room-enter').click();
  await expect(page.getByTestId('room-me')).toHaveText(`Вы в игре как «${name}».`);
  return { ctx, page };
}

const seconds = (text: string): number => {
  const parts = text.trim().split(':').map(Number);
  return parts.reduce((sum, n) => sum * 60 + n, 0);
};

test.describe('AC-25 · CN-07 · задания и общий срок', () => {
  test('AC-25 · «Найдите ёлку до конца дня»: у двоих отсчёт отличается ≤ 1 с (часы одного телефона уведены на 7 минут), по истечении срабатывает правило; задание отмечается', async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await taskGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    const anna = await member(browser, baseURL, link, 'Аня', viewport);
    const boris = await member(browser, baseURL, link, 'Борис', viewport, 7 * 60_000);

    // The rule gave the task to both; the countdown to the end of the game is shown.
    for (const p of [anna.page, boris.page]) {
      await expect(p.getByTestId('room-task')).toContainText('Найдите ёлку до конца дня', { timeout: 15_000 });
      await expect(p.getByTestId('room-deadline-left')).toBeVisible();
    }
    // Both read their countdown at the same moment: the phone with the wrong clock does not get another time.
    const read = async (): Promise<[number, number]> => {
      const [a, b] = await Promise.all([anna.page.getByTestId('room-deadline-left').innerText(), boris.page.getByTestId('room-deadline-left').innerText()]);
      return [seconds(a), seconds(b)];
    };
    for (let i = 0; i < 3; i++) {
      const [a, b] = await read();
      expect(Math.abs(a - b), `отсчёт ${a} и ${b} с`).toBeLessThanOrEqual(1);
      await anna.page.waitForTimeout(1500);
    }
    await anna.page.screenshot({ path: `${SHOTS}/room-tasks-countdown-${info.project.name}.png` });

    // Anna marks the task as done; Boris still has his own open.
    await anna.page.getByTestId('room-task-done').click();
    await expect(anna.page.getByTestId('room-task')).toHaveAttribute('data-status', 'DONE', { timeout: 10_000 });
    await expect(boris.page.getByTestId('room-task')).toHaveAttribute('data-status', 'OPEN');

    // The deadline passes: the rule of the room writes to everybody, the countdown shows that time is out.
    for (const p of [anna.page, boris.page]) {
      await expect(p.getByTestId('room-message').filter({ hasText: 'Время вышло — ёлку не нашли.' })).toHaveCount(1, { timeout: 120_000 });
      await expect(p.getByTestId('room-deadline')).toHaveAttribute('data-over', 'true');
    }
    await expect(boris.page.getByTestId('room-task')).toHaveAttribute('data-overdue', 'true');
    await boris.page.screenshot({ path: `${SHOTS}/room-tasks-over-${info.project.name}.png` });
    await anna.ctx.close();
    await boris.ctx.close();
  });

  test('CN-07 · окно календаря с датой в будущем не открывается, хотя часы телефона переведены вперёд; прошедшее — открыто', async ({ page, browser }, info) => {
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const baseURL = info.project.use.baseURL!;
    const viewport = info.project.use.viewport ?? PHONE;
    await loginAndOnboard(page, freshUser('Организатор'));
    const id = await taskGame(page);
    await page.goto(`/cabinet/projects/${id}?tab=game`);
    await page.getByTestId('room-start').click();
    const link = (await page.getByTestId('room-link').innerText()).trim();

    // The phone is set 30 years forward: the date of the window (2099) is still in the future for the game, whose clock is the server's.
    const shifted = await member(browser, baseURL, link, 'Вера', viewport, 30 * 365 * 24 * 3600 * 1000);
    await expect(shifted.page.getByTestId('room-deadline-left')).toBeVisible({ timeout: 15_000 });
    await shifted.page.waitForTimeout(3500);
    await shifted.page.locator('[data-block-id="knopka_okna"]').click();
    await expect(shifted.page.locator('[data-block-id="okno_proshlo"]')).toContainText('Окно прошлого открыто', { timeout: 15_000 });
    await expect(shifted.page.locator('[data-block-id="okno_kalendarya"]')).toHaveCount(0);
    await shifted.page.waitForTimeout(3500);
    await expect(shifted.page.locator('[data-block-id="okno_kalendarya"]')).toHaveCount(0);
    await shifted.page.screenshot({ path: `${SHOTS}/room-tasks-calendar-${info.project.name}.png` });
    await shifted.ctx.close();
  });
});
