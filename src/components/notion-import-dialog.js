// Import a Notion database: its CSV, plus optional exported Markdown pages.
import { importNotionDatabase } from '../utils/notion-import.js';
import { h, ic } from './dom.js';
import { Modal } from './modal.js';

export class NotionImportDialog {
  constructor(db, { onImported = () => {}, announce = () => {} } = {}) {
    this.db = db;
    this.onImported = onImported;
    this.announce = announce;
    this.csv = h('input', {
      type: 'file',
      accept: '.csv,text/csv',
      required: true,
    });
    this.md = h('input', {
      type: 'file',
      accept: '.md,.markdown,text/markdown',
      multiple: true,
    });
    this.name = h('input', {
      type: 'text',
      placeholder: 'Defaults to the CSV file name',
    });
    this.summary = h('div', {
      class: 'cv-import__summary',
      role: 'status',
      'aria-live': 'polite',
    });
    this.overlay = h(
      'div',
      { class: 'modal', id: 'notion-import-overlay', hidden: true },
      h('div', { class: 'modal__backdrop', 'data-close': true }),
      h(
        'div',
        {
          class: 'modal__panel cv-import',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'notion-import-title',
          tabindex: '-1',
        },
        h(
          'header',
          { class: 'modal__header' },
          h(
            'div',
            {},
            h('h2', { class: 'modal__title', id: 'notion-import-title' }, 'Import Notion database'),
            h(
              'p',
              { class: 'muted' },
              'A database CSV export, plus optional exported Markdown pages. Everything stays in this browser.',
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost',
              'data-close': true,
              'aria-label': 'Close import',
            },
            ic('x'),
          ),
        ),
        h(
          'form',
          { class: 'cv-import__form', onsubmit: (e) => void this.#submit(e) },
          h('label', {}, 'Database CSV', this.csv),
          h('label', {}, 'Markdown pages (optional)', this.md),
          h('label', {}, 'Collection name (optional)', this.name),
          h(
            'div',
            { class: 'cv-import__actions' },
            h('button', { type: 'submit', class: 'btn btn--primary' }, 'Import'),
            h('button', { type: 'button', class: 'btn btn--ghost', 'data-close': true }, 'Cancel'),
          ),
        ),
        this.summary,
      ),
    );
    document.body.append(this.overlay);
    this.modal = new Modal(this.overlay, { initialFocus: () => this.csv });
  }

  show() {
    this.summary.replaceChildren();
    this.modal.open();
  }

  async #submit(event) {
    event.preventDefault();
    const csvFile = this.csv.files[0];
    if (!csvFile) return;
    this.summary.textContent = 'Importing…';
    try {
      const files = await Promise.all(
        [...this.md.files].map(async (file) => ({
          name: file.name,
          text: await file.text(),
        })),
      );
      const result = await importNotionDatabase(this.db, {
        csv: await csvFile.text(),
        files,
        title: this.name.value.trim(),
        source: csvFile.name,
      });
      this.lastResult = result;
      this.summary.replaceChildren(
        h(
          'p',
          {},
          h('strong', {}, result.title),
          ': ' +
            result.created +
            ' created, ' +
            result.updated +
            ' updated, ' +
            result.skipped +
            ' skipped, ' +
            result.bodies +
            ' page bodies, ' +
            result.columns +
            ' columns.',
        ),
        ...(result.warnings.length > 0
          ? [
              h(
                'ul',
                {},
                result.warnings.map((w) => h('li', {}, w)),
              ),
            ]
          : []),
      );
      this.announce('Imported ' + result.title + ': ' + result.created + ' rows created.');
      this.onImported(result);
    } catch (error) {
      this.summary.textContent = 'Import failed: ' + error.message;
    }
  }
}
