// The block editor with a real keyboard, mouse and clipboard events: formatting in
// place, selection over several blocks, and byte-preserving saves. Runs in all three
// engines, because selections and editing are where they differ.
import { test, expect } from '@playwright/test';
import { captureRuntimeErrors, devUrl } from './support/runtime.mjs';

let page;
let errors;

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  errors = [];
  captureRuntimeErrors(page, errors);
  await page.goto(new URL('test/durability.html', devUrl()).href);
  await page.evaluate(async () => {
    const { BlockEditor } = await import('../src/components/block-editor.js');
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
  await page.close();
  expect(errors).toEqual([]);
});

const mount = (markdown) => page.evaluate((text) => window.mount(text), markdown);
const markdown = () => page.evaluate(() => window.editor.serialize());
const block = (n) => page.locator('.blk-row').nth(n).locator('.blk').first();
const rows = () => page.locator('.blk-row');
/** Put the caret, or a selection, into block n at source offsets. */
const caret = (n, start, end = start) =>
  page.evaluate(
    ([index, from, to]) => {
      const { id } = window.editor.blocks[index];
      window.editor.focusBlock(id, from);
      window.editor.selectIn(id, from, to);
    },
    [n, start, end],
  );
const press = async (...keys) => {
  for (const key of keys) await page.keyboard.press(key);
};
/** Text a reader sees in a block: hidden markers do not count. */
const seen = (n) => block(n).evaluate((element) => element.innerText.trim());

test('the block being edited shows its formatting and hides markers away from the caret', async () => {
  await mount('Some **bold** and *slanted* and `code` words\n\nNext');
  await caret(0, 0);
  expect(await seen(0)).toBe('Some bold and slanted and code words');
  await expect(block(0).locator('strong')).toHaveText('**bold**');
  await caret(0, 8);
  expect(await seen(0)).toBe('Some **bold** and slanted and code words');
  await press('End');
  await page.keyboard.type(' plus **more**');
  await expect(block(0).locator('strong')).toHaveCount(2);
  expect(await markdown()).toBe('Some **bold** and *slanted* and `code` words plus **more**\n\nNext');
});

