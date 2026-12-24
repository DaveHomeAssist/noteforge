// Note editor shell: title, tag chips, the Notion-style block canvas, a
// backlinks panel, and live autosave. The content area is a BlockEditor (see
// block-editor.js); note.content stays a markdown string via its serialize().

import { BlockEditor } from './block-editor.js';
import { BannerControl } from './banner.js';
import { escapeHtml, debounce, formatDate } from '../utils/helpers.js';
import { icon } from '../ui/icons.js';
import { bindActionMenu } from '../ui/action-menu.js';

export class Editor {
  /**
   * @param {HTMLElement} container
   * @param {import('../core/database.js').Database} db
   * @param {{ openNote:(id:string,opts?:object)=>void, openOrCreateByTitle:(t:string,fragment?:string)=>void,
   *   requestRename?:(id:string,title:string)=>void, previewMention?:(mention:object)=>void,
   *   showProperties?:(id:string)=>void, toggleContext?:()=>void, reviewStorage?:()=>Promise<void>|void, announce?:(message:string)=>void }} actions
   */
  constructor(container, db, actions) {
    this.container = container;
    this.db = db;
    this.actions = actions;
    this.currentId = null;
    this.blockEditor = null;
    this.banner = null;
    this.OutlineView = null;
    this.outlineReady = null;
    this.phase5Enhancer = null;
    this.autosave = debounce(() => this.#save(), Number(db.config?.autosaveMs) || 400);
    this.unsubscribePersistence = db.subscribePersistence?.(() => this.#reflectSaveState());
    this.#renderEmpty();
  }

  /** Change the autosave debounce interval (from Settings). Flushes anything pending. */
  setAutosaveInterval(ms) {
    const n = Number(ms) > 0 ? Number(ms) : 400;
    this.autosave.flush?.();
    this.autosave = debounce(() => this.#save(), n);
  }

  /** Load the optional heading outline after the first usable editor paint. */
  async enableOutline() {
    if (this.OutlineView) return this.outline;
    if (this.outlineReady) return this.outlineReady;
    this.outlineReady = import('./outline-view.js')
      .then(({ OutlineView }) => {
        this.OutlineView = OutlineView;
        const note = this.currentId ? this.db.getNote(this.currentId) : null;
        if (note) this.#mountOutline(note.content);
        return this.outline;
      })
      .catch((error) => {
        this.outlineReady = null;
        throw error;
      });
    return this.outlineReady;
  }

  enablePhase5(enhancer) {
    this.phase5Enhancer = enhancer;
    this.blockEditor?.setEnhancer(enhancer);
  }

  open(id, { focus = null, discardPending = false, headingAnchor = null, blockId = null, resetHistory = false } = {}) {
    // Persist the OUTGOING note's buffered (debounced) edits before we switch —
    // flush runs #save() synchronously while currentId/blockEditor still point at
    // the note being left, so a fast note-switch never drops unsaved typing.
    // Application completion callbacks use normal opens/syncAuthoritative so
    // they retain later typing. Explicit discard remains an opt-in operation.
    if (discardPending) this.autosave.cancel();
    else this.flushPending();
    const note = this.db.getNote(id);
    if (!note) return this.#renderEmpty();
    if (!discardPending && id === this.currentId && this.blockEditor?.isComposing) return;
    this.currentId = id;
    this.#render(note, resetHistory || this._sourceContent !== note.content);
    if (focus === 'title') {
      const el = this.container.querySelector('.editor__title');
      if (el) {
        el.focus();
        el.select();
      }
    } else if (focus === 'content') {
      this.blockEditor?.focusFirst();
    } else if (blockId) {
      queueMicrotask(() => this.blockEditor?.jumpToBlock(blockId));
    } else if (headingAnchor) {
      queueMicrotask(() => this.blockEditor?.jumpToHeading(headingAnchor));
    }
  }

  /**
   * Adopt changed source only when local typing has been submitted. Metadata
   * refreshes defer while editing; committed source changes reset old history.
   */
  refresh() {
    if (!this.currentId) return;
    const note = this.db.getNote(this.currentId);
    if (!note) {
      this.currentId = null;
      this.#renderEmpty();
      return;
    }
    const active = document.activeElement;
    const source = this.blockEditor?.serialize();
    if (source !== undefined && source !== this._sourceContent) return;
    const replaced = this._sourceContent !== note.content;
    if (!replaced && active?.classList.contains('editor__title')) return;
    if (!replaced && this.blockEditor?.isEditing()) return;
    if (!replaced && this.banner?.isBusy()) return;
    const title = this.container.querySelector('.editor__title');
    const titleDraft = title?.value !== this._sourceTitle ? title?.value : null;
    const wasTitle = active === title;
    const titleSelection = wasTitle ? [title.selectionStart, title.selectionEnd] : null;
    const wasBlock = this.blockEditor?.host.contains(active);
    const wasTagInput = active?.classList.contains('editor__tag-input');
    const wasMenu = active?.matches('.editor__menu-toggle, .editor__pin');
    this.#render(note, replaced);
    const nextTitle = this.container.querySelector('.editor__title');
    if (titleDraft !== null && nextTitle) nextTitle.value = titleDraft;
    this.#reflectSaveState();
    if (wasTitle && nextTitle) {
      nextTitle.focus();
      nextTitle.setSelectionRange(...titleSelection);
    } else if (wasBlock) {
      this.blockEditor?.focusFirst();
    } else if (wasTagInput) {
      const ti = this.container.querySelector('.editor__tag-input');
      if (ti) ti.focus();
    } else if (wasMenu) {
      this.container.querySelector('.editor__menu-toggle')?.focus();
    }
  }

  canRefreshFromStorage() {
    const note = this.currentId ? this.db.getNote(this.currentId) : null;
    return (
      !this.container.contains(document.activeElement) &&
      !this.blockEditor?.isEditing() &&
      !this.banner?.isBusy() &&
      (!this.blockEditor || this.blockEditor.serialize() === note?.content) &&
      (!note || this.container.querySelector('.editor__title')?.value === note.title)
    );
  }

  syncAuthoritative(noteIds) {
    if (noteIds.includes(this.currentId)) this.open(this.currentId);
  }

  /** Update just the pin button in place — used when a full refresh() is
   *  suppressed (e.g. a non-text block is selected), so the toolbar can't go stale. */
  reflectPin(id) {
    if (id !== this.currentId) return;
    const btn = this.container.querySelector('.editor__pin');
    const note = this.db.getNote(id);
    if (!btn || !note) return;
    btn.classList.toggle('editor__pin--on', note.pinned);
    btn.title = note.pinned ? 'Unpin' : 'Pin to top';
    btn.setAttribute('aria-checked', String(note.pinned));
    btn.setAttribute('aria-label', note.pinned ? 'Unpin note' : 'Pin note');
    btn.innerHTML = `${icon('pin')} ${note.pinned ? 'Unpin note' : 'Pin note'}`;
  }

  reflectTitle(id) {
    if (id !== this.currentId) return;
    const input = this.container.querySelector('.editor__title');
    const note = this.db.getNote(id);
    if (input && note) input.value = this._sourceTitle = note.title;
    this.#reflectSaveState();
  }

  destroy() {
    this.flushPending();
    this.autosave.cancel();
    this.unsubscribePersistence?.();
    this.unsubscribePersistence = null;
    this.currentId = null;
    this.#teardown();
    this.container.replaceChildren();
  }

  /** Update context visibility without rebuilding the editor or losing pending edits. */
  reflectContext() {
    const collapsed = this.db.config.contextCollapsed === true;
    const toggle = this.container.querySelector('.editor__context-toggle');
    if (
      collapsed &&
      document.activeElement?.closest('.editor__outline, .backlinks, .mentions') &&
      this.container.contains(document.activeElement)
    ) {
      toggle?.focus();
    }
    this.container.classList.toggle('editor--context-collapsed', collapsed);
    if (!toggle) return;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Show note context' : 'Hide note context');
    toggle.title = collapsed ? 'Show outline, backlinks, and mentions' : 'Hide outline, backlinks, and mentions';
  }

  // --- rendering ----------------------------------------------------------

  #teardown() {
    this.disposeMenu?.();
    this.disposeMenu = null;
    this._titleInput = null;
    this.titleComposing = false;
    this.saveStatus = null;
    this.saveRetry = null;
    this.saveReview = null;
    if (this.blockEditor) {
      this.blockEditor.destroy();
      this.blockEditor = null;
    }
    if (this.banner) {
      this.banner.destroy();
      this.banner = null;
    }
    if (this.outline) {
      this.outline.destroy();
      this.outline = null;
    }
  }

  #renderEmpty() {
    this.#teardown();
    this.currentId = null;
    this.container.innerHTML = `
      <div class="editor__empty">
        <div class="editor__empty-art">${icon('notebook-pen')}</div>
        <p>Select a note, or create a new one.</p>
        <p class="muted">Tip: type <code>/</code> for blocks, link notes with <code>[[Note title]]</code>.</p>
      </div>`;
  }

  #render(note, resetHistory = false) {
    // Carry the block editor's undo/redo history across a re-render of the SAME
    // note (metadata edits trigger refresh()), so it isn't silently wiped.
    const history =
      !resetHistory && this.blockEditor && this._blockEditorNoteId === note.id
        ? this.blockEditor.exportHistory()
        : null;
    this.#teardown();
    this._sourceContent = note.content;
    this._sourceTitle = note.title;
    const backlinks = this.db.backlinkOccurrencesFor(note.id);
    const mentions = this.db.unlinkedMentionsFor(note.id);
    this._mentions = mentions;
    const contextId = `${this.container.id}-context`;
    this.container.innerHTML = `
      <div class="editor__banner"></div>
      ${this.#breadcrumbHtml(note)}
      <div class="editor__bar">
        <input type="text" class="editor__title" value="${escapeHtml(note.title)}"
               placeholder="Untitled" aria-label="Note title" />
        <div class="editor__tools">
          <button type="button" class="btn btn--ghost editor__context-toggle" aria-expanded="true"
                  aria-label="Hide note context" aria-controls="${contextId}-outline ${contextId}-backlinks ${contextId}-mentions"
                  title="Hide outline, backlinks, and mentions">${icon('panel-right')}<span>Context</span></button>
          <button class="btn btn--ghost editor__properties" title="Edit note properties" aria-label="Edit note properties">Properties</button>
          <button type="button" class="btn btn--ghost editor__menu-toggle" data-action-menu title="Note actions" aria-label="Note actions" aria-haspopup="menu" aria-expanded="false" aria-controls="${contextId}-actions">${icon('ellipsis')}</button>
          <div id="${contextId}-actions" class="action-menu" role="menu" aria-label="Note actions" popover>
          <button role="menuitemcheckbox" tabindex="-1" class="btn btn--ghost editor__pin ${note.pinned ? 'editor__pin--on' : ''}"
                  title="${note.pinned ? 'Unpin' : 'Pin to top'}" aria-label="${note.pinned ? 'Unpin note' : 'Pin note'}" aria-checked="${note.pinned}">${icon('pin')} ${note.pinned ? 'Unpin note' : 'Pin note'}</button>
          <button role="menuitem" tabindex="-1" class="btn btn--danger-ghost editor__delete" title="Delete note" aria-label="Move to Trash">${icon('trash-2')} Move to Trash</button>
          </div>
        </div>
      </div>

      <div class="editor__save">
        <span class="editor__save-status" role="status" aria-live="polite" aria-atomic="true"></span>
        <button type="button" class="btn btn--ghost editor__save-retry" hidden>Retry save</button>
        <button type="button" class="btn btn--ghost editor__save-review" hidden>Review and export</button>
      </div>
      <div class="editor__tags">
        ${note.tags
          .map(
            (t) => `
          <span class="chip">#${escapeHtml(t)}<button class="chip__x" data-tag="${escapeHtml(t)}" title="Remove tag" aria-label="Remove tag ${escapeHtml(t)}">${icon('x')}</button></span>
        `,
          )
          .join('')}
        <input type="text" class="editor__tag-input" placeholder="+ add tag" />
      </div>

      <div class="editor__workspace">
        <div class="editor__document">
          <div class="editor__blocks"></div>

          <section class="backlinks" id="${contextId}-backlinks" aria-labelledby="${contextId}-backlinks-title">
            <h3 class="backlinks__title" id="${contextId}-backlinks-title">${icon('link')} Backlinks <span class="muted">(${backlinks.length})</span></h3>
            ${
              backlinks.length === 0
                ? `<p class="muted backlinks__empty">No other notes link here yet.</p>`
                : `<ul class="backlinks__list">${backlinks
                    .map(
                      (b) => `
                  <li><a href="#" class="backlinks__item" data-id="${escapeHtml(b.sourceId)}" data-context-anchor="${escapeHtml(b.headingAnchor || '')}">
                    <strong>${escapeHtml(b.sourceTitle)}</strong>
                    ${b.heading ? `<span class="backlinks__heading">${escapeHtml(b.heading)}</span>` : ''}
                    <span class="backlinks__snippet">${escapeHtml(b.snippet || b.target)}</span>
                  </a></li>
                `,
                    )
                    .join('')}</ul>`
            }
          </section>

          <section class="mentions" id="${contextId}-mentions" aria-labelledby="${contextId}-mentions-title">
            <h3 class="backlinks__title" id="${contextId}-mentions-title">${icon('message-square')} Unlinked mentions <span class="muted">(${mentions.length})</span></h3>
            ${
              mentions.length === 0
                ? `<p class="muted backlinks__empty">No unlinked mentions found.</p>`
                : `<ul class="mentions__list">${mentions
                    .map(
                      (mention, index) => `
                  <li class="mentions__item">
                    <div><strong>${escapeHtml(mention.sourceTitle)}</strong>${mention.heading ? `<span class="mentions__heading">${escapeHtml(mention.heading)}</span>` : ''}<p>${escapeHtml(mention.snippet || mention.text)}</p></div>
                    <button type="button" class="btn btn--ghost mention-convert" data-mention-index="${index}" aria-label="Preview converting mention in ${escapeHtml(mention.sourceTitle)} to a wikilink">Convert</button>
                  </li>`,
                    )
                    .join('')}</ul>`
            }
          </section>

          <div class="editor__meta muted">
            Created ${formatDate(note.createdAt)} · Updated ${formatDate(note.updatedAt)}
          </div>
        </div>
        <aside class="editor__outline" id="${contextId}-outline" aria-label="Note outline"></aside>
      </div>
    `;

    const host = this.container.querySelector('.editor__blocks');
    this.blockEditor = new BlockEditor(host, {
      initialMarkdown: note.content,
      history,
      onChange: () => {
        this.autosave();
        this.#reflectSaveState();
        this.outline?.update(this.blockEditor.serialize());
      },
      onOpenWikilink: (title, fragment) => {
        this.autosave.flush();
        this.actions.openOrCreateByTitle(title, fragment);
      },
      getTitles: () => this.db.allLinkNames(),
      resolveNote: (title) => this.db.resolveTitle(title),
      noteId: note.id,
      noteTitle: note.title,
      // Change another note: a synced block's original, or the note some blocks move to.
      changeNote: (id, change) => {
        this.db.onFlushDrafts?.();
        const other = this.db.getNote(id);
        const content = other && change(other.content);
        if (typeof content !== 'string') return false;
        other.update({ content });
        this.db.saveNote(other);
        return true;
      },
      onStatus: (message) => this.actions.announce?.(message),
      enhancer: this.phase5Enhancer,
    });
    this._blockEditorNoteId = note.id;

    if (this.OutlineView) this.#mountOutline(note.content);

    this.banner = new BannerControl(this.container.querySelector('.editor__banner'), {
      getBanner: () => this.db.getNote(note.id)?.banner || null,
      onChange: (banner) => this.#setBanner(note.id, banner),
    });

    this.#wire(note);
    // Composition input is deliberately withheld from BlockEditor.onChange.
    // Observe it after its own handlers without replacing focused editor DOM.
    for (const type of ['input', 'compositionstart', 'compositionend']) {
      host.addEventListener(type, () => this.#reflectSaveState());
    }
    this.#reflectSaveState();
    this.reflectContext();
  }

  #mountOutline(markdown) {
    const host = this.container.querySelector('.editor__outline');
    if (!host || !this.OutlineView) return;
    this.outline?.destroy();
    this.outline = new this.OutlineView(host, {
      scrollRoot: this.container,
      onJump: (anchor) => this.blockEditor?.jumpToHeading(anchor),
    });
    this.outline.update(markdown);
  }

