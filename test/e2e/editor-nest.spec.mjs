// Blocks that hold blocks: callouts, quotes, toggles, columns and what stands under
// a list item. Real keyboard and mouse, in all three engines.
import { test, expect } from '@playwright/test';
import { caret, markdown, mount, press, useEditorPage } from './support/editor-page.mjs';

let page;
useEditorPage((fresh) => {
  page = fresh;
});

/** The blocks inside nest number n, counted over the whole note. */
const nest = (n) => page.locator('.blk-nest').nth(n);
const text = (root, n) => root.locator(':scope > .blk-row > .blk').nth(n);
const row = (content) => page.locator('.blk-row', { hasText: content }).last();
const type = (value) => page.keyboard.type(value);
const undo = 'ControlOrMeta+z';

test('a callout holds blocks, and its type can change', async () => {
  await mount('> [!note] first\n\nafter');
  await text(nest(0), 0).click();
  await press('End', 'Enter');
  await type('- item');
  await press('Enter');
  await type('two');
  expect(await markdown()).toBe('> [!note]\n> first\n> \n> - item\n> - two\n\nafter');
  await page.getByLabel('Callout type').selectOption('warning');
  await expect(page.locator('.blk--callout-warning')).toHaveCount(1);
  expect(await markdown()).toBe('> [!warning]\n> first\n> \n> - item\n> - two\n\nafter');
  await press(undo);
  await expect(page.locator('.blk--callout-note')).toHaveCount(1);
});

test('Enter on an empty last line leaves a callout; Backspace at its start takes it apart', async () => {
  await mount('> [!tip] inside');
  await text(nest(0), 0).click();
  await press('End', 'Enter', 'Enter');
  await type('outside');
  expect(await markdown()).toBe('> [!tip] inside\n\noutside');
  await press('ArrowUp', 'Home', 'Backspace');
  expect(await markdown()).toBe('inside\n\noutside');
  await expect(page.locator('.blk-callout')).toHaveCount(0);
  await press(undo);
  expect(await markdown()).toBe('> [!tip] inside\n\noutside');
});

test('the arrows walk into and out of nested blocks', async () => {
  await mount('top\n\n> one\n>\n> - two\n\nbottom');
  await caret(0, 3);
  await press('ArrowDown');
  await type('A');
  await press('ArrowDown');
  await type('B');
  await press('ArrowDown');
  await type('C');
  expect(await markdown()).toBe('top\n\n> Aone\n> \n> - Btwo\n\nCbottom');
  await press('ArrowUp');
  await type('D');
  expect(await markdown()).toBe('top\n\n> Aone\n> \n> - BtwoD\n\nCbottom');
  await press(undo, undo, undo, undo);
  expect(await markdown()).toBe('top\n\n> one\n>\n> - two\n\nbottom');
});

