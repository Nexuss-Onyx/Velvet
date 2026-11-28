import { useCallback, useEffect, useState } from 'react';
import { PdfViewer } from './components/PdfViewer';
import { SidebarTree } from './components/SidebarTree';
import { getSeedCatalog, GradeCatalog, SubjectEntry } from './engine/catalog';

export default function App() {
  const [grades, setGrades] = useState<GradeCatalog[]>(() => getSeedCatalog());
  const [expandedGrades, setExpandedGrades] = useState<Set<string>>(
    () => new Set(['Grade 1'])
  );
  const [selectedSubject, setSelectedSubject] = useState<SubjectEntry | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );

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

    return () => controller.abort();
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
    if (window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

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
      <PdfViewer
        subject={selectedSubject}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
      />
    </div>
  );
}
