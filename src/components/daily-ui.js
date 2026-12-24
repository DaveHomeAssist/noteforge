// One entry for the daily dialogs, so the build keeps them in one file.
// Import a dialog through it, never directly: a second entry makes a loop of small
// files that a browser can fetch twice.
export * from './calendar-view.js';
export * from './quick-capture-view.js';
export * from './task-dashboard-view.js';
