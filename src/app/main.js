// Application controller: owns the database, wires the components together,
// coordinates the single "currently open note", handles global shortcuts, the
// graph/editor view switch, Trash, and JSON export/import.

import { Database } from '../core/database.js';
import { RECORD_SCHEMA_VERSION } from '../core/migrations.js';
import { storage } from '../core/storage.js';
import { Editor } from '../components/editor.js';
import { NoteList } from '../components/note-list.js';
import { Theme } from '../ui/theme.js';
import { normalizeSettings } from '../ui/settings.js';
import { templateById } from './templates.js';
import { registerServiceWorker } from './pwa.js';
import { extractHeadings, resolveHeadingAnchor } from '../utils/headings.js';
import { loadMarkdownRenderer, renderMarkdown, setKnownTitles } from '../utils/markdown.js';
import { icon } from '../ui/icons.js';
import { moveMenuFocus } from '../ui/menu-nav.js';
import { WindowState } from '../core/window-state.js';
import { showStorageRecovery } from './storage-recovery.js';
import { FeatureActions } from '../ui/feature-actions.js';
import { downloadText } from '../utils/download.js';
import '../components/properties-view.css';
import '../components/quick-capture-view.css';
import '../components/command-palette.css';
import '../components/recovery.css';

class App {
  constructor() {
    this.db = new Database();
    this.features = new FeatureActions({
      saveAndReload: async (request) => {
        this.editor?.flushPending();
        if (!(await this.db.flushCurrentWrites()))
          throw new Error('Some drafts are not saved. Resolve the save issue or export your drafts before reloading.');
        if (request.current()) window.location.reload();
      },
      exportDrafts: (request) => {
        const editors = Object.values(this.workspace?.editors || { primary: this.editor }).filter(Boolean);
        const drafts = editors
          .filter((editor) => editor.currentId)
          .map((editor) => ({
            id: editor.currentId,
            title: editor.container.querySelector('.editor__title')?.value,
            content: editor.getSourceMarkdown(),
          }));
        downloadText(
          JSON.stringify(
            {
              notes: [...this.db.notes.values()].map((note) => note.toJSON()),
              drafts,
              pendingCapture: this.pendingCapture || request.payload,
            },
            null,
            2,
          ),
          'noteforge-recovery-drafts.json',
          'application/json',
        );
      },
    });
    this.currentId = null;
    this.view = 'editor'; // 'editor' | 'graph'
    this.navigation = { back: [], current: null, forward: [] };
    this.recentNoteIds = [];

    this.el = {
      editor: document.getElementById('editor'),
      graph: document.getElementById('graph'),
      list: document.getElementById('note-list'),
      tags: document.getElementById('tag-filter'),
      count: document.getElementById('note-count'),
      search: document.getElementById('search-input'),
      sort: document.getElementById('sort-select'),
      newBtn: document.getElementById('new-note-btn'),
      paletteBtn: document.getElementById('palette-btn'),
      templateBtn: document.getElementById('template-btn'),
      themeBtn: document.getElementById('theme-btn'),
      mobileThemeBtn: document.getElementById('mobile-theme-btn'),
      graphBtn: document.getElementById('graph-btn'),
      railSidebarBtn: document.getElementById('rail-sidebar-btn'),
      railSearchBtn: document.getElementById('rail-search-btn'),
      railTasksBtn: document.getElementById('rail-tasks-btn'),
      railCalendarBtn: document.getElementById('rail-calendar-btn'),
      railSettingsBtn: document.getElementById('rail-settings-btn'),
      sidebarResize: document.getElementById('sidebar-resize'),
      menuBtn: document.getElementById('menu-btn'),
      menuDropdown: document.getElementById('menu-dropdown'),
      exportBtn: document.getElementById('export-btn'),
      importBtn: document.getElementById('import-btn'),
      importFile: document.getElementById('import-file'),
      seedBtn: document.getElementById('seed-btn'),
      trashBtn: document.getElementById('trash-btn'),
      trashBadge: document.getElementById('trash-badge'),
      settingsBtn: document.getElementById('settings-btn'),
      historyBtn: document.getElementById('history-btn'),
      backupBtn: document.getElementById('backup-btn'),
      clipperBtn: document.getElementById('clipper-btn'),
      reconcileBtn: document.getElementById('reconcile-btn'),
      linkReportBtn: document.getElementById('link-report-btn'),
      archiveBtn: document.getElementById('archive-btn'),
      findReplaceBtn: document.getElementById('find-replace-btn'),
      todayBtn: document.getElementById('today-btn'),
      captureBtn: document.getElementById('capture-btn'),
      tasksBtn: document.getElementById('tasks-btn'),
      calendarBtn: document.getElementById('calendar-btn'),
      appStatus: document.getElementById('app-status'),
      navBack: document.getElementById('nav-back'),
      navForward: document.getElementById('nav-forward'),
      mobileNavBack: document.getElementById('mobile-nav-back'),
      mobileNavForward: document.getElementById('mobile-nav-forward'),
      app: document.getElementById('app'),
      sidebar: document.querySelector('.sidebar'),
      mainEl: document.querySelector('.main'),
      sidebarToggle: document.getElementById('sidebar-toggle'),
      sidebarBackdrop: document.getElementById('sidebar-backdrop'),
    };

    // Track the mobile breakpoint so the off-canvas sidebar can be made `inert`
    // when it's hidden off-screen (and the content inert when it's open over it).
    this.mobileMql = window.matchMedia('(max-width: 760px)');
    // Tablets overlay the sidebar on the editor; it starts closed there and its
    // open state is not persisted (the desktop preference stays untouched).
    this.tabletMql = window.matchMedia('(min-width: 761px) and (max-width: 1023px)');
    this.tabletMql.addEventListener?.('change', () => this.#applySidebarLayout());
    this.mobileMql.addEventListener
      ? this.mobileMql.addEventListener('change', () => this.#syncSidebarInert())
      : this.mobileMql.addListener?.(() => this.#syncSidebarInert());

    registerServiceWorker(); // production-only PWA offline support

    this.ready = this.#init()
      .then(() => {
        if (this.db.getPersistenceStatus().readOnly) return this;
        this.#scheduleNavigationInitialization();
        this.#scheduleKnowledgeInitialization();
        this.#scheduleRecoveryInitialization();
        this.#scheduleSavedSearchesInitialization();
        this.#schedulePhase5Initialization();
        this.#schedulePhase6Initialization();
        this.vaultRefreshReady = import('./vault-refresh.js')
          .then(({ watchVault }) => {
            this.stopVaultRefresh = watchVault(this, (message) => this.#announce(message));
          })
          .catch((error) => {
            this.#announce('Automatic refresh is unavailable. Reload after saving to see changes from other windows.');
            console.warn('[vault] refresh unavailable:', error);
          });
        const intakeUrl = new URL(window.location.href);
        if (['clipper', 'clipboard'].includes(intakeUrl.searchParams.get('capture'))) {
          window.history.replaceState(window.history.state, '', `${intakeUrl.pathname}${intakeUrl.hash}`);
          void this.#openClipperIntake(intakeUrl.href).catch((error) => {
            console.warn('[clipper] intake unavailable:', error);
            this.#announce(error?.message || 'Clipped content could not be opened.');
          });
        } else if (intakeUrl.searchParams.get('source') === 'share-target')
          void this.#openShareTarget().catch((error) => {
            console.warn('[capture] shared intake unavailable:', error);
            this.#announce(error?.message || 'Shared content could not be opened.');
          });
        return this;
      })
      .catch((err) => {
        console.error('[app] initialization failed:', err);
        throw err;
      });
  }

