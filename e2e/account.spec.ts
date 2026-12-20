import { mkdirSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard, loginViaEmulator } from './helpers/auth';

const SHOTS = 'e2e/__screenshots__';

test.describe('A-03, A-04, A-05, D-10 · Аккаунт работает через API', () => {
  test('D-10 · страница аккаунта показывает данные из API', async ({ page }, info) => {
    const user = freshUser('Зоя');
    await loginAndOnboard(page, user);
    await page.goto('/account');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('аккаунт');
    await expect(page.getByLabel('Отображаемое имя')).toHaveValue(user.name);
    await expect(page.getByRole('group', { name: 'Фоновая выгрузка данных' })).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Активные сеансы' }).getByRole('listitem')).toHaveCount(1);
    const history = page.getByRole('list', { name: 'История согласий' });
    await expect(history.getByRole('listitem')).toHaveCount(2);
    await expect(history).toContainText('Пользовательское соглашение');
    await expect(history).toContainText('Согласие на обработку персональных данных');

    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/account-${info.project.name}.png`, fullPage: true });
  });

  test('D-10 · имя сохраняется на сервере и переживает перезагрузку', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Тимур'));
    await page.goto('/account');
    await page.getByLabel('Отображаемое имя').fill('Тимур Новый');
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expect(page.getByRole('status')).toHaveText('Имя сохранено.');
    await page.reload();
    await expect(page.getByLabel('Отображаемое имя')).toHaveValue('Тимур Новый');
  });

  test('D-10 · пустое имя сервер отклоняет, ошибка видна по-русски', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Глеб'));
    await page.goto('/account');
    await page.getByLabel('Отображаемое имя').fill('   ');
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expect(page.locator('main [role="alert"]')).toBeVisible();
    await expect(page.locator('main [role="alert"]')).not.toContainText(/error|bad request/i);
  });

  test('A-03 · поле email: письмо подтверждения запрашивается через API', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Эмма'));
    await page.goto('/account');
    await expect(page.getByText(/только для уведомлений/)).toBeVisible();
    await page.getByLabel('Email для уведомлений').fill('emma@example.ru');
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await expect(page.getByRole('status')).toContainText('Письмо со ссылкой отправлено');
  });

  test('A-03 · ADR-150 · без почтового сервиса блока «Email для уведомлений» нет: письмо всё равно не ушло бы', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Ия'));
    await page.route('**/api/v1/auth/account', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const real = (await (await route.fetch()).json()) as Record<string, unknown>;
      return route.fulfill({ json: { ...real, emailAvailable: false } });
    });
    await page.goto('/account');
    await expect(page.getByLabel('Отображаемое имя')).toBeVisible();
    await expect(page.getByText('Email для уведомлений')).toHaveCount(0);
    await expect(page.getByLabel('Email для уведомлений')).toHaveCount(0);
  });

  test('A-02 · сервер требует принять документы: кабинет отправляет на страницу принятия (ревью P11.7-1, В-2)', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Нина'));
    // Новая редакция соглашения: сервер снова считает документы непринятыми.
    await page.route('**/api/v1/auth/onboarding', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { completed: false, pending: [] } }) : route.continue()));
    // Шлюз уводит со страницы, пока она ещё грузится: навигация кабинета прерывается — это и есть ожидаемое.
    // Если шлюз успевает увести раньше, чем ответ дошёл до браузера, goto завершается ошибкой прерванной навигации
    // (Chromium — net::ERR_ABORTED, Firefox — NS_BINDING_ABORTED, WebKit — «interrupted»). Любая другая ошибка — сбой.
    await page.goto('/cabinet/projects', { waitUntil: 'commit' }).catch((error: unknown) => {
      if (!/ERR_ABORTED|NS_BINDING_ABORTED|interrupted/i.test(String(error))) throw error;
    });
    await page.waitForURL(/\/onboarding/);
  });

  test('A-03 · неверный адрес почты отклоняется', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Ева'));
    await page.goto('/account');
    await page.getByLabel('Email для уведомлений').fill('не-адрес');
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await expect(page.locator('main [role="alert"]')).toBeVisible();
  });

  test('A-04 · «Завершить» закрывает чужой сеанс, «Выйти везде» — все', async ({ page, browser }) => {
    const user = freshUser('Лев');
    await loginAndOnboard(page, user);

    // A second device signs in as the same person.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await loginViaEmulator(otherPage, user);
    await expect(otherPage).toHaveURL(/\/cabinet\/projects/);

    await page.goto('/account');
    const sessions = page.getByRole('list', { name: 'Активные сеансы' }).getByRole('listitem');
    await expect(sessions).toHaveCount(2);
    await expect(sessions.filter({ hasText: 'этот сеанс' })).toHaveCount(1);

    // End the other device's session from here.
    await sessions.filter({ hasNotText: 'этот сеанс' }).getByRole('button', { name: 'Завершить' }).click();
    await expect(page.getByRole('status')).toHaveText('Сеанс завершён.');
    await expect(sessions).toHaveCount(1);
    expect((await otherPage.request.get('/api/v1/auth/me')).status()).toBe(401);

    // «Выйти везде» ends this one too and sends to the login page.
    await page.getByRole('button', { name: 'Выйти везде' }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);
    await page.goto('/account');
    await expect(page).toHaveURL(/\/login$/);
    await other.close();
  });

  test('A-04 · «Выйти» завершает только этот сеанс', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Фёкла'));
    await page.goto('/account');
    await page.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);
  });

  test('D-10 · отзыв согласия на рекламу', async ({ page }) => {
    const user = freshUser('Пётр');
    await loginViaEmulator(page, user);
    await page.getByLabel('Принимаю').check();
    await page.getByLabel(/обработку персональных данных/).check();
    await page.getByLabel(/18 лет/).check();
    await page.getByLabel(/рекламных сообщений/).check();
    await page.getByRole('button', { name: 'Продолжить' }).click();
    await page.waitForURL(/\/cabinet\/projects/);

    await page.goto('/account');
    await page.getByRole('button', { name: 'Отозвать согласие на рекламу' }).click();
    await expect(page.getByRole('status')).toContainText('отозвано');
    await expect(page.getByRole('button', { name: 'Отозвать согласие на рекламу' })).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'История согласий' })).toContainText('отозвано');
  });

  test('D-10 · «Выгрузить данные» скачивает файл JSON с профилем', async ({ page }) => {
    const user = freshUser('Дарья');
    await loginAndOnboard(page, user);
    await page.goto('/account');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Выгрузить данные' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.json$/);
    const path = await download.path();
    const data = JSON.parse(readFileSync(path, 'utf8')) as { profile: { displayName: string }; consentHistory: unknown[] };
    expect(data.profile.displayName).toBe(user.name);
    expect(data.consentHistory.length).toBeGreaterThan(0);
  });

  test('A-05 · кнопка «Отмена» скрывает подтверждение, аккаунт остаётся', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Кира'));
    await page.goto('/account');
    await page.getByRole('button', { name: 'Удалить аккаунт' }).click();
    await expect(page.getByText('Вы уверены?')).toBeVisible();
    await page.getByRole('button', { name: 'Отмена' }).click();
    await expect(page.getByText('Вы уверены?')).toHaveCount(0);
    expect((await (await page.request.get('/api/v1/auth/account')).json()).status).toBe('ACTIVE');
  });

  test('A-05 · удаление аккаунта и восстановление в течение 30 дней', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Савва'));
    await page.goto('/account');
    await page.getByRole('button', { name: 'Удалить аккаунт' }).click();
    await page.getByRole('button', { name: 'Да, удалить' }).click();
    await expect(page.getByRole('status')).toHaveText('Аккаунт удалён.');
    await expect(page.getByText('Аккаунт удалён', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Удалить аккаунт' })).toHaveCount(0);
    expect((await (await page.request.get('/api/v1/auth/account')).json()).status).toBe('DELETED');

    await page.getByRole('button', { name: 'Восстановить аккаунт' }).click();
    await expect(page.getByRole('status')).toHaveText('Аккаунт восстановлен.');
    await expect(page.getByRole('button', { name: 'Удалить аккаунт' })).toBeVisible();
    expect((await (await page.request.get('/api/v1/auth/account')).json()).status).toBe('ACTIVE');
  });
});

test('P2.5 · личный кабинет сохраняет доступ к старому файлу во время замены', async ({ page }) => {
  await loginAndOnboard(page, freshUser('Рая'));
  const apiPath = '**/api/v1/auth/account/background-export';
  const oldId = 'ready-old-000001';
  const newId = 'ready-new-000001';
  let preparing = false;
  let completed = false;
  await page.route('**/api/v1/auth/account', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = (await (await route.fetch()).json()) as Record<string, unknown>;
    return route.fulfill({ json: { ...real, backgroundExportAvailable: true } });
  });
  const replyStatus = () => ({
    readyId: completed ? newId : oldId,
    job: preparing ? { id: newId, status: completed ? 'READY' : 'RUNNING' } : null,
  });
  await page.route(apiPath, async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: replyStatus() });
    expect(route.request().postDataJSON()).toEqual({ expectedReadyId: oldId });
    preparing = true;
    return route.fulfill({ status: 202, json: { id: newId, status: 'QUEUED' } });
  });
  await page.route(`${apiPath}/${newId}`, (route) => route.fulfill({ json: replyStatus() }));
  await page.goto('/account');
  const section = page.getByRole('group', { name: 'Фоновая выгрузка данных' });
  const download = section.getByRole('link', { name: 'Скачать готовый файл' });
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${oldId}/download`);
  await section.getByRole('button', { name: 'Подготовить новую версию' }).click();
  await expect(section.getByRole('status')).toHaveText('Готовим файл…');
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${oldId}/download`);
  completed = true;
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${newId}/download`, { timeout: 8000 });
  await page.reload();
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${newId}/download`);
});

test('P2.5 · конфликт замены и отзыв не оставляют устаревшую ссылку', async ({ page }) => {
  await loginAndOnboard(page, freshUser('Лада'));
  const apiPath = '**/api/v1/auth/account/background-export';
  const oldId = 'ready-old-000001';
  const newId = 'ready-new-000001';
  const pendingId = 'running-00000001';
  let currentId: string | null = oldId;
  let deleteCalls = 0;
  let replaceCalls = 0;
  await page.route('**/api/v1/auth/account', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = (await (await route.fetch()).json()) as Record<string, unknown>;
    return route.fulfill({ json: { ...real, backgroundExportAvailable: true } });
  });
  const replyStatus = () => ({
    readyId: currentId,
    job: currentId === newId ? { id: pendingId, status: 'RUNNING' } : null,
  });
  await page.route(apiPath, async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: replyStatus() });
    replaceCalls += 1;
    expect(route.request().postDataJSON()).toEqual({ expectedReadyId: oldId });
    currentId = newId;
    return route.fulfill({ status: 409, json: { code: 'EXPORT_READY_CHANGED' } });
  });
  await page.route(`${apiPath}/${pendingId}`, (route) => route.fulfill({ json: replyStatus() }));
  await page.route(`${apiPath}/${newId}`, async (route) => {
    expect(route.request().method()).toBe('DELETE');
    deleteCalls += 1;
    currentId = null;
    return route.fulfill({ status: 204 });
  });
  await page.goto('/account');
  const section = page.getByRole('group', { name: 'Фоновая выгрузка данных' });
  const download = section.getByRole('link', { name: 'Скачать готовый файл' });
  const remove = section.getByRole('button', { name: 'Удалить сохранённый файл' });
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${oldId}/download`);
  await section.getByRole('button', { name: 'Подготовить новую версию' }).click();
  await expect(section.getByRole('alert')).toContainText('выгрузка изменилась в другом сеансе');
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${newId}/download`);
  await expect(section.getByRole('status')).toHaveText('Готовим файл…');
  page.once('dialog', (dialog) => dialog.dismiss());
  await remove.click();
  await expect(download).toHaveAttribute('href', `/api/v1/auth/account/background-export/${newId}/download`);
  expect(deleteCalls).toBe(0);
  page.once('dialog', (dialog) => dialog.accept());
  await remove.click();
  await expect(section.getByRole('button', { name: 'Подготовить файл', exact: true })).toBeVisible();
  await expect(download).toHaveCount(0);
  await expect(section.getByText('Готовим файл…')).toHaveCount(0);
  expect(deleteCalls).toBe(1);
  expect(replaceCalls).toBe(1);
});
