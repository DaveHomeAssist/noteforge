// A real Database over an in-memory backend, with revision capture recorded.
import { Database } from '../../src/core/database.js';

export function memoryBackend(initial = {}) {
  const values = new Map(Object.entries(structuredClone(initial)));
  return {
    values,
    async load(key, fallback) {
      return values.has(key) ? structuredClone(values.get(key)) : fallback;
    },
    async save(key, value) {
      values.set(key, structuredClone(value));
      return true;
    },
    async saveMany(entries) {
      for (const [key, value] of entries) values.set(key, structuredClone(value));
      return true;
    },
    async getStatus() {
      return { backend: 'indexeddb', available: true };
    },
  };
}

export async function openVault(backend = memoryBackend()) {
  const db = await new Database({ storageBackend: backend }).init();
  const captured = [];
  db.onNotesPersisted = async (captures) => captured.push(...(captures || []));
  return { db, backend, captured };
}
