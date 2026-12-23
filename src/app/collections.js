// Collections entry point: the sidebar list, the button above a typed note, and the ways in
// from the menu, the palette and the slash menu. The screens themselves load on first use.

import { CollectionEngine } from '../core/collection-engine.js';
import { icon } from '../ui/icons.js';
import {
  COLLECTION_KEY,
  TEMPLATE_KEY,
  VIEW_KEY,
  createCollection,
  hasMarker,
  listCollections,
  locateNote,
} from '../utils/collections.js';
import { downloadText } from '../utils/download.js';
import { placeNote } from '../utils/note-order.js';

let installed = false;

const app = () => window.app;
const say = (message, options) => app().toast?.(message, options);
const once = (load) => {
  let promise = null;
  return () => {
    promise ||= load().catch((error) => {
      promise = null;
      throw error;
    });
    return promise;
  };
};
const ui = once(() => import('../components/collections-ui.js'));
const getEngine = once(() => CollectionEngine.for(app().db));

function flushDrafts() {
  const a = app();
  a?.editor?.flushPending?.();
  for (const editor of Object.values(a?.workspace?.editors || {})) editor?.flushPending?.();
}

/** The editor that shows a note now. A save elsewhere can put a new one in place of `editor`. */
export function liveEditor(editor) {
  const a = app();
  if (editor.host.isConnected) return editor;
  const open = [a.editor, ...Object.values(a.workspace?.editors || {})].map((pane) => pane?.blockEditor);
  return open.find((e) => e?.noteId === editor.noteId && e.host.isConnected) || editor;
}

function refreshEditor(id) {
  const editor = app()?.editor;
  if (editor?.currentId === id) editor.open(id);
}

const host = {
  flushDrafts,
  refreshEditor,
  openNote: (id) => app().openNote(id),
  announce: say,
  // Changing several notes needs revision history, which loads with the properties module.
  prepare: () => app().phase5Ready,
  openHealth: (id) => openHealth(id),
  newCollection: () => newCollection(),
  importNotion: () => openNotionImport(),
  importBase: (id) => importBaseFile(id),
  exportBase: (id) => exportBaseFile(id),
};

// The engine subscribes before the view does, so the view never paints an old value.
const getView = once(async () => {
  await host.prepare();
  const engine = await getEngine();
  const { CollectionView } = await ui();
  return new CollectionView(app().db, host, engine);
});
const getHealth = once(async () => {
  const { HealthView } = await ui();
  return new HealthView(app().db, host);
});

