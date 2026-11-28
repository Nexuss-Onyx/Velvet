import { SubjectEntry } from '../catalog';

export interface PromptSuggestion {
  id: string;
  label: string;
  draft: string;
}

export function getChatComposerPlaceholder(contextBook: SubjectEntry | null): string {
  if (contextBook) {
    return `Ask anything about ${contextBook.title}…`;
  }
  return 'Ask about a textbook, topic, or study note…';
}

export function getPromptSuggestions(contextBook: SubjectEntry | null): PromptSuggestion[] {
  if (contextBook) {
    return [
      {
        id: 'summarize-chapter',
        label: 'Summarize pages',
        draft: `Summarize the key concepts in ${contextBook.grade} ${contextBook.title} (pages 1-5)`,
      },
      {
        id: 'study-notes',
        label: 'Draft study notes',
        draft: `Create structured markdown study notes for ${contextBook.title} pages 1-10`,
      },
      {
        id: 'practice-questions',
        label: 'Practice questions',
        draft: `Generate 5 practice questions from ${contextBook.title} pages 1-8`,
      },
      {
        id: 'explain-topic',
        label: 'Explain a topic',
        draft: `Explain the main topic in ${contextBook.title} around `,
      },
    ];
  }

  return [
    {
      id: 'browse-grade',
      label: 'Find a textbook',
      draft: 'Which textbooks are available for Grade ',
    },
    {
      id: 'summarize-subject',
      label: 'Summarize a chapter',
      draft: 'Summarize pages 1-5 of Grade 9 Biology',
    },
    {
      id: 'create-notes',
      label: 'Create study guide',
      draft: 'Create a concise markdown study guide on ',
    },
    {
      id: 'practice-quiz',
      label: 'Practice quiz',
      draft: 'Write 5 review questions with answers for ',
    },
  ];
}
