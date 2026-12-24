// Schema 7 against real IndexedDB in every browser: the conversion, what survives
// it, what interrupts it, and the offer a person sees. The scenarios live in
// test/fixtures/record-scenarios.js.
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { verifyBackup } from '../../src/core/backup.js';
import { devUrl } from './support/runtime.mjs';

const SAVE_BUDGET_MS = 20;

async function run(browser, name, ...args) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(new URL('test/durability.html', devUrl()).href);
    return await page.evaluate(
      async ({ scenario, parameters }) => {
        const scenarios = await import('../test/fixtures/record-scenarios.js');
        return scenarios[scenario](...parameters);
      },
      { scenario: name, parameters: args },
    );
  } finally {
    await context.close();
  }
}

test('upgrading keeps every note, setting and tombstone, and archives the old vault', async ({ browser }) => {
  const result = await run(browser, 'upgradeKeepsEverything');
  expect(result).toEqual({
    result: true,
    again: false,
    sameModel: true,
    sameAfterReload: true,
    schema: 7,
    generationChanged: true,
    stored: true,
    tombstone: { version: 4, value: null },
    settings: [
      'app/sidebarWidth',
      'app/themeMode',
      'space/folderMappings',
      'space/futureSetting',
      'space/savedSearches',
    ],
    problems: [],
    archivedNotes: 9,
    archivedIntact: true,
  });
});

test('upgrading keeps relations, formulas, view settings, charts and page order', async ({ browser }) => {
  const at = '2026-09-01T00:00:00.000Z';
  const note = (id, title, parentId, content) => ({ id, title, parentId, content, createdAt: at, updatedAt: at });
  const result = await run(browser, 'upgradeKeepsEverything', [
    note(
      'gear',
      'Gear',
      null,
      '---\nnoteforge_collection: true\nnoteforge_order: 2.5\ncollection_schema:\n  - name: Price\n    type: number\n  - name: Tax\n    type: formula\n    formula: round(Price * 0.1)\n  - name: Rack\n    type: relation\n    target: "[[Racks]]"\n---\n',
    ),
    note('amp', 'Amp "A"', 'gear', '---\nPrice: 0042\nRack:\n  - "[[FOH \\"left\\"]]"\nodd: "a: b"\n---\nBody\n'),
    note(
      'view',
      'Costly',
      'gear',
      '---\nnoteforge_view: gallery\nview_filters:\n  - any:\n      - { property: Price, op: gt, values: ["10"] }\n      - formula: empty(Rack)\nview_hidden: [Tax]\nview_template: "[[Blank]]"\nview_later: { near: 1 }\n---\n',
    ),
    note('chart', 'Dash', null, 'Intro\n\n```nf-chart\nview: [[Costly]]\ntype: line\nlater: x\n```\n'),
  ]);
  expect(result).toMatchObject({
    result: true,
    schema: 7,
    sameModel: true,
    sameAfterReload: true,
    problems: [],
    archivedIntact: true,
  });
});

test('block IDs survive edits, moves and reloads', async ({ browser }) => {
  const { before, after, content } = await run(browser, 'editsKeepBlockIds');
  const [first, second, third] = before.map(([, id]) => id);
  expect(after.map(([text]) => text)).toEqual(['Third', 'First', 'Second, edited', 'New']);
  expect(after.slice(0, 3).map(([, id]) => id)).toEqual([third, first, second]);
  expect([first, second, third]).not.toContain(after[3][1]);
  expect(content).toBe('Third\n\nFirst\n\nSecond, edited\n\nNew');
});

test('an interrupted upgrade changes nothing, stays editable and can be retried', async ({ browser }) => {
  const result = await run(browser, 'interruptedUpgrade');
  expect(result.error).toBeTruthy();
  expect(result).toMatchObject({
    unchanged: true,
    leftovers: [],
    editable: 'Still editable',
    schema: 7,
    content: 'Still editable',
  });
});

test('a committed upgrade is not reported as stopped when the window cannot reload it', async ({ browser }) => {
  expect(await run(browser, 'unreadableAfterUpgrade')).toEqual({
    caught: { updated: true, message: 'Your notes were updated. Reload NoteForge to open them.' },
    schema: 7,
    content: 'A',
  });
});

