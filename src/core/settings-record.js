// Typed settings (schema v7). Stored settings carry the scope that owns them:
// `app/` follows the person across every space, `space/` belongs to one vault.
// The app keeps reading plain names; only storage sees the scoped keys, so each
// setting still has its own version and conflicts on its own.

const isText = (value) => typeof value === 'string';
const isFlag = (value) => typeof value === 'boolean';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStamp = (value) => value === null || (isText(value) && Number.isFinite(Date.parse(value)));

/** Every setting NoteForge writes: who owns it and what a valid value is. */
export const SETTINGS = Object.freeze({
  themeMode: { scope: 'app', valid: isText },
  theme: { scope: 'app', valid: isText },
  fontScale: { scope: 'app', valid: isText },
  editorWidth: { scope: 'app', valid: isText },
  autosaveMs: { scope: 'app', valid: Number.isFinite },
  sidebarCollapsed: { scope: 'app', valid: isFlag },
  sidebarWidth: { scope: 'app', valid: (value) => Number.isFinite(value) && value > 0 },
  contextCollapsed: { scope: 'app', valid: isFlag },
  showGraph: { scope: 'app', valid: isFlag },
  sortMode: { scope: 'space', valid: isText },
  defaultTemplate: { scope: 'space', valid: (value) => value === null || isText(value) },
  savedSearches: { scope: 'space', valid: Array.isArray },
  folderMappings: { scope: 'space', valid: isRecord },
  frontmatterAliasMigration: { scope: 'space', valid: isRecord },
  lastPortableBackupAt: { scope: 'space', valid: isStamp },
});

const SCOPED_RE = /^(?:app|space)\//;

/** Unknown settings belong to the vault that holds them and are kept as they are. */
export const storedSettingKey = (key) => `${Object.hasOwn(SETTINGS, key) ? SETTINGS[key].scope : 'space'}/${key}`;

export const settingName = (key) => key.replace(SCOPED_RE, '');

const renameKeys = (record, rename) =>
  Object.fromEntries(Object.entries(record ?? {}).map(([key, value]) => [rename(key), value]));

export const storeSettings = (values) => renameKeys(values, storedSettingKey);
export const readSettings = (values) => renameKeys(values, settingName);

/** Known settings whose value has the wrong shape. They are reported, never dropped. */
export function settingProblems(values) {
  return Object.entries(values ?? {}).flatMap(([key, value]) =>
    Object.hasOwn(SETTINGS, key) && !SETTINGS[key].valid(value) ? [key] : [],
  );
}
