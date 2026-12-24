// A page with one block editor in it, driven with a real keyboard and mouse.
import { test, expect } from '@playwright/test';
import { captureRuntimeErrors, devUrl } from './runtime.mjs';

let page;
let errors;

/** Open a fresh page for every test of a spec, and fail a test on any runtime error. */
export function useEditorPage(assign) {
  test.beforeEach(async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    page = await context.newPage();
    page.setDefaultTimeout(15_000);
    assign(page);
    errors = [];
    captureRuntimeErrors(page, errors);
    await page.goto(new URL('test/durability.html', devUrl()).href);
    await page.evaluate(async () => {
      const { BlockEditor, loadFormats } = await import('../src/components/block-editor.js');
      await loadFormats();
      const { loadMarkdownRenderer } = await import('../src/utils/markdown.js');
      await loadMarkdownRenderer();
      await import('../src/styles.css');
      // Firefox ignores the clipboardData given to a ClipboardEvent it did not make itself.
      window.clipboard = (type, data) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: data });
        document.activeElement.dispatchEvent(event);
      };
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
  });

  test.afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });
}

export const mount = (markdown) => page.evaluate((text) => window.mount(text), markdown);
export const markdown = () => page.evaluate(() => window.editor.serialize());
export const block = (n) => page.locator('.blk-row').nth(n).locator('.blk').first();
export const rows = () => page.locator('.blk-row');
/** Put the caret, or a selection, into block n at source offsets. */
export const caret = (n, start, end = start) =>
  page.evaluate(
    ([index, from, to]) => {
      const { id } = window.editor.blocks[index];
      window.editor.focusBlock(id, from);
      window.editor.selectIn(id, from, to);
    },
    [n, start, end],
  );
export const press = async (...keys) => {
  for (const key of keys) await page.keyboard.press(key);
};
/** Text a reader sees in a block: hidden markers do not count. */
export const seen = (n) => block(n).evaluate((element) => element.innerText.trim());