test('a note that would not read back exactly stops the whole conversion', async ({ browser }) => {
  const result = await run(browser, 'refusesLossyConversion');
  expect(result.error.code).toBe('lossy_migration');
  expect(result.error.message).toContain('bad');
  expect(result).toMatchObject({ unchanged: true, content: 'Still editable', leftovers: [] });
});

test('other open windows adopt the upgrade or keep their draft for review', async ({ browser }) => {
  expect(await run(browser, 'secondWindow')).toEqual({
    refreshed: 'refreshed',
    changedIds: [],
    secondSchema: 7,
    receipt: 'conflict',
    conflicts: 1,
    draft: 'Draft from another window',
    current: 'One\r\n\r\nTwo\r\n',
    canUseDraft: false,
    copy: 'Draft from another window',
    kept: 'One\r\n\r\nTwo\r\n',
    empty: 'Written after refresh',
    remaining: 0,
  });
});

test('typing during the conversion saves onto the converted notes', async ({ browser }) => {
  expect(await run(browser, 'typingDuringUpgrade')).toEqual({
    receipt: 'committed',
    content: 'Typed meanwhile',
    created: 'Created meanwhile',
    settings: ['dark', 1],
    conflicts: 0,
    schema: 7,
  });
});

for (const action of ['use-draft', 'save-copy', 'keep-current'])
  test(`conflict review works on records: ${action}`, async ({ browser }) => {
    const result = await run(browser, 'conflictOnRecords', action);
    expect(result).toMatchObject({
      receipt: 'conflict',
      storedAsRecord: true,
      shown: 'Draft in B\n\nTail',
      canUseDraft: true,
      content: action === 'use-draft' ? 'Draft in B\n\nTail' : 'Saved in A\n\nTail',
      notes: action === 'save-copy' ? 3 : 2,
      remaining: 0,
      archivedDraft: 'Draft in B\n\nTail',
      setting: 'light',
    });
    expect(result.tailId[0]).toBe(result.tailId[1]);
  });

test('a save from a legacy window is reviewed and applied as a record', async ({ browser }) => {
  expect(await run(browser, 'legacySave')).toEqual({
    captured: 1,
    draft: 'Old window edit',
    applied: 'Old window edit',
    storedAsRecord: true,
  });
});

for (const [from, into] of [
  [6, 6],
  [6, 7],
  [7, 7],
  [7, 6],
])
  test(`a schema ${from} backup restores into a schema ${into} vault with zero differences`, async ({ browser }) => {
    const result = await run(browser, 'backupRoundTrip', { from, into });
    expect(result).toMatchObject({
      backupSchema: from,
      unchangedUpdates: 0,
      unchangedAdds: 0,
      restored: true,
      schema: Math.max(from, into),
      differences: 0,
      count: true,
      sameConfig: true,
    });
    if (from === 7) expect(result.sameBlockIds).toBe(true);
    if (into === 7) expect(result.keptBlockIds).toBe(true);
  });

test('Backup center and local history restore on records', async ({ browser }) => {
  expect(await run(browser, 'recoveryOnRecords')).toMatchObject({
    afterLocal: true,
    revisionKept: true,
    afterPortable: true,
    sameIds: true,
    schema: 7,
    updated: [['row', ['content', 'updatedAt']]],
  });
});

test('a newer format is refused without being touched', async ({ browser }) => {
  const result = await run(browser, 'newerFormats');
  expect(result.vault.message).toContain('newer, unsupported format');
  expect(result.record.message).toContain('unsupported record format');
  for (const opened of [result.vault, result.record]) expect(opened).toMatchObject({ source: 2, readOnly: true });
  expect(result.untouched).toBe(2);
});

test('Markdown leaves a records vault exactly as it was written', async ({ browser }) => {
  expect(await run(browser, 'markdownExport')).toBe(0);
});

test('one save in a 5,000-note records vault stays under 20 ms', async ({ browser }, testInfo) => {
  const result = await run(browser, 'largeVault', 5000);
  await testInfo.attach('large-vault.json', { body: JSON.stringify(result), contentType: 'application/json' });
  console.log(`[large vault] ${testInfo.project.name} ${JSON.stringify(result)}`);
  expect(result.identical).toBe(true);
  expect(result.saveMedianMs).toBeLessThan(SAVE_BUDGET_MS);
});

