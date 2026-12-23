// The Collections formula language: values, blanks, limits, and that nothing in it can reach code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FormulaError, parseFormula, runFormula, renameInFormula, toBasesFormula } from '../src/utils/formula.js';
const row = {
  Price: 12.5,
  Qty: 4,
  Name: 'Mixer A',
  Due: '2026-12-25',
  'Unit price': 0.1,
  Done: false,
  Tags: ['a', 'b'],
  Blank: null,
};
const f = (s) => runFormula(parseFormula(s), { prop: (n) => row[n], today: () => '2026-12-23' });
for (const [s, v] of [
  ['Price*Qty', 50],
  ['1+2*3', 7],
  ['2^3^2', 512],
  ['prop("Unit price")+0.2', 0.3],
  ['if(Done,"y","n")', 'n'],
  ['Done ? 1 : 2', 2],
  ['Name.lower().contains("mixer")', true],
  ['Blank*3', null],
  ['Blank+"x"', 'x'],
  ['dateBetween(Due,today())', 2],
  ['dateAdd(Due,1,"months")', '2027-01-25'],
  ['Due + "1 week"', '2027-01-01'],
  ['Due - today()', 2],
  ['Tags.length', 2],
  ['length("héllo")', 5],
  ['not Done and Qty >= 4', true],
  ['round(2.345,2)', 2.35],
  ['note["Unit price"]*10', 1],
  ['note.Price', 12.5],
  ['-Price', -12.5],
  ['join(Tags,"-")', 'a-b'],
  ['10/0', null],
  ['min(Tags.length,9)', 2],
  ['empty(Blank)', true],
  ['Price == 12.5', true],
  ['toFixed(3,2)', '3.00'],
  ['month(Due)', 12],
  ['1 - 2 - 3', -4],
])
  test(s, () => assert.deepEqual(f(s), v));
for (const s of [
  'constructor("x")',
  'Name.constructor',
  'toString.call(1)',
  'prop(Name)',
  '1 +',
  'foo(1)',
  '(1',
  '"abc',
  'a = 1',
  '`x`',
  '__proto__(1)',
  'hasOwnProperty("x")',
  'Name["constructor"]("x")',
])
  test('rejected: ' + s, () => assert.throws(() => f(s), FormulaError));
test('a deeply nested formula is refused', () =>
  assert.throws(() => f('('.repeat(500) + '1' + ')'.repeat(500)), /deeply/));
test('text is never treated as a number', () => assert.throws(() => f('Name*2'), /number/));
test('renaming a property rewrites every way it can be written', () => {
  assert.equal(
    renameInFormula('Price * prop("Price") + note.Price + Name.lower()+Price(1)', 'Price', 'Unit cost'),
    'prop("Unit cost") * prop("Unit cost") + prop("Unit cost") + Name.lower()+Price(1)',
  );
});
test('formulas translate to Obsidian Bases', () => {
  assert.equal(
    toBasesFormula(parseFormula('if(empty(Price), 0, (Price + 1) * Qty).round(2)'), (n) => 'note["' + n + '"]'),
    'if(note["Price"].isEmpty(), 0, (note["Price"] + 1) * note["Qty"]).round(2)',
  );
});
