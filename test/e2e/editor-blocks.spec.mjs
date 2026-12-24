// Math, bookmarks, synced blocks, comments, links and moving to another note, with
// the parts that load after startup and two notes to work on.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { caret, markdown, press, useEditorPage } from './support/editor-page.mjs';

let page;
useEditorPage((fresh) => {
  page = fresh;
});

/** Open note `Here` with this text beside a note `There`. */
const open = (here, there = '') =>
  page.evaluate(
    async ([content, other]) => {
      const { BlockEditor } = await import('../src/components/block-editor.js');
      const { createBlockEditorPhase5Enhancer } = await import('../src/components/block-editor-phase5.js');
      const { setMathRenderer, setTransclusionRenderer } = await import('../src/utils/markdown.js');
      const { createTransclusionRenderer } = await import('../src/utils/transclusion.js');
      const { mathHtml } = await import('../src/utils/math.js');
      await import('../src/components/properties-view.css');
      await import('../src/components/block-extras.css');
      setMathRenderer(mathHtml);
      setTransclusionRenderer(createTransclusionRenderer());
      window.copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => window.copied.push(text) },
      });
      window.said = [];
      window.notes = {
        here: { id: 'here', title: 'Here', content },
        there: { id: 'there', title: 'There', content: other },
      };
      window.editor?.destroy();
      document.querySelector('main').innerHTML =
        '<div class="editor" style="padding:40px"><div class="editor__blocks"></div></div>';
      window.editor = new BlockEditor(document.querySelector('.editor__blocks'), {
        initialMarkdown: content,
        noteId: 'here',
        noteTitle: 'Here',
        getTitles: () => ['Here', 'There'],
        resolveNote: (title) => Object.values(window.notes).find((note) => note.title === title) ?? null,
        onChange: () => {
          window.notes.here.content = window.editor.serialize();
        },
        onStatus: (message) => window.said.push(message),
        changeNote: (id, change) => {
          const next = change(window.notes[id].content);
          if (typeof next !== 'string') return false;
          window.notes[id].content = next;
          return true;
        },
        enhancer: createBlockEditorPhase5Enhancer(),
      });
    },
    [here, there],
  );
const there = () => page.evaluate(() => window.notes.there.content);
const action = async (name) => {
  await press('ControlOrMeta+/');
  await page.getByRole('menuitem', { name, exact: true }).click();
};

test('a math block draws its formula while it is typed', async () => {
  await open('');
  await caret(0, 0);
  await page.keyboard.type('/math');
  await press('Enter');
  await page.keyboard.type('\\frac{a}{b}^2');
  await expect(page.locator('.blk-math math mfrac')).toHaveCount(1);
  expect(await markdown()).toBe('```math\n\\frac{a}{b}^2\n```\n\n');
  const source = page.locator('.blk-row--math > .blk');
  await expect(source).toBeInViewport();
  await press('Escape', 'ArrowDown');
  await page.keyboard.type('after');
  await expect(source).toHaveCSS('opacity', '0');
  await page.locator('.blk-math').click();
  await page.keyboard.type('+1');
  expect(await markdown()).toBe('```math\n\\frac{a}{b}^2+1\n```\n\nafter');
  await open('text\n\n$$x^2$$');
  await expect(page.locator('.blk math msup')).toHaveCount(1);
});

test('a bookmark is made from an address, and edited as text', async () => {
  await open('https://www.example.com/a/page');
  await caret(0, 30);
  await page.keyboard.type(' /bookm');
  await press('Enter');
  await expect.poll(markdown).toBe('[example.com/a/page](https://www.example.com/a/page "bookmark")');
  await page.keyboard.type('My page');
  await press('End', 'Shift+Enter');
  await page.keyboard.type('What it says');
  expect(await markdown()).toBe('[My page](https://www.example.com/a/page "bookmark")\nWhat it says');
  await page.evaluate(() => document.activeElement.blur());
  const card = page.locator('a.bookmark');
  await expect(card.locator('strong')).toHaveText('My page');
  await expect(card.locator('small')).toHaveText('example.com');
  await expect(card).toHaveAttribute('href', 'https://www.example.com/a/page');
  await page.getByRole('button', { name: 'Edit bookmark' }).click();
  await page.keyboard.type('!');
  expect(await markdown()).toBe('[My page](https://www.example.com/a/page "bookmark")\nWhat it says!');
});

