// Comments on blocks. They stand at the end of the note as HTML comments, one line
// each, so other Markdown apps keep them and show nothing:
//
//   <!-- comment ^block-id 2026-12-24T09:15:00Z: The text -->
//
// The editor keeps these lines away from the blocks. Rules: docs/spec/nfm.md section 23.

const COMMENT = String.raw`<!-- comment \^([A-Za-z0-9][\w-]{0,63}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ): ([^\r\n]*) -->`;
const LINE = new RegExp(`^${COMMENT}$`);
const TAIL = new RegExp(`(?:(?:^|\\r?\\n)(?:\\r?\\n)?${COMMENT})+\\s*$`);

const encode = (text) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/-(?=[->])/g, '&#45;')
    .replace(/\n/g, '&#10;');
const decode = (text) => text.replace(/&#10;/g, '\n').replace(/&#45;/g, '-').replace(/&amp;/g, '&');

/** Split a note's body into its blocks and the comment lines behind them. */
export function splitComments(body) {
  if (!body.includes('<!-- comment ^')) return { body, comments: '' };
  const at = body.search(TAIL);
  if (at < 0) return { body, comments: '' };
  return { body: body.slice(0, at), comments: body.slice(at) };
}

/** @returns {{block:string, at:string, text:string}[]} */
export const readComments = (source) =>
  source
    .split(/\r?\n/)
    .map((line) => LINE.exec(line))
    .filter(Boolean)
    .map(([, block, at, text]) => ({ block, at, text: decode(text) }));

/** The lines for these comments, with what is needed before them. */
export const writeComments = (comments) =>
  comments.map(({ block, at, text }) => `\n\n<!-- comment ^${block} ${at}: ${encode(text.trim())} -->`).join('');
