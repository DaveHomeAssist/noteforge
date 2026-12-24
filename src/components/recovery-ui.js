// One entry for the history and backup dialogs, so the build keeps them in one file.
// Import a dialog through it, never directly: a second entry makes a loop of small
// files that a browser can fetch twice.
export * from './backup-view.js';
export * from './history-view.js';