test.describe('the offer', () => {
  async function openApp(browser) {
    const context = await browser.newContext({ acceptDownloads: true });
    const writer = await context.newPage();
    await writer.goto(new URL('test/durability.html', devUrl()).href);
    await writer.evaluate(async () => {
      const scenarios = await import('../test/fixtures/record-scenarios.js');
      await scenarios.writeV6();
    });
    const page = await context.newPage();
    const boot = async () => {
      await page.goto(devUrl());
      await page.evaluate(() => window.app.ready);
    };
    await boot();
    return { context, page, boot, offer: page.getByRole('region', { name: 'Note format update' }) };
  }

  test('saves a verified backup, converts, and says so', async ({ browser }) => {
    const { context, page, boot, offer } = await openApp(browser);
    try {
      await expect(offer).toContainText('a backup file is saved first');
      const before = await page.evaluate(() => [...window.app.db.notes.values()].map((note) => note.toJSON()));
      const download = page.waitForEvent('download');
      await offer.getByRole('button', { name: 'Back up and update' }).click();
      const file = await download;
      const backup = await verifyBackup(await readFile(await file.path(), 'utf8'));
      expect(backup.schemaVersion).toBe(6);
      expect(backup.manifest.noteCount).toBe(before.length);
      await expect(offer).toContainText('Your text is unchanged');
      await expect(offer.getByRole('button', { name: 'Dismiss' })).toBeFocused();
      await offer.getByRole('button', { name: 'Dismiss' }).click();
      await expect(offer).toHaveCount(0);
      await boot();
      expect(await page.evaluate(() => window.app.db.schemaVersion)).toBe(7);
      expect(await page.evaluate(() => [...window.app.db.notes.values()].map((note) => note.toJSON()))).toEqual(before);
      await expect(offer).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('is readable in both themes and stays inside a phone screen', async ({ browser }) => {
    const { context, page, offer } = await openApp(browser);
    try {
      await expect(offer).toContainText('a backup file is saved first');
      for (const theme of ['light', 'dark']) {
        await page.evaluate((mode) => window.app.theme.setMode(mode), theme);
        // Colors on their way from one theme to the other are not what anyone reads.
        await page.waitForFunction(() =>
          document.getAnimations().every((animation) => !animation.pending && animation.playState !== 'running'),
        );
        const { violations } = await new AxeBuilder({ page }).include('.storage-error--records').analyze();
        expect(violations.map((entry) => entry.id)).toEqual([]);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const box = await offer.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      for (const name of ['Back up and update', 'Later']) {
        const button = await offer.getByRole('button', { name }).boundingBox();
        expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
      }
    } finally {
      await context.close();
    }
  });

  test('waits when asked, and does not return in the same window', async ({ browser }) => {
    const { context, page, boot, offer } = await openApp(browser);
    try {
      await offer.getByRole('button', { name: 'Later' }).click();
      await expect(offer).toHaveCount(0);
      await boot();
      await page.evaluate(() => window.app.openNote('empty'));
      await expect(offer).toHaveCount(0);
      expect(await page.evaluate(() => window.app.db.schemaVersion)).toBe(6);
      await page.evaluate(() => window.app.offerRecordUpgrade());
      await expect(offer).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a failed backup leaves the vault alone and offers another try', async ({ browser }) => {
    const { context, page, offer } = await openApp(browser);
    try {
      await page.evaluate(() => {
        window.realDigest = crypto.subtle.digest;
        crypto.subtle.digest = () => Promise.reject(new Error('Simulated failure'));
      });
      await offer.getByRole('button', { name: 'Back up and update' }).click();
      await expect(offer).toContainText('your notes are as they were');
      expect(await page.evaluate(() => window.app.db.schemaVersion)).toBe(6);
      await page.evaluate(() => {
        crypto.subtle.digest = window.realDigest;
      });
      await offer.getByRole('button', { name: 'Try again' }).click();
      await expect(offer).toContainText('Your text is unchanged');
      expect(await page.evaluate(() => window.app.db.schemaVersion)).toBe(7);
    } finally {
      await context.close();
    }
  });

  test('a new vault starts on records with nothing to accept', async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(devUrl());
      await page.evaluate(async () => {
        await window.app.ready;
        await window.app.db.flush();
      });
      const state = await page.evaluate(async () => {
        const raw = await window.app.db.storage.readCurrentVault();
        return {
          schema: raw.meta.schemaVersion,
          records: raw.records.length > 0 && raw.records.every(([, record]) => record.value.record),
        };
      });
      expect(state).toEqual({ schema: 7, records: true });
      await expect(page.getByRole('region', { name: 'Note format update' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
