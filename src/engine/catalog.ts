export interface SubjectEntry {
  id: string;
  title: string;
  fileName: string;
  path: string;
  grade: string;
  gradeNumber: number;
}

export interface GradeCatalog {
  grade: string;
  gradeNumber: number;
  subjects: SubjectEntry[];
}

export const GITHUB_OWNER = 'ethcocoders';
export const GITHUB_REPO = 'Digital-Library';
export const GITHUB_BRANCH = 'main';
export const SYSTEM_PREFIX = 'Source/System/';

const SEED_SYSTEM_MAP: Record<string, string[]> = {
  'Grade 1': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 2': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Health and Physical Education.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 3': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 4': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 5': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 6': [
    'Amharic.pdf',
    'English.pdf',
    'Environmental Science.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
  ],
  'Grade 7': [
    'Amharic.pdf',
    'Career and Technical Education.pdf',
    'Citizenship Education.pdf',
    'English.pdf',
    'General Science.pdf',
    'Information Technology.pdf',
    'Mathematics.pdf',
    'Performing and Visual Arts.pdf',
    'Social Studies.pdf',
  ],
  'Grade 8': [
    'Amharic.pdf',
    'Career and Technical Education.pdf',
    'Citizenship Education.pdf',
    'English.pdf',
    'General Science.pdf',
    'Information Technology.pdf',
    'Performing and Visual Arts.pdf',
    'Social Studies.pdf',
  ],
  'Grade 9': [
    'Amharic.pdf',
    'Biology.pdf',
    'Chemistry.pdf',
    'Citizenship Education.pdf',
    'Economics.pdf',
    'English.pdf',
    'Geography.pdf',
    'Health and Physical Education.pdf',
    'History.pdf',
    'Information Technology.pdf',
    'Mathematics.pdf',
    'Physics.pdf',
  ],
  'Grade 10': [
    'Amharic.pdf',
    'Biology.pdf',
    'Chemistry.pdf',
    'Citizenship Education.pdf',
    'Economics.pdf',
    'English.pdf',
    'Geography.pdf',
    'Health and Physical Education.pdf',
    'History.pdf',
    'Information Technology.pdf',
    'Mathematics.pdf',
    'Physics.pdf',
  ],
  'Grade 11': [
    'Agriculture.pdf',
    'Amharic.pdf',
    'Biology.pdf',
    'Chemistry.pdf',
    'Economics.pdf',
    'English.pdf',
    'Geography.pdf',
    'History.pdf',
    'Information Technology.pdf',
    'Mathematics.pdf',
    'Physics.pdf',
  ],
  'Grade 12': [
    'Agriculture.pdf',
    'Amharic.pdf',
    'Biology.pdf',
    'Chemistry.pdf',
    'Economics.pdf',
    'English.pdf',
    'Geography.pdf',
    'History.pdf',
    'Information Technology.pdf',
    'Mathematics.pdf',
    'Physics.pdf',
  ],
};

export function parseGradeNumber(grade: string): number {
  const match = grade.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

export function formatSubjectTitle(fileName: string): string {
  return fileName.replace(/\.pdf$/i, '').trim();
}

export function isValidLibraryPath(repoPath: string): boolean {
  if (!repoPath || typeof repoPath !== 'string') return false;
  if (!repoPath.startsWith(SYSTEM_PREFIX)) return false;
  if (!repoPath.toLowerCase().endsWith('.pdf')) return false;
  if (repoPath.includes('..') || repoPath.includes('\\') || repoPath.includes('\0')) {
    return false;
  }
  const remainder = repoPath.slice(SYSTEM_PREFIX.length);
  const parts = remainder.split('/');
  if (parts.length !== 2) return false;
  const [grade, fileName] = parts;
  if (!/^Grade \d{1,2}$/.test(grade)) return false;
  if (!/^[A-Za-z0-9 .,'()&-]+\.pdf$/i.test(fileName)) return false;
  return true;
}

export function buildLfsMediaUrl(repoPath: string): string {
  if (!isValidLibraryPath(repoPath)) {
    throw new Error('Invalid library path');
  }
  const encoded = repoPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://media.githubusercontent.com/media/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${encoded}`;
}

export function buildCatalogFromPaths(paths: string[]): GradeCatalog[] {
  const gradeMap = new Map<string, SubjectEntry[]>();

  for (const repoPath of paths) {
    if (!isValidLibraryPath(repoPath)) continue;
    const remainder = repoPath.slice(SYSTEM_PREFIX.length);
    const [grade, fileName] = remainder.split('/');
    const gradeNumber = parseGradeNumber(grade);
    const entry: SubjectEntry = {
      id: repoPath,
      title: formatSubjectTitle(fileName),
      fileName,
      path: repoPath,
      grade,
      gradeNumber,
    };
    const list = gradeMap.get(grade);
    if (list) {
      if (!list.some((item) => item.path === entry.path)) {
        list.push(entry);
      }
    } else {
      gradeMap.set(grade, [entry]);
    }
  }

  return Array.from(gradeMap.entries())
    .map(([grade, subjects]) => ({
      grade,
      gradeNumber: parseGradeNumber(grade),
      subjects: [...subjects].sort((a, b) => a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => a.gradeNumber - b.gradeNumber || a.grade.localeCompare(b.grade));
}

export function getSeedCatalog(): GradeCatalog[] {
  const paths: string[] = [];
  for (const [grade, files] of Object.entries(SEED_SYSTEM_MAP)) {
    for (const file of files) {
      paths.push(`${SYSTEM_PREFIX}${grade}/${file}`);
    }
  }
  return buildCatalogFromPaths(paths);
}
