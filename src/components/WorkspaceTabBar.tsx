import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  MessageSquare,
  Minus,
  MoreHorizontal,
  PanelLeft,
  Trash2,
  X,
} from 'lucide-react';
import { BookTabState, CHAT_TAB_ID } from '../engine/workspaceTabs';

interface WorkspaceTabBarProps {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  activeTabId: string;
  bookTabs: BookTabState[];
  hasMessages: boolean;
  isChatBusy: boolean;
  onSelectChatTab: () => void;
  onSelectBookTab: (bookId: string) => void;
  onMinimizeActiveBook: () => void;
  onCloseBookTab: (bookId: string) => void;
  onCloseOtherBookTabs: (keepBookId: string) => void;
  onCloseAllBookTabs: () => void;
  onClearChat: () => void;
}

export function WorkspaceTabBar({
  sidebarOpen,
  onOpenSidebar,
  activeTabId,
  bookTabs,
  hasMessages,
  isChatBusy,
  onSelectChatTab,
  onSelectBookTab,
  onMinimizeActiveBook,
  onCloseBookTab,
  onCloseOtherBookTabs,
  onCloseAllBookTabs,
  onClearChat,
}: WorkspaceTabBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeBookTab = bookTabs.find((t) => t.book.id === activeTabId) ?? null;

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <header
      aria-label="Workspace tabs bar"
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 bg-zinc-50/75 px-2.5"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {!sidebarOpen && (
          <button
            type="button"
            onClick={onOpenSidebar}
            aria-label="Open sidebar"
            title="Open sidebar"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-200/60 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <PanelLeft className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        )}

        {/* Permanent pinned Chats tab */}
        <button
          type="button"
          onClick={onSelectChatTab}
          aria-current={activeTabId === CHAT_TAB_ID ? 'page' : undefined}
          data-testid="top-tab-chats"
          title="Chats (pinned)"
          className={`flex h-7.5 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-all focus-visible:outline-2 focus-visible:outline-zinc-900 ${
            activeTabId === CHAT_TAB_ID
              ? 'bg-white font-medium text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_0_0_0_1px_rgba(24,24,27,0.08)]'
              : 'text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-900'
          }`}
        >
          <MessageSquare
            className={`h-3.5 w-3.5 shrink-0 stroke-[1.75] ${
              activeTabId === CHAT_TAB_ID ? 'text-zinc-800' : 'text-zinc-400'
            }`}
            aria-hidden="true"
          />
          <span className="whitespace-nowrap">Chats</span>
        </button>

        {bookTabs.length > 0 && (
          <>
            <div className="h-4 w-px shrink-0 bg-zinc-200/80" aria-hidden="true" />

            <div
              role="tablist"
              aria-label="Open textbooks"
              className="mono-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
            >
              {bookTabs.map((tab) => {
                const isActive = activeTabId === tab.book.id;
                const labelTitle = `${tab.book.grade} · ${tab.book.title}${
                  tab.currentPage > 0 ? ` (Page ${tab.currentPage})` : ''
                }`;
                return (
                  <div
                    key={tab.book.id}
                    role="tab"
                    aria-selected={isActive}
                    data-testid="top-tab-book"
                    data-book-id={tab.book.id}
                    onMouseDown={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        onCloseBookTab(tab.book.id);
                      }
                    }}
                    className={`group flex h-7.5 max-w-[220px] shrink-0 items-center gap-1 rounded-md pr-1 transition-all ${
                      isActive
                        ? 'bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_0_0_0_1px_rgba(24,24,27,0.08)]'
                        : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBookTab(tab.book.id)}
                      title={labelTitle}
                      aria-label={`Switch to ${labelTitle}`}
                      className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pl-2.5 pr-1 text-left text-[12.5px] focus-visible:outline-2 focus-visible:outline-zinc-900"
                    >
                      <BookOpen
                        className={`h-3.5 w-3.5 shrink-0 stroke-[1.75] ${
                          isActive ? 'text-zinc-800' : 'text-zinc-400'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 truncate font-medium">
                        {tab.book.title}
                      </span>
                      {tab.currentPage > 0 && (
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-zinc-400">
                          p.{tab.currentPage}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseBookTab(tab.book.id);
                      }}
                      aria-label={`Close ${tab.book.title} tab`}
                      title="Close tab"
                      data-testid={`top-close-tab-${tab.book.id}`}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900 ${
                        isActive ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
                      }`}
                    >
                      <X className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Right-aligned minimal tab management & contextual actions */}
      <div className="flex shrink-0 items-center gap-1">
        {activeTabId === CHAT_TAB_ID && hasMessages && (
          <button
            type="button"
            onClick={onClearChat}
            disabled={isChatBusy}
            aria-label="Clear chat"
            title="Clear chat"
            data-testid="clear-chat-btn"
            className="flex h-7.5 w-7.5 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-200/60 hover:text-zinc-950 disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <Trash2 className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
          </button>
        )}

        {bookTabs.length > 0 && (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Manage tabs"
              aria-expanded={menuOpen}
              title="Manage tabs"
              data-testid="tab-manage-menu-btn"
              className="flex h-7.5 w-7.5 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-200/60 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <MoreHorizontal className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="Tab management"
                data-testid="tab-manage-menu"
                className="absolute right-0 top-9 z-40 w-48 rounded-lg border border-zinc-200/90 bg-white p-1 shadow-md"
              >
                {activeBookTab && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onMinimizeActiveBook();
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                  >
                    <Minus className="h-3.5 w-3.5 stroke-[1.75] text-zinc-400" aria-hidden="true" />
                    <span>Minimize to Chats</span>
                  </button>
                )}

                {activeBookTab && bookTabs.length > 1 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onCloseOtherBookTabs(activeBookTab.book.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                  >
                    <X className="h-3.5 w-3.5 stroke-[1.75] text-zinc-400" aria-hidden="true" />
                    <span>Close other tabs</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onCloseAllBookTabs();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                >
                  <Trash2 className="h-3.5 w-3.5 stroke-[1.75] text-zinc-400" aria-hidden="true" />
                  <span>Close all book tabs</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
