import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpLeft,
  BookOpen,
  Check,
  Copy,
  Download,
  Loader2,
  PanelLeft,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { SubjectEntry } from '../engine/catalog';
import { ChatTurnMessage } from '../engine/agent/agentLoop';
import {
  getChatComposerPlaceholder,
  getPromptSuggestions,
} from '../engine/agent/promptSuggestions';
import { MarkdownNoteArtifact } from '../engine/agent/tools';
import { MarkdownView } from './MarkdownView';

interface AgentChatProps {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  contextBook: SubjectEntry | null;
  onClearContextBook: () => void;
  messages: ChatTurnMessage[];
  isBusy: boolean;
  onSendMessage: (text: string) => void;
  onStop: () => void;
  onClearChat: () => void;
}

function downloadMarkdownFile(note: MarkdownNoteArtifact) {
  const safeName =
    note.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'notes';
  const blob = new Blob([note.markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function NoteCard({ note }: { note: MarkdownNoteArtifact }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(note.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      data-testid="markdown-note-card"
      className="mt-3 rounded-xl border border-zinc-200 bg-white p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-3 border-b border-zinc-100 pb-2.5">
        <span className="truncate text-[13px] font-semibold text-zinc-900">
          {note.title}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            aria-label={`Copy ${note.title}`}
            title="Copy"
            className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 stroke-[1.75] text-zinc-900" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => downloadMarkdownFile(note)}
            aria-label={`Download ${note.title} markdown`}
            title="Download .md"
            className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <Download className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>
      </div>
      <MarkdownView content={note.markdown} />
    </div>
  );
}

export function AgentChat({
  sidebarOpen,
  onOpenSidebar,
  contextBook,
  onClearContextBook,
  messages,
  isBusy,
  onSendMessage,
  onStop,
  onClearChat,
}: AgentChatProps) {
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isBusy]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput('');
    onSendMessage(trimmed);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const handleDraftSuggestion = (draft: string) => {
    setInput(draft);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(draft.length, draft.length);
    });
  };

  const isEmpty = messages.length === 0;
  const placeholder = getChatComposerPlaceholder(contextBook);
  const suggestions = getPromptSuggestions(contextBook);

  return (
    <main
      data-testid="agent-chat-view"
      className="flex min-w-0 flex-1 flex-col bg-zinc-50/40"
    >
      {/* Minimal icon-only monochrome top bar */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200/80 bg-white px-3">
        <div className="flex min-w-0 items-center gap-2">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="Open sidebar"
              title="Open sidebar"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <PanelLeft className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}
          {contextBook && (
            <div
              data-testid="agent-book-context"
              className="flex min-w-0 items-center gap-1.5 text-xs text-zinc-600"
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0 stroke-[1.75] text-zinc-400" aria-hidden="true" />
              <span className="truncate">
                {contextBook.grade} · {contextBook.title}
              </span>
              <button
                type="button"
                onClick={onClearContextBook}
                aria-label="Clear active book"
                title="Clear"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
              >
                <X className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              disabled={isBusy}
              aria-label="Clear chat"
              title="Clear chat"
              data-testid="clear-chat-btn"
              className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <Trash2 className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {isEmpty ? (
        <div className="flex flex-1 flex-col items-center justify-center px-4 pb-10">
          <div className="w-full max-w-xl">
            <div className="mb-6 text-center">
              <h1 className="text-[19px] font-semibold tracking-tight text-zinc-900">
                {contextBook ? contextBook.title : 'Digital-Lib'}
              </h1>
              <p className="mt-1.5 text-[13.5px] text-zinc-500">
                {contextBook
                  ? `${contextBook.grade} · Ask questions, summarize pages, or draft study notes.`
                  : 'Select a textbook from the sidebar or start a study prompt below.'}
              </p>
            </div>

            <form
              onSubmit={handleSubmit}
              className="flex items-end gap-2 rounded-2xl border border-zinc-200/90 bg-white p-2 shadow-sm transition-colors focus-within:border-zinc-900"
            >
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                aria-label="Message"
                data-testid="agent-chat-input"
                className="mono-scroll max-h-36 min-h-9 flex-1 resize-none bg-transparent px-2.5 py-1.5 text-[14px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
              />
              <button
                type={isBusy ? 'button' : 'submit'}
                onClick={isBusy ? onStop : undefined}
                disabled={!isBusy && !input.trim()}
                aria-label={isBusy ? 'Stop response' : 'Send message'}
                data-testid="agent-chat-submit"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white transition-colors hover:bg-zinc-800 disabled:bg-zinc-100 disabled:text-zinc-400 focus-visible:outline-2 focus-visible:outline-zinc-900"
              >
                {isBusy ? (
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                ) : (
                  <ArrowUp className="h-4 w-4 stroke-[2]" aria-hidden="true" />
                )}
              </button>
            </form>

            <div
              data-testid="prompt-suggestions"
              className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion.id}
                  type="button"
                  onClick={() => handleDraftSuggestion(suggestion.draft)}
                  data-testid={`prompt-suggestion-${suggestion.id}`}
                  className="group flex items-start justify-between gap-2.5 rounded-xl border border-zinc-200/80 bg-white/80 px-3.5 py-2.5 text-left transition-all hover:border-zinc-400 hover:bg-white focus-visible:outline-2 focus-visible:outline-zinc-900"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium text-zinc-900">
                      {suggestion.label}
                    </div>
                    <div className="mt-0.5 truncate text-[12px] text-zinc-400 transition-colors group-hover:text-zinc-500">
                      {suggestion.draft}
                    </div>
                  </div>
                  <ArrowUpLeft
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.75] text-zinc-300 transition-colors group-hover:text-zinc-700"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div
            ref={scrollRef}
            data-testid="agent-chat-messages"
            className="mono-scroll flex-1 overflow-y-auto px-4 py-6"
          >
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  data-testid={`chat-msg-${msg.role}`}
                  className={
                    msg.role === 'user' ? 'flex justify-end' : 'flex flex-col items-stretch'
                  }
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[85%] rounded-xl bg-zinc-900 px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap text-white">
                      {msg.text}
                    </div>
                  ) : msg.isError ? (
                    <div className="flex items-start gap-2 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[13.5px] text-zinc-700">
                      <AlertCircle
                        className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.75] text-zinc-500"
                        aria-hidden="true"
                      />
                      <span>{msg.text}</span>
                    </div>
                  ) : (
                    <div className="w-full">
                      {msg.text && <MarkdownView content={msg.text} />}
                      {msg.notes?.map((note) => (
                        <NoteCard key={note.id} note={note} />
                      ))}
                    </div>
                  )}
                </div>
              ))}

              {isBusy && (
                <div data-testid="agent-loading" className="flex items-center py-1">
                  <Loader2
                    className="h-4 w-4 animate-spin stroke-[1.75] text-zinc-400"
                    aria-hidden="true"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="shrink-0 border-t border-zinc-200 bg-white px-4 py-3">
            <form
              onSubmit={handleSubmit}
              className="mx-auto flex w-full max-w-2xl items-end gap-2 rounded-xl border border-zinc-300 bg-white p-2 focus-within:border-zinc-900"
            >
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                aria-label="Message"
                data-testid="agent-chat-input"
                className="mono-scroll max-h-36 min-h-9 flex-1 resize-none bg-transparent px-2.5 py-1.5 text-[14px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
              />
              <button
                type={isBusy ? 'button' : 'submit'}
                onClick={isBusy ? onStop : undefined}
                disabled={!isBusy && !input.trim()}
                aria-label={isBusy ? 'Stop response' : 'Send message'}
                data-testid="agent-chat-submit"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white transition-colors hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 focus-visible:outline-2 focus-visible:outline-zinc-900"
              >
                {isBusy ? (
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                ) : (
                  <ArrowUp className="h-4 w-4 stroke-[2]" aria-hidden="true" />
                )}
              </button>
            </form>
          </div>
        </>
      )}
    </main>
  );
}
