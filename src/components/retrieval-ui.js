// One entry for the search and organize dialogs, so the build keeps them in one file.
// Import a dialog through it, never directly: a second entry makes a loop of small
// files that a browser can fetch twice.
export * from '../app/palette-commands.js';
export * from './archive-view.js';
export * from './bulk-actions-view.js';
export * from './command-palette.js';
export * from './find-replace-view.js';
export * from './link-tools-view.js';
