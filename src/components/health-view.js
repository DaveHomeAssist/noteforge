// Structure Health: what is wrong with typed notes, each with a fix that keeps a revision and can be undone.
import { commitTogether, listCollections } from '../utils/collections.js';
import { HEALTH_KINDS, inspectStructure, planFixes } from '../utils/structure-health.js';
import { gbtn, h, ic, opt } from './dom.js';
import { MainViewHost, createMainViewSection } from './main-view.js';

const SHOWN = 100;
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);

export class HealthView {
  constructor(db, host) {
    this.db = db;
    this.host = host;
    this.scope = null;
    this.expanded = new Set();
    this.token = 0;
    this.summary = h('p', { class: 'muted' });
    this.tools = h('div', { class: 'cv__toolbar' });
    this.body = h('div', { class: 'cv__body', tabindex: '-1' });
    this.status = h('span', { role: 'status', 'aria-live': 'polite' });
    this.section = createMainViewSection({ id: 'health-view', view: 'health', labelledBy: 'health-title', html: '' });
    this.section.append(
      h(
        'div',
        { class: 'main-view__page cv' },
        h(
          'header',
          { class: 'modal__header' },
          h('div', {}, h('h2', { class: 'modal__title', id: 'health-title' }, 'Structure Health'), this.summary),
          gbtn(ic('x'), null, { 'data-close': true, 'aria-label': 'Close Structure Health' }),
        ),
        this.tools,
        this.body,
        h('footer', { class: 'cv__footer' }, this.status, gbtn('Close', null, { 'data-close': true })),
      ),
    );
    this.host$ = new MainViewHost(this.section, { view: 'health', initialFocus: () => this.body });
    db.subscribe(() => {
      if (this.host$.isOpen && !this.busy) void this.render();
    });
  }

  async show(collectionId = null) {
    this.scope = collectionId;
    this.status.textContent = '';
    this.host.flushDrafts?.();
    this.host$.open();
    await this.render();
  }

  async render() {
    const token = ++this.token;
    const [issues, collections] = await Promise.all([inspectStructure(this.db, this.scope), listCollections(this.db)]);
    if (token !== this.token) return;
    const fixable = issues.filter((i) => i.fix);
    this.summary.textContent = issues.length ? plural(issues.length, 'thing') + ' to look at' : 'Nothing to fix.';
    const tools = [
      h(
        'label',
        { class: 'cv__pick' },
        'Look in ',
        h(
          'select',
          {
            onchange: (e) => {
              this.scope = e.target.value || null;
              void this.render();
            },
          },
          h('option', { value: '' }, 'All notes'),
          collections.map((c) => opt(c.id, c.title, this.scope ?? '')),
        ),
      ),
      fixable.length > 1 &&
        h(
          'button',
          { type: 'button', class: 'btn btn--primary', onclick: () => this.#fix(fixable) },
          'Fix all ' + fixable.length,
        ),
    ];
    this.tools.replaceChildren(...tools.filter(Boolean));
    const groups = Object.keys(HEALTH_KINDS)
      .map((kind) => [kind, issues.filter((i) => i.kind === kind)])
      .filter(([, list]) => list.length);
    this.body.replaceChildren(
      ...(groups.length
        ? groups.map(([kind, list]) => this.#group(kind, list))
        : [h('p', { class: 'muted cv__empty' }, 'Rows, links, IDs and parents all line up.')]),
    );
  }

  #group(kind, list) {
    const fixable = list.filter((i) => i.fix);
    const shown = this.expanded.has(kind) ? list : list.slice(0, SHOWN);
    return h(
      'section',
      { class: 'health__group', 'data-kind': kind, 'aria-label': HEALTH_KINDS[kind] },
      h(
        'div',
        { class: 'health__head' },
        h('h3', {}, HEALTH_KINDS[kind] + ' ', h('span', { class: 'muted' }, String(list.length))),
        fixable.length > 1 && gbtn('Fix these ' + fixable.length, () => this.#fix(fixable)),
      ),
      h(
        'ul',
        { class: 'health__list' },
        shown.map((issue) =>
          h(
            'li',
            {},
            h(
              'div',
              {},
              h(
                'button',
                { type: 'button', class: 'cv__card-title', onclick: () => this.#open(issue.noteId) },
                issue.title,
              ),
              h('p', {}, issue.message),
            ),
            issue.fix
              ? gbtn(issue.fixLabel, () => this.#fix([issue]), { 'aria-label': issue.fixLabel + ': ' + issue.title })
              : gbtn('Open note', () => this.#open(issue.noteId), { 'aria-label': 'Open ' + issue.title }),
          ),
        ),
      ),
      shown.length < list.length &&
        gbtn('Show all ' + list.length, () => {
          this.expanded.add(kind);
          void this.render();
        }),
    );
  }

  #open(id) {
    this.host$.close();
    this.host.openNote(id);
  }

  async #fix(issues) {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = 'Fixing…';
    try {
      await this.host.prepare();
      const next = await planFixes(this.db, issues);
      if (next.length) {
        const undo = await commitTogether(this.db, next);
        for (const note of next) this.host.refreshEditor(note.id);
        const done = plural(issues.length, 'problem') + ' fixed in ' + plural(next.length, 'note') + '.';
        this.status.textContent = done;
        this.host.announce(done, {
          tone: 'success',
          duration: 12_000,
          action: {
            label: 'Undo',
            run: () =>
              void undo().then(
                () => {
                  for (const note of next) this.host.refreshEditor(note.id);
                  this.status.textContent = 'Undone.';
                },
                (error) => this.host.announce(error.message, { tone: 'error' }),
              ),
          },
        });
      }
    } catch (error) {
      this.status.textContent = error.message;
    }
    this.busy = false;
    await this.render();
    this.body.focus({ preventScroll: true });
  }
}
