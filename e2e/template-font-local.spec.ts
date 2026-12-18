import { expect, test, type Locator } from '@playwright/test';
import { createDb } from '../packages/db/dist/index.js';
import { freshUser, loginAndOnboard } from './helpers/auth';
import { subscribeOwner } from './helpers/plan';
import { player } from './helpers/build';
import { collapsePanels, nextButton, openEditor, openTab, seedProject, serverDraft, stage, textBlock } from './helpers/editor';

const FONT = Buffer.from('d09GMgABAAAAAAFQAAoAAAAAA0QAAAEJAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAPAo4QgsIAAE2AiQDCAQgBYIWByAblQLIHgVuW0NdLiGlF/vEIHrFQ/xaezP/394dlqxuRC2ZVbyRJRZComQapAbZ8l7MG5Tm6x/KcN1tpQIMESrofbMdj3Dw5iMejniAuwsw6LJUsyyIgjTwLD3ZpqChCNKDPQheU/Ihfj2VyQy0f4UDbuULdLuU1icAoAWJgklFYFI1i0YVkvauo092738EAApokGgwBqiAEKWMvjxVkPFj5uDLIBBcf7D7I2f8M3j5hq9Ll4xNkqt5okgQ/JnIB7LZ1AUAIKAlB4o+QNLrOYKLOhSWvQ3ShFcUy55R7Vnc0VjEDY9u05VYahAbjXKthgLSWcU37Mqt/gPO5DaT2SAGZPXSTb7TdlwA', 'base64');

test('TPL-02 · реальный FontFace чужого экрана загружен на холсте и в предпросмотре без перезагрузки', async ({ page, browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL });
  try {
    const author = await ctx.newPage();
    await loginAndOnboard(author, freshUser('Автор шаблона шрифта'));
    const owner = await seedProject(author);
    await subscribeOwner(owner.id, 'AUTHOR');
    const upload = await author.request.post('/api/v1/fonts', {
      headers: { origin: new URL(author.url()).origin },
      multipart: { license: 'OWN_WORK', file: { name: 'fixture.woff2', mimeType: 'font/woff2', buffer: FONT } },
    });
    expect(upload.ok(), await upload.text()).toBe(true);
    const font = (await upload.json()) as { id: string; styles: Record<string, { mediaId: string }> };
    const source = await seedProject(author, (d) => void d.screens[0]!.blocks.push({
      ...textBlock('font_block', 'AAAA', 20, 40, 140, 60),
      style: { text: { font: { kind: 'font', id: font.id }, size: 32 } },
    }), 'Экран со шрифтом');
    const sourceScreen = (await serverDraft(author, source.id)).doc.screens[0]!.id;
    await openEditor(author, source.id);
    await author.getByTestId('tool-template-save').click();
    const templates = async () => ((await (await author.request.get('/api/v1/templates/mine')).json()) as { templates: { id: string }[] }).templates;
    await expect.poll(async () => (await templates()).length).toBe(1);
    const template = (await templates())[0]!;
    await loginAndOnboard(page, freshUser('Получатель шрифта'));
    const target = await seedProject(page, (d) => void d.screens[0]!.blocks.push(nextButton('font_next', 'К шаблону')));
    await openEditor(page, target.id);
    const db = createDb(process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test');
    try {
      await db.pool.query('update templates set is_system = true, published_at = now() where id = $1', [template.id]);
    } finally {
      await db.close();
    }
    let reloads = 0;
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) reloads++; });
    const loadedFont = page.waitForResponse((r) => r.request().resourceType() === 'font' && /\/api\/v1\/media\/[^/]+\/file$/.test(r.url()) && r.ok());
    await openTab(page, 'Шаблоны');
    await page.getByTestId(`template-screens-${template.id}`).click();
    await page.getByTestId(`template-screen-${sourceScreen}`).click();
    await expect.poll(async () => (await serverDraft(page, target.id)).doc.screens.length).toBe(2);
    const inserted = (await serverDraft(page, target.id)).doc.screens[1]!.blocks[0] as { id: string; style: { text: { font: { id: string } } } };
    expect(inserted.style.text.font.id).not.toBe(font.id);
    const family = `bk-font-${inserted.style.text.font.id}`;
    const response = await loadedFont;
    expect(response.url()).not.toContain(font.styles['400']!.mediaId);
    expect((await response.body()).subarray(0, 4).toString()).toBe('wOF2');
    const expectFont = async (root: Locator) => {
      const text = root.locator(`[data-block-id="${inserted.id}"]`).getByText('AAAA', { exact: true });
      await expect(text).toBeVisible();
      await expect.poll(() => text.evaluate((el, name) => {
        let loaded = false;
        document.fonts.forEach((face) => { if (face.family === name && face.status === 'loaded') loaded = true; });
        return { matched: getComputedStyle(el).fontFamily.split(',')[0]?.replaceAll('"', '').trim() === name, loaded };
      }, family)).toEqual({ matched: true, loaded: true });
    };
    await collapsePanels(page);
    await expectFont(stage(page));
    const g = await player(page);
    await g.frame.getByRole('button', { name: 'К шаблону' }).click();
    await expectFont(g.frame);
    expect(reloads).toBe(0);
  } finally {
    await ctx.close();
  }
});
