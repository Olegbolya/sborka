import { type ProjectDocument } from '@blokum/schema';
import { ApiError, api, isApiError } from '../api-browser';
import { type DraftQueue, type QueuedDraft, sameQueuedDraft, SaveError, type SaveFailure, type SaverDeps } from './saver';

/** Everything the editor page needs from the server about one project. */
export interface LoadedProject {
  id: string;
  title: string;
  status: 'DRAFT' | 'PUBLISHED' | 'CLOSED';
  slug: string;
  document: ProjectDocument | null;
  /** Revision of the draft (`If-Match` of the next save). */
  draftVersionNumber: number | null;
}

export const loadProject = (id: string): Promise<LoadedProject> => api<LoadedProject>(`/projects/${encodeURIComponent(id)}`);

/** What a failed `PUT /draft` means for the saver. */
export function toSaveFailure(e: unknown): SaveFailure {
  if (!isApiError(e)) return { kind: 'network' };
  if (e.status === 401) return { kind: 'auth' };
  if (e.status === 409 && e.code === 'REVISION_CONFLICT') return { kind: 'conflict', currentRevision: e.currentRevision ?? 0 };
  if (e.status >= 500) return { kind: 'network' };
  return { kind: 'rejected', message: e.message };
}

export async function sendDraft(projectId: string, document: ProjectDocument, ifMatch: string, keepalive: boolean): Promise<number> {
  try {
    const res = await api<{ revision: number }>(`/projects/${encodeURIComponent(projectId)}/draft`, {
      method: 'PUT',
      body: { document },
      headers: { 'if-match': ifMatch },
      keepalive,
    });
    return res.revision;
  } catch (e) {
    throw new SaveError(toSaveFailure(e));
  }
}

const DB_NAME = 'blokum-editor';
const STORE = 'drafts';

/** Local queue in IndexedDB; when the browser forbids it (private window) the queue lives in memory only. */
export class IdbQueue implements DraftQueue {
  private readonly memory = new Map<string, QueuedDraft>();
  private db: Promise<IDBDatabase | null> | null = null;

  private open(): Promise<IDBDatabase | null> {
    this.db ??= new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.db;
  }

  private key(projectId: string, draft: QueuedDraft): IDBValidKey {
    // Keep legacy project keys readable: no upgrade, copy, or overwrite of the old entry.
    return draft.snapshotId ? [projectId, draft.snapshotId] : projectId;
  }

  private async transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => () => T): Promise<T | undefined> {
    const db = await this.open();
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        tx.onabort = () => resolve(undefined);
        const result = run(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(result());
      } catch {
        resolve(undefined);
      }
    });
  }

  async put(projectId: string, draft: QueuedDraft): Promise<void> {
    const key = this.key(projectId, draft);
    const memoryKey = JSON.stringify(key);
    this.memory.set(memoryKey, draft);
    const committed = await this.transaction('readwrite', (store) => {
      store.put(draft, key);
      return () => true;
    });
    if (committed && this.memory.get(memoryKey) === draft) this.memory.delete(memoryKey);
  }

  async list(projectId: string): Promise<QueuedDraft[]> {
    const drafts = await this.transaction('readonly', (store) => {
      const legacy = store.get(projectId);
      // Array keys with this project prefix and a string snapshot ID only.
      const current = store.getAll(IDBKeyRange.bound([projectId], [projectId, []], true, true));
      return () => [...(legacy.result ? [legacy.result as QueuedDraft] : []), ...current.result as QueuedDraft[]];
    });
    // Memory is only for uncommitted/fallback writes; a committed read wins for the same slot.
    const out = new Map<string, QueuedDraft>();
    for (const [key, draft] of this.memory) {
      if (key === JSON.stringify(this.key(projectId, draft))) out.set(key, draft);
    }
    for (const draft of drafts ?? []) out.set(JSON.stringify(this.key(projectId, draft)), draft);
    return [...out.values()];
  }

  async remove(projectId: string, expected: QueuedDraft): Promise<void> {
    const key = this.key(projectId, expected);
    const memoryKey = JSON.stringify(key);
    if (sameQueuedDraft(this.memory.get(memoryKey), expected)) this.memory.delete(memoryKey);
    await this.transaction('readwrite', (store) => {
      // Read and delete in one transaction: another tab cannot replace the entry between them.
      const get = store.get(key);
      get.onsuccess = () => {
        if (sameQueuedDraft(get.result as QueuedDraft | undefined, expected)) store.delete(key);
      };
      return () => undefined;
    });
  }
}

/** Real browser dependencies of the saver. */
export function browserSaverDeps(onAuthLost: () => void, queue: DraftQueue = new IdbQueue()): SaverDeps {
  return {
    send: sendDraft,
    queue,
    online: () => navigator.onLine,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    onAuthLost,
  };
}

export { ApiError };
