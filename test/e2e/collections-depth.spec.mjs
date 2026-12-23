// Q-008, Q-009, Q-010, Q-011 and Q-016 against the production build.
import { readFile } from 'node:fs/promises';
import { openCollection, seedEquipment, waitForNav } from './support/collections.mjs';
import { openSurface } from './support/surfaces.mjs';
import { expect, test } from './support/test.mjs';

const content = (page, title) => page.evaluate((t) => window.app.db.resolveTitle(t)?.content ?? null, title);
const cell = (page, id, column) => page.locator(`#collection-view [data-row="${id}"] [data-col="${column}"]`).first();
const status = (page) => page.locator('#collection-view .cv__footer [role="status"]');

async function boot(browser, runtimeErrors, viewport = 1440) {
  const { context, page } = await openSurface(browser, { viewport, runtimeErrors });
  const ids = await seedEquipment(page);
  await waitForNav(page, 'Equipment');
  return { context, page, ids };
}
async function reload(page) {
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.app?.ready);
  await waitForNav(page, 'Equipment');
}

test('a saved view keeps grouping, hidden properties, filters and its template through reload and JSON export', async ({
  browser,
  runtimeErrors,
}) => {
  const { context, page } = await boot(browser, runtimeErrors);
  try {
    await openCollection(page, 'Equipment');
    await page.locator('[data-k="filters"]').click();
    await page.locator('[data-k="group"]').selectOption('Status');
    await expect(page.locator('.cv__group-row')).toHaveCount(4);
    await page.locator('[data-k="group-Ready"]').click();
    await expect(page.locator('#collection-view tr[data-row]')).toHaveCount(3);

    // Any of: price above 10,000, or status Repair.
    await page.getByRole('button', { name: '+ Group' }).click();
    const first = page.locator('[data-filter="0-0"]');
    await first.getByLabel('Filter property').selectOption('Unit price');
    await page.locator('[data-filter="0-0"]').getByLabel('Filter condition').selectOption('gt');
    await page.locator('[data-filter="0-0"]').getByLabel('Filter value').fill('10000');
    await page.locator('[data-filter="0-0"]').getByLabel('Filter value').press('Tab');
    await page.locator('[data-filter="0-1"]').getByLabel('Filter property').selectOption('Status');
    await page.locator('[data-filter="0-1"]').getByLabel('Filter value').fill('Repair');
    await page.locator('[data-filter="0-1"]').getByLabel('Filter value').press('Tab');
    await expect(page.locator('#collection-view tr[data-row]')).toHaveCount(2);

    await page.locator('[data-k="menu-properties"]').click();
    await page.locator('[data-k="show-Tested"]').uncheck();
    await expect(page.locator('th[data-head="Tested"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('[data-k="menu-templates"]').click();
    await page.getByRole('button', { name: 'Use New camera for new rows in this view' }).click();
    await page.keyboard.press('Escape');

    await page.locator('[data-k="save"]').click();
    await page.locator('.cv-dialog input').fill('Costly or broken');
    await page.locator('.cv-dialog input').press('Enter');
    await expect(status(page)).toContainText('Saved view Costly or broken');
    const saved = await content(page, 'Costly or broken');
    for (const part of [
      'view_group: Status',
      'view_hidden:',
      'Tested',
      'any:',
      'op: gt',
      'view_collapsed:',
      'view_template:',
    ])
      expect(saved).toContain(part);

    const shows = async () => {
      await page.locator('.cv__tab', { hasText: 'Costly or broken' }).click();
      await expect(page.locator('#collection-view tr[data-row]')).toHaveCount(2);
      await expect(page.locator('th[data-head="Tested"]')).toHaveCount(0);
      await expect(page.locator('[data-k="group-Ready"]')).toHaveAttribute('aria-expanded', 'false');
    };
    await reload(page);
    await openCollection(page, 'Equipment');
    await shows();

    // A new row in this view starts from its template.
    await page.locator('[data-k="new"]').click();
    await expect.poll(() => content(page, 'Untitled')).toContain('Check the lens.');
    expect(await content(page, 'Untitled')).toMatch(/Status: Repair/);
    expect(await content(page, 'Untitled')).not.toMatch(/noteforge_template/);

    // Export everything, then import it into an empty profile.
    const waiting = page.waitForEvent('download');
    await page.evaluate(() => document.getElementById('export-btn').click());
    const file = await (await waiting).path();
    const other = await openSurface(browser, { viewport: 1440, runtimeErrors });
    try {
      const chooser = other.page.waitForEvent('filechooser');
      await other.page.evaluate(() => document.getElementById('import-btn').click());
      await (await chooser).setFiles({
        name: 'export.json',
        mimeType: 'application/json',
        buffer: await readFile(file),
      });
      await waitForNav(other.page, 'Equipment');
      expect(await content(other.page, 'Costly or broken')).toBe(saved);
      // The welcome notes are in both profiles, so the import reports their repeated titles.
      await other.page.getByRole('heading', { name: 'Link integrity report' }).waitFor();
      await other.page.keyboard.press('Escape');
      await openCollection(other.page, 'Equipment');
      await other.page.locator('.cv__tab', { hasText: 'Costly or broken' }).click();
      await expect(other.page.locator('#collection-view tr[data-row]').first()).toBeVisible();
      await expect(other.page.locator('th[data-head="Tested"]')).toHaveCount(0);
    } finally {
      await other.context.close();
    }
  } finally {
    await context.close();
  }
});

test('relations, rollups and formulas follow an edit with no refresh, and a property can be added and renamed', async ({
  browser,
  runtimeErrors,
}) => {
  const { context, page, ids } = await boot(browser, runtimeErrors);
  try {
    const rack = (title) => page.locator('#collection-view tr[data-row]', { hasText: title });
    await openCollection(page, 'Racks');
    await expect(rack('FOH rack').locator('[data-col="Total value"]')).toHaveText('13900');

    await openCollection(page, 'Equipment');
    await cell(page, ids.rows['Mixer desk'], 'Quantity').click();
    await page.locator('.cv__editor').fill('2');
    await page.locator('.cv__editor').press('Enter');
    await expect(cell(page, ids.rows['Mixer desk'], 'Value')).toHaveText('16400');
    await expect(cell(page, ids.rows['Mixer desk'], 'Quantity')).toBeFocused();

    await cell(page, ids.rows['Cable trunk'], 'Rack').click();
    await page.locator('.cv-pick').getByLabel('FOH rack').check();
    await page.locator('.cv-dialog button[type="submit"]').click();
    await expect(cell(page, ids.rows['Cable trunk'], 'Rack')).toHaveText('FOH rack');

    await openCollection(page, 'Racks');
    await expect(rack('FOH rack').locator('[data-col="Total value"]')).toHaveText('23780');

    // A formula with a mistake says what is wrong and stays open.
    await openCollection(page, 'Equipment');
    await page.locator('[data-k="menu-properties"]').click();
    await page.getByRole('button', { name: '+ New property' }).click();
    const dialog = page.locator('.cv-dialog');
    await dialog.locator('input').first().fill('Tax');
    await dialog.locator('select').first().selectOption('formula');
    await dialog.locator('textarea').fill('Value * Rate');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog.locator('.cv-dialog__status')).toHaveText('No property is called Rate.');
    await dialog.locator('textarea').fill('round(Value * 0.1)');
    await dialog.locator('button[type="submit"]').click();
    await expect(cell(page, ids.rows['Mixer desk'], 'Tax')).toHaveText('1640');

    // Renaming a property carries the formulas that read it.
    await page.locator('[data-k="menu-properties"]').click();
    await page.getByRole('button', { name: 'Edit Quantity' }).click();
    await dialog.locator('input').first().fill('Count');
    await dialog.locator('button[type="submit"]').click();
    await expect(cell(page, ids.rows['Mixer desk'], 'Count')).toHaveText('2');
    await expect(cell(page, ids.rows['Mixer desk'], 'Value')).toHaveText('16400');
    expect(await content(page, 'Mixer desk')).toMatch(/\nCount: 2\n/);
  } finally {
    await context.close();
  }
});

test('Structure Health finds, fixes and undoes', async ({ browser, runtimeErrors }) => {
  const { context, page, ids } = await boot(browser, runtimeErrors);
  try {
    await page.evaluate(async (parentId) => {
      const { db } = window.app;
      db.createNote({ title: 'Loose', content: 'See [[Nowhere]].', parentId });
      db.createNote({ title: 'Copy', content: '---\nAsset ID: A-101\nQuantity: "4"\nStatus: Lost\n---\n', parentId });
      await db.flush();
    }, ids.equipment);
    await openCollection(page, 'Equipment');
    await page.locator('[data-k="menu-more"]').click();
    await page.getByRole('button', { name: 'Structure Health' }).click();
    const panel = page.locator('#health-view');
    await expect(panel.locator('.health__list li')).toHaveCount(5);
    await panel.getByRole('button', { name: 'Give it a new ID: Copy' }).click();
    await expect(panel.locator('.health__list li')).toHaveCount(4);
    expect(await content(page, 'Copy')).toMatch(/Asset ID: A-101-2/);
    expect(await content(page, 'Mixer desk')).toMatch(/Asset ID: A-101\n/);
    await panel.getByRole('button', { name: 'Fix all 4' }).click();
    await expect(panel.locator('.health__list')).toHaveCount(0);
    expect(await content(page, 'Copy')).toMatch(/Quantity: 4\n/);
    expect(await content(page, 'Nowhere')).toBe('');
    await page.locator('.toast__action').last().click();
    await expect(panel.locator('.health__list li')).toHaveCount(4);
    expect(await content(page, 'Loose')).toBe('See [[Nowhere]].');
    expect(await content(page, 'Nowhere')).toBeNull();
  } finally {
    await context.close();
  }
});

test('a chart block and a new collection come from the slash menu, and the chart stays live', async ({
  browser,
  runtimeErrors,
}) => {
  const { context, page } = await boot(browser, runtimeErrors);
  try {
    await page.evaluate(() =>
      window.app.openNote(window.app.db.createNote({ title: 'Dashboard', content: 'Intro\n' }).id),
    );
    await page.locator('.editor__blocks .blk:visible').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/chart');
    await page.keyboard.press('Enter');
    await page.locator('[data-chart="view"]').selectOption({ label: 'Equipment: all rows' });
    await page.locator('[data-chart="measure"]').selectOption('sum');
    await page.locator('[data-chart="property"]').selectOption('Value');
    const drawn = page.locator('.nf-chart__svg');
    await expect(drawn).toHaveAttribute('aria-label', /Sum of Value by Status\. Ready 8,200, In use 30,800/);
    await expect
      .poll(() => content(page, 'Dashboard'))
      .toContain('```nf-chart\nview: [[Equipment]]\nmeasure: sum\nproperty: Value\n```');

    await page.evaluate(async () => {
      const { db } = window.app;
      const note = db.resolveTitle('Mixer desk');
      db.saveNote(
        new note.constructor({ ...note.toJSON(), content: note.content.replace('Quantity: 1', 'Quantity: 3') }),
      );
      await db.flush();
    });
    await expect(drawn).toHaveAttribute('aria-label', /Ready 24,600/);

    await page.locator('.editor__blocks .blk:visible').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/database');
    await page.keyboard.press('Enter');
    await page.locator('.cv-dialog input').fill('Crew');
    // A change elsewhere makes the editor read the note again behind the dialog.
    await page.evaluate(async () => {
      await window.app.db.flush();
      window.app.db.saveNote(window.app.db.resolveTitle('Dashboard'));
      await window.app.db.flush();
    });
    await page.locator('.cv-dialog input').press('Enter');
    await expect(page.locator('#collection-view .modal__title')).toHaveText('Crew');
    await expect.poll(() => content(page, 'Dashboard')).toMatch(/^Intro\n\n\[\[Crew\]\]\n/);
    expect(await content(page, 'Dashboard')).toContain('property: Value');
    await reload(page);
    await page.evaluate(() => window.app.openNote(window.app.db.resolveTitle('Dashboard').id));
    await expect(drawn).toHaveAttribute('aria-label', /Ready 24,600/);
    // A setting is saved in a note that was only opened, not typed in.
    await page.locator('[data-chart="type"]').selectOption('line');
    await expect.poll(() => content(page, 'Dashboard')).toContain('type: line');
  } finally {
    await context.close();
  }
});

test('notes keep a manual order by drag and by keyboard, through reload', async ({ browser, runtimeErrors }) => {
  const { context, page } = await boot(browser, runtimeErrors);
  try {
    const roots = () =>
      page.$$eval('.note-item', (els) =>
        els
          .filter((el) => el.style.getPropertyValue('--depth') === '0')
          .map((el) => el.querySelector('.note-item__title').textContent),
      );
    const row = (title) => page.locator('.note-item', { has: page.locator(`.note-item__title:text-is("${title}")`) });
    const before = await roots();
    expect(before.slice(0, 2)).toEqual(['Equipment', 'Racks']);
    await row('Racks').locator('[data-open]').focus();
    await page.keyboard.press('Alt+Shift+ArrowUp');
    await expect.poll(async () => (await roots()).slice(0, 2)).toEqual(['Racks', 'Equipment']);
    await expect(page.locator('#sort-select')).toHaveValue('manual');
    await expect(row('Racks').locator('[data-open]')).toBeFocused();
    await page.keyboard.press('Alt+Shift+ArrowDown');
    await expect.poll(async () => (await roots()).slice(0, 2)).toEqual(['Equipment', 'Racks']);

    // Fold both, then drag the third note to the line between them.
    for (const title of ['Equipment', 'Racks']) await row(title).locator('[data-twist]').click();
    const third = (await roots())[2];
    const from = await row(third).boundingBox();
    const to = await row('Racks').boundingBox();
    await page.mouse.move(from.x + 90, from.y + 30);
    await page.mouse.down();
    await page.mouse.move(from.x + 95, from.y + 20, { steps: 4 });
    await page.mouse.move(to.x + 90, to.y + 6, { steps: 8 });
    await expect(row('Racks')).toHaveClass(/note-item--drop-before/);
    await page.mouse.up();
    await expect.poll(async () => (await roots()).slice(0, 3)).toEqual(['Equipment', third, 'Racks']);
    const order = await roots();
    await reload(page);
    await expect.poll(roots).toEqual(order);
    expect(await content(page, third)).toMatch(/^---\nnoteforge_order: [\d.]+\n---\n/);
  } finally {
    await context.close();
  }
});

test('500 pages with rollups and formulas switch between all six views in under 100 ms', async ({
  browser,
  runtimeErrors,
}) => {
  const { context, page } = await boot(browser, runtimeErrors);
  try {
    await page.evaluate(
      async (parentId) => {
        const { db } = window.app;
        for (let i = 0; i < 500; i++)
          db.createNote({
            title: 'Unit ' + String(i).padStart(3, '0'),
            content: `---\nAsset ID: U-${i}\nStatus: ${['Ready', 'In use', 'Repair'][i % 3]}\nUnit price: ${i}\nQuantity: 2\nDue: 2026-09-${String(1 + (i % 28)).padStart(2, '0')}\nRack:\n  - "[[FOH rack]]"\n---\n`,
            parentId,
          });
        await db.flush();
      },
      await page.evaluate(() => window.app.db.resolveTitle('Equipment').id),
    );
    await openCollection(page, 'Equipment');
    const timings = await page.evaluate(async () => {
      const shown = {
        table: '.cv__table',
        board: '.cv__board',
        list: '.cv__list',
        gallery: '.cv__gallery',
        calendar: '.cv__cal',
        timeline: '.cv__tl',
      };
      const out = {};
      for (let round = 0; round < 5; round++)
        for (const [type, selector] of Object.entries(shown).reverse()) {
          const select = document.querySelector('#collection-view select.cv__type');
          const start = performance.now();
          select.value = type;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          while (!document.querySelector('#collection-view ' + selector)) await new Promise((r) => setTimeout(r, 1));
          // Reading a size makes the browser finish laying the view out.
          document.querySelector('#collection-view ' + selector).getBoundingClientRect();
          out[type] = [...(out[type] || []), performance.now() - start];
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
      return Object.fromEntries(Object.entries(out).map(([t, all]) => [t, Math.round(all.sort((a, b) => a - b)[2])]));
    });
    console.log('504-row view switch, median ms:', timings);
    for (const [type, ms] of Object.entries(timings)) expect(ms, `${type} switch`).toBeLessThan(100);
  } finally {
    await context.close();
  }
});
