import type { ChunkStore, Exchange, OriginalStructure, WorkingStructure } from '../types/schema';

export interface PersistedWorkspace {
  version: 1;
  sessionName: string;
  originalStructure: OriginalStructure;
  workingStructure: WorkingStructure;
  chunkStore: ChunkStore;
  isDemo: boolean;
  exchanges: Exchange[];
  activeExchangeId: string | null;
  updatedAt: string;
}

const DB_NAME = 'nodeweave-storage';
const DB_VERSION = 1;
const STORE_NAME = 'workspaces';
const ACTIVE_KEY = 'active-workspace';
const FALLBACK_KEY = 'nodeweave-active-workspace-meta';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

function isValidWorkspace(value: unknown): value is PersistedWorkspace {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PersistedWorkspace>;
  return candidate.version === 1
    && Boolean(candidate.originalStructure && Array.isArray(candidate.originalStructure.topics))
    && Boolean(candidate.workingStructure && Array.isArray(candidate.workingStructure.topics))
    && Boolean(candidate.chunkStore && Array.isArray(candidate.chunkStore.chunks));
}

export async function loadPersistedWorkspace(): Promise<PersistedWorkspace | null> {
  try {
    const db = await openDatabase();
    const record = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(ACTIVE_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to read workspace'));
    });
    db.close();
    if (isValidWorkspace(record)) return record;
  } catch {
    // Fall back to localStorage below if IndexedDB fails
  }

  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isValidWorkspace(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function savePersistedWorkspace(workspace: PersistedWorkspace): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(workspace, ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to write workspace'));
    });
    db.close();
    return;
  } catch {
    // Fallback to localStorage without embeddings if IndexedDB is blocked
  }

  try {
    const compact: PersistedWorkspace = {
      ...workspace,
      chunkStore: {
        chunks: workspace.chunkStore.chunks.map((chunk) => ({ ...chunk, embedding: [] })),
      },
    };
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export async function clearPersistedWorkspace(): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear workspace'));
    });
    db.close();
  } catch {
    // noop
  }
  try {
    localStorage.removeItem(FALLBACK_KEY);
  } catch {
    // noop
  }
}
