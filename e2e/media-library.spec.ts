import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { seedProject } from './helpers/editor';
import { PHOTO_PNG } from './helpers/files';

/* D-08 · LB-03 · ADR-133 · «Мои файлы»: загрузка, обработка, удаление; файл из сборки удаляется только после повторного подтверждения. */
const SHOTS = 'e2e/__screenshots__';

test('D-08 · «Мои файлы»: загрузить картинку → она готова → удалить её из сборки можно только после второго подтверждения', async ({ page }, info) => {
  await loginAndOnboard(page, freshUser('Медиатека'));
  await page.goto('/cabinet/media');
  await expect(page.getByTestId('cabinet-nav-media')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('media-empty')).toBeVisible();

  await page.getByLabel('Загрузить файлы').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: PHOTO_PNG });
  await expect(page.getByTestId('media-message')).toContainText('Файл загружен');
  const card = page.getByTestId('media-file');
  await expect(card).toHaveCount(1);
  // The worker processes it: the state reaches «готов» (the page is reloaded to read it).
  await expect.poll(async () => {
    await page.reload();
    return page.getByTestId('media-file').first().innerText();
  }, { timeout: 30_000 }).toContain('готов');

  // The file is put into a project: the deletion asks again and names the project.
  const { items } = (await (await page.request.get('/api/v1/media')).json()) as { items: Array<{ id: string }> };
  await seedProject(page, (d) => void d.screens[0]!.blocks.push({ id: 'foto_1', type: 'image', name: 'Фото', frame: { x: 20, y: 20, w: 200, h: 150 }, props: { media: { source: 'media', id: items[0]!.id } } }), 'Открытка с фото');
  await page.reload();
  await page.getByTestId('media-file').first().getByRole('button', { name: /^Удалить/ }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Файл используется' });
  await expect(dialog).toContainText('сборка: «Открытка с фото»');
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/media-library-${info.project.name}.png`, fullPage: true });
  await dialog.getByRole('button', { name: 'Всё равно удалить' }).click();
  await expect(page.getByTestId('media-message')).toContainText('Файл удалён');
  await expect(page.getByTestId('media-file')).toHaveCount(0);
});
