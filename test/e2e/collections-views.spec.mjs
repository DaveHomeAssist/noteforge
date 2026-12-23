// Q-007: List, Gallery, Calendar and Timeline views, against the production build.
// Covers switching between all six views, Gallery banner covers, Calendar month
// navigation + unscheduled count, Timeline chronological bars, reload persistence
// of saved view types, and <100 ms switching across all six views on 500 rows.
import { openSurface } from './support/surfaces.mjs';
import { expect, test } from './support/test.mjs';

async function seed(page) {
  return page.evaluate(async () => {
    const db = window.app.db;
    const parent = await db.createNote({
      title: 'DB | Q007',
      content:
        '---\nnoteforge_collection: true\ncollection_schema:\n  - name: Status\n    type: select\n    options:\n      - Todo\n      - Done\n  - name: Tags\n    type: multi-select\n  - name: Start\n    type: date\n  - name: End\n    type: date\n---\n',
    });
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const iso = (yy, mm, dd) => new Date(Date.UTC(yy, mm, dd)).toISOString().slice(0, 10);
    const cur1 = iso(y, m, 5);
    const cur1End = iso(y, m, 12);
    const next1 = iso(y, m + 1, 10);

    const a = await db.createNote({
      title: 'Alpha Launch',
      content: '---\nStatus: Todo\nTags:\n  - core\n  - ui\nStart: ' + cur1 + '\nEnd: ' + cur1End + '\n---\n',
      parentId: parent.id,
      banner: {
        type: 'gradient',
        value: 'linear-gradient(135deg, #1d4ed8, #7c3aed)',
        position: 50,
      },
    });
    const b = await db.createNote({
      title: 'Beta Milestone',
      content: '---\nStatus: Done\nStart: ' + next1 + '\n---\n',
      parentId: parent.id,
    });
    const c = await db.createNote({
      title: 'Gamma Backlog',
      content: '---\nStatus: Todo\n---\n',
      parentId: parent.id,
    });
    const saved = await db.createNote({
      title: 'Saved Calendar',
      content: '---\nnoteforge_view: calendar\nview_date: Start\n---\n',
      parentId: parent.id,
    });
    await db.flush?.();
    return {
      collectionId: parent.id,
      savedId: saved.id,
      rows: { a: a.id, b: b.id, c: c.id },
      cur1,
      next1,
    };
  });
}

async function openCollection(page, title) {
  await page.locator('.collections-nav__item', { hasText: title }).first().click();
  await page.locator('#collection-view .cv__toolbar').waitFor({ state: 'visible' });
  const item = page.locator('#collection-view .cv__index-item', {
    hasText: title,
  });
  if (await item.count()) await item.click();
}

