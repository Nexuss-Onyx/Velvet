import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getChatComposerPlaceholder,
  getPromptSuggestions,
} from './promptSuggestions';
import { SubjectEntry } from '../catalog';

const SAMPLE_BOOK: SubjectEntry = {
  id: 'grade-9-biology',
  grade: 'Grade 9',
  gradeNumber: 9,
  title: 'Biology',
  fileName: 'Biology.pdf',
  path: 'Source/System/Grade 9/Biology.pdf',
};

test('getChatComposerPlaceholder adapts to active book context', () => {
  assert.equal(
    getChatComposerPlaceholder(null),
    'Ask about a textbook, topic, or study note…'
  );
  assert.equal(
    getChatComposerPlaceholder(SAMPLE_BOOK),
    'Ask anything about Biology…'
  );
});

test('getPromptSuggestions returns 4 context-aware drafts', () => {
  const generic = getPromptSuggestions(null);
  assert.equal(generic.length, 4);
  assert.ok(generic.every((item) => item.label.length > 0 && item.draft.length > 0));

  const contextual = getPromptSuggestions(SAMPLE_BOOK);
  assert.equal(contextual.length, 4);
  assert.ok(contextual.every((item) => item.draft.includes('Biology')));
});
