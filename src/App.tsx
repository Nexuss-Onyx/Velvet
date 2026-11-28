import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentChat } from './components/AgentChat';
import { PdfViewer } from './components/PdfViewer';
import { SidebarTree } from './components/SidebarTree';
import { WorkspaceTabBar } from './components/WorkspaceTabBar';
import { getSeedCatalog, GradeCatalog, SubjectEntry } from './engine/catalog';
import {
  buildSystemInternalInfo,
  ChatTurnMessage,
  runAgentTurn,
  SystemInternalInfo,
} from './engine/agent/agentLoop';
import {
  disposeCachedAgentPdfHandles,
  readStreamedPdfPages,
} from './engine/agent/pdfPageReader';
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

  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [agentBusy, setAgentBusy] = useState(false);
  const agentAbortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<ChatTurnMessage[]>(messages);
  messagesRef.current = messages;

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => {
      setSidebarOpen(e.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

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

  const handleStopAgent = useCallback(() => {
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    setAgentBusy(false);
  }, []);

  const handleClearChat = useCallback(() => {
    if (agentBusy) return;
    setMessages([]);
  }, [agentBusy]);

  const handleSendMessage = useCallback(
    async (text: string) => {
      if (agentBusy) return;
      const userMsg: ChatTurnMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text,
      };
      const priorHistory = messagesRef.current;
      setMessages((prev) => [...prev, userMsg]);
      setAgentBusy(true);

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
            onNote: (note) => {
              streamedNotes.push(note);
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
        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        const message = err instanceof Error ? err.message : 'Request failed';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: message,
            isError: true,
          },
        ]);
      } finally {
        if (agentAbortRef.current === controller) {
          agentAbortRef.current = null;
        }
        setAgentBusy(false);
      }
    },
    [agentBusy, grades, contextBook, contextPage, isViewerOpen]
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
        onToggleGrade={handleToggleGrade}
        onSelectSubject={handleSelectSubject}
        onSelectChatTab={handleSelectChatTab}
        onSelectBookTab={handleSelectBookTab}
        onCloseBookTab={handleCloseBookTab}
        onCloseSidebar={() => setSidebarOpen(false)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkspaceTabBar
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          activeTabId={workspace.activeTabId}
          bookTabs={workspace.bookTabs}
          hasMessages={messages.length > 0}
          isChatBusy={agentBusy}
          onSelectChatTab={handleSelectChatTab}
          onSelectBookTab={handleSelectBookTab}
          onMinimizeActiveBook={handleMinimizeBook}
          onCloseBookTab={handleCloseBookTab}
          onCloseOtherBookTabs={handleCloseOtherBookTabs}
          onCloseAllBookTabs={handleCloseAllBookTabs}
          onClearChat={handleClearChat}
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
            isBusy={agentBusy}
            onSendMessage={handleSendMessage}
            onStop={handleStopAgent}
          />
        )}
      </div>
    </div>
  );
}