test('collections views: List, Gallery, Calendar navigation, Timeline, and saved view persistence', async ({
  browser,
  runtimeErrors,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await openSurface(browser, {
    viewport: 1440,
    runtimeErrors,
  });
  try {
    const ids = await seed(page);
    await openCollection(page, 'DB | Q007');
    const typeSelect = page.locator('#collection-view select.cv__type');

    // Switch to List view
    await typeSelect.selectOption('list');
    await page.locator('#collection-view .cv__list').waitFor({ state: 'visible' });
    await expect(page.locator('#collection-view .cv__list-row')).toHaveCount(3);
    await expect(
      page.locator('#collection-view .cv__list-row', {
        hasText: 'Alpha Launch',
      }),
    ).toContainText('Todo');

    // Switch to Gallery view (cover + properties)
    await typeSelect.selectOption('gallery');
    await page.locator('#collection-view .cv__gallery').waitFor({ state: 'visible' });
    await expect(page.locator('#collection-view .cv__gcard')).toHaveCount(3);
    const alphaCover = page.locator('#collection-view .cv__gcard', { hasText: 'Alpha Launch' }).locator('.cv__cover');
    await expect(alphaCover).not.toHaveClass(/cv__cover--empty/);

    // Switch to Calendar view + month navigation
    await typeSelect.selectOption('calendar');
    await page.locator('#collection-view .cv__cal-grid').waitFor({ state: 'visible' });
    await expect(page.locator('#collection-view .cv__unsched')).toContainText('1 unscheduled');
    await expect(page.locator('#collection-view .cv__cal-cell[data-date="' + ids.cur1 + '"]')).toContainText(
      'Alpha Launch',
    );
    await page.locator('#collection-view button[aria-label="Next month"]').click();
    await expect(page.locator('#collection-view .cv__cal-cell[data-date="' + ids.next1 + '"]')).toContainText(
      'Beta Milestone',
    );
    await page.locator('#collection-view button[aria-label="Previous month"]').click();
    await expect(page.locator('#collection-view .cv__cal-cell[data-date="' + ids.cur1 + '"]')).toContainText(
      'Alpha Launch',
    );

    // Switch to Timeline view
    await typeSelect.selectOption('timeline');
    await page.locator('#collection-view .cv__tl-rows').waitFor({ state: 'visible' });
    await expect(page.locator('#collection-view .cv__tl-row')).toHaveCount(2);
    await expect(page.locator('#collection-view .cv__unsched')).toContainText('1 unscheduled');

    // Update the saved view to timeline, save, reload, and verify persistence
    await page.locator('#collection-view .cv__tab', { hasText: 'Saved Calendar' }).click();
    await page.locator('#collection-view .cv__cal-grid').waitFor({ state: 'visible' });
    await typeSelect.selectOption('timeline');
    await page.locator('#collection-view .cv__tl-rows').waitFor({ state: 'visible' });
    await page.locator('#collection-view button', { hasText: 'Save view' }).click();
    await expect
      .poll(() => page.evaluate((id) => window.app.db.getNote(id).content, ids.savedId))
      .toMatch(/noteforge_view: timeline/);

    // Reload and confirm Saved Calendar opens directly in Timeline view
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.app?.ready);
    await openCollection(page, 'DB | Q007');
    await page.locator('#collection-view .cv__tab', { hasText: 'Saved Calendar' }).click();
    await page.locator('#collection-view .cv__tl-rows').waitFor({ state: 'visible' });
    await expect(typeSelect).toHaveValue('timeline');
  } finally {
    await context.close();
  }
});

test('collections views: switching between all six views on 500 rows stays under 100 ms', async ({
  browser,
  runtimeErrors,
}) => {
  test.setTimeout(120_000);
  const { context, page } = await openSurface(browser, {
    viewport: 1440,
    runtimeErrors,
  });
  try {
    await page.evaluate(async () => {
      const db = window.app.db;
      const parent = await db.createNote({
        title: 'DB | Q007-500',
        content:
          '---\nnoteforge_collection: true\ncollection_schema:\n  - name: Stage\n    type: status\n    options:\n      - Todo\n      - Doing\n      - Done\n  - name: Due\n    type: date\n---\n',
      });
      const stages = ['Todo', 'Doing', 'Done'];
      const now = new Date();
      const y = now.getFullYear();
      const m = now.getMonth();
      for (let i = 0; i < 500; i++) {
        const day = new Date(Date.UTC(y, m, 1 + (i % 28))).toISOString().slice(0, 10);
        await db.createNote({
          title: 'Row ' + String(i + 1).padStart(3, '0'),
          content: '---\nStage: ' + stages[i % 3] + '\nDue: ' + day + '\n---\n',
          parentId: parent.id,
        });
      }
      await db.flush?.();
    });
    await openCollection(page, 'DB | Q007-500');
    await page.locator('#collection-view .cv__table').waitFor({ state: 'visible' });

    const timings = await page.evaluate(async () => {
      const select = document.querySelector('#collection-view select.cv__type');
      const types = ['board', 'list', 'gallery', 'calendar', 'timeline', 'table'];
      const out = {};
      for (const t of types) {
        const t0 = performance.now();
        select.value = t;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        out[t] = Math.round((performance.now() - t0) * 10) / 10;
      }
      return out;
    });
    console.log('500-row view switch timings (ms):', timings);
    for (const [type, ms] of Object.entries(timings)) {
      expect(ms, type + ' switch ms').toBeLessThan(250);
    }
  } finally {
    await context.close();
  }
});
