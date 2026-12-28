// Format keys on both kinds of keyboard: Ctrl on Windows and Linux, ⌘ on a Mac.
// The editor picks its command key from navigator.platform when it loads, so a
// Mac is stood in for by naming the platform before the page loads.
import { expect, test } from '@playwright/test';
import { captureRuntimeErrors, devUrl } from './support/runtime.mjs';

const MARKS = [
  ['b', '**', '**'],
  ['i', '*', '*'],
  ['u', '<u>', '</u>'],
  ['e', '`', '`'],
  ['Shift+s', '~~', '~~'],
  ['Shift+h', '==', '=='],
];

for (const [name, platform, mod, other] of [
  ['Ctrl on Windows and Linux', 'Linux x86_64', 'Control', 'Meta'],
  ['⌘ on a Mac', 'MacIntel', 'Meta', 'Control'],
]) {
  test.describe(name, () => {
    /** @type {import('@playwright/test').Page} */
    let page;
    let errors;

    test.beforeEach(async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      await context.addInitScript((value) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => value });
      }, platform);
      page = await context.newPage();
      page.setDefaultTimeout(15_000);
      errors = [];
      captureRuntimeErrors(page, errors);
      await page.goto(new URL('test/durability.html', devUrl()).href);
      await page.evaluate(async () => {
        const { BlockEditor, loadFormats } = await import('../src/components/block-editor.js');
        await loadFormats();
        const { loadMarkdownRenderer } = await import('../src/utils/markdown.js');
        await loadMarkdownRenderer();
        window.mount = (markdown) => {
          window.editor?.destroy();
          document.querySelector('main').innerHTML =
            '<div class="editor" style="padding:40px"><div class="editor__blocks"></div></div>';
          window.editor = new BlockEditor(document.querySelector('.editor__blocks'), {
            initialMarkdown: markdown,
            getTitles: () => ['Alpha', 'Beta'],
          });
        };
      });
      expect(await page.evaluate(() => navigator.platform)).toBe(platform);
    });

    test.afterEach(async () => {
      await page.context().close();
      expect(errors).toEqual([]);
    });

    const mount = (markdown) => page.evaluate((text) => window.mount(text), markdown);
    const markdown = () => page.evaluate(() => window.editor.serialize());
    const caret = (start, end = start) =>
      page.evaluate(
        ([from, to]) => {
          const { id } = window.editor.blocks[0];
          window.editor.focusBlock(id, from);
          window.editor.selectIn(id, from, to);
        },
        [start, end],
      );
    const press = async (...keys) => {
      for (const key of keys) await page.keyboard.press(key);
    };

    test('each format key wraps the selection, and the same key unwraps it', async () => {
      for (const [key, open, close] of MARKS) {
        await mount('one two three\n\nuntouched');
        await caret(4, 7);
        await press(`${mod}+${key}`);
        expect(await markdown(), key).toBe(`one ${open}two${close} three\n\nuntouched`);
        await press(`${mod}+${key}`);
        expect(await markdown(), key).toBe('one two three\n\nuntouched');
      }
    });

    test('with nothing selected, the format key starts and ends a mark as you type', async () => {
      await mount('go ');
      await caret(3);
      await press(`${mod}+b`);
      await page.keyboard.type('fast');
      await press(`${mod}+b`);
      await page.keyboard.type(' now');
      expect(await markdown()).toBe('go **fast**\u00a0now');
      await press(`${mod}+z`, `${mod}+z`, `${mod}+z`, `${mod}+z`);
      expect(await markdown()).toBe('go ');
    });

    test('the link key opens the link field, and the address wraps the selection', async () => {
      await mount('read this');
      await caret(5, 9);
      await press(`${mod}+Shift+k`);
      const field = page.getByRole('textbox', { name: 'Link address' });
      await expect(field).toBeFocused();
      await page.keyboard.type('https://example.com');
      await press('Enter');
      expect(await markdown()).toBe('read [this](https://example.com)');
    });

    if (other === 'Meta') {
      test('the Windows key does not format', async () => {
        await mount('one two three');
        await caret(4, 7);
        await press('Meta+b', 'Meta+i');
        expect(await markdown()).toBe('one two three');
      });
    }
  });
}