test('an empty bookmark asks for the address', async () => {
  await open('');
  await caret(0, 0);
  await page.keyboard.type('/bookmark');
  await press('Enter');
  const field = page.getByRole('textbox', { name: 'Link address' });
  await expect(field).toBeFocused();
  await page.keyboard.type('example.org');
  await press('Enter');
  await expect.poll(markdown).toBe('[example.org](https://example.org/ "bookmark")');
});

test('a synced block is edited where it is shown, and changes its original', async () => {
  await open('![[There#^abc]]\n\nend', '# Top\r\n\r\n- one\r\n- shared text ^abc\r\n\r\nlast\r\n');
  await expect(page.locator('.transclusion__body')).toContainText('shared text');
  await page.getByRole('button', { name: 'Edit synced block' }).click();
  await expect(page.locator('.blk-synced .blk')).toBeFocused();
  await page.keyboard.type(' and more');
  await page.locator('.blk', { hasText: 'end' }).last().click();
  await expect(page.locator('.blk-synced')).toHaveCount(0);
  expect(await there()).toBe('# Top\r\n\r\n- one\r\n- shared text and more ^abc\r\n\r\nlast\r\n');
  await expect(page.locator('.transclusion__body')).toContainText('shared text and more');
  expect(await markdown()).toBe('![[There#^abc]]\n\nend');
});

