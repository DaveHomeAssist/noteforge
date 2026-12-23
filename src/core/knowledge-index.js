// Rebuildable contextual-link index. It is not authoritative data and loads
// after the first usable note so a large vault never delays the app shell.

import { EdgeIndex } from './edge-index.js';
import { createMentionScanner, occurrenceContext } from '../utils/link-analysis.js';

export class KnowledgeIndex {
  constructor(db) {
    this.db = db;
    this.edges = new EdgeIndex(db);
    this.mentions = new Map();
    this.sourceMentions = new Map();
    this.#rebuildMentions();
  }

  #indexMentions(note, scanner = createMentionScanner(this.db.linkCandidates())) {
    const mentions = scanner(note.content, { sourceId: note.id }).map((mention) =>
      Object.freeze({ ...mention, sourceId: note.id, sourceTitle: note.title }),
    );
    this.sourceMentions.set(note.id, mentions);
    for (const occurrence of mentions) {
      const targetEntries = this.mentions.get(occurrence.targetId) || [];
      targetEntries.push(occurrence);
      this.mentions.set(occurrence.targetId, targetEntries);
    }
  }

  #rebuildMentions() {
    this.mentions.clear();
    this.sourceMentions.clear();
    const scanner = createMentionScanner(this.db.linkCandidates());
    for (const note of this.db.getAllNotes()) this.#indexMentions(note, scanner);
  }

  rebuild() {
    this.edges.rebuild();
    this.#rebuildMentions();
  }

  /** The visible rebuild action: every derived link set, with what it corrected. */
  repair() {
    const result = this.edges.repair();
    this.#rebuildMentions();
    return result;
  }

  refreshSource(note) {
    this.edges.refresh(note);
    for (const occurrence of this.sourceMentions.get(note.id) || []) {
      const next = (this.mentions.get(occurrence.targetId) || []).filter((entry) => entry.sourceId !== note.id);
      if (next.length) this.mentions.set(occurrence.targetId, next);
      else this.mentions.delete(occurrence.targetId);
    }
    this.sourceMentions.delete(note.id);
    if (!note.isTrashed) this.#indexMentions(note);
  }

  backlinkOccurrencesFor(id) {
    const target = this.db.getNote(id);
    return this.edges.to(id, 'link', 'embed').flatMap(({ source: sourceId, via, token }) => {
      const source = this.db.getNote(sourceId);
      if (!source || !target) return [];
      return [
        Object.freeze({
          sourceId,
          sourceTitle: source.title,
          targetId: id,
          targetTitle: target.title,
          via,
          start: token.start,
          end: token.end,
          target: token.target,
          display: token.display,
          fragment: token.fragment,
          embedded: token.embedded,
          ...occurrenceContext(source.content, token.start, token.end),
        }),
      ];
    });
  }

  unlinkedMentionsFor(id) {
    return [...(this.mentions.get(id) || [])];
  }

  graphEdges() {
    return this.db.getAllNotes().flatMap((note) => {
      const targets = new Set(this.edges.from(note.id, 'link', 'embed').map((edge) => edge.target));
      return [...targets].map((target) => ({ source: note.id, target }));
    });
  }
}
