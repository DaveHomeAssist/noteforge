// Deterministic Markdown generator for round-trip tests. It favours the inputs
// that serializers usually rewrite: odd markers, loose spacing, CRLF, unclosed
// fences, ragged tables, hand-numbered lists and stray whitespace.

/** Small deterministic PRNG (mulberry32), so a failing note can be replayed. */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  'alpha beta [[Note]] [[A#^x|b]] ![[N#^q]] `code` **bold** café 日本 @due(2026-12-24) a|b \\| ^id ^ # > - 1. --- ``` <b> </details>'.split(
    ' ',
  );

export function randomMarkdown(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const words = (max = 5) => Array.from({ length: 1 + Math.floor(random() * max) }, () => pick(WORDS)).join(' ');
  const pad = () => pick(['', '', '', ' ', '  ', '\t', '   ']);
  const line = () =>
    pick([
      () => words(8) + pad(),
      () =>
        `${pick(['#', '##', '###', '####', '######'])}${pick([' ', '  ', '\t'])}${words()}${pick(['', ' #', ' ^h1'])}`,
      () => `${pick(['', '  ', '    ', ' ', '\t'])}${pick(['-', '*', '+'])} ${words()}${pick(['', ' ^b-1', '  '])}`,
      () => `${pick(['', '  '])}${pick(['1', '2', '7', '10'])}. ${words()}`,
      () => `${pick(['', '  '])}${pick(['-', '*'])} [${pick([' ', 'x', 'X'])}] ${words()}`,
      () => `>${pick(['', ' ', '  '])}${pick([words(), '[!note] Hi', ''])}`,
      () => pick(['---', '***', '___', '- - -', '---  ']),
      () => pick(['@date(2026-12-23)', '@date(2026-12-23)  ', ' @date(2026-12-23)', '@date(2026-12-23) ^d']),
      () => pick(['![a](b.png)', '![](x.jpg) ', '![a b](c d)']),
      () => pick(['```', '```js', '````', '~~~', ' ```', '``` end']),
      () => pick(['| a | b |', '|a|b', 'a | b', '| --- | :-: |', '|:--|', '| x \\| y | \\\\ |', '--- | ---']),
      () => pick(['<details>', '<details open>', '</details>', '<summary>s</summary>', '<div>', '<!-- c -->']),
      () => pick(['', '', '', ' ', '\t']),
    ])();
  const style = pick(['\n', '\n', '\n', '\r\n', '\r', null]);
  const eol = () => style ?? pick(['\n', '\r\n', '\r']);
  let out =
    random() < 0.25 ? `---${eol()}k: ${pick(['1', 'text', '[a, b]', '"q"'])}${eol()}---${pick([eol(), ''])}` : '';
  const count = Math.floor(random() * 14);
  for (let index = 0; index < count; index++) out += line() + (index < count - 1 || random() < 0.5 ? eol() : '');
  return out;
}
