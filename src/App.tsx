import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentChat } from './components/AgentChat';
import { AuthDialog } from './components/AuthDialog';
import { PdfViewer } from './components/PdfViewer';
import { AuthUserInfo, SidebarTree } from './components/SidebarTree';
import { WorkspaceTabBar } from './components/WorkspaceTabBar';
import { getSeedCatalog, GradeCatalog, SubjectEntry } from './engine/catalog';
import {
  buildSystemInternalInfo,
  ChatTurnMessage,
  runAgentTurn,
  SystemInternalInfo,
} from './engine/agent/agentLoop';
import { AgentStreamError } from './engine/agent/sseStream';
import {
  disposeCachedAgentPdfHandles,
  readStreamedPdfPages,
} from './engine/agent/pdfPageReader';
import {
  ChatThread,
  ChatThreadSummary,
  createEmptyThread,
  deriveThreadTitle,
  loadAllLocalThreads,
  loadLocalActiveThreadId,
  loadLocalThread,
  markLocalThreadDeleted,
  mergeChatThreads,
  saveLocalActiveThreadId,
  saveLocalThread,
  saveMergedLocalThreads,
  toBookContext,
} from './engine/chatPersistence';
import { MarkdownNoteArtifact } from './engine/agent/tools';
import {
  CHAT_TAB_ID,
  closeAllBookTabs,
  closeBookTab,
  closeOtherBookTabs,
  getActiveBookTab,
  getContextBookTab,
  getPageContextForTab,
  INITIAL_WORKSPACE_STATE,
  minimizeWorkspaceBook,
  selectWorkspaceBook,
  switchToBookTab,
  switchToChatTab,
  updateWorkspacePage,
  WorkspaceState,
} from './engine/workspaceTabs';

declare global {
  interface Window {
    __DIGITAL_LIB_SYSTEM__?: SystemInternalInfo;
  }
}

