// The one-time offer to move an existing vault to records (schema 7). It saves a
// verified portable backup first, converts, and says plainly what happened.
// Nothing converts until the person asks for it.

import { icon } from '../ui/icons.js';

/** @returns {{ start: () => Promise<boolean>, close: () => void }} */
export function offerRecordUpgrade({ db, ensureRecovery, onLater = () => {} }) {
  const bar = document.createElement('div');
  bar.className = 'storage-error storage-error--records';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Note format update');
  bar.innerHTML = `<p role="status"></p><button type="button" class="btn" data-upgrade>Back up and update</button><button type="button" class="btn" data-later>Later</button><button type="button" class="storage-error__close" aria-label="Dismiss" hidden>${icon('x')}</button>`;
  const [message, upgrade, later, close] = bar.children;
  const say = (text) => {
    message.textContent = text;
  };
  const stop = () => bar.remove();
  const start = async () => {
    upgrade.disabled = later.disabled = true;
    const total = db.notes.size;
    try {
      say('Saving a backup file…');
      const recovery = await ensureRecovery();
      if (!(await db.flushCurrentWrites())) throw new Error('Some changes are not saved yet. Review them first.');
      await recovery.downloadBackup();
      say(`Updating ${total} notes…`);
      await db.upgradeVault();
      say(
        `Updated ${total} ${total === 1 ? 'note' : 'notes'}. Your text is unchanged, and a backup file was downloaded. Reload any other NoteForge tabs.`,
      );
      upgrade.remove();
      later.remove();
      close.hidden = false;
      close.focus();
      return true;
    } catch (error) {
      say(error.updated ? error.message : `The update stopped and your notes are as they were. ${error.message}`);
      upgrade.textContent = 'Try again';
      upgrade.disabled = later.disabled = false;
      return false;
    }
  };
  upgrade.addEventListener('click', start);
  later.addEventListener('click', () => {
    stop();
    onLater();
  });
  close.addEventListener('click', stop);
  document.body.append(bar);
  // Set after insertion so the live region announces it.
  requestAnimationFrame(() => {
    if (!message.textContent)
      say('NoteForge has a new way to store notes. Your text stays the same, and a backup file is saved first.');
  });
  return { start, close: stop };
}
