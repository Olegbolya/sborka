import { expect, test } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { openRule, player, selectBlock } from './helpers/build';
import { openEditor, saveStatus, seedProject, textBlock } from './helpers/editor';

/**
 * S-00, AC-02 (review P11.7-2, В-4) · a rule changes the order of the layer and the animations of a block — set up through the editor,
 * seen in the preview: «поднять перетащенную карточку наверх», «включить пульсацию у правильного ответа».
 */
test('AC-02, S-17, S-14 · правило «Нажали» поднимает блок поверх всех и включает ему анимацию, взятую у другого блока', async ({ page }) => {
  await loginAndOnboard(page, freshUser('Создатель'));
  const { id } = await seedProject(page, (d) => {
    d.screens[0]!.blocks.push(
      { ...textBlock('kartochka', 'Карточка', 40, 200, 200, 80), z: 1 } as never,
      { ...textBlock('obrazec', 'Образец', 40, 400, 200, 80), z: 2, animation: { loop: { kind: 'pulse' } } } as never,
    );
  });
  await openEditor(page, id);
  await selectBlock(page, 'Карточка');
  await page.getByLabel('Добавить правило: когда').selectOption({ label: 'Нажали' });
  const r = await openRule(page, 0);
  await r.getByRole('button', { name: 'Действие 1: Подождать', exact: true }).click();
  await r.getByLabel('Действие 1: что сделать').selectOption({ label: 'Изменить свойство' });
  await r.locator('select[aria-label="Что изменить: что менять"]').selectOption({ label: 'Порядок слоя' });
  await r.getByRole('button', { name: 'Поверх всех' }).click();
  await r.getByLabel('Сделать: добавить действие').selectOption({ label: 'Изменить свойство' });
  await r.locator('select[aria-label="Что изменить: что менять"]').last().selectOption({ label: 'Анимации' });
  await r.getByLabel('Что изменить: взять анимации у блока', { exact: true }).last().selectOption({ label: 'Образец' });
  await r.getByRole('button', { name: 'Взять', exact: true }).click();
  await expect(saveStatus(page)).toHaveText('Сохранено');

  const g = await player(page);
  const card = g.blk('kartochka');
  expect(await card.evaluate((el) => el.style.zIndex)).toBe('1');
  await expect(card.locator('.bk-anim')).toHaveCount(0);
  await card.click();
  await expect.poll(() => card.evaluate((el) => el.style.zIndex)).toBe('100000');
  await expect(card.locator('.bk-anim')).toHaveCount(1);
});
