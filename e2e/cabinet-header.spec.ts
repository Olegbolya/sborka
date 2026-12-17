import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { seedProject } from './helpers/editor';

/* D-01 · у всех страниц кабинета одна шапка в виде лендинга; D-09 · в аккаунте виден тариф и остаток дней. */
const SHOTS = 'e2e/__screenshots__';

test.describe('D-01 · шапка кабинета', () => {
  test('D-01 · шапка с разделами (на телефоне каждый раздел виден целиком) на сборках, темах, тарифе и аккаунте; текущий раздел отмечен; переходы работают', async ({ page }, info) => {
    await loginAndOnboard(page, freshUser('Шапка кабинета'));
    mkdirSync(SHOTS, { recursive: true });
    const pages: Array<[string, string]> = [
      ['/cabinet/projects', 'cabinet-nav-projects'],
      ['/app/themes', 'cabinet-nav-themes'],
      ['/cabinet/media', 'cabinet-nav-media'],
      ['/cabinet/billing', 'cabinet-nav-billing'],
      ['/account', 'cabinet-nav-account'],
    ];
    for (const [path, current] of pages) {
      await page.goto(path);
      const header = page.getByTestId('cabinet-header');
      await expect(header).toBeVisible();
      await expect(header.getByRole('link', { name: 'Блоккер — на главную' })).toHaveAttribute('href', '/');
      for (const id of ['cabinet-nav-projects', 'cabinet-nav-themes', 'cabinet-nav-media', 'cabinet-nav-billing', 'cabinet-nav-account']) {
        // На телефоне разделы не прячутся (на лендинге — прячутся): из кабинета всегда есть куда перейти.
        await expect(page.getByTestId(id)).toBeVisible();
        // Ревью P11.7-3, М-7: подпись раздела видна целиком — ссылка внутри окна и текст не обрезан.
        const whole = await page.getByTestId(id).evaluate((a) => {
          const r = a.getBoundingClientRect();
          return r.left >= 0 && r.right <= window.innerWidth && a.scrollWidth <= a.clientWidth + 1;
        });
        expect(whole, `${id} виден целиком`).toBe(true);
        if (id === current) await expect(page.getByTestId(id)).toHaveAttribute('aria-current', 'page');
        else await expect(page.getByTestId(id)).not.toHaveAttribute('aria-current', 'page');
      }
      await page.screenshot({ path: `${SHOTS}/cabinet-header-${path.split('/').pop()}-${info.project.name}.png`, clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: 200 } });
    }
    await page.getByTestId('cabinet-nav-themes').click();
    await expect(page).toHaveURL(/\/app\/themes/);
    await page.getByTestId('cabinet-nav-account').click();
    await expect(page).toHaveURL(/\/account/);
  });

  test('D-09 · в аккаунте написан тариф: «Старт» без срока, пробный «Автор» — сколько дней осталось', async ({ page }, info) => {
    await loginAndOnboard(page, freshUser('Тариф в аккаунте'));
    await page.goto('/account');
    await expect(page.getByTestId('account-plan-title')).toHaveText('«Старт»');
    await expect(page.getByTestId('account-plan')).toContainText('бесплатный, без срока');
    const started = await page.request.post('/api/v1/billing/trial', { headers: { origin: new URL(page.url()).origin }, data: { planCode: 'AUTHOR' } });
    expect(started.status()).toBe(200);
    await page.reload();
    await expect(page.getByTestId('account-plan-title')).toHaveText('«Автор»');
    await expect(page.getByTestId('account-plan-days')).toHaveText('осталось 3 дня');
    await expect(page.getByTestId('account-plan')).toContainText('пробный период');
    await page.screenshot({ path: `${SHOTS}/account-plan-${info.project.name}.png`, fullPage: false });
  });

  test('D-01/D-11 · фильтры сборок не убирают выбор редактора в «Моём творчестве»', async ({ page }) => {
    await loginAndOnboard(page, freshUser('Творчество и фильтры'));
    const north = await seedProject(page, undefined, 'Север');
    const south = await seedProject(page, undefined, 'Юг');
    await page.goto('/cabinet/projects');
    const editors = page.getByRole('link', { name: 'Редактор', exact: true });
    await expect(editors).toHaveCount(2);

    const creative = page.getByRole('region', { name: 'Моё творчество' });
    await creative.getByRole('combobox', { name: 'Раздел' }).selectOption('elements');
    const editor = creative.getByRole('link', { name: 'Открыть редактор' });
    const project = creative.getByRole('combobox', { name: 'Сборка' });
    await project.selectOption(north.id);
    await expect(editor).toHaveAttribute('href', `/app/projects/${north.id}/edit`);

    await page.getByLabel('Поиск по названию', { exact: true }).fill('ЮГ');
    await expect(editors).toHaveCount(1);
    await expect(editors.first()).toHaveAttribute('href', `/app/projects/${south.id}/edit`);
    await expect(editor).toHaveAttribute('href', `/app/projects/${north.id}/edit`);

    await page.getByLabel('Фильтр по статусу').selectOption('PUBLISHED');
    await expect(editors).toHaveCount(0);
    await expect(page.getByText('Ничего не найдено', { exact: true })).toBeVisible();
    await expect(project).toHaveValue(north.id);
    await expect(editor).toHaveAttribute('href', `/app/projects/${north.id}/edit`);
  });

  test('D-01 · сортировка и предпросмотр, D-11 · темы в списке, поиск и переименование', async ({ page }, info) => {
    await loginAndOnboard(page, freshUser('Мои сборки'));
    const north = await seedProject(page, undefined, 'Север');
    const south = await seedProject(page, undefined, 'Юг');
    const origin = new URL(page.url()).origin;
    const theme = await page.request.post('/api/v1/themes', { headers: { origin }, data: { name: 'Северное сияние' } });
    expect(theme.ok(), await theme.text()).toBe(true);
    await page.goto('/cabinet/projects');
    const editors = page.getByRole('link', { name: 'Редактор', exact: true });
    await expect(editors.first()).toHaveAttribute('href', `/app/projects/${south.id}/edit`);
    await page.getByLabel('Сортировка сборок').selectOption('title');
    await expect(editors.first()).toHaveAttribute('href', `/app/projects/${north.id}/edit`);

    const collections = page.getByRole('region', { name: 'Моё творчество' });
    await collections.getByRole('searchbox').fill('СИЯНИЕ');
    await expect(collections.getByText('Северное сияние')).toBeVisible();
    await collections.getByRole('button', { name: 'Переименовать' }).click();
    await collections.getByLabel('Новое название').fill('Полярное сияние');
    await collections.getByRole('button', { name: 'Сохранить' }).click();
    await expect(collections.getByText('Полярное сияние')).toBeVisible();
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/cabinet-projects-creative-${info.project.name}.png`, fullPage: true });

    await page.getByRole('link', { name: 'Предпросмотр' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Предпросмотр' })).toBeVisible();
  });
});