test('a click lands where it was aimed, through hidden markers', async () => {
  await mount('**aaaa** bbbb\n\nother');
  const box = await block(0).evaluate((element) => {
    const range = document.createRange();
    const text = element.lastChild;
    range.setStart(text, 3);
    range.setEnd(text, 3);
    const rect = range.getBoundingClientRect();
    return { x: rect.left, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await page.keyboard.type('X');
  expect(await markdown()).toBe('**aaaa** bbXbb\n\nother');
});

test('format keys wrap and unwrap the selection', async () => {
  for (const [key, open, close] of [
    ['ControlOrMeta+b', '**', '**'],
    ['ControlOrMeta+i', '*', '*'],
    ['ControlOrMeta+u', '<u>', '</u>'],
    ['ControlOrMeta+e', '`', '`'],
    ['ControlOrMeta+Shift+s', '~~', '~~'],
    ['ControlOrMeta+Shift+h', '==', '=='],
  ]) {
    await mount('one two three');
    await caret(0, 4, 7);
    await press(key);
    expect(await markdown(), key).toBe(`one ${open}two${close} three`);
    await press(key);
    expect(await markdown(), key).toBe('one two three');
  }
});

test('format keys with nothing selected start and leave a mark', async () => {
  await mount('go ');
  await caret(0, 3);
  await press('ControlOrMeta+b');
  await page.keyboard.type('fast');
  await press('ControlOrMeta+b');
  await page.keyboard.type(' now');
  expect(await markdown()).toBe('go **fast** now');
  await press('ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+z');
  expect(await markdown()).toBe('go ');
});

test('the toolbar formats, links, and stays out of the way', async () => {
  await mount('one two three');
  await caret(0, 4, 7);
  const bar = page.getByRole('toolbar', { name: 'Format selection' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Bold' }).click();
  await expect(bar.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  expect(await markdown()).toBe('one **two** three');
  await bar.getByRole('button', { name: 'Link' }).click();
  await page.keyboard.type('https://example.com');
  await press('Enter');
  expect(await markdown()).toBe('one [**two**](https://example.com) three');
  await press('ArrowRight');
  await expect(bar).toBeHidden();
  await caret(0, 0, 3);
  await press('Alt+F10', 'ArrowRight', 'Enter');
  expect(await markdown()).toBe('*one* [**two**](https://example.com) three');
});

test('Shift+arrow carries a selection into the next block, and typing replaces it', async () => {
  await mount('first line\n\nsecond line\n\nthird line');
  await caret(0, 6);
  await press('Shift+ArrowDown', 'Shift+ArrowDown');
  await press('Shift+ArrowUp');
  const state = await page.evaluate(() => {
    const ends = window.editor.range.ends();
    return [ends.start.index, ends.start.offset, ends.end.index];
  });
  expect(state).toEqual([0, 6, 1]);
  await page.keyboard.type('X');
  const text = await markdown();
  expect(text.startsWith('first X')).toBe(true);
  expect(text.endsWith('third line')).toBe(true);
  expect(await rows().count()).toBe(2);
  await press('ControlOrMeta+z');
  expect(await markdown()).toBe('first line\n\nsecond line\n\nthird line');
});

async function dragBetween(from, fromOffset, to, toOffset) {
  const at = (n, offset) =>
    block(n).evaluate((element, index) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 0.5, y: rect.top + rect.height / 2 };
    }, offset);
  const a = await at(from, fromOffset);
  const b = await at(to, toOffset);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 4, a.y + 2, { steps: 2 });
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up();
}

test('dragging over blocks selects the text between, in either direction', async () => {
  for (const back of [false, true]) {
    await mount('first line\n\n- second line\n\nthird line');
    if (back) await dragBetween(2, 5, 0, 6);
    else await dragBetween(0, 6, 2, 5);
    const ends = await page.evaluate(() => {
      const { start, end } = window.editor.range.ends();
      return [start.index, start.offset, end.index, end.offset];
    });
    expect(ends).toEqual([0, 6, 2, 5]);
    await press('Backspace');
    expect(await markdown()).toBe('first  line');
    await page.keyboard.type('big');
    expect(await markdown()).toBe('first big line');
  }
});

test('formatting, Enter and paste work on a selection over blocks', async () => {
  await mount('alpha one\n\nbeta two\n\ngamma three');
  await dragBetween(0, 6, 2, 5);
  await press('ControlOrMeta+b');
  expect(await markdown()).toBe('alpha **one**\n\n**beta two**\n\n**gamma** three');
  await press('ControlOrMeta+b');
  expect(await markdown()).toBe('alpha one\n\nbeta two\n\ngamma three');
  await press('Enter');
  expect(await markdown()).toBe('alpha \n\n three');
  await press('ControlOrMeta+z');
  await dragBetween(0, 6, 2, 5);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', '- x\n- y');
    window.clipboard('paste', data);
  });
  expect(await markdown()).toBe('alpha \n\n- x\n- y three');
});

test('copy gives Markdown and HTML; cut removes the selection', async () => {
  await mount('alpha **one**\n\n- beta two\n\ngamma');
  await caret(0, 6);
  await press('Shift+ArrowDown', 'Shift+ArrowDown');
  const copied = await page.evaluate(() => {
    const data = new DataTransfer();
    window.clipboard('cut', data);
    return [data.getData('text/plain'), data.getData('text/html')];
  });
  expect(copied[0]).toBe('**one**\n\n- beta two\n\ngamma');
  expect(copied[1]).toContain('<strong>one</strong>');
  expect(copied[1]).toContain('<li>beta two</li>');
  expect(await markdown()).toBe('alpha ');
});

test('select all twice, then whole-block commands', async () => {
  await mount('one\n\ntwo\n\nthree');
  await caret(1, 1);
  await press('ControlOrMeta+a');
  await expect(page.locator('.blk-row--selected')).toHaveCount(0);
  await press('ControlOrMeta+a');
  await expect(page.locator('.blk-row--selected')).toHaveCount(3);
  await press('ControlOrMeta+d');
  expect(await markdown()).toBe('one\n\ntwo\n\nthree\n\none\n\ntwo\n\nthree');
  await press('Delete');
  expect(await markdown()).toBe('one\n\ntwo\n\nthree');
  await caret(0, 0);
  await press('ControlOrMeta+a', 'ControlOrMeta+a', 'Escape');
  await caret(0, 3);
  await press('ControlOrMeta+a', 'ControlOrMeta+a');
  await page.keyboard.type('new');
  expect(await markdown()).toBe('new');
});

test('Shift+arrow grows and shrinks a selection of whole blocks', async () => {
  await mount('one\n\ntwo\n\nthree\n\nfour');
  await block(0).click();
  await block(1).click({ modifiers: ['Shift'] });
  await press('Shift+ArrowDown');
  await expect(page.locator('.blk-row--selected')).toHaveCount(3);
  await press('Shift+ArrowUp', 'Shift+ArrowUp');
  await expect(page.locator('.blk-row--selected')).toHaveCount(1);
  await press('Alt+Shift+ArrowDown');
  expect(await markdown()).toBe('two\n\none\n\nthree\n\nfour');
  await press('Enter');
  await page.keyboard.type('!');
  expect(await markdown()).toBe('two\n\none!\n\nthree\n\nfour');
});

test('one selected image can be copied and cut', async () => {
  const image = '![dot](data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=)';
  await mount(`one\n\n${image}\n\ntwo`);
  await page.evaluate(() => {
    window.copied = [];
    navigator.clipboard.write = async (items) =>
      window.copied.push(await (await items[0].getType('text/plain')).text());
    navigator.clipboard.writeText = async (text) => window.copied.push(text);
  });
  await page.locator('.blk-img').click();
  await press('ControlOrMeta+x');
  await expect.poll(() => page.evaluate(() => window.copied)).toEqual([image]);
  expect(await markdown()).toBe('one\n\ntwo');
});

test('@ and [[ link a note; pasting an address over text makes a link', async () => {
  await mount('');
  await caret(0, 0);
  await page.keyboard.type('ask @Al');
  await press('Enter');
  expect(await markdown()).toBe('ask [[Alpha]]');
  await mount('read this');
  await caret(0, 5, 9);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'https://example.com/a');
    window.clipboard('paste', data);
  });
  expect(await markdown()).toBe('read [this](https://example.com/a)');
});

test('editing one block leaves every other byte alone', async () => {
  const source =
    '# Title\n* star\n* list\n\n\nPara __one__ here  \n\n3. three\n7. seven\n\n~~~\nfence\n~~~\n***\n| a|b |\n|-|:-:|\n|1|2|\n';
  await mount(source);
  const index = await page.evaluate(() => window.editor.blocks.findIndex((entry) => entry.text.startsWith('Para')));
  await caret(index, 4);
  await page.keyboard.type('!');
  expect(await markdown()).toBe(source.replace('Para', 'Para!'));
});
