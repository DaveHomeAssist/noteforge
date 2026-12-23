// Q-006: Collections board view, against the production build. Covers dragging a
// card into another lane (and into the No value lane), Alt+Left/Alt+Right keyboard
// moves on a focused card, the drop-target highlight, frontmatter persistence and
// reload survival.
import { openSurface } from './support/surfaces.mjs';
import { expect, test } from './support/test.mjs';

async function seed(page) {
  return page.evaluate(async () => {
    const db = window.app.db;
    const parent = await db.createNote({
      title: 'DB | Q006',
      content:
        '---\nnoteforge_collection: true\ncollection_schema:\n  - name: Stage\n    type: status\n    options:\n      - Todo\n      - Doing\n      - Done\n  - name: Owner\n    type: text\n---\n',
    });
    const view = await db.createNote({
      title: 'Board',
      content: '---\nnoteforge_view: board\nview_group: Stage\n---\n',
      parentId: parent.id,
    });
    const rows = {};
    for (const [title, stage] of [
      ['Alpha', 'Todo'],
      ['Beta', 'Doing'],
      ['Gamma', null],
    ]) {
      const note = await db.createNote({
        title,
        content: '---\n' + (stage ? 'Stage: ' + stage + '\n' : '') + 'Owner: Team\n---\n',
        parentId: parent.id,
      });
      rows[title] = note.id;
    }
    await db.flush?.();
    return { collectionId: parent.id, viewId: view.id, rows, viewContent: view.content };
  });
}

async function openBoard(page) {
  await page.locator('.collections-nav__item', { hasText: 'DB | Q006' }).first().click();
  await page.locator('#collection-view .cv__toolbar').waitFor({ state: 'visible' });
  const item = page.locator('#collection-view .cv__index-item', { hasText: 'DB | Q006' });
  if (await item.count()) await item.click();
  const tab = page.locator('#collection-view .cv__tab', { hasText: 'Board' });
  if (await tab.count()) await tab.click();
  await page.locator('#collection-view .cv__board').waitFor({ state: 'visible' });
}

const lane = (page, title) =>
  page.$$eval('#collection-view .cv__group[data-group="' + title + '"] .cv__card', (els) =>
    els.map((e) => e.querySelector('.cv__card-title').textContent),
  );
const card = (page, title) => page.locator('#collection-view .cv__card', { hasText: title });
// Mouse-driven HTML5 drag (Playwright's dragTo is unreliable for native drags).
async function dragCard(page, source, target) {
  await target.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + 20, { steps: 5 });
  await page.mouse.move(to.x + Math.min(to.width / 2, 60), to.y + 12, { steps: 10 });
  await expect(target).toHaveClass(/cv__group--over/);
  await page.mouse.up();
}
const content = (page, id) => page.evaluate((id) => window.app.db.getNote(id).content, id);

test('collections board: drag and keyboard moves between lanes persist in frontmatter', async ({
  browser,
  runtimeErrors,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await openSurface(browser, { viewport: 1440, runtimeErrors });
  try {
    const ids = await seed(page);
    await openBoard(page);
    expect(await lane(page, 'Todo')).toEqual(['Alpha']);
    expect(await lane(page, 'Doing')).toEqual(['Beta']);
    expect(await lane(page, '__none__')).toEqual(['Gamma']);

    // Drag Alpha from Todo onto Doing: the lane highlights while hovered, then the move saves.
    await dragCard(page, card(page, 'Alpha'), page.locator('#collection-view .cv__group[data-group="Doing"]'));
    await expect.poll(() => lane(page, 'Doing')).toEqual(['Alpha', 'Beta']);
    expect(await lane(page, 'Todo')).toEqual([]);
    await expect(page.locator('#collection-view .cv__group--over')).toHaveCount(0);
    await expect.poll(() => content(page, ids.rows.Alpha)).toMatch(/Stage: Doing/);
    expect(await content(page, ids.rows.Alpha)).toMatch(/Owner: Team/);

    // Keyboard: focus Alpha and press Alt+Right -> Done, Alt+Right -> No value, Alt+Left -> Done.
    await card(page, 'Alpha').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => lane(page, 'Done')).toEqual(['Alpha']);
    await expect.poll(() => content(page, ids.rows.Alpha)).toMatch(/Stage: Done/);
    await expect(card(page, 'Alpha')).toBeFocused();
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => lane(page, '__none__')).toEqual(['Alpha', 'Gamma']);
    await expect.poll(() => content(page, ids.rows.Alpha)).not.toMatch(/Stage:/);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => lane(page, 'Done')).toEqual(['Alpha']);

    // Drag Beta onto the No value lane clears its Stage.
    await dragCard(page, card(page, 'Beta'), page.locator('#collection-view .cv__group[data-group="__none__"]'));
    await expect.poll(() => lane(page, '__none__')).toEqual(['Beta', 'Gamma']);
    await expect.poll(() => content(page, ids.rows.Beta)).not.toMatch(/Stage:/);

    // Reload: moves survive.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.app?.ready);
    await openBoard(page);
    expect(await lane(page, 'Done')).toEqual(['Alpha']);
    expect(await lane(page, '__none__')).toEqual(['Beta', 'Gamma']);
    expect(await lane(page, 'Todo')).toEqual([]);
  } finally {
    await context.close();
  }
});
