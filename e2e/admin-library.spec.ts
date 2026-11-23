import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { adminLogin } from './helpers/auth';

/** Свой администратор на проект Playwright (scripts/e2e-api.sh): второй вход тем же аккаунтом упрётся в уже настроенный второй шаг. */
const libraryAdminId = (info: { project: { name: string } }): string => (info.project.name.startsWith('mobile') ? '700000000048' : '700000000047');

/* AD-10 · LB-04 · LB-05 · раздел «Библиотека» в админке: коллекция, единица файлом с карточкой лицензии, обработка, снятие. */
test.describe('AD-10 · библиотека в админке', () => {
  test('AD-10 · LB-05 · LB-04 · коллекция, загрузка файла с лицензией, файл проходит проверку, снятие с причиной', async ({ page }, info) => {
    test.setTimeout(90_000);
    await adminLogin(page, { id: libraryAdminId(info), name: 'Администратор библиотеки' });
    await page.goto('/admin/library');
    await expect(page.getByRole('heading', { name: 'Библиотека', level: 1 })).toBeVisible();
    // ADR-148 · из админки — в свой кабинет и аккаунт (там «Уведомления во ВКонтакте», куда приходят тревоги).
    await expect(page.getByTestId('admin-to-account')).toHaveAttribute('href', '/account');
    await expect(page.getByTestId('admin-to-cabinet')).toHaveAttribute('href', '/cabinet/projects');

    const title = `Наклейки ${info.project.name} ${Date.now()}`;
    await page.getByLabel('Вид').selectOption('STICKERS');
    await page.getByLabel('Название коллекции').fill(title);
    await page.getByRole('button', { name: 'Создать коллекцию' }).click();
    const card = page.getByTestId('library-collection').filter({ hasText: title });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Открыть' }).click();
    await expect(card).toContainText('Единиц: 0');

    // An 8×8 orange PNG.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQYlWN4Ea71Hx9mGBkKAGqpmgH833wPAAAAAElFTkSuQmCC', 'base64');
    await card.getByLabel('Файл для библиотеки').setInputFiles({ name: 'zvezda.png', mimeType: 'image/png', buffer: png });
    await card.getByLabel('Название', { exact: true }).fill('Звезда');
    await card.getByLabel('Лицензия', { exact: true }).selectOption('OWN');
    await card.getByLabel('Автор', { exact: true }).fill('Владелец');
    await card.getByLabel(/^Источник/).fill('своя работа');
    await card.getByLabel(/^Метки/).fill('праздник, звезда');
    await card.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(card).toContainText('Добавлено');
    const item = card.getByTestId('library-item').filter({ hasText: 'Звезда' });
    await expect(item).toContainText('Своя работа');
    await expect(item).toContainText('метки: праздник, звезда');

    // The worker runs in e2e (scripts/e2e-api.sh): the file passes the checks and becomes ready.
    await expect(async () => {
      await card.getByRole('button', { name: 'Свернуть' }).click();
      await card.getByRole('button', { name: 'Открыть' }).click();
      await expect(item).toContainText('файл готов', { timeout: 2_000 });
    }).toPass({ timeout: 45_000 });
    mkdirSync('e2e/__screenshots__', { recursive: true });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `e2e/__screenshots__/admin-library-${info.project.name}.png`, fullPage: true });

    page.once('dialog', (d) => void d.accept());
    await item.getByLabel(/^Причина снятия/).fill('Заменена новой версией');
    await item.getByRole('button', { name: 'Снять' }).click();
    await expect(item).toContainText('Снята');
    await expect(item).toContainText('Заменена новой версией');

    // The collection is removed with the button (the e2e database is shared: the empty library of LB-03 must stay empty).
    page.once('dialog', (d) => void d.accept());
    await card.getByRole('button', { name: 'Удалить коллекцию' }).click();
    await expect(page.getByTestId('library-collection').filter({ hasText: title })).toHaveCount(0);

    // ADR-149 · «Состояние» → «Тревоги во ВКонтакте»: своя привязка администратора, отдельная от сообщений о прохождениях.
    await page.goto('/admin/system');
    await page.getByTestId('alerts-vk-connect').click();
    const href = await page.getByTestId('alerts-vk-open').getAttribute('href');
    const code = (await page.getByTestId('alerts-vk-code').innerText()).trim();
    expect(href).toBe(`https://vk.me/${process.env.VK_GROUP_SCREEN_NAME ?? 'blokker_e2e'}?ref=${code}`);
    const event = {
      type: 'message_new',
      group_id: Number(process.env.VK_GROUP_ID ?? 230000001),
      secret: process.env.VK_CALLBACK_SECRET ?? 'e2e-callback-secret',
      event_id: `e2e-alerts-${info.project.name}`,
      v: '5.199',
      object: { message: { from_id: 777000200, peer_id: 777000200, text: 'Начать', ref: code } },
    };
    expect(await (await page.request.post('/api/v1/vk/callback', { data: event })).text()).toBe('ok');
    await expect(page.getByTestId('alerts-vk-linked')).toContainText('тревоги приходят вам', { timeout: 10_000 });
    mkdirSync('e2e/__screenshots__', { recursive: true });
    await page.getByTestId('alerts-vk').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `e2e/__screenshots__/admin-alerts-vk-${info.project.name}.png` });
    await page.getByTestId('alerts-vk-unlink').click();
    await expect(page.getByTestId('alerts-vk-connect')).toBeVisible();
    await page.goto('/admin/library');

    // The manifest lists only what is in the library now: the withdrawn item is not there. The phone emulation of Playwright treats
    // the saving of a file as a navigation and waits on it, so the manifest is checked in the computer profile.
    if (info.project.name.startsWith('mobile')) return;
    const manifest = page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/library/licenses') && r.status() === 200);
    await page.getByRole('button', { name: 'Скачать манифест лицензий' }).click();
    const rows = (await (await manifest).json()) as Array<{ collectionTitle: string }>;
    expect(rows.filter((r) => r.collectionTitle === title)).toEqual([]);
    await expect(page.getByText('Манифест скачан')).toBeVisible();
  });
});
