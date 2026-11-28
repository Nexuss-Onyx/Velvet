import { SubjectEntry } from './catalog';
import { ActivePageContext } from './agent/agentLoop';

export const CHAT_TAB_ID = 'chat' as const;
export const MAX_OPEN_BOOK_TABS = 16;
export const FIXED_TAB_SCROLL_THRESHOLD = 6;

export interface TabBarLayoutMode {
  visible: boolean;
  isScrollableFixed: boolean;
  totalTabs: number;
}

export function getTabBarLayoutMode(bookTabCount: number): TabBarLayoutMode {
  if (bookTabCount <= 0) {
    return { visible: false, isScrollableFixed: false, totalTabs: 0 };
  }
  return {
    visible: true,
    isScrollableFixed: bookTabCount >= FIXED_TAB_SCROLL_THRESHOLD,
    totalTabs: 1 + bookTabCount,
  };
}

export interface BookTabState {
  book: SubjectEntry;
  currentPage: number;
  totalPages: number;
  scrollTop: number;
}

export interface WorkspaceState {
  activeTabId: string;
  bookTabs: BookTabState[];
  lastFocusedBookId: string | null;
}

export const INITIAL_WORKSPACE_STATE: WorkspaceState = {
  activeTabId: CHAT_TAB_ID,
  bookTabs: [],
  lastFocusedBookId: null,
};

export function getActiveBookTab(state: WorkspaceState): BookTabState | null {
  if (state.activeTabId === CHAT_TAB_ID) return null;
  return state.bookTabs.find((tab) => tab.book.id === state.activeTabId) ?? null;
}

export function getContextBookTab(state: WorkspaceState): BookTabState | null {
  const active = getActiveBookTab(state);
  if (active) return active;
  if (state.lastFocusedBookId) {
    const focused = state.bookTabs.find((tab) => tab.book.id === state.lastFocusedBookId);
    if (focused) return focused;
  }
  return state.bookTabs[state.bookTabs.length - 1] ?? null;
}

export function getPageContextForTab(tab: BookTabState | null): ActivePageContext | null {
  if (!tab) return null;
  return {
    page: tab.currentPage,
    totalPages: tab.totalPages,
  };
}

export function selectWorkspaceBook(
  state: WorkspaceState,
  book: SubjectEntry
): WorkspaceState {
  const existing = state.bookTabs.find((tab) => tab.book.id === book.id);
  if (existing) {
    return {
      ...state,
      activeTabId: book.id,
      lastFocusedBookId: book.id,
    };
  }

  let nextTabs = [...state.bookTabs];
  if (nextTabs.length >= MAX_OPEN_BOOK_TABS) {
    const evictIdx = nextTabs.findIndex((t) => t.book.id !== state.activeTabId);
    if (evictIdx >= 0) {
      nextTabs.splice(evictIdx, 1);
    } else {
      nextTabs = nextTabs.slice(1);
    }
  }

  nextTabs.push({
    book,
    currentPage: 1,
    totalPages: 0,
    scrollTop: 0,
  });

  return {
    activeTabId: book.id,
    bookTabs: nextTabs,
    lastFocusedBookId: book.id,
  };
}

export function switchToChatTab(state: WorkspaceState): WorkspaceState {
  if (state.activeTabId === CHAT_TAB_ID) return state;
  return {
    ...state,
    activeTabId: CHAT_TAB_ID,
  };
}

export function switchToBookTab(
  state: WorkspaceState,
  bookId?: string
): WorkspaceState {
  const targetId = bookId ?? state.lastFocusedBookId ?? state.bookTabs[state.bookTabs.length - 1]?.book.id;
  if (!targetId) return state;
  const target = state.bookTabs.find((tab) => tab.book.id === targetId);
  if (!target) return state;

  return {
    ...state,
    activeTabId: target.book.id,
    lastFocusedBookId: target.book.id,
  };
}

export function minimizeWorkspaceBook(state: WorkspaceState): WorkspaceState {
  if (state.activeTabId === CHAT_TAB_ID) return state;
  return {
    ...state,
    lastFocusedBookId: state.activeTabId,
    activeTabId: CHAT_TAB_ID,
  };
}

export function closeBookTab(
  state: WorkspaceState,
  bookId: string
): WorkspaceState {
  const idx = state.bookTabs.findIndex((tab) => tab.book.id === bookId);
  if (idx === -1) return state;

  const nextTabs = state.bookTabs.filter((tab) => tab.book.id !== bookId);

  let nextActiveTabId = state.activeTabId;
  if (state.activeTabId === bookId) {
    if (nextTabs.length > 0) {
      const fallbackTab = nextTabs[Math.min(idx, nextTabs.length - 1)];
      nextActiveTabId = fallbackTab.book.id;
    } else {
      nextActiveTabId = CHAT_TAB_ID;
    }
  }

  let nextLastFocused = state.lastFocusedBookId;
  if (nextLastFocused === bookId) {
    if (nextActiveTabId !== CHAT_TAB_ID) {
      nextLastFocused = nextActiveTabId;
    } else {
      nextLastFocused = nextTabs[nextTabs.length - 1]?.book.id ?? null;
    }
  } else if (nextActiveTabId !== CHAT_TAB_ID) {
    nextLastFocused = nextActiveTabId;
  }

  return {
    activeTabId: nextActiveTabId,
    bookTabs: nextTabs,
    lastFocusedBookId: nextLastFocused,
  };
}

export function closeOtherBookTabs(
  state: WorkspaceState,
  keepBookId: string
): WorkspaceState {
  const kept = state.bookTabs.find((tab) => tab.book.id === keepBookId);
  if (!kept) return state;
  return {
    activeTabId: state.activeTabId === CHAT_TAB_ID ? CHAT_TAB_ID : kept.book.id,
    bookTabs: [kept],
    lastFocusedBookId: kept.book.id,
  };
}

export function closeAllBookTabs(): WorkspaceState {
  return INITIAL_WORKSPACE_STATE;
}

export function updateWorkspacePage(
  state: WorkspaceState,
  bookId: string,
  page: number,
  totalPages: number,
  scrollTop?: number
): WorkspaceState {
  const idx = state.bookTabs.findIndex((tab) => tab.book.id === bookId);
  if (idx === -1) return state;

  const existing = state.bookTabs[idx];
  const nextScrollTop = scrollTop !== undefined ? scrollTop : existing.scrollTop;
  if (
    existing.currentPage === page &&
    existing.totalPages === totalPages &&
    existing.scrollTop === nextScrollTop
  ) {
    return state;
  }

  const nextTabs = [...state.bookTabs];
  nextTabs[idx] = {
    ...existing,
    currentPage: page,
    totalPages,
    scrollTop: nextScrollTop,
  };

  return {
    ...state,
    bookTabs: nextTabs,
  };
}
