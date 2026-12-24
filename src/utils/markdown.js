// Markdown rendering with Obsidian-style [[wikilinks]].
//
// - markdown-html.js, NoteForge's own renderer, turns the text into HTML.
// - [[Target]] / [[Target|alias]] become anchors carrying a `data-wikilink`
//   attribute, styled differently when the target note does not exist yet.
// - DOMPurify sanitizes the final HTML so note content can never inject script.

import { escapeHtml, escapeAttr, normalizeTitle } from './helpers.js';
import { extractWikilinks } from './wikilinks.js';
import { inlineTokens, shownText } from './inline.js';
import { inlineHtml, markdownHtml, wholeHtml } from './markdown-html.js';
import { splitFrontmatterSource } from './frontmatter-boundary.js';

// Re-export so existing importers of markdown.js keep working.
export { extractWikilinks };

// Titles that currently resolve to a real note (normalized). Updated by the app
// before each render so missing links can be styled/created on click.
let knownTitles = new Set();
const renderContexts = [];
let transclusionRenderer = null;

export function setTransclusionRenderer(renderer) {
  transclusionRenderer = typeof renderer === 'function' ? renderer : null;
}

let math = null;
/** Formulas draw once their code is loaded; until then they show as source. */
export function setMathRenderer(renderer) {
  math = renderer;
}

export function setKnownTitles(titles) {
  knownTitles = new Set(Array.from(titles, normalizeTitle));
}

/** One wikilink or embed as HTML. */
function wikiHtml(link) {
  if (link.embedded && link.fragment?.startsWith('^')) {
    return (
      transclusionRenderer?.(link, renderContexts.at(-1)) ||
      `<aside class="transclusion transclusion--unavailable" role="note" contenteditable="false">Embedded block ${escapeHtml(link.target)}#${escapeHtml(link.fragment)}</aside>`
    );
  }
  const cls = knownTitles.has(normalizeTitle(link.target)) ? 'wikilink' : 'wikilink wikilink--missing';
  return (
    `<a href="#" class="${cls}" data-wikilink="${escapeAttr(link.target)}"${link.fragment ? ` data-fragment="${escapeAttr(link.fragment)}"` : ''}>` +
    `${escapeHtml(shownText({ type: 'wiki', link }))}</a>`
  );
}

let DOMPurify;
let rendererReady = null;
// Loads DOMPurify on first use. It is a lazy chunk, so it does not count toward
// the startup shell; every importer awaits this once before it renders (the app
// during startup, the test harness pages before they run).
export function loadMarkdownRenderer() {
  rendererReady ??= import('dompurify').then((module) => {
    DOMPurify = module.default;
    configureSanitizer();
  });
  return rendererReady;
}
function configureSanitizer() {
  // Keep wikilink + task-list attributes through sanitization. DOMPurify's Node
  // export is an uninitialised factory when no DOM exists; pure Node services may
  // import this module to register render hooks without rendering HTML.
  if (typeof DOMPurify.addHook === 'function') {
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && node.getAttribute('data-wikilink') !== null) {
        node.setAttribute('href', '#');
      }
      // Open real external links in a new tab, safely.
      if (node.tagName === 'A' && /^https?:\/\//i.test(node.getAttribute('href') || '')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
}

const PURIFY_CONFIG = {
  // Allow collapsible <details>/<summary> (with the `open` state) so toggle
  // blocks render as native disclosure widgets. Everything else is sanitized.
  ADD_TAGS: ['details', 'summary', 'aside'],
  ADD_ATTR: ['data-wikilink', 'data-fragment', 'target', 'rel', 'open', 'contenteditable', 'role', 'aria-label'],
  // Note content is untrusted (import, clipper, share target, paste). An inline
  // `style` lets it cover the whole app with a fixed-position element or fetch
  // a remote url(); the renderer itself never emits one.
  FORBID_ATTR: ['style'],
};

/** Run one of the renderers with the note it belongs to, then sanitize. */
function sanitized(options, html) {
  renderContexts.push({
    resolveNote: options.resolveNote || null,
    sourceNoteId: options.sourceNoteId || null,
    maxDepth: Number.isInteger(options.maxDepth) ? Math.max(1, Math.min(options.maxDepth, 5)) : 5,
    depth: Number.isInteger(options.depth) ? options.depth : 0,
    chain: Array.isArray(options.chain) ? options.chain : [],
    budget: options.budget || { used: 0, max: 50 },
  });
  try {
    return DOMPurify.sanitize(html(), PURIFY_CONFIG);
  } finally {
    renderContexts.pop();
  }
}

/** Render markdown (with wikilinks) to sanitized HTML. */
export const renderMarkdown = (md, options = {}) =>
  sanitized(options, () => markdownHtml(splitFrontmatterSource(md).body || '', { wiki: wikiHtml, math }));

/** Render one block's inline markdown to sanitized HTML; the caller's own row
 * supplies the block element. */
export const renderInline = (md, options = {}) =>
  sanitized(options, () => wholeHtml(md, { math }) ?? inlineHtml(inlineTokens(md), md, { wiki: wikiHtml }));

/** First non-empty line, stripped of markdown heading syntax — a title guess. */
export function deriveTitle(content) {
  const line = String(content || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return '';
  return line
    .replace(/^#+\s*/, '')
    .replace(/[*_`]/g, '')
    .slice(0, 120);
}
