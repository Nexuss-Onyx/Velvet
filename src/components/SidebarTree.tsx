import {
  BookOpen,
  ChevronRight,
  FileText,
  Folder,
  Library,
  LogIn,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  Plus,
  X,
} from 'lucide-react';
import { GradeCatalog, SubjectEntry } from '../engine/catalog';
import { ChatThreadSummary, formatRelativeTime } from '../engine/chatPersistence';
import { BookTabState, CHAT_TAB_ID } from '../engine/workspaceTabs';

export interface AuthUserInfo {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

interface SidebarTreeProps {
  grades: GradeCatalog[];
  expandedGrades: Set<string>;
  bookTabs: BookTabState[];
  activeTabId: string;
  isOpen: boolean;
  authUser: AuthUserInfo | null;
  authLoading: boolean;
  chatThreads: ChatThreadSummary[];
  activeThreadId: string | null;
  onToggleGrade: (grade: string) => void;
  onSelectSubject: (subject: SubjectEntry) => void;
  onSelectChatTab: () => void;
  onSelectBookTab: (bookId: string) => void;
  onCloseBookTab: (bookId: string) => void;
  onCloseSidebar: () => void;
  onSelectChatThread: (threadId: string) => void;
  onNewChatThread: () => void;
  onDeleteChatThread: (threadId: string) => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function SidebarTree({
  grades,
  expandedGrades,
  bookTabs,
  activeTabId,
  isOpen,
  authUser,
  authLoading,
  chatThreads,
  activeThreadId,
  onToggleGrade,
  onSelectSubject,
  onSelectChatTab,
  onSelectBookTab,
  onCloseBookTab,
  onCloseSidebar,
  onSelectChatThread,
  onNewChatThread,
  onDeleteChatThread,
  onSignIn,
  onSignOut,
}: SidebarTreeProps) {
  if (!isOpen) return null;

  const openBookIds = new Set(bookTabs.map((t) => t.book.id));

  return (
    <>
      {/* Mobile backdrop */}
      <div
        className="fixed inset-0 z-20 bg-black/20 md:hidden"
        onClick={onCloseSidebar}
        aria-hidden="true"
      />

      <aside
        aria-label="Digital-Lib navigation"
        className="fixed inset-y-0 left-0 z-30 flex w-64 shrink-0 flex-col border-r border-zinc-200/80 bg-white md:static md:z-auto"
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-100 px-3">
          <div className="flex items-center gap-2 text-zinc-900">
            <Library className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            <span className="text-[13px] font-semibold tracking-tight whitespace-nowrap">
              Digital-Lib
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseSidebar}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <PanelLeftClose className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>

        {/* Pinned Chats + Open textbook tabs (hidden initially until first book opens) */}
        {bookTabs.length > 0 && (
          <div
            aria-label="Workspace tabs"
            className="mono-scroll max-h-48 shrink-0 space-y-1 overflow-y-auto border-b border-zinc-100 px-2 py-2"
          >
            <button
              type="button"
              onClick={onSelectChatTab}
              aria-current={activeTabId === CHAT_TAB_ID ? 'page' : undefined}
              data-testid="sidebar-tab-chats"
              className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-zinc-900 ${
                activeTabId === CHAT_TAB_ID
                  ? 'bg-zinc-100/90 font-medium text-zinc-950 shadow-[inset_0_0_0_1px_rgba(24,24,27,0.08)]'
                  : 'text-zinc-600 hover:bg-zinc-100/60 hover:text-zinc-900'
              }`}
            >
              <MessageSquare
                className={`h-3.5 w-3.5 shrink-0 stroke-[1.75] ${
                  activeTabId === CHAT_TAB_ID ? 'text-zinc-800' : 'text-zinc-400'
                }`}
                aria-hidden="true"
              />
              <span className="flex-1 truncate">Chats</span>
            </button>

            {bookTabs.map((tab) => {
              const isActive = activeTabId === tab.book.id;
              return (
                <div
                  key={tab.book.id}
                  data-testid="sidebar-tab-book"
                  data-book-id={tab.book.id}
                  className={`group flex h-8 items-center gap-1 rounded-lg pr-1 transition-colors ${
                    isActive
                      ? 'bg-zinc-100/90 text-zinc-950 shadow-[inset_0_0_0_1px_rgba(24,24,27,0.08)]'
                      : 'bg-zinc-50/70 text-zinc-600 shadow-[inset_0_0_0_1px_rgba(228,228,231,0.85)] hover:bg-zinc-100/70 hover:text-zinc-900'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectBookTab(tab.book.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={`Open ${tab.book.title} (${tab.book.grade})`}
                    title={`${tab.book.grade} · ${tab.book.title}${
                      tab.currentPage > 0 ? ` (Page ${tab.currentPage})` : ''
                    }`}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-zinc-900"
                  >
                    <BookOpen
                      className={`h-3.5 w-3.5 shrink-0 stroke-[1.75] ${
                        isActive ? 'text-zinc-800' : 'text-zinc-400'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">{tab.book.title}</span>
                    {tab.currentPage > 0 && (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400">
                        p.{tab.currentPage}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCloseBookTab(tab.book.id)}
                    aria-label={`Close ${tab.book.title}`}
                    title="Close"
                    data-testid={`sidebar-close-book-${tab.book.id}`}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
                  >
                    <X className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <nav
          aria-label="Grades and subjects"
          className="mono-scroll flex-1 overflow-y-auto px-2 py-2"
        >
          <ul className="space-y-0.5">
            {grades.map((group) => {
              const isExpanded = expandedGrades.has(group.grade);
              return (
                <li key={group.grade}>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => onToggleGrade(group.grade)}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-zinc-800 transition-colors hover:bg-zinc-100/80 focus-visible:outline-2 focus-visible:outline-zinc-900"
                  >
                    <ChevronRight
                      className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-150 ${
                        isExpanded ? 'rotate-90 text-zinc-700' : ''
                      }`}
                      aria-hidden="true"
                    />
                    <Folder
                      className="h-3.5 w-3.5 shrink-0 text-zinc-500 stroke-[1.75]"
                      aria-hidden="true"
                    />
                    <span className="truncate">{group.grade}</span>
                  </button>

                  {isExpanded && (
                    <ul className="mt-0.5 space-y-0.5 pl-4">
                      {group.subjects.map((subject) => {
                        const isSelected = openBookIds.has(subject.id);
                        const isFocused = activeTabId === subject.id;
                        return (
                          <li key={subject.id}>
                            <button
                              type="button"
                              aria-current={isFocused ? 'page' : undefined}
                              data-selected={isSelected ? 'true' : undefined}
                              onClick={() => onSelectSubject(subject)}
                              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-zinc-900 ${
                                isFocused
                                  ? 'bg-zinc-900 font-medium text-white'
                                  : isSelected
                                    ? 'bg-zinc-100/90 font-medium text-zinc-900'
                                    : 'text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900'
                              }`}
                            >
                              <FileText
                                className={`h-3.5 w-3.5 shrink-0 stroke-[1.6] ${
                                  isFocused
                                    ? 'text-zinc-300'
                                    : isSelected
                                      ? 'text-zinc-700'
                                      : 'text-zinc-400'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1 truncate">{subject.title}</span>
                              {isSelected && !isFocused && (
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>

          {chatThreads.length > 0 && (
            <div className="mt-3 border-t border-zinc-100 pt-2.5">
              <div className="mb-1 flex items-center justify-between px-2">
                <span className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
                  Recent chats
                </span>
                <button
                  type="button"
                  onClick={onNewChatThread}
                  aria-label="Start new chat"
                  title="New chat"
                  data-testid="sidebar-new-chat-btn"
                  className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
                </button>
              </div>
              <ul className="space-y-0.5">
                {chatThreads.slice(0, 12).map((thread) => {
                  const isCurrent =
                    activeThreadId === thread.id && activeTabId === CHAT_TAB_ID;
                  return (
                    <li key={thread.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectChatThread(thread.id)}
                        data-testid={`sidebar-chat-thread-${thread.id}`}
                        aria-current={isCurrent ? 'page' : undefined}
                        title={thread.title}
                        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-zinc-900 ${
                          isCurrent
                            ? 'bg-zinc-100 font-medium text-zinc-950'
                            : 'text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900'
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                          {formatRelativeTime(thread.updatedAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteChatThread(thread.id)}
                        aria-label={`Delete ${thread.title}`}
                        title="Delete chat"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-100 hover:text-zinc-900 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-zinc-900"
                      >
                        <X className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </nav>

        <div className="shrink-0 border-t border-zinc-100 p-2">
          {authUser ? (
            <div
              data-testid="sidebar-auth-user"
              className="flex items-center gap-2.5 rounded-lg px-2 py-1.5"
            >
              {authUser.picture ? (
                <img
                  src={authUser.picture}
                  alt={authUser.name}
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 shrink-0 rounded-full border border-zinc-200 object-cover"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-[11px] font-semibold text-white uppercase"
                >
                  {(authUser.name || authUser.email).slice(0, 1)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-medium text-zinc-900">
                  {authUser.name}
                </div>
                <div className="truncate text-[11px] text-zinc-400">
                  {authUser.email}
                </div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out"
                title="Sign out"
                data-testid="sidebar-signout-btn"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
              >
                <LogOut className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={authLoading}
              data-testid="sidebar-signin-btn"
              className="flex h-9 w-full items-center gap-2 rounded-lg border border-zinc-200/90 bg-zinc-50/70 px-3 text-[12.5px] font-medium text-zinc-800 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <LogIn className="h-3.5 w-3.5 shrink-0 stroke-[1.75] text-zinc-500" aria-hidden="true" />
              <span>Sign in with Google</span>
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
