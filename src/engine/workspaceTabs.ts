import { SubjectEntry } from './catalog';
import { ActivePageContext } from './agent/agentLoop';

export type WorkspaceTab = 'chat' | 'book';

export interface WorkspaceState {
  openBook: SubjectEntry | null;
  activeTab: WorkspaceTab;
  pageContext: ActivePageContext | null;
}

export const INITIAL_WORKSPACE_STATE: WorkspaceState = {
  openBook: null,
  activeTab: 'chat',
  pageContext: null,
};

export function selectWorkspaceBook(
  state: WorkspaceState,
  book: SubjectEntry
): WorkspaceState {
  if (state.openBook?.id === book.id) {
    return {
      ...state,
      activeTab: 'book',
    };
  }
  return {
    openBook: book,
    activeTab: 'book',
    pageContext: { page: 1, totalPages: 0 },
  };
}

export function minimizeWorkspaceBook(state: WorkspaceState): WorkspaceState {
  if (!state.openBook) {
    return { ...state, activeTab: 'chat' };
  }
  return {
    ...state,
    activeTab: 'chat',
  };
}

export function closeWorkspaceBook(): WorkspaceState {
  return INITIAL_WORKSPACE_STATE;
}

export function switchToChatTab(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    activeTab: 'chat',
  };
}

export function switchToBookTab(state: WorkspaceState): WorkspaceState {
  if (!state.openBook) return state;
  return {
    ...state,
    activeTab: 'book',
  };
}

export function updateWorkspacePage(
  state: WorkspaceState,
  page: number,
  totalPages: number
): WorkspaceState {
  if (!state.openBook) return state;
  if (
    state.pageContext &&
    state.pageContext.page === page &&
    state.pageContext.totalPages === totalPages
  ) {
    return state;
  }
  return {
    ...state,
    pageContext: { page, totalPages },
  };
}