export default function App() {
  const [grades, setGrades] = useState<GradeCatalog[]>(() => getSeedCatalog());
  const [expandedGrades, setExpandedGrades] = useState<Set<string>>(
    () => new Set(['Grade 1'])
  );
  const [workspace, setWorkspace] = useState<WorkspaceState>(INITIAL_WORKSPACE_STATE);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );

  const [messages, setMessages] = useState<ChatTurnMessage[]>(() => {
    const activeId = loadLocalActiveThreadId();
    if (activeId) {
      const existing = loadLocalThread(activeId);
      if (existing && !existing.deletedAt) return existing.messages;
    }
    return [];
  });
  const [activeThreadId, setActiveThreadId] = useState<string>(() => {
    const activeId = loadLocalActiveThreadId();
    if (activeId) {
      const existing = loadLocalThread(activeId);
      if (existing && !existing.deletedAt) return existing.id;
    }
    const fresh = createEmptyThread(null);
    saveLocalActiveThreadId(fresh.id);
    return fresh.id;
  });
  const [chatThreads, setChatThreads] = useState<ChatThreadSummary[]>(() =>
    loadAllLocalThreads(false)
      .filter((t) => t.messages.length > 0)
      .map((t) => ({
        id: t.id,
        title: t.title || deriveThreadTitle(t.messages, t.bookContext),
        preview: '',
        messageCount: t.messages.length,
        bookContext: t.bookContext,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        dirty: Boolean(t.dirty),
        syncedAt: t.syncedAt ?? null,
      }))
  );

  const [authUser, setAuthUser] = useState<AuthUserInfo | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [cloudAvailable, setCloudAvailable] = useState(false);
  const [authRedirectUri, setAuthRedirectUri] = useState(() =>
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : ''
  );
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authPopupUrl, setAuthPopupUrl] = useState<string | null>(null);

  const [agentBusy, setAgentBusy] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const agentAbortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<ChatTurnMessage[]>(messages);
  messagesRef.current = messages;
  const streamingTextRef = useRef('');
  const streamedNotesRef = useRef<MarkdownNoteArtifact[]>([]);

  const syncThreadsWithCloud = useCallback(async () => {
    try {
      const localAll = loadAllLocalThreads(true);
      const res = await fetch('/api/chats/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Digital-Lib',
        },
        body: JSON.stringify({ threads: localAll }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        cloudAvailable?: boolean;
        threads?: ChatThread[];
      };
      if (data.cloudAvailable && Array.isArray(data.threads)) {
        const merged = mergeChatThreads(localAll, data.threads);
        const summaries = saveMergedLocalThreads(merged);
        setChatThreads(summaries);
      }
    } catch {
      // Cloud sync is best-effort
    }
  }, []);

  const refreshAuthSession = useCallback(async () => {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await fetch(
        `/api/auth/session?origin=${encodeURIComponent(origin)}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        user?: AuthUserInfo | null;
        oauthConfigured?: boolean;
        cloudAvailable?: boolean;
        redirectUri?: string;
      };
      setAuthUser(data.user ?? null);
      setOauthConfigured(Boolean(data.oauthConfigured));
      setCloudAvailable(Boolean(data.cloudAvailable));
      if (data.redirectUri) setAuthRedirectUri(data.redirectUri);
      if (data.user && data.cloudAvailable) {
        void syncThreadsWithCloud();
      }
    } catch {
      // Session endpoint unavailable
    } finally {
      setAuthLoading(false);
    }
  }, [syncThreadsWithCloud]);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => {
      setSidebarOpen(e.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    void refreshAuthSession();
  }, [refreshAuthSession]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const origin = event.origin || '';
      const isTrustedOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.endsWith('.wasmer.app') ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('http://127.0.0.1:');
      if (!isTrustedOrigin) return;

      const payload = event.data as
        | { type?: string; user?: AuthUserInfo | null; error?: string }
        | undefined;
      if (!payload || typeof payload.type !== 'string') return;

      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        setAuthError(null);
        setAuthDialogOpen(false);
        setAuthPopupUrl(null);
        if (payload.user) {
          setAuthUser(payload.user);
        }
        void refreshAuthSession();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        setAuthError(payload.error || 'Google sign-in could not complete.');
        setAuthDialogOpen(true);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [refreshAuthSession]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/catalog', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { grades?: GradeCatalog[] } | null) => {
        if (data?.grades && data.grades.length > 0) {
          setGrades(data.grades);
        }
      })
      .catch(() => {
        // Seed catalog already loaded cleanly
      });

    return () => {
      controller.abort();
      agentAbortRef.current?.abort();
      disposeCachedAgentPdfHandles();
    };
  }, []);

  const activeBookTab = getActiveBookTab(workspace);
  const contextBookTab = getContextBookTab(workspace);
  const contextBook = contextBookTab?.book ?? null;
  const contextPage = getPageContextForTab(contextBookTab);
  const isViewerOpen = Boolean(activeBookTab);

  const systemInternalInfo = buildSystemInternalInfo(
    contextBook,
    contextPage,
    isViewerOpen
  );

  useEffect(() => {
    window.__DIGITAL_LIB_SYSTEM__ = systemInternalInfo;
    const ds = document.body.dataset;
    if (systemInternalInfo.selectedBook) {
      ds.selectedBookId = systemInternalInfo.selectedBook.id;
      ds.selectedBookTitle = systemInternalInfo.selectedBook.title;
      ds.selectedBookGrade = systemInternalInfo.selectedBook.grade;
      ds.selectedBookPath = systemInternalInfo.selectedBook.path;
    } else {
      delete ds.selectedBookId;
      delete ds.selectedBookTitle;
      delete ds.selectedBookGrade;
      delete ds.selectedBookPath;
    }
    ds.viewerOpen = String(systemInternalInfo.viewerOpen);
    if (systemInternalInfo.currentPage !== null) {
      ds.currentPage = String(systemInternalInfo.currentPage);
    } else {
      delete ds.currentPage;
    }
    if (systemInternalInfo.totalPages !== null) {
      ds.totalPages = String(systemInternalInfo.totalPages);
    } else {
      delete ds.totalPages;
    }
  }, [systemInternalInfo]);

  const handleToggleGrade = useCallback((grade: string) => {
    setExpandedGrades((prev) => {
      const next = new Set(prev);
      if (next.has(grade)) next.delete(grade);
      else next.add(grade);
      return next;
    });
  }, []);

  const handleSelectSubject = useCallback((subject: SubjectEntry) => {
    setWorkspace((prev) => selectWorkspaceBook(prev, subject));
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  const handleSelectChatTab = useCallback(() => {
    setWorkspace((prev) => switchToChatTab(prev));
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  const handleSelectBookTab = useCallback((bookId: string) => {
    setWorkspace((prev) => switchToBookTab(prev, bookId));
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  const handlePageChangeForBook = useCallback(
    (bookId: string, page: number, totalPages: number, scrollTop: number) => {
      setWorkspace((prev) => updateWorkspacePage(prev, bookId, page, totalPages, scrollTop));
    },
    []
  );

  const handleMinimizeBook = useCallback(() => {
    setWorkspace((prev) => minimizeWorkspaceBook(prev));
  }, []);

  const handleCloseBookTab = useCallback((bookId: string) => {
    setWorkspace((prev) => closeBookTab(prev, bookId));
  }, []);

  const handleCloseOtherBookTabs = useCallback((keepBookId: string) => {
    setWorkspace((prev) => closeOtherBookTabs(prev, keepBookId));
  }, []);

  const handleCloseAllBookTabs = useCallback(() => {
    setWorkspace(closeAllBookTabs());
  }, []);

  const persistCurrentThread = useCallback(
    (nextMessages: ChatTurnMessage[], threadId = activeThreadId) => {
      if (nextMessages.length === 0) return;
      const existing = loadLocalThread(threadId);
      const now = Date.now();
      const bookCtx = existing?.bookContext ?? toBookContext(contextBook);
      const thread: ChatThread = {
        id: threadId,
        title: deriveThreadTitle(nextMessages, bookCtx),
        messages: nextMessages,
        bookContext: bookCtx,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        deletedAt: null,
        syncedAt: existing?.syncedAt ?? null,
        dirty: true,
      };
      const summaries = saveLocalThread(thread);
      saveLocalActiveThreadId(threadId);
      setChatThreads(summaries);
      if (authUser && cloudAvailable) {
        void syncThreadsWithCloud();
      }
    },
    [activeThreadId, authUser, cloudAvailable, contextBook, syncThreadsWithCloud]
  );

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await fetch(`/api/auth/url?origin=${encodeURIComponent(origin)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error('Could not reach sign-in service.');
      }
      const data = (await res.json()) as {
        configured?: boolean;
        url?: string;
        redirectUri?: string;
      };
      if (data.redirectUri) setAuthRedirectUri(data.redirectUri);
      setOauthConfigured(Boolean(data.configured));

      if (!data.configured || !data.url) {
        setAuthPopupUrl(null);
        setAuthDialogOpen(true);
        return;
      }

      setAuthPopupUrl(data.url);
      const popup = window.open(
        data.url,
        'digital_lib_oauth',
        'width=520,height=660,menubar=no,toolbar=no,status=no'
      );
      if (!popup) {
        setAuthError('Pop-up was blocked by your browser. Click Continue with Google below.');
        setAuthDialogOpen(true);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to start sign-in.');
      setAuthDialogOpen(true);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthLoading(true);
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-Requested-With': 'Digital-Lib' },
      });
    } catch {
      // Clear client state even if offline
    } finally {
      setAuthUser(null);
      setAuthLoading(false);
    }
  }, []);

  const handleNewChatThread = useCallback(() => {
    if (agentBusy) return;
    const fresh = createEmptyThread(toBookContext(contextBook));
    setActiveThreadId(fresh.id);
    saveLocalActiveThreadId(fresh.id);
    setMessages([]);
    streamingTextRef.current = '';
    streamedNotesRef.current = [];
    setStreamingText('');
    setWorkspace((prev) => switchToChatTab(prev));
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, [agentBusy, contextBook]);

  const handleSelectChatThread = useCallback(
    (threadId: string) => {
      if (agentBusy) return;
      const thread = loadLocalThread(threadId);
      if (!thread || thread.deletedAt) return;
      setActiveThreadId(thread.id);
      saveLocalActiveThreadId(thread.id);
      setMessages(thread.messages);
      streamingTextRef.current = '';
      streamedNotesRef.current = [];
      setStreamingText('');
      setWorkspace((prev) => switchToChatTab(prev));
      if (window.innerWidth < 768) {
        setSidebarOpen(false);
      }
    },
    [agentBusy]
  );

  const handleDeleteChatThread = useCallback(
    async (threadId: string) => {
      if (agentBusy && threadId === activeThreadId) return;
      const summaries = markLocalThreadDeleted(threadId);
      setChatThreads(summaries);
      if (threadId === activeThreadId) {
        const fresh = createEmptyThread(toBookContext(contextBook));
        setActiveThreadId(fresh.id);
        saveLocalActiveThreadId(fresh.id);
        setMessages([]);
      }
      if (authUser && cloudAvailable) {
        void fetch(`/api/chats/${encodeURIComponent(threadId)}`, {
          method: 'DELETE',
          headers: { 'X-Requested-With': 'Digital-Lib' },
        }).catch(() => undefined);
      }
    },
    [activeThreadId, agentBusy, authUser, cloudAvailable, contextBook]
  );

  const handleClearChat = useCallback(() => {
    if (agentBusy) return;
    if (messagesRef.current.length > 0) {
      const summaries = markLocalThreadDeleted(activeThreadId);
      setChatThreads(summaries);
      if (authUser && cloudAvailable) {
        void fetch(`/api/chats/${encodeURIComponent(activeThreadId)}`, {
          method: 'DELETE',
          headers: { 'X-Requested-With': 'Digital-Lib' },
        }).catch(() => undefined);
      }
    }
    const fresh = createEmptyThread(toBookContext(contextBook));
    setActiveThreadId(fresh.id);
    saveLocalActiveThreadId(fresh.id);
    setMessages([]);
    streamingTextRef.current = '';
    streamedNotesRef.current = [];
    setStreamingText('');
  }, [activeThreadId, agentBusy, authUser, cloudAvailable, contextBook]);

  const handleStopAgent = useCallback(() => {
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    const partial = streamingTextRef.current.trim();
    const partialNotes = streamedNotesRef.current;
    if (partial || partialNotes.length > 0) {
      const next = [
        ...messagesRef.current,
        {
          id: `a-${Date.now()}`,
          role: 'assistant' as const,
          text: streamingTextRef.current,
          notes: partialNotes.length > 0 ? partialNotes : undefined,
        },
      ];
      setMessages(next);
      persistCurrentThread(next);
    }
    streamingTextRef.current = '';
    streamedNotesRef.current = [];
    setStreamingText('');
    setAgentBusy(false);
  }, [persistCurrentThread]);

  const handleSendMessage = useCallback(
    async (text: string) => {
      if (agentBusy) return;
      const userMsg: ChatTurnMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text,
      };
      const priorHistory = messagesRef.current;
      const withUser = [...priorHistory, userMsg];
      setMessages(withUser);
      persistCurrentThread(withUser);
      setAgentBusy(true);
      streamingTextRef.current = '';
      streamedNotesRef.current = [];
      setStreamingText('');

      const controller = new AbortController();
      agentAbortRef.current = controller;
      const streamedNotes: MarkdownNoteArtifact[] = [];

      try {
        const result = await runAgentTurn(
          priorHistory,
          text,
          {
            grades,
            contextBook,
            contextPage,
            isViewerOpen,
            readPdfPages: readStreamedPdfPages,
          },
          {
            onIterationStart: () => {
              streamingTextRef.current = '';
              setStreamingText('');
            },
            onTextDelta: (_delta, accumulated) => {
              if (!controller.signal.aborted) {
                streamingTextRef.current = accumulated;
                setStreamingText(accumulated);
              }
            },
            onNote: (note) => {
              streamedNotes.push(note);
              streamedNotesRef.current = [...streamedNotes];
            },
          },
          controller.signal
        );

        if (controller.signal.aborted) return;

        const assistantMsg: ChatTurnMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: result.text,
          notes:
            result.notes.length > 0
              ? result.notes
              : streamedNotes.length > 0
                ? streamedNotes
                : undefined,
        };
        const finalMessages = [...withUser, assistantMsg];
        setMessages(finalMessages);
        persistCurrentThread(finalMessages);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        const partial =
          err instanceof AgentStreamError && err.partialText.trim()
            ? err.partialText
            : streamingTextRef.current.trim()
              ? streamingTextRef.current
              : '';
        const message = err instanceof Error ? err.message : 'Request failed';
        const errMessages: ChatTurnMessage[] = [
          ...withUser,
          ...(partial
            ? [
                {
                  id: `a-${Date.now()}`,
                  role: 'assistant' as const,
                  text: partial,
                  notes: streamedNotes.length > 0 ? streamedNotes : undefined,
                },
              ]
            : []),
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: message,
            isError: true,
          },
        ];
        setMessages(errMessages);
        persistCurrentThread(errMessages);
      } finally {
        if (agentAbortRef.current === controller) {
          agentAbortRef.current = null;
        }
        streamingTextRef.current = '';
        streamedNotesRef.current = [];
        setStreamingText('');
        setAgentBusy(false);
      }
    },
    [agentBusy, grades, contextBook, contextPage, isViewerOpen, persistCurrentThread]
  );

  return (
    <div
      className="flex h-screen w-screen overflow-hidden bg-white text-zinc-900"
      data-selected-book-id={systemInternalInfo.selectedBook?.id ?? ''}
      data-selected-book-title={systemInternalInfo.selectedBook?.title ?? ''}
      data-selected-book-grade={systemInternalInfo.selectedBook?.grade ?? ''}
      data-selected-book-path={systemInternalInfo.selectedBook?.path ?? ''}
      data-viewer-open={String(systemInternalInfo.viewerOpen)}
      data-current-page={systemInternalInfo.currentPage ?? ''}
      data-total-pages={systemInternalInfo.totalPages ?? ''}
    >
      <SidebarTree
        grades={grades}
        expandedGrades={expandedGrades}
        bookTabs={workspace.bookTabs}
        activeTabId={workspace.activeTabId}
        isOpen={sidebarOpen}
        authUser={authUser}
        authLoading={authLoading}
        chatThreads={chatThreads}
        activeThreadId={activeThreadId}
        onToggleGrade={handleToggleGrade}
        onSelectSubject={handleSelectSubject}
        onSelectChatTab={handleSelectChatTab}
        onSelectBookTab={handleSelectBookTab}
        onCloseBookTab={handleCloseBookTab}
        onCloseSidebar={() => setSidebarOpen(false)}
        onSelectChatThread={handleSelectChatThread}
        onNewChatThread={handleNewChatThread}
        onDeleteChatThread={handleDeleteChatThread}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkspaceTabBar
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          activeTabId={workspace.activeTabId}
          bookTabs={workspace.bookTabs}
          hasMessages={messages.length > 0}
          isChatBusy={agentBusy}
          authUser={authUser}
          onSelectChatTab={handleSelectChatTab}
          onSelectBookTab={handleSelectBookTab}
          onMinimizeActiveBook={handleMinimizeBook}
          onCloseBookTab={handleCloseBookTab}
          onCloseOtherBookTabs={handleCloseOtherBookTabs}
          onCloseAllBookTabs={handleCloseAllBookTabs}
          onClearChat={handleClearChat}
          onNewChat={handleNewChatThread}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
        />

        {workspace.bookTabs.map((tab) => (
          <PdfViewer
            key={tab.book.id}
            subject={tab.book}
            isActive={workspace.activeTabId === tab.book.id}
            onMinimizeBook={handleMinimizeBook}
            onCloseBook={() => handleCloseBookTab(tab.book.id)}
            onPageChange={(page, totalPages, scrollTop) =>
              handlePageChangeForBook(tab.book.id, page, totalPages, scrollTop)
            }
          />
        ))}

        {workspace.activeTabId === CHAT_TAB_ID && (
          <AgentChat
            contextBook={contextBook}
            messages={messages}
            streamingText={streamingText}
            isBusy={agentBusy}
            onSendMessage={handleSendMessage}
            onStop={handleStopAgent}
          />
        )}
      </div>

      <AuthDialog
        isOpen={authDialogOpen}
        oauthConfigured={oauthConfigured}
        redirectUri={authRedirectUri}
        errorMessage={authError}
        authUrl={authPopupUrl}
        isBusy={authLoading}
        onRetrySignIn={handleSignIn}
        onClose={() => setAuthDialogOpen(false)}
      />
    </div>
  );
}
