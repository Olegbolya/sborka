import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { adminLogin } from './helpers/auth';

/** Свой администратор на проект Playwright (scripts/e2e-api.sh): чужие заняты другими спецификациями, второй вход под ними не пройдёт. */
const dataAdminId = (info: { project: { name: string } }): string => (info.project.name.startsWith('mobile') ? '700000000044' : '700000000043');

/* P8.5 · карточка запроса о данных в админке: поиск человека по контакту. Совпадения проверяет API-тест, здесь — интерфейс. */
test.describe('P8.5 · AD-04 · запросы о данных и заявления правообладателей в админке', () => {
  test('P8.5 · AD-04 · поиск по контакту в запросе о данных; уточнение заявления правообладателя', async ({ page }, info) => {
    const contact = `nikto-${Date.now()}@example.ru`;
    await adminLogin(page, { id: dataAdminId(info), name: 'Администратор Д' });
    const sent = await page.request.post('/api/v1/legal/requests/data', {
      data: { kind: 'ACCESS', contact, details: 'Какие данные обо мне у вас хранятся', consent: true },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(sent.status()).toBe(201);
    await page.goto('/admin/legal');
    const card = page.getByTestId('data-request').filter({ hasText: contact });
    await card.getByRole('button', { name: 'Найти человека по контакту' }).click();
    await expect(card).toContainText('По этому контакту никого не найдено');
    mkdirSync('e2e/__screenshots__', { recursive: true });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `e2e/__screenshots__/admin-data-request-${info.project.name}.png` });

    // AD-04 · P8.0 · the same administrator (a second sign-in would meet the set-up 2FA): a copyright claim — clarification,
    // waiting for the holder, «Уточнения получены» restarts the 24 hours (149-ФЗ ст. 15.7 ч. 4–6).
    const name = `Правообладатель ${Date.now()}`;
    const claim = await page.request.post('/api/v1/legal/requests/copyright', {
      data: { claimantKind: 'ORG', name, address: 'г. Москва, ул. Примерная, д. 1', email: 'prava@example.ru', objectDescription: 'Фотография обложки', urls: ['https://blokker.ru/s/nesushchestvuet'], hasRights: true, noPermission: true, pdConsent: true },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(claim.status()).toBe(201);
    await page.goto('/admin/legal');
    const claimCard = page.getByTestId('claim').filter({ hasText: name });
    await claimCard.getByRole('button', { name: 'Запросить уточнение (один раз)' }).click();
    await expect(claimCard).toContainText('ждём уточнений от заявителя');
    await expect(claimCard.getByRole('button', { name: 'Запросить уточнение (один раз)' })).toHaveCount(0);
    await claimCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `e2e/__screenshots__/admin-claim-clarify-${info.project.name}.png` });
    await claimCard.getByRole('button', { name: 'Уточнения получены' }).click();
    await expect(claimCard).not.toContainText('ждём уточнений от заявителя');
    await expect(claimCard).toContainText(/осталось (23|24) ч/);
  });
});