test('a toggle opens, closes, and is written in its title and body', async () => {
  await mount('');
  await caret(0, 0);
  await type('/toggle');
  await press('Enter');
  await type('Trip & plan');
  await press('Enter');
  await type('pack');
  expect(await markdown()).toBe('<details>\n<summary>Trip & plan</summary>\n\npack\n\n</details>\n\n');
  const arrow = page.getByRole('button', { name: 'Close Trip & plan' });
  await arrow.click();
  await expect(page.locator('.blk-nest')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open Trip & plan' }).click();
  await expect(text(nest(0), 0)).toHaveText('pack');
  await text(nest(0), 0).click();
  await press('End');
  await type(' </details>');
  await press('Enter');
  await type('</details>');
  await press('Enter');
  await type('still inside');
  expect(await page.evaluate(() => window.editor.blocks.length)).toBe(2);
  await page.evaluate((source) => window.mount(source), await markdown());
  await expect(page.locator('.blk-toggle')).toHaveCount(1);
});

test('Tab puts a block under a list item, Shift+Tab takes it out', async () => {
  await mount('1. one\n2. two\n\npara');
  await caret(2, 4);
  await press('Tab');
  expect(await markdown()).toBe('1. one\n2. two\n\n   para');
  await press('Enter');
  await type('more');
  expect(await markdown()).toBe('1. one\n2. two\n\n   para\n\n   more');
  await press('Enter', 'Enter');
  await type('out');
  expect(await markdown()).toBe('1. one\n2. two\n\n   para\n\n   more\n\nout');
  await press('ArrowUp', 'Shift+Tab');
  expect(await markdown()).toBe('1. one\n2. two\n\n   para\n\nmore\n\nout');
});

test('numbers go on past what stands under an item', async () => {
  await mount('1. one\n\n   under\n\n2. two\n3. three');
  await expect(page.locator('.blk-marker--num')).toHaveText(['1.', '2.', '3.']);
  await caret(2, 3);
  await type('!');
  expect(await markdown()).toBe('1. one\n\n   under\n\n2. two!\n3. three');
});

test('columns: insert, type in each, drag a block across, and take apart', async () => {
  await mount('');
  await caret(0, 0);
  await type('/columns');
  await press('Enter');
  await type('left');
  await press('ArrowDown');
  await type('right');
  const two = '::: columns\n\n::: column\n\nleft\n\n::: column\n\nright\n\n:::\n\n';
  expect(await markdown()).toBe(two);
  const [left, right] = [await text(nest(0), 0).boundingBox(), await text(nest(1), 0).boundingBox()];
  expect(right.x).toBeGreaterThan(left.x + 200);
  expect(Math.abs(right.y - left.y)).toBeLessThan(2);
  await page.locator('.blk-nest .blk-row').first().hover();
  await page
    .locator('.blk-nest .blk-handle')
    .first()
    .dragTo(text(nest(1), 0), { targetPosition: { x: 20, y: 24 } });
  expect(await markdown()).toBe('::: columns\n\n::: column\n\n\n\n::: column\n\nright\n\nleft\n\n:::\n\n');
  await caret(1, 0);
  await press(undo);
  expect(await markdown()).toBe(two);
});

test('a block dragged to the right edge of another makes columns', async () => {
  await mount('one\n\ntwo\n\nthree');
  await row('three').hover();
  const box = await row('one').boundingBox();
  await row('three')
    .locator('.blk-handle')
    .dragTo(row('one'), { targetPosition: { x: box.width - 10, y: box.height / 2 } });
  expect(await markdown()).toBe('::: columns\n\n::: column\n\none\n\n::: column\n\nthree\n\n:::\n\ntwo');
});

test('a list item moves with everything under it', async () => {
  await mount('- one\n  - sub\n\n    note\n- two\n- three');
  await caret(0, 1);
  await press('Alt+Shift+ArrowDown');
  expect(await markdown()).toBe('- two\n- one\n  - sub\n\n    note\n\n- three');
  await press('ControlOrMeta+d');
  expect((await markdown()).match(/ {4}note/g)).toHaveLength(2);
  await press(undo, undo);
  expect(await markdown()).toBe('- one\n  - sub\n\n    note\n- two\n- three');
});

test('several blocks turn into one callout, and Ungroup puts them back', async () => {
  await mount('one\n\n- two\n\nthree');
  await page.evaluate(() => window.editor.selectBlocks(window.editor.blocks.slice(0, 2).map((block) => block.id)));
  await press('ControlOrMeta+/');
  await page.getByRole('menuitem', { name: 'Turn into…' }).click();
  await page.getByRole('option', { name: 'Callout' }).click();
  expect(await markdown()).toBe('> [!note]\n> one\n> \n> - two\n\nthree');
  await page.evaluate(() => window.editor.selectBlocks([window.editor.blocks[0].id]));
  await press('ControlOrMeta+/');
  await page.getByRole('menuitem', { name: 'Ungroup' }).click();
  expect(await markdown()).toBe('one\n\n- two\n\nthree');
});

test('formatting, selection and undo work inside, as deep as it goes', async () => {
  await mount('> [!note]\n> - item\n>\n>   > deep words\n\nend');
  const deep = page.locator('.blk-nest .blk-nest .blk', { hasText: 'deep words' }).last();
  await deep.dblclick({ position: { x: 20, y: 10 } });
  await press('ControlOrMeta+b');
  expect(await markdown()).toBe('> [!note]\n> - item\n> \n>   > **deep** words\n\nend');
  await press('ControlOrMeta+a', 'ControlOrMeta+a');
  await expect(page.locator('.blk-row--selected')).toHaveCount(1);
  await press('Escape');
  await deep.click();
  await press(undo);
  expect(await markdown()).toBe('> [!note]\n> - item\n>\n>   > deep words\n\nend');
});

test('a drag that leaves a callout selects whole blocks around it', async () => {
  await mount('> [!note] inside\n\nmiddle\n\nlast');
  const from = await text(nest(0), 0).boundingBox();
  const to = await row('middle').boundingBox();
  await page.evaluate(() => {
    window.seen = [];
    for (const type of ['mousedown', 'mousemove', 'mouseup', 'click', 'focusin', 'focusout'])
      document.addEventListener(type, ({ target }) =>
        window.seen.push(
          `${type} ${target.className || target.nodeName} ${document.querySelectorAll('.blk-row--selected').length}`,
        ),
      );
  });
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 80, to.y + 10, { steps: 6 });
  await page.mouse.up();
  const seen = (await page.evaluate(() => window.seen)).join('\n');
  await expect(page.locator('.blk-row--selected'), seen).toHaveCount(2);
  await press('Delete');
  expect(await markdown()).toBe('last');
});

test('editing one nested block leaves every other byte alone', async () => {
  const source =
    '* star\n\n     odd indent\n     still\n\n<details open>\n<summary>A</summary>\n* x\n+ y\n</details>\n\n> 3. three\n>7. seven\n\n:::  columns\n:::column\n__a__\n::: column\n\n\nb\n:::\n';
  await mount(source);
  expect(await markdown()).toBe(source);
  await page.locator('.blk-nest .blk', { hasText: /^b$/ }).click();
  await press('End');
  await type('!');
  expect(await markdown()).toBe(source.replace('\nb\n', '\nb!\n'));
});
