import { expect, test, type Locator, type Page } from '@playwright/test';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { createBlock } from '../packages/schema/dist/index.js';
import { collapsePanels, ensurePanel, openEditor, openTab, saveStatus, seedProject, serverDraft } from './helpers/editor';

/**
 * E-21 · Перо, карандаш, редактирование узлов.
 * Acceptance: pen draws closed shape with 6 nodes, node edit, fill + stroke.
 */
/** A group of the right panel, opened. */
const section = async (page: Page, id: string): Promise<Locator> => {
  const s = page.locator(`[data-section="${id}"]`);
  await s.scrollIntoViewIfNeeded();
  if ((await s.getAttribute('open')) === null) await s.locator('summary').click();
  return s;
};

test.describe('E-21 · Перо и редактирование узлов', () => {
  // Тест идёт около 25 с на быстрой машине; на своём раннере (ADR-188) с запасом.
  test.describe.configure({ timeout: 90_000 });
  test.beforeEach(async ({ page }) => {
    await loginAndOnboard(page, freshUser('Автор'));
  });

  test('E-21 · перо — замкнутая форма из 6 узлов, редактирование узла, заливка, обводка', async ({ page }) => {
    const { id } = await seedProject(page, undefined, 'Тест пера');
    await openEditor(page, id);

    // Click the pen tool
    await page.getByTestId('tool-pen').click();
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');
    // Подсказка пустого экрана с кнопкой «+ Текст» лежит поверх холста: при рисовании её нет, иначе узел пера мог бы попасть на кнопку и добавить лишний блок.
    await expect(page.getByTestId('empty-screen-hint')).toHaveCount(0);

    await collapsePanels(page);
    const stage = page.getByTestId('stage');
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();

    // Click 6 anchor nodes on the stage
    const nodes = [
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.1 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.6 },
      { x: 0.5, y: 0.7 },
      { x: 0.2, y: 0.6 },
    ];
    for (const { x, y } of nodes) {
      // Шторка «Свойства» может раскрыться между кликами (на медленной машине позже) и закрыть холст — каждый раз проверяем.
      await collapsePanels(page);
      await stage.click({ position: { x: stageBox!.width * x, y: stageBox!.height * y } });
    }

    // Enter closes the contour: one shape block appears with a closed path of exactly 6 nodes
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pen-overlay')).toHaveCount(0);
    await expect(page.getByTestId('selection-box')).toBeVisible();
    const shapeOf = async () => {
      await expect(saveStatus(page)).toHaveText('Сохранено');
      const blocks = (await serverDraft(page, id)).doc.screens[0]!.blocks as Array<{ type: string; style: { shape: { kind: string; d: string; closed: boolean }; fills?: unknown[]; stroke?: { width?: number } } }>;
      expect(blocks).toHaveLength(1);
      expect(blocks[0]!.type).toBe('shape');
      return blocks[0]!.style;
    };
    const drawn = await shapeOf();
    expect(drawn.shape.kind).toBe('path');
    expect(drawn.shape.closed).toBe(true);
    const nodeCount = (d: string) => (d.match(/[MLC]/gi) ?? []).length;
    expect(nodeCount(drawn.shape.d)).toBe(6);

    // На телефоне шторка свойств закрывает часть холста: человек сначала сворачивает её, потом нажимает на фигуру.
    await collapsePanels(page);
    // A double click on the shape enters node editing; dragging node 3 changes the contour but keeps 6 nodes
    const selBounds = (await page.getByTestId('selection-box').boundingBox())!;
    await page.mouse.dblclick(selBounds.x + selBounds.width / 2, selBounds.y + selBounds.height / 2);
    await expect(page.getByTestId('node-editor')).toBeVisible();
    await page.getByTestId('node-3').scrollIntoViewIfNeeded();
    const node0 = (await page.getByTestId('node-3').boundingBox())!;
    await page.mouse.move(node0.x + node0.width / 2, node0.y + node0.height / 2);
    await page.mouse.down();
    await page.mouse.move(node0.x + node0.width / 2 + 24, node0.y + node0.height / 2 + 12, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('node-editor')).toHaveCount(0);
    await expect.poll(async () => ((await serverDraft(page, id)).doc.screens[0]!.blocks[0] as { style: { shape: { d: string } } }).style.shape.d, { timeout: 15_000 }).not.toBe(drawn.shape.d);
    const edited = await shapeOf();
    expect(nodeCount(edited.shape.d)).toBe(6);

    // Fill and stroke are set in the inspector and land in the document
    await page.getByTestId('tool-select').click();
    // Escape leaves node editing and drops the selection: the shape is picked again in the layers
    await openTab(page, 'Слои');
    await page.getByRole('list', { name: 'Слои' }).getByRole('button', { name: createBlock('shape').name, exact: true }).click();
    await ensurePanel(page, 'right');
    await openTab(page, 'Оформление');
    const fills = await section(page, 'fills');
    await fills.getByRole('button', { name: 'Добавить' }).click();
    await fills.getByLabel('Цвет: источник').selectOption('hex');
    await fills.getByLabel('Цвет: HEX').fill('#00aa55');
    const stroke = await section(page, 'stroke');
    const width = stroke.getByLabel('Толщина', { exact: true });
    await width.fill('4');
    await expect(width).toHaveValue('4');
    const styled = await shapeOf();
    expect(JSON.stringify(styled.fills)).toContain('#00aa55');
    expect(styled.stroke?.width).toBe(4);
    expect(styled.shape.d).toBe(edited.shape.d);
  });

  test('E-21 · карандаш сглаживает штрих кривыми C; слишком длинный штрих — сообщение по-русски, а не молчаливая потеря (ревью P11.7-2, М-8)', async ({ page }) => {
    const { id } = await seedProject(page, undefined, 'Тест карандаша');
    await openEditor(page, id);
    await page.getByTestId('tool-pencil').click();
    await expect(page.getByTestId('tool-pencil')).toHaveAttribute('aria-pressed', 'true');
    await collapsePanels(page);
    const stage = page.getByTestId('stage');
    const box = (await stage.boundingBox())!;
    const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // A wave: the stroke becomes an open contour of cubic curves, with no straight pieces.
    let p = at(0.15, 0.3);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    for (let i = 1; i <= 40; i++) {
      p = at(0.15 + (0.7 * i) / 40, 0.3 + 0.08 * Math.sin((i / 40) * Math.PI * 3));
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
    await expect(page.getByTestId('pencil-overlay')).toHaveCount(0);
    await expect(saveStatus(page)).toHaveText('Сохранено');
    const blocks = (await serverDraft(page, id)).doc.screens[0]!.blocks as Array<{ type: string; style: { shape: { kind: string; d: string; closed: boolean } } }>;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.style.shape).toMatchObject({ kind: 'path', closed: false });
    const d = blocks[0]!.style.shape.d;
    expect(d).toMatch(/^M[^A-Z]*C/);
    expect((d.match(/C/g) ?? []).length).toBeGreaterThan(3);
    expect(d).not.toMatch(/L/);

    // A long zigzag over the screen: the contour would exceed the limit — the editor says so in Russian and adds nothing.
    await page.getByTestId('tool-pencil').click();
    await collapsePanels(page);
    p = at(0.05, 0.5);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    // 1 200 steps of a real mouse take longer than the test on a slow CI machine: the moves of the pressed pointer are sent
    // inside the page (the pencil listens to pointermove on the stage), the press and the release stay real.
    const zigzag = Array.from({ length: 1200 }, (_, k) => at(0.05 + (0.9 * (k + 1)) / 1200, k % 2 ? 0.8 : 0.2));
    await stage.evaluate((el, points) => {
      for (const q of points) el.dispatchEvent(new PointerEvent('pointermove', { clientX: q.x, clientY: q.y, pointerId: 1, pointerType: 'mouse', buttons: 1, bubbles: true }));
    }, zigzag);
    await page.mouse.up();
    await expect(page.getByTestId('editor-message')).toHaveText(/Штрих слишком длинный/);
    await expect(page.getByTestId('editor-message')).toHaveAttribute('role', 'alert');
    await expect(saveStatus(page)).toHaveText('Сохранено');
    expect((await serverDraft(page, id)).doc.screens[0]!.blocks).toHaveLength(1);
  });
});
