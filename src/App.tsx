import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentChat } from './components/AgentChat';
import { PdfViewer } from './components/PdfViewer';
import { SidebarTree } from './components/SidebarTree';
import { getSeedCatalog, GradeCatalog, SubjectEntry } from './engine/catalog';
import { ChatTurnMessage, runAgentTurn } from './engine/agent/agentLoop';
import {
  disposeCachedAgentPdfHandles,
  readStreamedPdfPages,
} from './engine/agent/pdfPageReader';
import { MarkdownNoteArtifact } from './engine/agent/tools';

export default function App() {
  const [grades, setGrades] = useState<GradeCatalog[]>(() => getSeedCatalog());
  const [expandedGrades, setExpandedGrades] = useState<Set<string>>(
    () => new Set(['Grade 1'])
  );
  const [selectedSubject, setSelectedSubject] = useState<SubjectEntry | null>(null);
  const [contextBook, setContextBook] = useState<SubjectEntry | null>(null);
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

  const handleToggleGrade = useCallback((grade: string) => {
    setExpandedGrades((prev) => {
      const next = new Set(prev);
      if (next.has(grade)) next.delete(grade);
      else next.add(grade);
      return next;
    });
  }, []);

  const handleSelectSubject = useCallback((subject: SubjectEntry) => {
    setSelectedSubject(subject);
    setContextBook(subject);
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  const handleCloseBook = useCallback(() => {
    setSelectedSubject(null);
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
          notes: result.notes.length > 0 ? result.notes : streamedNotes.length > 0 ? streamedNotes : undefined,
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
    [agentBusy, grades, contextBook]
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white text-zinc-900">
      <SidebarTree
        grades={grades}
        expandedGrades={expandedGrades}
        selectedSubject={selectedSubject}
        isOpen={sidebarOpen}
        onToggleGrade={handleToggleGrade}
        onSelectSubject={handleSelectSubject}
        onCloseSidebar={() => setSidebarOpen(false)}
      />

      {selectedSubject ? (
        <PdfViewer
          subject={selectedSubject}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          onCloseBook={handleCloseBook}
        />
      ) : (
        <AgentChat
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          contextBook={contextBook}
          onClearContextBook={() => setContextBook(null)}
          messages={messages}
          isBusy={agentBusy}
          onSendMessage={handleSendMessage}
          onStop={handleStopAgent}
          onClearChat={handleClearChat}
        />
      )}
    </div>
  );
}