  async #init() {
    // Start loading the Markdown renderer (DOMPurify, a lazy chunk)
    // alongside the vault load; awaited before the first note renders.
    const rendererReady = loadMarkdownRenderer();
    rendererReady.catch(() => {});
    try {
      // Validate loaded source before rendering or starting writers. A vault an
      // older build saved activates automatically; later saves from older windows
      // are captured for review (NF-DUR-MIG-01 = C, Dave 2026-10-04).
      await this.db.init({ allowLegacyMigration: true });
    } catch (error) {
      this.db.recoverStartup(error);
      console.warn('[app] startup opened recovery:', error);
    }
    if (this.db.getPersistenceStatus().readOnly) {
      showStorageRecovery(this.db);
      return;
    }
    await rendererReady;
    this.windowState = new WindowState(this.db.config, { onUnavailable: (message) => this.#announce(message) });
    const recent = this.windowState.get('recentNoteIds');
    this.recentNoteIds = [...new Set(Array.isArray(recent) ? recent : [])]
      .filter((id) => typeof id === 'string' && this.db.getNote(id))
      .slice(0, 50);
    if (JSON.stringify(this.recentNoteIds) !== JSON.stringify(recent || [])) {
      this.windowState.set({ recentNoteIds: this.recentNoteIds });
    }
    // Surface a persistence failure (both storage backends down) so silent
    // data loss becomes a visible, dismissible warning instead of console-only.
    this.db.onPersistError = () => this.#showStorageError();
    this.db.onHistoryError = () => this.#showHistoryError();

    const actions = {
      openNote: (id) => this.openNote(id),
      openOrCreateByTitle: (title, fragment) => this.openOrCreateByTitle(title, fragment),
      deleteNote: (id) => this.deleteNote(id),
      togglePin: (id) => this.togglePin(id),
      requestRename: (id, title) => this.#showRename(id, title),
      previewMention: (mention) => this.#showMention(mention),
      showProperties: (id) => this.#showProperties(id),
      toggleContext: () => {
        this.db.setConfig({ contextCollapsed: this.db.config.contextCollapsed !== true });
        this.editor.reflectContext();
      },
      announce: (message) => this.#announce(message),
      reviewStorage: () => this.#reviewStorage(),
    };

    this.editor = new Editor(this.el.editor, this.db, actions);
    this.db.onFlushDrafts = () => this.editor?.flushPending();
    this.noteList = new NoteList(
      {
        list: this.el.list,
        tags: this.el.tags,
        count: this.el.count,
        search: this.el.search,
        sort: this.el.sort,
        select: document.getElementById('select-notes'),
      },
      this.db,
      {
        onOpen: (id) => this.openNote(id),
        onOpenArchived: (id) => this.#showArchive(id),
        onTogglePin: (id) => this.togglePin(id),
        onReparent: (id, parentId) => this.reparent(id, parentId),
        onPlace: (...where) => import('./collections.js').then((m) => m.placeInOrder(...where)),
        onNewChild: (parentId) => this.newChild(parentId),
        onSelectionChange: (ids) => this.#selectionChanged(ids),
      },
      this.windowState,
    );
    this.theme = new Theme(this.db, [this.el.themeBtn, this.el.mobileThemeBtn]);
    this.history = null; // loaded on first open to keep recovery UI out of the initial shell
    this.backup = null;
    // Apply persisted font/width/autosave on load (Theme already applied the theme).
    this.#applySettings(normalizeSettings(this.db.config));
    this.#applySidebarLayout();

    // Re-render list/graph whenever the store changes; editor refreshes itself.
    this.db.subscribe((_, noteIds, external) => {
      if (external) {
        this.editor.syncAuthoritative(noteIds);
        this.#applySettings(normalizeSettings(this.db.config));
      }
      // A burst of commits shares one sidebar redraw; editor/durability state
      // below still updates synchronously and the frame reads the latest model.
      this.noteList.scheduleRender();
      this.editor.refresh();
      if (external) this.currentId = this.editor.currentId;
      this.noteList.setActive(this.currentId);
      this.el.historyBtn.disabled = !this.currentId || !this.db.getNote(this.currentId);
      this.#pruneNavigationState();
      if (this.view === 'graph') this.graph?.render(this.currentId);
    });

    this.#wireChrome();
    this.#wireShortcuts();
    this.#wireDurability();
    this.#syncSidebarInert(); // initial mobile inert state

    // First-run seeding only when the vault is truly empty — NOT when every note
    // merely sits in the Trash (otherwise a reload of an all-deleted vault would
    // silently re-inject the sample notes alongside the user's trashed ones).
    if (this.db.notes.size === 0) {
      // An empty vault has nothing to convert, so it starts on records.
      await this.db.upgradeVault().catch((error) => console.warn('[app] vault stays on schema 6:', error));
      await this.#seed();
    } else {
      this.noteList.render();
      const savedWorkspace = this.windowState.get('workspace');
      const savedPane = savedWorkspace?.panes?.[savedWorkspace?.activePane];
      const savedId =
        savedPane?.activeNoteId ||
        savedWorkspace?.panes?.primary?.activeNoteId ||
        savedWorkspace?.panes?.secondary?.activeNoteId;
      const first = this.db.getNote(savedId) || this.db.getNotesSorted()[0];
      if (first) this.openNote(first.id, { origin: 'reload' }); // undefined when all notes are trashed -> empty editor
    }
    if (this.db.conflicts.size) this.#showStorageError();
    if (this.db.upgradedLegacyVault) this.#showUpgradeNotice();
    else if (!this.windowState.get('recordUpgradeLater')) this.offerRecordUpgrade();
  }

  /** Offer to move an older vault to records. Drafts under review come first. */
  offerRecordUpgrade() {
    if (this.db.schemaVersion >= RECORD_SCHEMA_VERSION || this.db.conflicts.size) return;
    this.recordUpgrade?.close();
    void import('./record-upgrade.js')
      .then(({ offerRecordUpgrade }) => {
        this.recordUpgrade = offerRecordUpgrade({
          db: this.db,
          ensureRecovery: () => this.#ensureRecovery(),
          onLater: () => this.windowState.set({ recordUpgradeLater: true }),
        });
      })
      .catch((error) => console.warn('[app] format update unavailable:', error));
  }

  // --- note selection -----------------------------------------------------

  openNote(id, opts = {}) {
    this.features.cancel();
    if (this.phase6?.workspace && !opts.workspaceCommitted) return this.phase6.workspace.requestOpen(id, opts);
    return this.#openNoteNow(id, opts);
  }

  #openNoteNow(id, opts = {}) {
    this.features.cancel();
    const note = this.db.getNote(id);
    if (!note) return false;
    if (opts.origin === 'reload') {
      if (this.navigationController) {
        this.navigationController.replaceCurrent(id);
        this.#syncNavigationFrom(this.navigationController);
      } else {
        this.navigation = { ...this.navigation, current: id };
      }
    } else
      void this.#ensureNavigation()
        .then((navigation) => {
          navigation.recordOpen(id, { replay: Boolean(opts.replay) });
          this.#syncNavigationFrom(navigation);
        })
        .catch((error) => {
          console.warn('[navigation] note-open history unavailable:', error);
        });
    this.currentId = id;
    this.el.historyBtn.disabled = false;
    this.setView('editor');
    const fragment = String(opts.fragment || '');
    const blockId = fragment.startsWith('^') ? fragment.slice(1) : null;
    const headingAnchor = blockId
      ? null
      : opts.headingAnchor || resolveHeadingAnchor(extractHeadings(note.content), fragment);
    this.editor.open(id, { ...opts, headingAnchor, blockId });
    this.noteList.reveal(id); // expand collapsed ancestors so the active note is visible in the outline
    this.noteList.setActive(id);
    this.#syncNavigationControls();
    this.#closeSidebar(); // on mobile, reveal the editor after picking a note
    return true;
  }

