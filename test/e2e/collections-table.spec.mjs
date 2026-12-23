// Q-005: Collections table view depth, against the production build. Covers
// interactive column resize, column reorder (drag and keyboard), inline cell
// editing into NFM frontmatter, and virtualized scrolling of a 500-row collection.
import { openSurface } from './support/surfaces.mjs';
import { expect, test } from './support/test.mjs';

async function seed(page, rowCount) {
  return page.evaluate(async (count) => {
    const db = window.app.db;
    const parent = await db.createNote({
      title: 'DB | Q005',
      content:
        '---\nnoteforge_collection: true\ncollection_schema:\n  - name: Status\n    type: select\n    options:\n      - Open\n      - Done\n  - name: Owner\n    type: text\n  - name: Score\n    type: number\n---\n',
    });
    const view = await db.createNote({
      title: 'Table',
      content: '---\nnoteforge_view: table\n---\n',
      parentId: parent.id,
    });
    for (let i = 0; i < count; i++)
      await db.createNote({
        title: 'Row ' + String(i).padStart(3, '0'),
        content:
          '---\nStatus: ' + (i % 2 ? 'Done' : 'Open') + '\nOwner: Owner ' + (i % 7) + '\nScore: ' + i + '\n---\n',
        parentId: parent.id,
      });
    await db.flush?.();
    return { collectionId: parent.id, viewId: view.id };
  }, rowCount);
}

async function openTable(page, ids) {
  await page.locator('.collections-nav__item', { hasText: 'DB | Q005' }).first().click();
  await page.locator('#collection-view .cv__table').waitFor({ state: 'visible' });
  const item = page.locator('#collection-view .cv__index-item', { hasText: 'DB | Q005' });
  if (await item.count()) await item.click();
  await page.locator('#collection-view .cv__tab', { hasText: 'Table' }).click();
  await page.locator('#collection-view .cv__table').waitFor({ state: 'visible' });
  return ids;
}

const heads = (page) => page.$$eval('#collection-view th[data-head]', (els) => els.map((e) => e.dataset.head));

test('collections table: resize, reorder, inline edit and 500-row virtual scroll', async ({
  browser,
  runtimeErrors,
}) => {
  test.setTimeout(180_000);
  const { context, page } = await openSurface(browser, { viewport: 1440, runtimeErrors });
  try {
    const ids = await seed(page, 500);
    await openTable(page, ids);
    const table = page.locator('#collection-view .cv__table');

    // Virtualized: 500 rows, only a window is in the DOM.
    await expect(page.locator('#collection-view .cv__scroll')).toHaveAttribute('data-virtual', '500');
    await expect.poll(() => page.locator('#collection-view tbody tr[data-row]').count()).toBeLessThan(120);
    const firstTop = await page.locator('#collection-view tbody tr[data-row]').first().getAttribute('data-row');
    await page.locator('#collection-view .cv__scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => page.locator('#collection-view tbody tr[data-row]').last().textContent())
      .toContain('Row 499');
    expect(await page.locator('#collection-view tbody tr[data-row]').count()).toBeLessThan(120);
    expect(await page.locator('#collection-view tbody tr[data-row]').first().getAttribute('data-row')).not.toBe(
      firstTop,
    );
    await page.locator('#collection-view .cv__scroll').evaluate((el) => {
      el.scrollTop = 0;
    });

    // Resize Owner by dragging its handle 80 px to the right.
    expect(await heads(page)).toEqual(['Title', 'Status', 'Owner', 'Score']);
    const handle = page.locator('#collection-view .cv__resize[aria-label="Resize Owner column"]');
    const box = await handle.boundingBox();
    const ownerWidth = () =>
      page.locator('#collection-view th[data-head="Owner"]').evaluate((el) => el.getBoundingClientRect().width);
    const before = await ownerWidth();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(ownerWidth).toBeGreaterThan(before + 60);
    const resized = await ownerWidth();

    // Keyboard reorder: Score left past Owner.
    await page.locator('#collection-view th[data-head="Score"] .cv__sort').focus();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => heads(page)).toEqual(['Title', 'Status', 'Score', 'Owner']);

    // Drag reorder: Owner onto Status puts Owner before Status.
    await page
      .locator('#collection-view th[data-head="Owner"]')
      .dragTo(page.locator('#collection-view th[data-head="Status"]'));
    await expect.poll(() => heads(page)).toEqual(['Title', 'Owner', 'Status', 'Score']);

    // Save the view and check the saved view note carries order and widths.
    await page.locator('#collection-view button', { hasText: 'Save view' }).click();
    await expect(page.locator('#collection-view [role="status"]')).toContainText('Saved view');
    const saved = await page.evaluate((id) => window.app.db.getNote(id).content, ids.viewId);
    expect(saved).toMatch(/view_columns:\n\s+- Title\n\s+- Owner\n\s+- Status\n\s+- Score/);
    expect(saved).toMatch(/view_column_widths:/);
    // The saved width is the width the drag set on the column; compare against that
    // (a rendered header can differ from it by table layout and borders).
    const colWidth = await page
      .locator('#collection-view colgroup col[data-col="Owner"]')
      .evaluate((el) => Number.parseFloat(el.style.width));
    const savedWidth = Number(saved.match(/view_column_widths:[\s\S]*?\n\s+Owner: (\d+)/)?.[1]);
    expect(savedWidth).toBe(colWidth);
    expect(Math.abs(savedWidth - resized)).toBeLessThan(8);

    // Reload: saved order and width survive.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.app?.ready);
    await openTable(page, ids);
    await expect.poll(() => heads(page)).toEqual(['Title', 'Owner', 'Status', 'Score']);
    await expect.poll(ownerWidth).toBeGreaterThan(before + 60);

    // Inline edit writes the row's NFM frontmatter.
    const cell = page.locator('#collection-view tbody tr[data-row]').first().locator('td[data-col="Owner"]');
    const rowId = await cell.locator('xpath=ancestor::tr').getAttribute('data-row');
    await cell.click();
    const editor = page.locator('#collection-view .cv__editor');
    await editor.fill('Edited Owner');
    await editor.press('Enter');
    await expect
      .poll(() => page.evaluate((id) => window.app.db.getNote(id).content, rowId))
      .toMatch(/Owner: Edited Owner/);
    await expect(table).toBeVisible();
  } finally {
    await context.close();
  }
});
