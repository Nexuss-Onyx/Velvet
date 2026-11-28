import { ChevronRight, FileText, Folder, Library, PanelLeftClose } from 'lucide-react';
import { GradeCatalog, SubjectEntry } from '../engine/catalog';

interface SidebarTreeProps {
  grades: GradeCatalog[];
  expandedGrades: Set<string>;
  selectedSubject: SubjectEntry | null;
  isOpen: boolean;
  onToggleGrade: (grade: string) => void;
  onSelectSubject: (subject: SubjectEntry) => void;
  onCloseSidebar: () => void;
}

export function SidebarTree({
  grades,
  expandedGrades,
  selectedSubject,
  isOpen,
  onToggleGrade,
  onSelectSubject,
  onCloseSidebar,
}: SidebarTreeProps) {
  if (!isOpen) return null;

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
        className="fixed inset-y-0 left-0 z-30 flex w-64 shrink-0 flex-col border-r border-zinc-200 bg-white md:static md:z-auto"
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200 px-3">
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
            className="flex h-8 w-8 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <PanelLeftClose className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>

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
                    className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[13px] font-medium text-zinc-800 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-zinc-900"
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
                        const isSelected = selectedSubject?.id === subject.id;
                        return (
                          <li key={subject.id}>
                            <button
                              type="button"
                              aria-current={isSelected ? 'page' : undefined}
                              onClick={() => onSelectSubject(subject)}
                              className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-zinc-900 ${
                                isSelected
                                  ? 'bg-zinc-900 font-medium text-white'
                                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                              }`}
                            >
                              <FileText
                                className={`h-3.5 w-3.5 shrink-0 stroke-[1.6] ${
                                  isSelected ? 'text-zinc-300' : 'text-zinc-400'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="truncate">{subject.title}</span>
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