test('a block can be copied as a synced block of the same note', async () => {
  await open('original\n\n');
  await caret(0, 8);
  await action('Copy as synced block');
  const [copied] = await page.evaluate(() => window.copied);
  expect(copied).toMatch(/^!\[\[Here#\^[\w-]+\]\]$/);
  await page.evaluate((text) => window.editor.applyMarkdown(`${window.editor.serialize().trim()}\n\n${text}`), copied);
  await page.getByRole('button', { name: 'Edit synced block' }).click();
  await expect(page.locator('.blk-synced .blk')).toBeFocused();
  await page.keyboard.type('!');
  await press('Escape');
  await expect(page.locator('.transclusion__body')).toContainText('original!');
  expect(await markdown()).toMatch(/^original! \^[\w-]+\n\n!\[\[Here#\^/);
});

test('comments are added, counted, deleted, and stay when their block goes', async () => {
  await open('first\n\nsecond');
  await caret(0, 5);
  await press('ControlOrMeta+Shift+m');
  await page.getByRole('textbox', { name: 'New comment' }).fill('Check -- this\nagain');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.locator('.blk-comment p')).toHaveText('Check -- this\nagain');
  await press('Escape');
  await expect(page.getByRole('button', { name: '1 comment' })).toBeVisible();
  const source = await markdown();
  expect(source).toMatch(
    /^first \^([\w-]+)\n\nsecond\n\n<!-- comment \^\1 \d{4}-\d\d-\d\dT[\d:]+Z: Check &#45;- this&#10;again -->$/,
  );
  await open(source);
  expect(await page.evaluate(() => window.editor.blocks.length)).toBe(2);
  await caret(0, 0);
  await action('Delete');
  const lost = page.getByRole('button', { name: 'Show comments whose block was deleted' });
  await lost.click();
  await expect(page.locator('.blk-comment')).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete comment' }).click();
  await expect(lost).toHaveCount(0);
  expect(await markdown()).toBe('second');
});

test('links for several blocks, and moving them to another note', async () => {
  await open('one\n\n- two\n\n  under\n\nthree', 'Old\n\n<!-- comment ^x 2026-12-24T09:00:00Z: kept last -->\n');
  await page.evaluate(() => window.editor.selectBlocks(window.editor.blocks.slice(0, 2).map((block) => block.id)));
  await action('Copy links');
  const [links] = await page.evaluate(() => window.copied);
  expect(links).toMatch(/^\[\[Here#\^[\w-]+\]\]\n\n\[\[Here#\^[\w-]+\]\]$/);
  await open('one\n\n- two\n\n  under\n\nthree', 'Old\n\n<!-- comment ^x 2026-12-24T09:00:00Z: kept last -->\n');
  await page.evaluate(() => window.editor.selectBlocks(window.editor.blocks.slice(0, 2).map((block) => block.id)));
  await action('Move to note…');
  await expect(page.getByRole('combobox', { name: 'Move to note' })).toBeFocused();
  await page.keyboard.type('the');
  await press('Enter');
  expect(await markdown()).toBe('three');
  expect(await there()).toBe('Old\n\none\n\n- two\n\n  under\n\n<!-- comment ^x 2026-12-24T09:00:00Z: kept last -->\n');
  await caret(0, 0);
  await press('ControlOrMeta+z');
  expect(await markdown()).toBe('one\n\n- two\n\n  under\n\nthree');
});

test('with two open notes, a synced edit and a move are saved in both', async () => {
  await page.evaluate(async () => {
    const { Database } = await import('../src/core/database.js');
    const { storage } = await import('../src/core/storage.js');
    const { Note } = await import('../src/core/note.js');
    const { CURRENT_SCHEMA_VERSION } = await import('../src/core/migrations.js');
    const { Editor } = await import('../src/components/editor.js');
    const { createBlockEditorPhase5Enhancer } = await import('../src/components/block-editor-phase5.js');
    const { setTransclusionRenderer } = await import('../src/utils/markdown.js');
    const { createTransclusionRenderer } = await import('../src/utils/transclusion.js');
    setTransclusionRenderer(createTransclusionRenderer());
    const notes = { Source: 'Before\n\nshared ^x1\n\nAfter', Viewer: '![[Source#^x1]]\n\nto move' };
    await storage.saveMany([
      ['notes', Object.entries(notes).map(([title, content]) => new Note({ id: title, title, content }).toJSON())],
      ['config', {}],
      ['schemaVersion', CURRENT_SCHEMA_VERSION],
    ]);
    window.db = new Database({ storageBackend: storage });
    await window.db.init({ allowLegacyMigration: true });
    document.querySelector('main').innerHTML =
      '<div id="Source" class="editor"></div><div id="Viewer" class="editor"></div>';
    window.editors = Object.keys(notes).map((id) => {
      const editor = new Editor(document.getElementById(id), window.db, { openNote() {}, openOrCreateByTitle() {} });
      editor.enablePhase5(createBlockEditorPhase5Enhancer());
      editor.open(id);
      return editor;
    });
    window.db.onFlushDrafts = () => {
      for (const editor of window.editors) editor.flushPending();
    };
    window.db.subscribe(() => {
      for (const editor of window.editors) editor.refresh();
    });
  });
  const saved = (id) =>
    page.evaluate(async (note) => {
      window.db.onFlushDrafts();
      await window.db.flushCurrentWrites();
      return window.db.getNote(note).content;
    }, id);
  const viewer = page.locator('#Viewer');
  await viewer.getByRole('button', { name: 'Edit synced block' }).click();
  await expect(viewer.locator('.blk-synced .blk').first()).toBeFocused();
  await page.keyboard.type(' text');
  await press('Escape');
  await expect(viewer.locator('.transclusion__body')).toContainText('shared text');
  expect(await saved('Source')).toBe('Before\n\nshared text ^x1\n\nAfter');
  await expect(page.locator('#Source .blk', { hasText: 'shared text' })).toHaveCount(1);
  await viewer.locator('.blk', { hasText: 'to move' }).last().click();
  await action('Move to note…');
  await expect(page.getByRole('combobox', { name: 'Move to note' })).toBeFocused();
  await press('Enter');
  expect(await saved('Source')).toBe('Before\n\nshared text ^x1\n\nAfter\n\nto move');
  expect(await saved('Viewer')).toBe('![[Source#^x1]]');
  await expect(page.locator('#Source .blk', { hasText: 'to move' })).toHaveCount(1);
});

test('the new blocks have no accessibility violations', async () => {
  await open(
    [
      '> [!tip] Callout\n>\n> - item',
      '<details open>\n<summary>Toggle</summary>\n\ninside\n\n</details>',
      '::: columns\n\n::: column\n\nleft\n\n::: column\n\nright\n\n:::',
      '```math\n\\frac{a}{b}\n```',
      '[Page](https://example.com/ "bookmark")\nAbout it',
      '![[There#^x]]',
      'text ^c1',
      '<!-- comment ^c1 2026-12-24T09:00:00Z: note -->',
    ].join('\n\n'),
    'original ^x',
  );
  await expect(page.locator('.blk-math math')).toHaveCount(1);
  const scan = () => new AxeBuilder({ page }).include('main').analyze();
  expect((await scan()).violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])).toEqual([]);
  await page.getByRole('button', { name: '1 comment' }).click();
  await expect(page.getByRole('textbox', { name: 'New comment' })).toBeFocused();
  const box = await new AxeBuilder({ page }).include('.blk-popover').analyze();
  expect(box.violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])).toEqual([]);
});
