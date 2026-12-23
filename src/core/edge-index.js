// One set of typed edges between live notes: `parent` (outline tree), `link` and
// `embed` (wikilinks in the body), and `relation` (a quoted wikilink in a
// frontmatter property). Backlinks, the graph and child lists read it. It is
// derived, never saved, and can be rebuilt from the notes at any time.

import { splitFrontmatterSource } from '../utils/frontmatter-boundary.js';
import { parseWikilinks } from '../utils/wikilinks.js';

/** @typedef {{type:'parent'|'link'|'embed'|'relation', source:string, target:string, property?:string, via?:string, token?:any}} Edge */

const RELATION_RE = /(["'])(\[\[[^\]\n]+\]\])\1/g;

/** Quoted wikilinks in the frontmatter, each with the top-level property it sits under. */
function* relationTokens(content) {
  const split = splitFrontmatterSource(content);
  if (!split.hasFrontmatter) return;
  let property = '';
  for (const line of split.source.slice(0, split.bodyStart).split('\n')) {
    property = /^([^\s#:-][^:]*):(?:\s|$)/.exec(line)?.[1].trim() ?? property;
    for (const match of line.matchAll(RELATION_RE))
      for (const token of parseWikilinks(match[2])) yield { property, token };
  }
}

const identify = (edge) =>
  JSON.stringify([edge.type, edge.source, edge.target, edge.property ?? edge.token?.start ?? null]);

export class EdgeIndex {
  /** @param {{getAllNotes():any[], getNote(id:string):any, resolveTitleResult(title:string):any}} db */
  constructor(db) {
    this.db = db;
    this.outgoing = new Map();
    this.incoming = new Map();
    this.rebuild();
  }

  /** @returns {Edge[]} */
  #edgesOf(note) {
    const edges = [];
    const add = (type, target, extra) => {
      const resolved = this.db.resolveTitleResult(target);
      if (resolved.status === 'resolved' && resolved.note.id !== note.id)
        edges.push({ type, source: note.id, target: resolved.note.id, via: resolved.via, ...extra });
    };
    if (note.parentId && this.db.getNote(note.parentId))
      edges.push({ type: 'parent', source: note.id, target: note.parentId });
    for (const token of parseWikilinks(note.content)) add(token.embedded ? 'embed' : 'link', token.target, { token });
    for (const { property, token } of relationTokens(note.content)) add('relation', token.target, { property });
    return edges;
  }

  #add(note) {
    const edges = this.#edgesOf(note);
    this.outgoing.set(note.id, edges);
    for (const edge of edges) {
      const entries = this.incoming.get(edge.target);
      if (entries) entries.push(edge);
      else this.incoming.set(edge.target, [edge]);
    }
  }

  rebuild() {
    this.outgoing.clear();
    this.incoming.clear();
    for (const note of this.db.getAllNotes()) this.#add(note);
  }

  /** Replace the edges that start at one note. Names must not have changed. */
  refresh(note) {
    for (const { target } of this.outgoing.get(note.id) ?? []) {
      const rest = (this.incoming.get(target) ?? []).filter((edge) => edge.source !== note.id);
      if (rest.length) this.incoming.set(target, rest);
      else this.incoming.delete(target);
    }
    this.outgoing.delete(note.id);
    if (!note.isTrashed && !note.isArchived) this.#add(note);
  }

  /** @returns {Edge[]} */
  from(id, ...types) {
    return (this.outgoing.get(id) ?? []).filter((edge) => !types.length || types.includes(edge.type));
  }

  /** @returns {Edge[]} */
  to(id, ...types) {
    return (this.incoming.get(id) ?? []).filter((edge) => !types.length || types.includes(edge.type));
  }

  /** Rebuild from the notes and report how far the index had drifted. */
  repair() {
    const list = () => [...this.outgoing.values()].flat().map(identify);
    const before = new Set(list());
    this.rebuild();
    const after = list();
    const corrected = after.filter((edge) => !before.delete(edge)).length + before.size;
    return { edges: after.length, corrected };
  }
}