/** Open the Collections view, optionally on one collection or saved view. */
export async function openCollections(collectionId = null, viewId = null) {
  const view = await getView();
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

export async function openHealth(collectionId = null) {
  await (await getHealth()).show(collectionId);
}

const STARTER = [
  { name: 'Status', type: 'status', options: ['To do', 'Doing', 'Done'] },
  { name: 'Date', type: 'date' },
  { name: 'Tags', type: 'multi-select' },
];

/** Ask for a name, create a collection, and open it unless told not to. Resolves with its note, or null. */
export async function newCollection({ parentId = null, open = true } = {}) {
  const { askName } = await ui();
  const title = await askName('New collection', 'Untitled collection');
  if (!title) return null;
  const { db } = app();
  const note = await createCollection(db, { title, schema: STARTER, parentId });
  await db.flush();
  if (open) await openCollections(note.id);
  return note;
}

let importDialog = null;
export async function openNotionImport() {
  const { NotionImportDialog } = await ui();
  importDialog ||= new NotionImportDialog(app().db, {
    announce: say,
    onImported: (result) => void openCollections(result.collectionId),
  });
  importDialog.show();
  return importDialog;
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/** Add an Obsidian .base file to a collection, or make a new collection from it. */
export async function importBaseFile(collectionId = null) {
  const file = await pickFile('.base,.yaml,.yml');
  if (!file) return;
  const { importBase } = await ui();
  try {
    const result = await importBase(app().db, await file.text(), {
      collectionId,
      title: file.name.replace(/\.(base|ya?ml)$/i, ''),
    });
    await openCollections(result.collectionId, result.viewId);
    say(
      [
        'Added ' + result.views + (result.views === 1 ? ' view' : ' views') + ' to ' + result.title + '.',
        ...result.warnings,
      ].join(' '),
      { duration: result.warnings.length ? 20_000 : undefined },
    );
  } catch (error) {
    say('Could not read ' + file.name + '. ' + error.message, { tone: 'error' });
  }
}

export async function exportBaseFile(collectionId) {
  const { exportBase } = await ui();
  const { text, name, warnings } = await exportBase(app().db, collectionId);
  downloadText(text, name, 'text/yaml');
  const { title } = app().db.getNote(collectionId);
  say(['Saved ' + name + '. In Obsidian, keep its rows in a folder called ' + title + '.', ...warnings].join(' '), {
    duration: 12_000,
  });
}

/** Keep a note where it was dropped among its siblings. */
export async function placeInOrder(id, parentId, ids, seed) {
  const a = app();
  flushDrafts();
  try {
    await placeNote(a.db, id, parentId, ids, seed);
    if (seed) {
      const sortMode = a.db.config.sortMode || 'updated';
      a.db.setConfig({ sortMode: 'manual' });
      say('Notes now keep the order you give them.', {
        action: { label: 'Undo', run: () => a.db.setConfig({ sortMode }) },
      });
    }
    refreshEditor(id);
    a.noteList.expandTo(id);
    a.noteList.render();
  } catch (error) {
    say(error.message, { tone: 'error' });
  }
}

/** Draw a chart block. The fence stays in the row, hidden until someone edits it as text. */
export async function showChart(hostEl, row, block, editor) {
  const a = app();
  if (!a?.db) return;
  for (const type of ['keydown', 'beforeinput', 'input', 'paste', 'mousedown'])
    hostEl.addEventListener(type, (event) => event.stopPropagation());
  const [{ mountChart }, engine] = await Promise.all([ui(), getEngine()]);
  if (!hostEl.isConnected) return;
  mountChart(hostEl, {
    db: a.db,
    engine,
    source: block.text,
    save: (text) => {
      const key = document.activeElement?.dataset.chart;
      editor.setBlock(block, { text });
      const again = () => editor.host.querySelector(`.blk-row[data-id="${block.id}"] [data-chart="${key}"]`);
      if (key) void waitFor(again).then((el) => el?.focus());
    },
    openView: (collectionId, viewId) => void openCollections(collectionId, viewId),
    showSource: () => {
      row.classList.toggle('is-source');
      if (row.classList.contains('is-source')) row.querySelector('.blk')?.focus();
    },
  });
}

async function waitFor(find) {
  for (let i = 0; i < 20; i++) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return null;
}

// --- sidebar list + editor entry button ---------------------------------

async function renderSidebar() {
  const listEl = document.getElementById('collections-list');
  if (!app()?.db || !listEl) return;
  const collections = await listCollections(app().db);
  listEl.replaceChildren(
    ...collections.map((c) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'collections-nav__item';
      button.dataset.collection = c.id;
      button.innerHTML = icon('table') + '<span></span>';
      button.lastChild.textContent = c.title;
      return button;
    }),
  );
}

async function refreshEntry() {
  const a = app();
  const editorEl = document.getElementById('editor');
  if (!a?.db || !editorEl) return;
  const id = a.currentId;
  const note = id ? a.db.getNote(id) : null;
  const candidate =
    note &&
    ([COLLECTION_KEY, VIEW_KEY, TEMPLATE_KEY].some((key) => hasMarker(note.content, key)) ||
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
  button.innerHTML = icon('table');
  button.append(
    where.kind === 'collection'
      ? ' Open as collection'
      : where.kind === 'view'
        ? ' Open saved view'
        : ' Open collection',
  );
  button.addEventListener('click', () => void openCollections(where.collectionId, where.viewId));
  const title = editorEl.querySelector('.editor__title');
  if (title?.parentNode) title.parentNode.insertBefore(button, title.nextSibling);
  else editorEl.prepend(button);
}

/** Wire the sidebar, menu and editor entry points; cheap and idempotent. */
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
  document.getElementById('collections-btn')?.addEventListener('click', () => void openForNote(app().currentId));
  document.getElementById('new-collection')?.addEventListener('click', () => void newCollection());
  document.getElementById('collections-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-collection]');
    if (button) void openCollections(button.dataset.collection);
  });
  schedule();
}
