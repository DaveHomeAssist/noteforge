// Collections entry point. Loaded lazily (dynamic import) from the command
// palette's command list and, after startup, from the deferred properties
// controller, so none of the Collections, view or importer code is in the shell.

import { hasMarker, locateNote, listCollections, COLLECTION_KEY, VIEW_KEY } from '../utils/collections.js';

import * as cvModule from '../components/collection-view.js';
let viewPromise = null;
let importDialog = null;
let installed = false;

const app = () => window.app;

function flushDrafts() {
  const a = app();
  a?.editor?.flushPending?.();
  for (const editor of Object.values(a?.workspace?.editors || {})) editor?.flushPending?.();
}

function refreshEditor(id) {
  const editor = app()?.editor;
  if (editor?.currentId === id) editor.open(id);
}

async function ensureView() {
  viewPromise ||= Promise.resolve(cvModule).then(({ CollectionView }) => {
    const a = app();
    return new CollectionView(a.db, {
      flushDrafts,
      refreshEditor,
      openNote: (id) => a.openNote(id),
      announce: (message) => a.toast?.(message),
    });
  });
  return viewPromise;
}

/** Open the Collections view, optionally on one collection or saved view. */
export async function openCollections(collectionId = null, viewId = null) {
  const view = await ensureView();
  await view.show(collectionId, viewId);
  return view;
}

/** Open the collection/view a note belongs to (or the collections index). */
export async function openForNote(id) {
  const a = app();
  flushDrafts();
  const where = id ? await locateNote(a.db, id) : null;
  return openCollections(where?.collectionId ?? null, where?.viewId ?? null);
}

export async function openNotionImport() {
  if (!importDialog) {
    const { NotionImportDialog } = cvModule;
    const a = app();
    importDialog = new NotionImportDialog(a.db, {
      announce: (message) => a.toast?.(message),
      onImported: (result) => {
        void renderSidebar();
        void openCollections(result.collectionId);
      },
    });
  }
  importDialog.show();
  return importDialog;
}

// --- sidebar list + editor entry button ---------------------------------

let sidebar = null;

async function renderSidebar() {
  const a = app();
  if (!a?.db) return;
  const collections = await listCollections(a.db);
  if (!collections.length) {
    sidebar?.remove();
    sidebar = null;
    return;
  }
  if (!sidebar) {
    const anchor = document.getElementById('tag-filter');
    if (!anchor?.parentNode) return;
    sidebar = document.createElement('section');
    sidebar.className = 'saved-searches cv-sidebar';
    sidebar.setAttribute('aria-labelledby', 'cv-sidebar-title');
    anchor.parentNode.insertBefore(sidebar, anchor);
  }
  sidebar.innerHTML =
    '<header><h2 id="cv-sidebar-title">Collections</h2></header><div class="cv-sidebar__list">' +
    collections
      .map(
        (c) =>
          '<button type="button" class="cv-sidebar__item" data-cv-sidebar="' +
          c.id.replace(/"/g, '&quot;') +
          '">▦ ' +
          c.title.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]) +
          '</button>',
      )
      .join('') +
    '</div>';
  sidebar.onclick = (event) => {
    const button = event.target.closest('[data-cv-sidebar]');
    if (button) void openCollections(button.dataset.cvSidebar);
  };
}

async function refreshEntry() {
  const a = app();
  const editorEl = document.getElementById('editor');
  if (!a?.db || !editorEl) return;
  const id = a.currentId;
  const note = id ? a.db.getNote(id) : null;
  const candidate =
    note &&
    (hasMarker(note.content, COLLECTION_KEY) ||
      hasMarker(note.content, VIEW_KEY) ||
      (note.parentId && hasMarker(a.db.getNote(note.parentId)?.content, COLLECTION_KEY)));
  const existing = editorEl.querySelector('.cv-entry');
  if (!candidate) {
    existing?.remove();
    return;
  }
  const where = await locateNote(a.db, id);
  if (!where || a.currentId !== id) {
    existing?.remove();
    return;
  }
  if (existing?.dataset.note === id && existing.isConnected) return;
  existing?.remove();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn--ghost cv-entry';
  button.dataset.note = id;
  button.textContent =
    where.kind === 'collection'
      ? '▦ Open as collection'
      : where.kind === 'view'
        ? '▦ Open saved view'
        : '▦ Open collection';
  button.addEventListener('click', () => void openCollections(where.collectionId, where.viewId));
  const title = editorEl.querySelector('.editor__title');
  if (title?.parentNode) title.parentNode.insertBefore(button, title.nextSibling);
  else editorEl.prepend(button);
}

/** Wire sidebar list and editor entry button; cheap and idempotent. */
export function installCollections() {
  if (installed || !app()?.db) return;
  installed = true;
  let timer = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void renderSidebar();
      void refreshEntry();
    }, 60);
  };
  app().db.subscribe(schedule);
  const editorEl = document.getElementById('editor');
  if (editorEl) new MutationObserver(() => schedule()).observe(editorEl, { childList: true });
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('.note-item')) schedule();
  });
  schedule();
}