  /** Ancestor breadcrumb ("Parent › Sub › This") for a nested note. */
  #breadcrumbHtml(note) {
    const anc = this.db.ancestorsOf(note.id);
    if (!anc.length) return '';
    const sep = '<span class="crumb-sep">›</span>';
    const crumbs = anc
      .map((a) => `<a href="#" class="crumb" data-id="${escapeHtml(a.id)}">${escapeHtml(a.title || 'Untitled')}</a>`)
      .join(sep);
    return `<nav class="editor__breadcrumb" aria-label="Breadcrumb">${crumbs}${sep}<span class="crumb crumb--current">${escapeHtml(note.title || 'Untitled')}</span></nav>`;
  }

  // --- events -------------------------------------------------------------

  #wire(note) {
    this.disposeMenu = bindActionMenu(this.container);
    this.container
      .querySelector('.editor__context-toggle')
      .addEventListener('click', () => this.actions.toggleContext?.());
    for (const a of this.container.querySelectorAll('.editor__breadcrumb .crumb[data-id]')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        this.actions.openNote(a.dataset.id);
      });
    }

    const titleInput = this.container.querySelector('.editor__title');
    this._titleInput = titleInput;
    titleInput.addEventListener('input', () => this.#reflectSaveState());
    for (const type of ['compositionstart', 'compositionend']) {
      titleInput.addEventListener(type, () => {
        this.titleComposing = type === 'compositionstart';
        this.#reflectSaveState();
      });
    }
    this.saveStatus = this.container.querySelector('.editor__save-status');
    this.saveRetry = this.container.querySelector('.editor__save-retry');
    this.saveReview = this.container.querySelector('.editor__save-review');
    this.saveRetry.addEventListener('click', () => {
      const current = this.currentId && this.db.getNote(this.currentId);
      if (!current || this.db.getNoteSaveState(this.currentId).status !== 'failed') return;
      this.flushPending();
      if (this.db.getNoteSaveState(this.currentId).status === 'failed') this.db.saveNoteWithReceipt(current);
    });
    this.saveReview.addEventListener('click', async () => {
      const owner = this.saveStatus;
      try {
        this.flushPending();
        await this.actions.reviewStorage?.();
      } catch {
        if (this.saveStatus === owner) owner.textContent = 'Recovery unavailable. Keep this window open.';
      }
    });
    titleInput.addEventListener('change', () => {
      if (this._titleInput !== titleInput) return;
      const proposed = titleInput.value.trim() || 'Untitled';
      if (proposed === note.title) return;
      this.actions.requestRename?.(note.id, proposed);
      this.reflectTitle(note.id);
    });
    titleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        titleInput.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.reflectTitle(note.id);
        titleInput.blur();
      }
    });

    this.container.querySelector('.editor__pin').addEventListener('click', () => {
      this.actions.togglePin(note.id); // the app flushes pending edits + persists
    });

    this.container.querySelector('.editor__properties').addEventListener('click', () => {
      this.actions.showProperties?.(note.id);
    });

    this.container.querySelector('.editor__delete').addEventListener('click', () => {
      // The app owns the confirm + selection-advance; delete is now a recoverable
      // move to Trash (see App.deleteNote), not a hard delete.
      this.autosave.flush(); // persist buffered edits before the store mutates
      this.actions.deleteNote(note.id);
    });

    const tagInput = this.container.querySelector('.editor__tag-input');
    tagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        const value = tagInput.value.replace(/,/g, '').trim();
        if (value) {
          this.autosave.flush(); // persist buffered block edits before the emit rebuilds us
          const fresh = this.db.getNote(note.id);
          fresh.addTag(value.replace(/^#/, ''));
          this.db.saveNote(fresh);
        }
      }
    });

    for (const btn of this.container.querySelectorAll('.chip__x')) {
      btn.addEventListener('click', () => {
        this.autosave.flush(); // persist buffered block edits before the emit rebuilds us
        const fresh = this.db.getNote(note.id);
        fresh.removeTag(btn.dataset.tag);
        this.db.saveNote(fresh);
      });
    }

    for (const a of this.container.querySelectorAll('.backlinks__item')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        this.actions.openNote(a.dataset.id, {
          headingAnchor: a.dataset.contextAnchor || null,
        });
      });
    }

    this.container.querySelectorAll('.mention-convert').forEach((button) => {
      button.addEventListener('click', () => {
        const mention = this._mentions?.[Number(button.dataset.mentionIndex)];
        if (mention) this.actions.previewMention?.(mention);
      });
    });
  }

  #setBanner(id, banner) {
    this.autosave.flush(); // persist buffered block edits before the emit rebuilds us
    const note = this.db.getNote(id);
    if (!note) return;
    note.setBanner(banner);
    this.db.saveNote(note);
  }

  /** Commit any pending debounced autosave immediately (e.g. before unload). */
  flushPending() {
    this.autosave.flush();
    this.#save(); // composition can own changed source before scheduling autosave
  }

  focusTask(occurrence) {
    return this.blockEditor?.focusTask(occurrence) || false;
  }

  findEntries(query) {
    return this.blockEditor?.findEntries(query) || [];
  }

  getSourceMarkdown() {
    if (this.blockEditor) return this.blockEditor.serialize();
    return this.currentId ? (this.db.getNote(this.currentId)?.content ?? '') : '';
  }

  selectFindRange(blockId, start, end) {
    return this.blockEditor?.selectTextRange(blockId, start, end) || false;
  }

  applyFindReplacement(markdown) {
    const changed = this.blockEditor?.applyMarkdown(markdown) || false;
    if (changed) {
      this.outline?.update(markdown);
      this.autosave.flush();
    }
    return changed;
  }

  // --- persistence --------------------------------------------------------

  #reflectSaveState() {
    if (!this.currentId || !this.saveStatus) return;
    const note = this.db.getNote(this.currentId);
    const state = this.db.getNoteSaveState?.(this.currentId) ?? {
      status: 'unavailable',
    };
    const titleDraft = this.titleComposing || (this._titleInput && this._titleInput.value !== note?.title);
    const contentDraft = this.blockEditor?.isComposing || this.getSourceMarkdown() !== note?.content;
    const messages = {
      committed: 'Saved on this device',
      pending: 'Saving…',
      'in-flight': 'Saving…',
      dirty: 'Unsaved changes',
      failed: 'Save failed — draft kept in this window',
      conflict: 'Conflict — review your draft',
      unavailable: 'Storage unavailable — export your draft',
      missing: 'Note unavailable — preserve this draft',
    };
    // Failures remain actionable even when there is newer buffered typing.
    const needsRecovery = ['conflict', 'failed', 'unavailable', 'missing'].includes(state.status);
    const status = !needsRecovery && (titleDraft || contentDraft) ? 'dirty' : state.status;
    const message =
      status === 'dirty' && titleDraft && !contentDraft
        ? 'Title change not applied'
        : messages[status] || messages.dirty;
    if (this.saveStatus.textContent !== message) this.saveStatus.textContent = message;
    this.saveStatus.dataset.state = status;
    this.saveRetry.hidden = state.status !== 'failed';
    this.saveReview.hidden = !needsRecovery || !this.actions.reviewStorage;
  }

  #save() {
    if (!this.currentId) return;
    const note = this.db.getNote(this.currentId);
    if (!note) return;
    const nextContent = this.blockEditor ? this.blockEditor.serialize() : note.content;
    if (nextContent === this._sourceContent) return; // clean, possibly obsolete view
    this._sourceContent = nextContent;
    note.update({ content: nextContent });
    this.db.saveNote(note);
  }
}
