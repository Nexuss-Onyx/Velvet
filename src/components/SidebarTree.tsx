import {
  BookOpen,
  ChevronRight,
  FileText,
  Folder,
  Library,
  MessageSquare,
  PanelLeftClose,
  X,
} from 'lucide-react';
import { GradeCatalog, SubjectEntry } from '../engine/catalog';
import { BookTabState, CHAT_TAB_ID } from '../engine/workspaceTabs';

interface SidebarTreeProps {
  grades: GradeCatalog[];
  expandedGrades: Set<string>;
  bookTabs: BookTabState[];
  activeTabId: string;
  isOpen: boolean;
  onToggleGrade: (grade: string) => void;
  onSelectSubject: (subject: SubjectEntry) => void;
  onSelectChatTab: () => void;
  onSelectBookTab: (bookId: string) => void;
  onCloseBookTab: (bookId: string) => void;
  onCloseSidebar: () => void;
}

export function SidebarTree({
  grades,
  expandedGrades,
  bookTabs,
  activeTabId,
  isOpen,
  onToggleGrade,
  onSelectSubject,
  onSelectChatTab,
  onSelectBookTab,
  onCloseBookTab,
  onCloseSidebar,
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
        </nav>
      </aside>
    </>
  );
}
