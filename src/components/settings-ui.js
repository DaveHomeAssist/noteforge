// One entry for the settings and trash dialogs, so the build keeps them in one file.
// Import a dialog through it, never directly: a second entry makes a loop of small
// files that a browser can fetch twice.
export * from './settings-view.js';
export * from './trash-view.js';
