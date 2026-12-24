// The block being edited: Markdown source shown with its formatting. The element's
// textContent is always exactly the source, so a caret offset in it is an offset in
// the note. Markers are hidden until the caret touches the mark they belong to.

import { inlineTokens } from './inline.js';

const ELEMENT = { strong: 'strong', em: 'em', del: 'del', mark: 'mark', code: 'code', link: 'a', url: 'a', wiki: 'a' };

const marker = (text) => {
  const node = document.createElement('span');
  node.className = 'lt-m';
  node.textContent = text;
  return node;
};

function build(tokens, source, marks) {
  const out = document.createDocumentFragment();
  for (const token of tokens) {
    const name = token.type === 'tag' ? token.tag : ELEMENT[token.type];
    if (token.type === 'esc' || name) {
      const node = document.createElement(name ?? 'span');
      node.className = token.type === 'wiki' ? 'lt wikilink' : 'lt';
      marks.push({ node, start: token.start, end: token.end });
      let { from, to } = token;
      if (token.type === 'wiki') {
        const inner = token.link;
        const shown = inner.displayRaw?.trim() ? inner.displayRaw : null;
        to = token.end - 2;
        from = shown ? to - shown.length : inner.targetStart;
      }
      if (from > token.start) node.append(marker(source.slice(token.start, from)));
      node.append(token.children ? build(token.children, source, marks) : source.slice(from, to));
      if (to < token.end) node.append(marker(source.slice(to, token.end)));
      out.append(node);
    } else if (token.type === 'image' || token.type === 'html' || token.type === 'entity') {
      const node = document.createElement('span');
      node.className = 'lt-src';
      node.textContent = source.slice(token.start, token.end);
      out.append(node);
    } else out.append(source.slice(token.start, token.end));
  }
  out.normalize();
  return out;
}

const shape = (node) =>
  [...node.childNodes]
    .map((child) =>
      child.nodeType === 3
        ? child.data
        : `<${child.localName}.${child.classList.value.replace(' is-open', '')}>${shape(child)}</>`,
    )
    .join('');

/** Show `source` in `element`. Leaves the DOM alone when it already looks right, so
 * ordinary typing never replaces the text node the browser is typing into.
 * @returns {boolean} whether the nodes were replaced (and the caret lost) */
export function showLive(element, source) {
  const marks = [];
  const next = build(inlineTokens(source), source, marks);
  // A trailing line break needs something after it to be visible.
  if (source.endsWith('\n')) next.append(document.createElement('br'));
  const same = shape(element) === shape(next);
  if (!same) element.replaceChildren(next);
  const nodes = same ? element.querySelectorAll('.lt') : marks.map((mark) => mark.node);
  element.__marks = marks.map(({ start, end }, index) => ({ node: nodes[index], start, end }));
  return !same;
}

/** Reveal the markers of every mark the range [start, end] touches. */
export function openMarks(element, start, end = start) {
  for (const mark of element.__marks ?? [])
    mark.node.classList.toggle('is-open', start <= mark.end && end >= mark.start);
}

/** The text position for a source offset: { node, offset }. */
export function textPosition(element, offset) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = Math.max(0, offset);
  let last = null;
  while (walker.nextNode()) {
    last = walker.currentNode;
    if (left <= last.length) return { node: last, offset: left };
    left -= last.length;
  }
  return last ? { node: last, offset: last.length } : { node: element, offset: 0 };
}

/** The source offset of a DOM position inside `element`. */
export function offsetIn(element, node, offset) {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.setEnd(node, offset);
  return range.toString().length;
}
