import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';

test('P2.5 · кабинет готовит, скачивает и отзывает файл через реальный API', async ({ page, browser }) => {
  test.skip(process.env.E2E_ACCOUNT_EXPORT !== '1', 'Requires a disposable API and private export directory');
  test.setTimeout(60_000);
  const user = freshUser('Тая');
  await loginAndOnboard(page, user);
  await page.goto('/account');
  const section = page.getByRole('group', { name: 'Фоновая выгрузка данных' });
  await section.getByRole('button', { name: 'Подготовить файл', exact: true }).click();
  const link = section.getByRole('link', { name: 'Скачать готовый файл' });
  await expect(link).toBeVisible({ timeout: 25_000 });
  const href = await link.getAttribute('href');
  expect(href).toMatch(/^\/api\/v1\/auth\/account\/background-export\/[A-Za-z0-9_-]{16}\/download$/);

  const downloadPromise = page.waitForEvent('download');
  await link.click();
  const download = await downloadPromise;
  const bytes = await readFile(await download.path());
  const data = JSON.parse(bytes.toString('utf8')) as { profile: { displayName: string } };
  expect(data.profile.displayName).toBe(user.name);

  const otherSession = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const relogin = await otherSession.newPage();
    await loginViaEmulator(relogin, user);
    await relogin.goto('/account');
    await expect(relogin.getByRole('link', { name: 'Скачать готовый файл' })).toHaveAttribute('href', href!);
    const same = await relogin.request.get(new URL(href!, relogin.url()).href);
    expect(same.ok()).toBe(true);
    expect((await same.body()).equals(bytes)).toBe(true);
  } finally {
    await otherSession.close();
  }

  page.once('dialog', (dialog) => dialog.accept());
  await section.getByRole('button', { name: 'Удалить сохранённый файл' }).click();
  await expect(section.getByRole('button', { name: 'Подготовить файл', exact: true })).toBeVisible();
  await expect(link).toHaveCount(0);
  expect((await page.request.get(href!)).status()).toBe(404);
});
