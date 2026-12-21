import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard, loginViaEmulator } from './helpers/auth';

test('P2.5 · кабинет готовит, скачивает и отзывает файл через реальный API', async ({ page }) => {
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

  await test.step('войти заново и сравнить скачанные файлы', async () => {
    const session = async () => (await page.context().cookies()).find(({ name }) => name === 'session')?.value;
    const before = await session();
    expect(Boolean(before)).toBe(true);
    await page.context().clearCookies({ name: 'session' });
    await loginViaEmulator(page, user);
    // Existing accounts may briefly land on onboarding before its redirect.
    await page.waitForURL(/\/cabinet\/projects/, { timeout: 10_000 });
    const after = await session();
    expect(Boolean(after && before !== after)).toBe(true);
    await page.goto('/account');
    await expect(link).toHaveAttribute('href', href!, { timeout: 10_000 });
    const retry = page.waitForEvent('download', { timeout: 10_000 });
    await link.click();
    expect((await readFile(await (await retry).path())).equals(bytes)).toBe(true);
  });

  page.once('dialog', (dialog) => dialog.accept());
  await section.getByRole('button', { name: 'Удалить сохранённый файл' }).click();
  await expect(section.getByRole('button', { name: 'Подготовить файл', exact: true })).toBeVisible();
  await expect(link).toHaveCount(0);
  expect((await page.request.get(href!, { timeout: 8_000 })).status()).toBe(404);
});
