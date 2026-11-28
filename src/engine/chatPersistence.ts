import type { ChatTurnMessage } from './agent/agentLoop';
import type { SubjectEntry } from './catalog';

export interface ChatThreadBookContext {
  id: string;
  title: string;
  grade: string;
  path: string;
}

export interface ChatThread {
  id: string;
  title: string;
  messages: ChatTurnMessage[];
  bookContext: ChatThreadBookContext | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
  syncedAt?: number | null;
  dirty?: boolean;
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  preview: string;
  messageCount: number;
  bookContext: ChatThreadBookContext | null;
  createdAt: number;
  updatedAt: number;
  dirty: boolean;
  syncedAt: number | null;
}

const INDEX_STORAGE_KEY = 'digital_lib_chat_index_v1';
const THREAD_KEY_PREFIX = 'digital_lib_chat_thread_v1:';
const ACTIVE_THREAD_KEY = 'digital_lib_active_chat_id_v1';
const MAX_LOCAL_THREADS = 80;
const MAX_TITLE_LEN = 48;
const MAX_PREVIEW_LEN = 72;

export function createThreadId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `chat-${crypto.randomUUID()}`;
  }
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function toBookContext(subject: SubjectEntry | null): ChatThreadBookContext | null {
  if (!subject) return null;
  return {
    id: subject.id,
    title: subject.title,
    grade: subject.grade,
    path: subject.path,
  };
}

export function deriveThreadTitle(
  messages: ChatTurnMessage[],
  bookContext: ChatThreadBookContext | null
): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.text.trim().length > 0);
  if (firstUser) {
    const clean = firstUser.text.replace(/\s+/g, ' ').trim();
    if (clean.length <= MAX_TITLE_LEN) return clean;
    return `${clean.slice(0, MAX_TITLE_LEN - 1).trimEnd()}…`;
  }
  if (bookContext) {
    return `${bookContext.title} Study`;
  }
  return 'New chat';
}

export function deriveThreadPreview(messages: ChatTurnMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg && !msg.isError && msg.text.trim()) {
      const clean = msg.text.replace(/\s+/g, ' ').trim();
      if (clean.length <= MAX_PREVIEW_LEN) return clean;
      return `${clean.slice(0, MAX_PREVIEW_LEN - 1).trimEnd()}…`;
    }
  }
  return 'Empty conversation';
}

export function toThreadSummary(thread: ChatThread): ChatThreadSummary {
  return {
    id: thread.id,
    title: thread.title || deriveThreadTitle(thread.messages, thread.bookContext),
    preview: deriveThreadPreview(thread.messages),
    messageCount: thread.messages.length,
    bookContext: thread.bookContext,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    dirty: Boolean(thread.dirty),
    syncedAt: thread.syncedAt ?? null,
  };
}

export function createEmptyThread(
  bookContext: ChatThreadBookContext | null = null,
  now = Date.now()
): ChatThread {
  return {
    id: createThreadId(),
    title: 'New chat',
    messages: [],
    bookContext,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    syncedAt: null,
    dirty: false,
  };
}

export function mergeChatThreads(
  localThreads: ChatThread[],
  remoteThreads: ChatThread[]
): ChatThread[] {
  const merged = new Map<string, ChatThread>();

  for (const local of localThreads) {
    if (!local || !local.id) continue;
    merged.set(local.id, local);
  }

  for (const remote of remoteThreads) {
    if (!remote || !remote.id) continue;
    const existing = merged.get(remote.id);
    if (!existing) {
      merged.set(remote.id, {
        ...remote,
        dirty: false,
        syncedAt: remote.syncedAt ?? Date.now(),
      });
      continue;
    }

    const existingTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);
    const remoteTs = Math.max(remote.updatedAt || 0, remote.deletedAt || 0);

    if (remoteTs >= existingTs) {
      merged.set(remote.id, {
        ...remote,
        dirty: false,
        syncedAt: remote.syncedAt ?? Date.now(),
      });
    }
  }

  return Array.from(merged.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function sanitizeMessagesForStorage(messages: ChatTurnMessage[]): ChatTurnMessage[] {
  return messages
    .filter((m) => m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({
      id: m.id,
      role: m.role,
      text: typeof m.text === 'string' ? m.text : '',
      ...(Array.isArray(m.notes) && m.notes.length > 0 ? { notes: m.notes } : {}),
      ...(m.isError ? { isError: true } : {}),
    }));
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Blocked or unavailable
  }
  return null;
}

export function loadLocalActiveThreadId(): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    return storage.getItem(ACTIVE_THREAD_KEY);
  } catch {
    return null;
  }
}

export function saveLocalActiveThreadId(threadId: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (threadId) {
      storage.setItem(ACTIVE_THREAD_KEY, threadId);
    } else {
      storage.removeItem(ACTIVE_THREAD_KEY);
    }
  } catch {
    // Ignore storage quota issues
  }
}