  #clearWorkspaceActive() {
    this.currentId = null;
    this.el.historyBtn.disabled = true;
    this.noteList.setActive(null);
    this.#syncNavigationControls();
    this.el.newBtn.focus();
  }

  #pruneNavigationState() {
    const valid = (id) => Boolean(this.db.getNote(id));
    if (this.navigationController) {
      this.navigationController.prune(valid);
      this.#syncNavigationFrom(this.navigationController);
    } else {
      this.navigation.back = this.navigation.back.filter(valid);
      this.navigation.forward = this.navigation.forward.filter(valid);
      if (this.navigation.current && !valid(this.navigation.current)) this.navigation.current = null;
      this.recentNoteIds = this.recentNoteIds.filter(valid);
    }
    this.#syncNavigationControls();
  }

  #syncNavigationControls() {
    const backDisabled = !this.navigation.back.some((id) => Boolean(this.db.getNote(id)));
    const forwardDisabled = !this.navigation.forward.some((id) => Boolean(this.db.getNote(id)));
    for (const button of [this.el.navBack, this.el.mobileNavBack]) if (button) button.disabled = backDisabled;
    for (const button of [this.el.navForward, this.el.mobileNavForward]) if (button) button.disabled = forwardDisabled;
  }

  async goBack() {
    this.editor?.flushPending();
    if (!(await this.db.flushCurrentWrites())) return this.#showStorageError();
    const navigation = await this.#ensureNavigation();
    const id = navigation.back((noteId) => Boolean(this.db.getNote(noteId)));
    if (!id) return;
    this.#syncNavigationFrom(navigation);
    await this.openNote(id, { origin: 'back', replay: true });
  }

  async goForward() {
    this.editor?.flushPending();
    if (!(await this.db.flushCurrentWrites())) return this.#showStorageError();
    const navigation = await this.#ensureNavigation();
    const id = navigation.forward((noteId) => Boolean(this.db.getNote(noteId)));
    if (!id) return;
    this.#syncNavigationFrom(navigation);
    await this.openNote(id, { origin: 'forward', replay: true });
  }

  newNote() {
    this.editor?.flushPending(); // persist the outgoing note's buffered title/block edits first
    const tpl = templateById(this.db.config.defaultTemplate); // null unless a default is set
    if (tpl) return this.newFromTemplate(tpl);
    const note = this.db.createNote({ title: this.db.availableTitle('Untitled'), content: '' });
    this.openNote(note.id, { focus: 'title' });
  }

  newFromTemplate(tpl) {
    this.editor?.flushPending();
    const { title, content } = tpl.build();
    const note = this.db.createNote({ title: this.db.availableTitle(title), content });
    this.openNote(note.id, { focus: 'content' });
  }

  openDailyNote(date = null) {
    this.#closeSidebar();
    return this.#runFeature(
      'daily',
      'Daily note',
      async () => {
        const phase = await this.#ensurePhase4();
        await phase.prepareDailyNote();
        return phase;
      },
      (phase, request) => phase.openDailyNote(date, request),
    );
  }

  /** Create a new note nested under `parentId`. */
  newChild(parentId) {
    this.editor?.flushPending();
    const note = this.db.createNote({ title: this.db.availableTitle('Untitled'), content: '', parentId });
    this.noteList.expandTo(note.id); // reveal it if the parent was collapsed
    this.noteList.render();
    this.openNote(note.id, { focus: 'title' });
  }

  /** Re-nest a note under `parentId` (null = top level). Rejects cycles in the DB. */
  reparent(id, parentId) {
    if (this.currentId === id) this.editor?.flushPending();
    if (!this.db.setParent(id, parentId)) return; // no-op / rejected (cycle, missing parent)
    if (parentId) {
      this.noteList.expandTo(id);
      this.noteList.render();
    } // reveal under new parent
  }

  /** Pin/unpin a note, flushing the editor first so buffered edits aren't lost. */
  togglePin(id) {
    const note = this.db.getNote(id);
    if (!note) return;
    if (this.currentId === id) this.editor?.flushPending();
    this.db.setPinned(id, !note.pinned);
    this.editor?.reflectPin(id); // keep the toolbar correct even if refresh() was suppressed
  }

  // --- settings + mobile sidebar ------------------------------------------

  #applySettings(s) {
    const root = document.documentElement;
    root.dataset.font = s.fontScale; // CSS: html[data-font] .editor { font-size }
    root.dataset.width = s.editorWidth; // CSS: html[data-width] { --editor-measure }
    // Settings already persisted `s`; the load path must not write, so a fresh
    // install keeps "never chose" (WEB-1 light default) distinct from a choice.
    if (this.theme) this.theme.setMode(s.themeMode, { persist: false });
    if (this.editor) this.editor.setAutosaveInterval(s.autosaveMs);
  }

  #announce(message) {
    if (!this.el.appStatus) return;
    this.el.appStatus.textContent = '';
    requestAnimationFrame(() => {
      this.el.appStatus.textContent = String(message || '');
    });
  }

  #anyModalOpen() {
    return !!(
      this.palette?.open ||
      this.settings?.open ||
      this.history?.open ||
      this.backup?.open ||
      this.linkTools?.open ||
      this.savedSearches?.open ||
      this.phase4?.open ||
      this.phase5?.properties?.open ||
      this.phase6?.open ||
      // Any other Modal-based dialog, including an in-app confirmation.
      document.documentElement.hasAttribute('data-modal-open')
    );
  }

  #toggleSidebar() {
    const open = this.el.app.classList.toggle('sidebar-open');
    this.el.sidebarBackdrop.hidden = !open;
    this.el.sidebarToggle?.setAttribute('aria-expanded', String(open));
    this.#syncSidebarInert();
  }

  // --- desktop sidebar: collapse + resize (persisted in the vault config) ----

  static SIDEBAR_MIN = 240;
  static SIDEBAR_MAX = 480;

  #sidebarCollapsed() {
    return this.el.app.classList.contains('sidebar-collapsed');
  }

  #applySidebarLayout() {
    const width = Number(this.db.config?.sidebarWidth);
    if (Number.isFinite(width)) this.#setSidebarWidth(width, { persist: false });
    this.#setSidebarCollapsed(this.tabletMql.matches || this.db.config?.sidebarCollapsed === true, { persist: false });
  }

  #setSidebarCollapsed(collapsed, { persist = true } = {}) {
    this.el.app.classList.toggle('sidebar-collapsed', collapsed);
    this.el.railSidebarBtn?.setAttribute('aria-expanded', String(!collapsed));
    if (persist && !this.tabletMql.matches) this.db.setConfig({ sidebarCollapsed: collapsed });
  }

  /** Close the tablet overlay (a no-op elsewhere). */
  #closeSidebarOverlay() {
    if (this.tabletMql.matches && !this.#sidebarCollapsed()) this.#setSidebarCollapsed(true);
  }

  #setSidebarWidth(width, { persist = true } = {}) {
    const clamped = Math.round(Math.min(App.SIDEBAR_MAX, Math.max(App.SIDEBAR_MIN, width)));
    this.el.app.style.setProperty('--sidebar-w', `${clamped}px`);
    this.el.sidebarResize?.setAttribute('aria-valuenow', String(clamped));
    if (persist) this.db.setConfig({ sidebarWidth: clamped });
    return clamped;
  }

  #bindSidebarResize() {
    const handle = this.el.sidebarResize;
    if (!handle) return;
    const current = () => Number(handle.getAttribute('aria-valuenow')) || 320;
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const left = this.el.sidebar.getBoundingClientRect().left;
      this.el.app.classList.add('sidebar-resizing');
      const onMove = (move) => this.#setSidebarWidth(move.clientX - left, { persist: false });
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        this.el.app.classList.remove('sidebar-resizing');
        this.#setSidebarWidth(current());
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp, { once: true });
      handle.addEventListener('pointercancel', onUp, { once: true });
    });
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 64 : 16;
      const next = {
        ArrowLeft: current() - step,
        ArrowRight: current() + step,
        Home: App.SIDEBAR_MIN,
        End: App.SIDEBAR_MAX,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      this.#setSidebarWidth(next);
    });
  }

  #closeSidebar() {
    this.#closeSidebarOverlay();
    if (!this.el.app.classList.contains('sidebar-open')) return;
    this.el.app.classList.remove('sidebar-open');
    this.el.sidebarBackdrop.hidden = true;
    this.el.sidebarToggle?.setAttribute('aria-expanded', 'false');
    this.#syncSidebarInert();
  }

  // Overflow menu (WAI-ARIA menu button): opening moves focus to the first or
  // last enabled item; the button's aria-expanded mirrors visibility. The menu
  // scrolls rather than running past the bottom of a short viewport.
  #setMenuOpen(open, focus = 'first') {
    this.el.menuDropdown.hidden = !open;
    this.el.menuBtn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    // Measure from layout offsets: the drop-in animation's transform would skew
    // getBoundingClientRect() on the dropdown itself.
    const dropdown = this.el.menuDropdown;
    const top = (dropdown.offsetParent?.getBoundingClientRect().top ?? 0) + dropdown.offsetTop;
    dropdown.style.maxHeight = `${Math.max(160, window.innerHeight - top - 12)}px`;
    const items = this.#menuItems();
    (focus === 'last' ? items.at(-1) : items[0])?.focus();
  }

  #menuItems() {
    return [...this.el.menuDropdown.querySelectorAll('[role="menuitem"]:not(:disabled)')];
  }

  // Roving focus comes from moveMenuFocus; Tab leaves the menu from its button.
  #onMenuKeydown(e) {
    if (e.key === 'Tab') {
      this.#closeMenu();
      this.el.menuBtn.focus();
      return;
    }
    moveMenuFocus(e, this.#menuItems());
  }

  #closeMenu() {
    const dropdown = this.el.menuDropdown;
    if (!dropdown || dropdown.hidden) return;
    // Focus the menu button before hiding. A focused item inside a hidden menu
    // makes WebKit move focus to the body on a later frame, so a dismissed
    // opening cannot treat that item as a stable return target.
    if (dropdown.contains(document.activeElement)) this.el.menuBtn?.focus();
    this.#setMenuOpen(false);
  }

  async #reviewStorage() {
    this.editor?.flushPending();
    const { openConflictRecovery } = await import('../components/conflict-view.js');
    await openConflictRecovery(this, () => this.#ensureRecovery());
  }

  /** Persistent recovery access when a write fails or needs conflict review. */
  #showStorageError() {
    if (this._storageErrorBar && document.body.contains(this._storageErrorBar)) return;
    this.recordUpgrade?.close(); // unsaved work comes before a format update
    const bar = document.createElement('div');
    bar.className = 'storage-error';
    bar.setAttribute('role', 'alert');
    const msg = document.createElement('span');
    msg.textContent = 'Changes need review. Compare or export drafts before leaving.';
    const review = document.createElement('button');
    review.type = 'button';
    review.textContent = 'Review and export';
    review.className = 'btn';
    review.addEventListener('click', async () => {
      try {
        await this.#reviewStorage();
      } catch (error) {
        msg.textContent = `Recovery unavailable: ${error.message}. Keep this window open.`;
      }
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'storage-error__close';
    close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = icon('x');
    close.addEventListener('click', () => bar.remove());
    bar.append(msg, review, close);
    this._storageErrorBar = bar;
    document.body.appendChild(bar);
  }

  /** Guidance only: older tabs keep working, and their saves are captured for review. */
  #showUpgradeNotice() {
    const bar = document.createElement('div');
    bar.className = 'storage-error storage-error--upgrade';
    bar.setAttribute('role', 'status');
    const msg = document.createElement('span');
    msg.textContent =
      'NoteForge updated how it saves notes. Close NoteForge tabs opened before this update. Anything saved there will appear here for review.';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'storage-error__close';
    close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = icon('x');
    close.addEventListener('click', () => bar.remove());
    bar.append(msg, close);
    document.body.appendChild(bar);
  }

  /** Current-note persistence succeeded, but optional browser-local recovery did not. */
  #showHistoryError() {
    if (this._historyErrorBar && document.body.contains(this._historyErrorBar)) return;
    const bar = document.createElement('div');
    bar.className = 'storage-error storage-error--history';
    bar.setAttribute('role', 'status');
    const msg = document.createElement('span');
    msg.textContent =
      'Your note was saved, but browser-local revision history is unavailable. Download a JSON backup from Backup center.';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'storage-error__close';
    close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = icon('x');
    close.addEventListener('click', () => bar.remove());
    bar.append(msg, close);
    this._historyErrorBar = bar;
    document.body.appendChild(bar);
  }

  async #captureRollingSnapshots() {
    await this.#ensureRecovery();
    await this.db.flushCurrentWrites();
    const status = await this.revisionStore.getStatus();
    if (!status.available) return;
    try {
      await this.recovery.ensureRollingSnapshots();
    } catch (error) {
      console.warn('[recovery] rolling local snapshots unavailable:', error);
    }
  }

  #showHistory() {
    const id = this.currentId;
    return this.#runFeature(
      'history',
      'Note history',
      () => this.#ensureHistory(),
      async (view, request) => {
        this.editor?.flushPending();
        await this.db.flush();
        if (id && this.db.getNote(id)) await request.commit(() => view.show(id));
      },
    );
  }

  #showBackup() {
    return this.#runFeature(
      'backup',
      'Backup center',
      () => this.#ensureBackup(),
      async (view, request) => {
        this.editor?.flushPending();
        await this.db.flush();
        await request.commit(() => view.show());
      },
    );
  }

  async #ensureLinkTools() {
    if (this.linkTools) return this.linkTools;
    if (this.linkToolsReady) return this.linkToolsReady;
    this.linkToolsReady = Promise.all([
      import('../components/retrieval-ui.js'),
      import('../core/knowledge-index.css'),
      this.db.initializeKnowledgeIndex(),
    ])
      .then(([{ LinkToolsView, createLinkToolsElements }]) => {
        this.linkTools = new LinkToolsView(createLinkToolsElements(), this.db, {
          refreshPreview: () => this.#refreshMutationPreview(),
          onApplied: ({ mode, result }) => {
            if (mode === 'rename' && result.note) this.openNote(result.note.id, { replay: true });
            else if (mode === 'mention' && result.target) this.editor?.refresh();
            this.linkTools?.modal.setReturnFocus(() => this.editor?.container?.querySelector('.editor__title'));
          },
        });
        return this.linkTools;
      })
      .catch((error) => {
        this.linkToolsReady = null;
        throw error;
      });
    return this.linkToolsReady;
  }

  #showRename(noteId, proposedTitle) {
    return this.#runFeature(
      'links',
      'Link tools',
      () => this.#ensureLinkTools(),
      async (view, request) => {
        this.editor?.flushPending();
        await this.db.flush();
        if (this.db.getNote(noteId)) request.commit(() => view.showRename(noteId, proposedTitle));
      },
    );
  }

  #showMention(mention) {
    return this.#runFeature(
      'links',
      'Link tools',
      () => this.#ensureLinkTools(),
      async (view, request) => {
        this.editor?.flushPending();
        await this.db.flush();
        request.commit(() => view.showMention(mention));
      },
    );
  }

  #showLinkReport() {
    return this.#runFeature(
      'links',
      'Link tools',
      () => this.#ensureLinkTools(),
      (view, request) => request.commit(() => view.showReport()),
    );
  }

  async #refreshMutationPreview() {
    this.editor?.flushPending();
    if (!(await this.db.flushCurrentWrites())) {
      throw new Error('Current edits are not yet saved. Resolve pending changes before refreshing the preview.');
    }
    const result = await this.db.refreshCurrentVault(() => this.editor?.canRefreshFromStorage() !== false);
    if (result.status === 'deferred') {
      throw new Error('An active draft was preserved. Finish editing before refreshing the preview.');
    }
  }

  async #ensureHistory() {
    if (this.history) return this.history;
    if (this.historyReady) return this.historyReady;
    this.historyReady = this.#createHistory().catch((error) => {
      this.historyReady = null;
      throw error;
    });
    return this.historyReady;
  }

  async #createHistory() {
    const [{ HistoryView, createHistoryElements }] = await Promise.all([
      import('../components/recovery-ui.js'),
      this.#ensureRecovery(),
    ]);
    this.history = new HistoryView(createHistoryElements(), this.recovery, {
      refreshPreview: () => this.#refreshMutationPreview(),
      confirmRestore: ({ message }) =>
        this.confirm({ title: 'Restore this revision?', message, confirmLabel: 'Restore' }),
      onRestored: ({ note }) => this.openNote(note.id),
      onRestoreCopy: ({ note }) => this.openNote(note.id),
    });
    return this.history;
  }

  async #ensureBackup() {
    if (this.backup) return this.backup;
    if (this.backupReady) return this.backupReady;
    this.backupReady = this.#createBackup().catch((error) => {
      this.backupReady = null;
      throw error;
    });
    return this.backupReady;
  }

  async #createBackup() {
    const [{ BackupView, createBackupElements }] = await Promise.all([
      import('../components/recovery-ui.js'),
      this.#ensureRecovery(),
    ]);
    this.backup = new BackupView(createBackupElements(), this.recovery, {
      refreshPreview: () => this.#refreshMutationPreview(),
      confirmRestore: ({ message }) =>
        this.confirm({ title: 'Restore this backup?', message, confirmLabel: 'Restore' }),
      onRestored: () => this.#openFirstRestoredNote(),
    });
    return this.backup;
  }

  #ensureRecovery() {
    if (this.recoveryReady) return this.recoveryReady;
    if (this.recovery) return Promise.resolve(this.recovery);
    this.recoveryReady = Promise.all([import('../core/revision-store.js'), import('../core/recovery-service.js')])
      .then(async ([{ RevisionStore }, { RecoveryService }]) => {
        this.revisionStore = new RevisionStore(storage);
        this.recovery = new RecoveryService({ db: this.db, revisionStore: this.revisionStore, storage });
        await this.recovery.ready;
        return this.recovery;
      })
      .catch((error) => {
        this.recoveryReady = null;
        this.recovery = null;
        this.revisionStore = null;
        throw error;
      });
    return this.recoveryReady;
  }

  #scheduleRecoveryInitialization() {
    const initialize = () => {
      void this.#ensureRecovery()
        .then(() => this.#captureRollingSnapshots())
        .catch((error) => {
          console.warn('[recovery] deferred initialization unavailable:', error);
          this.#showHistoryError();
        });
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 2_000 });
    else setTimeout(initialize, 0);
  }

  #scheduleKnowledgeInitialization() {
    const initialize = () => {
      void Promise.all([
        import('../core/knowledge-index.css'),
        this.db.initializeKnowledgeIndex(),
        this.editor.enableOutline(),
      ]).catch((error) => {
        console.warn('[links] deferred contextual index unavailable:', error);
      });
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 1_000 });
    else setTimeout(initialize, 0);
  }

  #ensureNavigation() {
    if (this.navigationController) return Promise.resolve(this.navigationController);
    if (this.navigationReady) return this.navigationReady;
    this.navigationReady = import('../utils/navigation.js')
      .then(({ NavigationController }) => {
        this.navigationController = new NavigationController(this.db, {
          state: this.navigation,
          recentIds: this.recentNoteIds,
          saveRecent: (recentNoteIds) => this.windowState.set({ recentNoteIds }),
        });
        this.#syncNavigationFrom(this.navigationController);
        return this.navigationController;
      })
      .catch((error) => {
        this.navigationReady = null;
        throw error;
      });
    return this.navigationReady;
  }

  #scheduleNavigationInitialization() {
    const initialize = () =>
      void this.#ensureNavigation().catch((error) => {
        console.warn('[navigation] deferred initialization unavailable:', error);
      });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 500 });
    else setTimeout(initialize, 0);
  }

  #ensureGraph() {
    if (this.graph) return Promise.resolve(this.graph);
    if (this.graphReady) return this.graphReady;
    this.graphReady = import('../components/graph.js')
      .then(({ GraphView }) => {
        this.graph = new GraphView(this.el.graph, this.db, (id) => {
          this.setView('editor');
          this.openNote(id);
        });
        return this.graph;
      })
      .catch((error) => {
        this.graphReady = null;
        throw error;
      });
    return this.graphReady;
  }

  #ensureTrash() {
    if (this.trash) return Promise.resolve(this.trash);
    if (this.trashReady) return this.trashReady;
    this.trashReady = import('../components/settings-ui.js')
      .then(({ TrashView, createTrashElements }) => {
        this.trash = new TrashView(
          createTrashElements({ badge: this.el.trashBadge }),
          this.db,
          (id, { archived = false } = {}) => {
            if (archived) void this.#showArchive(id);
            else this.openNote(id);
          },
        );
        return this.trash;
      })
      .catch((error) => {
        this.trashReady = null;
        throw error;
      });
    return this.trashReady;
  }

  #ensurePalette() {
    if (this.palette) return Promise.resolve(this.palette);
    if (this.paletteReady) return this.paletteReady;
    this.paletteReady = import('../components/retrieval-ui.js')
      .then(({ CommandPalette, createCommandPaletteElements, buildCommands }) => {
        const commandContext = this.#paletteContext();
        this.palette = new CommandPalette(createCommandPaletteElements(), {
          getNotes: () => this.db.getAllNotes(),
          getRecentNotes: () => this.recentNoteIds.map((id) => this.db.getNote(id)).filter(Boolean),
          getCommands: () => buildCommands(commandContext),
          getTags: () => [...this.db.tagCounts().entries()],
          onOpenTag: (tag) => {
            this.setView('editor');
            this.noteList.applySearchState({ ...this.noteList.getSearchState(), query: '', activeTag: tag });
            this.#focusSearch();
          },
          onOpenNote: (id) => this.openNote(id),
          onOpenHeading: (id, headingAnchor) => this.openNote(id, { headingAnchor }),
        });
        return this.palette;
      })
      .catch((error) => {
        this.paletteReady = null;
        throw error;
      });
    return this.paletteReady;
  }

  #ensureSettings() {
    if (this.settings) return Promise.resolve(this.settings);
    if (this.settingsReady) return this.settingsReady;
    this.settingsReady = import('../components/settings-ui.js')
      .then(({ SettingsView, createSettingsElements }) => {
        this.settings = new SettingsView(createSettingsElements(), this.db, (settings) =>
          this.#applySettings(settings),
        );
        return this.settings;
      })
      .catch((error) => {
        this.settingsReady = null;
        throw error;
      });
    return this.settingsReady;
  }

  #ensureArchive() {
    if (this.archive) return Promise.resolve(this.archive);
    if (this.archiveReady) return this.archiveReady;
    this.archiveReady = import('../components/retrieval-ui.js')
      .then(({ ArchiveView, createArchiveElements }) => {
        this.archive = new ArchiveView(createArchiveElements(), this.db, {
          onRestored: (id) => this.openNote(id),
        });
        return this.archive;
      })
      .catch((error) => {
        this.archiveReady = null;
        throw error;
      });
    return this.archiveReady;
  }

  #ensureFindReplace() {
    if (this.findReplace) return Promise.resolve(this.findReplace);
    if (this.findReplaceReady) return this.findReplaceReady;
    this.findReplaceReady = Promise.all([import('../components/retrieval-ui.js'), this.#ensureRecovery()])
      .then(([{ FindReplaceView, createFindReplaceElements }]) => {
        this.findReplace = new FindReplaceView(createFindReplaceElements(), this.db, this.editor, {
          refreshPreview: () => this.#refreshMutationPreview(),
          confirmVaultApply: ({ message }) =>
            this.confirm({ title: 'Replace across the vault?', message, confirmLabel: 'Replace' }),
          onApplied: () => this.noteList.render(),
        });
        return this.findReplace;
      })
      .catch((error) => {
        this.findReplaceReady = null;
        throw error;
      });
    return this.findReplaceReady;
  }

  #ensureSavedSearches() {
    if (this.savedSearches) return Promise.resolve(this.savedSearches);
    if (this.savedSearchesReady) return this.savedSearchesReady;
    this.savedSearchesReady = import('../components/saved-searches-view.js')
      .then(({ SavedSearchesView, createSavedSearchElements }) => {
        this.savedSearches = new SavedSearchesView(createSavedSearchElements(), this.db, this.noteList, {
          onRun: () => this.#closeSidebar(),
        });
        return this.savedSearches;
      })
      .catch((error) => {
        this.savedSearchesReady = null;
        throw error;
      });
    return this.savedSearchesReady;
  }

  #scheduleSavedSearchesInitialization() {
    const initialize = () =>
      void this.#ensureSavedSearches().catch((error) => {
        console.warn('[search] deferred saved views unavailable:', error);
      });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 1_500 });
    else setTimeout(initialize, 0);
  }

  #ensurePhase4() {
    if (this.phase4) return Promise.resolve(this.phase4);
    if (this.phase4Ready) return this.phase4Ready;
    this.phase4Ready = import('./phase4.js')
      .then(({ Phase4Controller }) => {
        this.phase4 = new Phase4Controller({
          db: this.db,
          editor: this.editor,
          openNote: (id, options) => this.openNote(id, options),
          showStorageError: () => this.#showStorageError(),
          announce: (message) => this.#announce(message),
          confirm: (options, request) => this.confirm(options, request),
          toast: (message, options) => this.toast(message, options),
          openCapture: (options) => this.#showQuickCapture(options),
        });
        return this.phase4;
      })
      .catch((error) => {
        this.phase4Ready = null;
        throw error;
      });
    return this.phase4Ready;
  }

  #ensurePhase5() {
    if (this.phase5Ready) return this.phase5Ready;
    if (this.phase5) return Promise.resolve(this.phase5);
    this.phase5Ready = Promise.all([
      import('./phase5.js'),
      this.#ensureRecovery(),
      import('../components/block-extras.css'),
    ])
      .then(async ([{ Phase5Controller }]) => {
        this.phase5 = new Phase5Controller({
          refreshPreview: () => this.#refreshMutationPreview(),
          db: this.db,
          editor: this.editor,
          ensureRecovery: () => this.#ensureRecovery(),
          announce: (message) => this.#announce(message),
          refreshSearch: () => this.noteList.scheduleRender(),
        });
        await this.phase5.ready;
        return this.phase5;
      })
      .catch((error) => {
        this.phase5?.destroy();
        this.phase5Ready = null;
        this.phase5 = null;
        throw error;
      });
    return this.phase5Ready;
  }

  #schedulePhase5Initialization() {
    const initialize = () =>
      void this.#ensurePhase5().catch((error) => {
        console.warn('[properties] deferred initialization unavailable:', error);
      });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 2_500 });
    else setTimeout(initialize, 0);
  }

  #ensurePhase6() {
    if (this.phase6Ready) return this.phase6Ready;
    if (this.phase6) return this.phase6.ready;
    const primaryEditor = this.editor;
    this.phase6Ready = import('./phase6.js')
      .then(async ({ Phase6Controller }) => {
        this.phase6 = new Phase6Controller({
          refreshPreview: () => this.#refreshMutationPreview(),
          db: this.db,
          windowState: this.windowState,
          primaryEditor,
          primaryElement: this.el.editor,
          onWorkspaceCreated: (workspace) => {
            this.workspace = workspace;
            this.editor = workspace;
            workspace.element.hidden = this.view !== 'editor';
            if (this.phase4) this.phase4.editor = workspace;
            if (this.phase5) this.phase5.editor = workspace;
            if (this.findReplace) this.findReplace.editor = workspace;
          },
          commitOpen: (id, options) => this.#openNoteNow(id, options),
          clearActive: () => this.#clearWorkspaceActive(),
          openArchived: (id) => this.#showArchive(id),
          ensureRecovery: () => this.#ensureRecovery(),
          showQuickCapture: (options) => this.#showQuickCapture(options),
          showStorageError: () => this.#showStorageError(),
          announce: (message) => this.#announce(message),
          confirm: (options) => this.confirm(options),
        });
        await this.phase6.ready;
        return this.phase6;
      })
      .catch((error) => {
        this.phase6?.workspace?.destroy?.();
        this.phase6Ready = null;
        this.phase6 = null;
        this.workspace = null;
        this.editor = primaryEditor;
        throw error;
      });
    return this.phase6Ready;
  }

  #schedulePhase6Initialization() {
    const initialize = () =>
      void this.#ensurePhase6().catch((error) => {
        console.warn('[workspace] deferred initialization unavailable:', error);
      });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(initialize, { timeout: 3_000 });
    else setTimeout(initialize, 0);
  }

  #runFeature(key, label, load, open, payload = null) {
    this.#closeMenu();
    const ownerEditor = this.workspace?.activeEditor || this.editor;
    const owner = ownerEditor?.container;
    const editorNoteId = ownerEditor?.currentId;
    const noteId = this.currentId;
    const pane = this.workspace?.state.activePane ?? 'primary';
    return this.features.run({
      key,
      label,
      load,
      open,
      payload,
      valid: () =>
        (!owner || owner.isConnected) &&
        ownerEditor?.currentId === editorNoteId &&
        this.currentId === noteId &&
        (this.workspace?.state.activePane ?? 'primary') === pane,
    });
  }

  #showProperties(noteId = this.currentId) {
    return this.#runFeature(
      'properties',
      'Note properties',
      async () => (await this.#ensurePhase5()).prepareProperties(),
      async (view, request) => {
        this.editor?.flushPending();
        await this.db.flush();
        await request.commit(() => view.show(noteId));
      },
    );
  }

  #showQuickCapture(options = {}) {
    this.#closeSidebar();
    if (options.payload || options.destinationId) this.pendingCapture = structuredClone(options);
    const payload = structuredClone(this.pendingCapture || options);
    return this.#runFeature(
      'capture',
      'Quick Capture',
      async () => (await this.#ensurePhase4()).prepareQuickCapture(),
      async (view, request) => {
        this.editor?.flushPending();
        if (!(await this.db.flushCurrentWrites())) this.#showStorageError();
        request.commit(() => {
          view.show(payload);
          this.pendingCapture = null;
        });
      },
      payload,
    );
  }

  #showTaskDashboard() {
    this.#closeSidebar();
    return this.#runFeature(
      'tasks',
      'Tasks',
      async () => {
        await this.#ensureRecovery();
        return (await this.#ensurePhase4()).prepareTaskDashboard();
      },
      (view, request) => this.#openSavedView(view, request),
    );
  }

  #showCalendar(options = {}) {
    this.#closeSidebar();
    return this.#runFeature(
      'calendar',
      'Calendar',
      async () => (await this.#ensurePhase4()).prepareCalendar(),
      (view, request) => this.#openSavedView(view, request, options),
    );
  }

  async #openSavedView(view, request, options) {
    this.editor?.flushPending();
    if (!(await this.db.flushCurrentWrites())) return this.#showStorageError();
    return request.commit(() => view.show(options));
  }

  async #openShareTarget() {
    return (await this.#ensurePhase4()).openShareTarget();
  }

  async #openClipperIntake() {
    return (await this.#ensurePhase6()).openClipperIntake();
  }

  #showClipper() {
    return this.#runFeature(
      'clipper',
      'Web clipper',
      async () => (await this.#ensurePhase6()).prepareClipper(),
      (view, request) => request.commit(() => view.show()),
    );
  }

  #showReconciliation() {
    this.#closeSidebar();
    return this.#runFeature(
      'reconciliation',
      'Folder reconciliation',
      async () => (await this.#ensurePhase6()).prepareReconciliation(),
      (view, request) => this.#openSavedView(view, request),
    );
  }

  #selectionChanged(ids) {
    if (!ids.length && !this.bulkActions) return;
    void this.#ensureBulkActions()
      .then((view) => view.update(ids))
      .catch((error) => {
        console.warn('[bulk] actions unavailable:', error);
      });
  }

  #ensureBulkActions() {
    if (this.bulkActions) return Promise.resolve(this.bulkActions);
    if (this.bulkActionsReady) return this.bulkActionsReady;
    this.bulkActionsReady = Promise.all([import('../components/retrieval-ui.js'), this.#ensureRecovery()])
      .then(([{ BulkActionsView, createBulkActionElements }]) => {
        this.bulkActions = new BulkActionsView(createBulkActionElements(), this.db, this.noteList, {
          refreshPreview: () => this.#refreshMutationPreview(),
          confirmAction: ({ message }) =>
            this.confirm({ title: 'Apply to the selected notes?', message, confirmLabel: 'Apply' }),
          onApplied: () => this.#syncCurrentAfterBatch(),
        });
        return this.bulkActions;
      })
      .catch((error) => {
        this.bulkActionsReady = null;
        throw error;
      });
    return this.bulkActionsReady;
  }

  #syncCurrentAfterBatch() {
    if (!this.currentId || this.db.getNote(this.currentId)) return;
    this.currentId = null;
    const next = this.db.getNotesSorted()[0];
    if (next) this.openNote(next.id);
    else this.editor?.refresh();
  }

  #showTrash() {
    return this.#runFeature(
      'trash',
      'Trash',
      () => this.#ensureTrash(),
      (view, request) => request.commit(() => view.show()),
    );
  }

  #showPalette(prefill = '') {
    return this.#runFeature(
      'palette',
      'Command palette',
      () => this.#ensurePalette(),
      (view, request) => {
        request.commit(() => view.show(prefill));
      },
    );
  }

  #showSettings() {
    return this.#runFeature(
      'settings',
      'Settings',
      () => this.#ensureSettings(),
      (view, request) => request.commit(() => view.show()),
    );
  }

  #showArchive(selectedId = null) {
    return this.#runFeature(
      'archive',
      'Archive',
      () => this.#ensureArchive(),
      (view, request) => request.commit(() => view.show({ selectedId })),
    );
  }

  #showFindReplace(scope = 'current') {
    this.#closeSidebar();
    return this.#runFeature(
      'find',
      'Find and replace',
      () => this.#ensureFindReplace(),
      (view, request) => this.#openSavedView(view, request, { scope }),
    );
  }

  #syncNavigationFrom(controller) {
    this.navigation = controller.state;
    this.recentNoteIds = controller.recentIds;
    this.#syncNavigationControls();
  }

  #openFirstRestoredNote() {
    this.currentId = null;
    const first = this.db.getNotesSorted()[0];
    if (first) this.openNote(first.id);
    else this.editor?.refresh();
  }

  /** Focus the sidebar search — revealing the off-canvas sidebar first on mobile,
   *  where it would otherwise be inert and swallow the focus silently. */
  #focusSearch() {
    if (this.mobileMql.matches && !this.el.app.classList.contains('sidebar-open')) this.#toggleSidebar();
    if (!this.mobileMql.matches && this.#sidebarCollapsed()) this.#setSidebarCollapsed(false);
    this.noteList.focusSearch();
  }

  /** On mobile, keep the off-screen sidebar (or the covered content) out of the
   *  tab order and a11y tree. On desktop the sidebar is always live. */
  #syncSidebarInert() {
    const mobile = this.mobileMql.matches;
    const open = this.el.app.classList.contains('sidebar-open');
    if (this.el.sidebar) this.el.sidebar.inert = mobile && !open;
    if (this.el.mainEl) this.el.mainEl.inert = mobile && open;
  }

  /** What the lazy palette command list (./palette-commands.js) may run: the app
   *  itself for public methods and state, and a bound function per private action. */
  #paletteContext() {
    return {
      app: this,
      archiveCurrent: (...args) => this.#archiveCurrent(...args),
      export: (...args) => this.#export(...args),
      focusSearch: (...args) => this.#focusSearch(...args),
      seed: (...args) => this.#seed(...args),
      showArchive: (...args) => this.#showArchive(...args),
      showBackup: (...args) => this.#showBackup(...args),
      showCalendar: (...args) => this.#showCalendar(...args),
      showClipper: (...args) => this.#showClipper(...args),
      showFindReplace: (...args) => this.#showFindReplace(...args),
      showHistory: (...args) => this.#showHistory(...args),
      showLinkReport: (...args) => this.#showLinkReport(...args),
      showProperties: (...args) => this.#showProperties(...args),
      showQuickCapture: (...args) => this.#showQuickCapture(...args),
      showReconciliation: (...args) => this.#showReconciliation(...args),
      showSettings: (...args) => this.#showSettings(...args),
      showTaskDashboard: (...args) => this.#showTaskDashboard(...args),
      showTrash: (...args) => this.#showTrash(...args),
    };
  }

  openOrCreateByTitle(title, fragment = null) {
    const resolution = this.db.resolveTitleResult(title);
    if (resolution.status === 'resolved') return this.openNote(resolution.note.id, { fragment });
    if (resolution.status === 'ambiguous') {
      void this.#showLinkReport();
      return;
    }
    // If a note with this title is sitting in the Trash, restore it rather than
    // forking a second, live note with a duplicate title (which would make
    // wikilink/backlink/graph resolution ambiguous once both are live).
    const trashed = this.db.findTrashedByTitle(title);
    if (trashed) {
      this.db.restoreNote(trashed.id);
      return this.openNote(trashed.id, { fragment });
    }
    const note = this.db.createNote({ title: title.trim() || 'Untitled', content: '' });
    this.openNote(note.id, { focus: 'content' });
  }

  /**
   * Move a note to the Trash and advance to the next note. Trash is
   * recoverable, so there is no confirmation: the notice offers Undo instead.
   */
  deleteNote(id) {
    const note = this.db.getNote(id);
    if (!note) return;
    const title = note.title || 'Untitled';
    const wasCurrent = this.currentId === id;
    this.db.deleteNote(id); // soft-delete; the emit refreshes the (now empty) editor
    if (wasCurrent) {
      const next = this.db.getNotesSorted()[0];
      if (next) this.openNote(next.id);
      else this.currentId = null;
    }
    this.toast(`Moved “${title}” to Trash.`, {
      action: {
        label: 'Undo',
        run: () => {
          if (this.db.restoreNote(id)) this.openNote(id);
        },
      },
    });
  }

  /** In-app confirmation (lazily loaded src/ui/dialogs.js); resolves true or false. */
  async confirm(options, request = null) {
    try {
      const { confirmDialog } = await import('../ui/dialogs.js');
      if (request && !request.current()) return false;
      return await confirmDialog(options);
    } catch {
      this.#announce('Confirmation is unavailable. Nothing was confirmed. Save and reload before trying again.');
      return false;
    }
  }

  /** Non-blocking notice (lazily loaded src/ui/dialogs.js). */
  toast(message, options) {
    void import('../ui/dialogs.js').then(({ toast }) => toast(message, options)).catch(() => this.#announce(message));
  }

  async #archiveCurrent() {
    const note = this.currentId ? this.db.getNote(this.currentId) : null;
    if (!note) return;
    this.editor?.flushPending();
    if (!(await this.db.flushCurrentWrites())) return this.#showStorageError();
    const id = note.id;
    if (!this.db.archiveNote(id)) return;
    const next = this.db.getNotesSorted()[0];
    this.currentId = null;
    if (next) this.openNote(next.id);
    else this.editor?.refresh();
  }

  // --- views --------------------------------------------------------------

  /**
   * What the main area shows: the editor, the graph, or a subject-area view
   * (Tasks, Calendar) that opens there instead of in a dialog (WEB-2).
   */
  setView(view) {
    if (view !== this.view) this.features.cancel();
    const leaving = this.view;
    // Set the view first: a view closing below reports its close, and that
    // handler must not send the main area back to the editor.
    this.view = view;
    for (const section of this.el.mainEl.querySelectorAll('.main-view:not([hidden])')) {
      if (section.dataset.view !== view) section.dispatchEvent(new CustomEvent('mainview:request-close'));
    }
    const editorArea = this.workspace?.element || this.el.editor;
    this.el.graph.hidden = view !== 'graph';
    editorArea.hidden = view !== 'editor';
    this.el.graphBtn.setAttribute('aria-pressed', String(view === 'graph'));
    this.el.railTasksBtn?.setAttribute('aria-pressed', String(view === 'tasks'));
    this.el.railCalendarBtn?.setAttribute('aria-pressed', String(view === 'calendar'));
    if (view === 'graph') this.graph?.render(this.currentId);
    // Leaving a view that held focus: continue in the editor, not on <body>.
    if (
      view === 'editor' &&
      leaving !== 'editor' &&
      (!document.activeElement || document.activeElement === document.body)
    )
      editorArea.focus?.({ preventScroll: true });
  }

  toggleGraph() {
    if (this.view === 'graph') return this.setView('editor');
    return this.#runFeature(
      'graph',
      'Graph',
      () => this.#ensureGraph(),
      async (_view, request) => {
        this.editor?.flushPending();
        if (!(await this.db.flushCurrentWrites())) return this.#showStorageError();
        request.commit(() => this.setView('graph'));
      },
    );
  }

  // --- chrome (buttons, menu, import/export) ------------------------------

  #wireChrome() {
    const rail = document.querySelector('.rail');
    rail.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') rail.dataset.hintsHidden = '';
    });
    for (const type of ['pointerover', 'focusin']) rail.addEventListener(type, () => delete rail.dataset.hintsHidden);

    this.el.newBtn.addEventListener('click', () => this.newNote());
    this.el.graphBtn.addEventListener('click', () => this.toggleGraph());
    // Subject-area views announce themselves; the main area follows.
    this.el.mainEl.addEventListener('mainview:open', (event) => {
      this.#closeSidebar(); // the phone drawer and tablet overlay would cover (and inert) the view
      this.setView(event.detail.view);
    });
    this.el.mainEl.addEventListener('mainview:close', (event) => {
      if (this.view === event.detail.view) this.setView('editor');
    });

    // Overflow menu: click toggles; ArrowDown/ArrowUp on the button open it at
    // the first/last item.
    this.el.menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.#setMenuOpen(this.el.menuDropdown.hidden);
    });
    this.el.menuBtn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      this.#setMenuOpen(true, e.key === 'ArrowUp' ? 'last' : 'first');
    });
    this.el.menuDropdown.addEventListener('keydown', (e) => this.#onMenuKeydown(e));
    document.addEventListener('click', () => this.#closeMenu());
    this.el.menuDropdown.addEventListener('click', (e) => e.stopPropagation());

    this.el.exportBtn.addEventListener('click', () => this.#export());
    this.el.importBtn.addEventListener('click', () => this.el.importFile.click());
    this.el.importFile.addEventListener('change', (e) => this.#import(e));
    this.el.seedBtn.addEventListener('click', () => this.#seed());
    this.el.trashBtn.addEventListener('click', () => this.#showTrash());
    this.el.paletteBtn?.addEventListener('click', () => this.#showPalette());
    this.el.templateBtn?.addEventListener('click', () => this.#showPalette('> new '));
    this.el.settingsBtn?.addEventListener('click', () => this.#showSettings());
    this.el.historyBtn?.addEventListener('click', () => this.#showHistory());
    this.el.backupBtn?.addEventListener('click', () => this.#showBackup());
    this.el.clipperBtn?.addEventListener('click', () => this.#showClipper());
    this.el.reconcileBtn?.addEventListener('click', () => this.#showReconciliation());
    this.el.linkReportBtn?.addEventListener('click', () => this.#showLinkReport());
    this.el.archiveBtn?.addEventListener('click', () => this.#showArchive());
    this.el.findReplaceBtn?.addEventListener('click', () => this.#showFindReplace('current'));
    this.el.todayBtn?.addEventListener('click', () => this.openDailyNote());
    this.el.captureBtn?.addEventListener('click', () => this.#showQuickCapture());
    this.el.tasksBtn?.addEventListener('click', () => this.#showTaskDashboard());
    this.el.calendarBtn?.addEventListener('click', () => this.#showCalendar());
    // Rail toggles: a second press returns to the editor, like Graph.
    this.el.railTasksBtn?.addEventListener('click', () =>
      this.view === 'tasks' ? this.setView('editor') : this.#showTaskDashboard(),
    );
    this.el.railCalendarBtn?.addEventListener('click', () =>
      this.view === 'calendar' ? this.setView('editor') : this.#showCalendar(),
    );
    this.el.railSettingsBtn?.addEventListener('click', () => this.#showSettings());
    this.el.railSearchBtn?.addEventListener('click', () => this.#focusSearch());
    this.el.railSidebarBtn?.addEventListener('click', () => this.#setSidebarCollapsed(!this.#sidebarCollapsed()));
    this.#bindSidebarResize();
    for (const button of [this.el.navBack, this.el.mobileNavBack])
      button?.addEventListener('click', () => this.goBack());
    for (const button of [this.el.navForward, this.el.mobileNavForward])
      button?.addEventListener('click', () => this.goForward());
    this.el.sidebarToggle?.addEventListener('click', () => this.#toggleSidebar());
    this.el.sidebarBackdrop?.addEventListener('click', () => this.#closeSidebar());
    // A press anywhere in the editor area closes the tablet overlay.
    this.el.mainEl?.addEventListener('pointerdown', () => this.#closeSidebarOverlay());
  }

  async #export() {
    // Archive is a live lifecycle state, not deletion. Keep archived notes and
    // archivedAt in the legacy merge-export format; Trash remains exclusive to
    // the complete portable backup flow.
    const data = JSON.stringify(
      this.db.getNotesInScope('nontrash').map((n) => n.toJSON()),
      null,
      2,
    );
    await this.#downloadBlob(
      data,
      `noteforge-export-${new Date().toISOString().slice(0, 10)}.json`,
      'application/json',
    );
    this.#closeMenu();
  }

  /** Download arbitrary text as a file (shared by all export paths). */
  async #downloadBlob(text, filename, type) {
    const { downloadText } = await import('../utils/download.js');
    downloadText(text, filename, type);
  }

  /** Export one note as a self-contained, shareable HTML page. */
  async exportNoteHtml(note) {
    if (!note) return;
    const { buildNoteHtmlDoc, flattenExportWikilinks, noteFileStem } = await import('../utils/export.js');
    setKnownTitles(this.db.allTitles()); // so renderMarkdown resolves wikilink styling
    const inner = flattenExportWikilinks(
      renderMarkdown(note.content, { resolveNote: (title) => this.db.resolveTitle(title), sourceNoteId: note.id }),
    );
    await this.#downloadBlob(buildNoteHtmlDoc(note.title, inner), `${noteFileStem(note.title)}.html`, 'text/html');
  }

  /** Download one note's raw markdown. */
  async downloadNoteMarkdown(note) {
    if (!note) return;
    const { noteFileStem } = await import('../utils/export.js');
    await this.#downloadBlob(note.content, `${noteFileStem(note.title)}.md`, 'text/markdown');
  }

  /** Save the whole (live) vault to a chosen folder as Obsidian-compatible .md files. */
  async saveVaultToFolder() {
    if (!window.showDirectoryPicker) {
      this.toast('Saving to a folder needs a Chromium-based browser (Chrome or Edge). Use Export JSON instead.', {
        tone: 'error',
      });
      return;
    }
    let dir;
    try {
      dir = await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch {
      return; // user dismissed the picker
    }
    try {
      const { saveVaultToFolder } = await import('../utils/vault.js');
      this.editor?.flushPending();
      const written = await saveVaultToFolder(dir, this.db);
      if (!(await this.db.flushCurrentWrites())) this.#showStorageError();
      this.toast(`Saved ${written} note${written === 1 ? '' : 's'} to the folder as Markdown files.`, {
        tone: 'success',
      });
    } catch (err) {
      console.warn('[vault] save failed:', err);
      this.toast("Couldn't finish saving to that folder. Check the folder's write permission and try again.", {
        tone: 'error',
      });
    }
  }

  async #import(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const { parseNoteMergeImport, selectImportableNotes } = await import('../utils/json-import.js');
      const parsed = parseNoteMergeImport(await file.text());
      let imported = 0;
      // Two passes so the outline survives import: notes get fresh ids (avoids
      // colliding with existing notes), and parentId is remapped old->new. A
      // parentId that referenced a non-imported note falls through to top level.
      const idMap = new Map(); // oldId -> newId
      const pendingParents = []; // { id, oldParent }
      for (const data of selectImportableNotes(parsed)) {
        const note = this.db.createNote(
          {
            title: data.title || 'Untitled',
            content: data.content,
            tags: Array.isArray(data.tags) ? data.tags : [],
            banner: data.banner || null,
            pinned: !!data.pinned,
            aliases: Array.isArray(data.aliases) ? data.aliases : [],
            archivedAt: typeof data.archivedAt === 'string' ? data.archivedAt : null,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          },
          { allowIdentityConflicts: true },
        );
        if (data.id) idMap.set(data.id, note.id);
        if (typeof data.parentId === 'string') pendingParents.push({ id: note.id, oldParent: data.parentId });
        imported++;
      }
      for (const { id, oldParent } of pendingParents) {
        const newParent = idMap.get(oldParent);
        if (newParent) this.db.setParent(id, newParent, { includeArchived: true }); // db rejects cycles / missing parents
      }
      this.noteList.render();
      // Land the user in a note rather than the empty-state placeholder (matters
      // most when the vault was empty/all-trashed before the import).
      if (!this.currentId) {
        const first = this.db.getNotesSorted()[0];
        if (first) this.openNote(first.id);
      }
      const tools = await this.#ensureLinkTools();
      const report = tools.integrityReport();
      if (report.healthy) {
        this.toast(`Imported ${imported} note${imported === 1 ? '' : 's'}.`, { tone: 'success' });
      } else {
        this.toast(
          `Imported ${imported} note${imported === 1 ? '' : 's'}. ${report.ambiguities.length} ambiguous title or alias group${report.ambiguities.length === 1 ? '' : 's'} need repair; NoteForge will never guess those link targets.`,
          { duration: 10_000 },
        );
        tools.showReport();
      }
    } catch (err) {
      this.toast(`Import failed: ${err.message}`, { tone: 'error' });
    } finally {
      event.target.value = ''; // allow re-importing the same file
    }
  }

  async #seed() {
    const { sampleNotes } = await import('./seed.js');
    let firstId = null;
    // One millisecond apart in seed order, so the list reads Welcome first on
    // every machine instead of depending on whether two notes shared a
    // millisecond, while every sample still shows the same minute.
    const seededAt = Date.now();
    for (const [index, data] of sampleNotes.entries()) {
      const existing = this.db.resolveTitleResult(data.title);
      if (existing.status === 'resolved') {
        if (!firstId) firstId = existing.note.id;
        continue;
      }
      if (existing.status === 'ambiguous') continue;
      const stamp = new Date(seededAt - index).toISOString();
      const note = this.db.createNote({ ...data, createdAt: stamp, updatedAt: stamp });
      if (!firstId) firstId = note.id;
    }
    this.noteList.render();
    if (firstId) this.openNote(firstId);
  }

  // --- keyboard -----------------------------------------------------------

  #wireShortcuts() {
    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      // Command palette toggles even from within itself.
      if (mod && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (this.#anyModalOpen() && !this.palette?.open) return; // don't stack over another modal
        if (this.palette?.open) this.palette.close();
        else void this.#showPalette();
        return;
      }
      // While a modal is open it owns the keyboard (each has its own Esc handler).
      // Don't let global shortcuts create notes / swap views / move focus behind it.
      if (this.#anyModalOpen()) return;
      if (e.ctrlKey && e.key === 'PageUp' && this.workspace) {
        e.preventDefault();
        void this.workspace.cycle(-1);
      } else if (e.ctrlKey && e.key === 'PageDown' && this.workspace) {
        e.preventDefault();
        void this.workspace.cycle(1);
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        this.newNote();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        void this.openDailyNote();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void this.#showQuickCapture();
      } else if (mod && e.key === '\\' && !this.mobileMql.matches) {
        e.preventDefault();
        this.#setSidebarCollapsed(!this.#sidebarCollapsed());
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.#focusSearch();
      } else if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void this.#showFindReplace('current');
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault(); // autosave already handles it; just prevent the dialog
      } else if (mod && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        this.toggleGraph();
      } else if (
        e.altKey &&
        !e.shiftKey &&
        !e.defaultPrevented &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        // On a Mac, Option+arrow moves by word while typing.
        !(
          /Mac/.test(navigator.platform) &&
          /** @type {HTMLElement} */ (e.target).closest?.('input, textarea, [contenteditable]')
        )
      ) {
        e.preventDefault();
        void (e.key === 'ArrowLeft' ? this.goBack() : this.goForward());
      } else if (e.key === 'Escape') {
        if (!this.el.menuDropdown.hidden) {
          this.#closeMenu();
          this.el.menuBtn.focus();
        } else if (this.noteList.selectionMode && this.el.sidebar.contains(e.target)) {
          e.preventDefault();
          this.noteList.setSelectionMode(false);
          this.noteList.els.select?.focus();
        } else if (this.el.app.classList.contains('sidebar-open')) this.#closeSidebar();
        else if (this.tabletMql.matches && !this.#sidebarCollapsed()) {
          this.#closeSidebarOverlay();
          this.el.railSidebarBtn?.focus();
        } else if (this.view !== 'editor') this.setView('editor');
      }
    });
  }

  // --- durability ---------------------------------------------------------

  #wireDurability() {
    // Best-effort durability before the tab goes away: first commit any pending
    // debounced autosave (so an edit typed within the 400ms window is queued),
    // then drain the write queue to storage.
    const flush = () => {
      this.editor?.flushPending();
      void this.db.flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
  if (location.hostname === 'davehomeassist.github.io') import('./mirror-notice.js').then((m) => m.showMirrorNotice());
});
