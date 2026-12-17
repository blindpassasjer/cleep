import type { StorageAdapter } from './StorageAdapter.js';
import { createLocalStorageAdapter } from './localStorageAdapter.js';

let instance: StorageAdapter | null = null;

/** Installs the storage backend (the Worker entry passes its R2 adapter). */
export function setStorage(next: StorageAdapter): void {
  instance = next;
}

function current(): StorageAdapter {
  // Node default: the filesystem under ATTACHMENTS_DIR, created on first use.
  if (!instance) instance = createLocalStorageAdapter();
  return instance;
}

export const storage: StorageAdapter = {
  save: (key, data) => current().save(key, data),
  read: (key, range) => current().read(key, range),
  delete: (key) => current().delete(key),
  deleteMany: (keys) => (keys.length ? current().deleteMany(keys) : Promise.resolve()),
};