export function loadLocalThreadIndex(): ChatThreadSummary[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(INDEX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ChatThreadSummary => Boolean(item && typeof item.id === 'string'))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function loadLocalThread(threadId: string): ChatThread | null {
  const storage = getStorage();
  if (!storage || !threadId) return null;
  try {
    const raw = storage.getItem(`${THREAD_KEY_PREFIX}${threadId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ChatThread;
    if (!parsed || typeof parsed.id !== 'string' || !Array.isArray(parsed.messages)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function loadAllLocalThreads(includeDeleted = false): ChatThread[] {
  const storage = getStorage();
  if (!storage) return [];
  const results: ChatThread[] = [];

  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith(THREAD_KEY_PREFIX)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as ChatThread;
        if (parsed && typeof parsed.id === 'string' && Array.isArray(parsed.messages)) {
          if (includeDeleted || !parsed.deletedAt) {
            results.push(parsed);
          }
        }
      } catch {
        // Ignore malformed entry
      }
    }
  } catch {
    // Fallback via index
    for (const summary of loadLocalThreadIndex()) {
      const thread = loadLocalThread(summary.id);
      if (thread && (includeDeleted || !thread.deletedAt)) {
        results.push(thread);
      }
    }
  }

  return results.sort((a, b) => b.updatedAt - a.updatedAt);
}

function writeIndexFromThreads(storage: Storage, threads: ChatThread[]): ChatThreadSummary[] {
  const active = threads
    .filter((t) => !t.deletedAt && t.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_LOCAL_THREADS);
  const summaries = active.map(toThreadSummary);
  try {
    storage.setItem(INDEX_STORAGE_KEY, JSON.stringify(summaries));
  } catch {
    // Best-effort index write
  }
  return summaries;
}

export function saveLocalThread(thread: ChatThread): ChatThreadSummary[] {
  const storage = getStorage();
  const normalized: ChatThread = {
    ...thread,
    title:
      thread.title && thread.title !== 'New chat'
        ? thread.title
        : deriveThreadTitle(thread.messages, thread.bookContext),
    messages: sanitizeMessagesForStorage(thread.messages),
  };

  if (!storage) {
    return normalized.deletedAt || normalized.messages.length === 0
      ? []
      : [toThreadSummary(normalized)];
  }

  try {
    storage.setItem(`${THREAD_KEY_PREFIX}${normalized.id}`, JSON.stringify(normalized));
  } catch {
    // If quota is tight, prune oldest non-dirty synced threads and retry once
    const existing = loadAllLocalThreads(true);
    const pruneCandidates = existing
      .filter((t) => t.id !== normalized.id && !t.dirty)
      .sort((a, b) => a.updatedAt - b.updatedAt);
    for (let i = 0; i < Math.min(10, pruneCandidates.length); i++) {
      try {
        storage.removeItem(`${THREAD_KEY_PREFIX}${pruneCandidates[i].id}`);
      } catch {
        // ignore
      }
    }
    try {
      storage.setItem(`${THREAD_KEY_PREFIX}${normalized.id}`, JSON.stringify(normalized));
    } catch {
      // ignore if still full
    }
  }

  return writeIndexFromThreads(storage, loadAllLocalThreads(true));
}

export function saveMergedLocalThreads(threads: ChatThread[]): ChatThreadSummary[] {
  const storage = getStorage();
  if (!storage) {
    return threads
      .filter((t) => !t.deletedAt && t.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(toThreadSummary);
  }

  const bounded = [...threads]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_LOCAL_THREADS);

  for (const t of bounded) {
    try {
      storage.setItem(
        `${THREAD_KEY_PREFIX}${t.id}`,
        JSON.stringify({
          ...t,
          messages: sanitizeMessagesForStorage(t.messages),
        })
      );
    } catch {
      // Ignore single entry write failure
    }
  }

  return writeIndexFromThreads(storage, loadAllLocalThreads(true));
}

export function markLocalThreadDeleted(threadId: string, now = Date.now()): ChatThreadSummary[] {
  const storage = getStorage();
  const existing = loadLocalThread(threadId);
  if (existing && storage) {
    const tombstone: ChatThread = {
      ...existing,
      deletedAt: now,
      updatedAt: now,
      dirty: true,
    };
    try {
      storage.setItem(`${THREAD_KEY_PREFIX}${threadId}`, JSON.stringify(tombstone));
    } catch {
      storage.removeItem(`${THREAD_KEY_PREFIX}${threadId}`);
    }
    return writeIndexFromThreads(storage, loadAllLocalThreads(true));
  }
  if (storage) {
    storage.removeItem(`${THREAD_KEY_PREFIX}${threadId}`);
    return writeIndexFromThreads(storage, loadAllLocalThreads(true));
  }
  return [];
}

export function formatRelativeTime(timestampMs: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const date = new Date(timestampMs);
  return `${date.toLocaleString('en-US', { month: 'short' })} ${date.getDate()}`;
}
