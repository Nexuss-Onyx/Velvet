import test from 'node:test';
import assert from 'node:assert/strict';
import { SubjectEntry } from './catalog';
import {
  closeWorkspaceBook,
  INITIAL_WORKSPACE_STATE,
  minimizeWorkspaceBook,
  selectWorkspaceBook,
  switchToBookTab,
  switchToChatTab,
  updateWorkspacePage,
} from './workspaceTabs';

const MATH: SubjectEntry = {
  id: 'Source/System/Grade 1/Mathematics.pdf',
  title: 'Mathematics',
  fileName: 'Mathematics.pdf',
  path: 'Source/System/Grade 1/Mathematics.pdf',
  grade: 'Grade 1',
  gradeNumber: 1,
};

const BIO: SubjectEntry = {
  id: 'Source/System/Grade 9/Biology.pdf',
  title: 'Biology',
  fileName: 'Biology.pdf',
  path: 'Source/System/Grade 9/Biology.pdf',
  grade: 'Grade 9',
  gradeNumber: 9,
};

test('minimizing keeps book selected and page preserved for re-navigation', () => {
  let state = selectWorkspaceBook(INITIAL_WORKSPACE_STATE, MATH);
  assert.equal(state.activeTab, 'book');
  assert.equal(state.openBook?.id, MATH.id);

  state = updateWorkspacePage(state, 12, 148);
  state = minimizeWorkspaceBook(state);
  assert.equal(state.activeTab, 'chat');
  assert.equal(state.openBook?.id, MATH.id);
  assert.deepEqual(state.pageContext, { page: 12, totalPages: 148 });

  // Re-navigating via book tab or selecting same book in sidebar restores without resetting page
  state = switchToBookTab(state);
  assert.equal(state.activeTab, 'book');
  assert.deepEqual(state.pageContext, { page: 12, totalPages: 148 });

  state = switchToChatTab(state);
  assert.equal(state.activeTab, 'chat');
  state = selectWorkspaceBook(state, MATH);
  assert.equal(state.activeTab, 'book');
  assert.deepEqual(state.pageContext, { page: 12, totalPages: 148 });
});

test('closing clears openBook and pageContext completely', () => {
  let state = selectWorkspaceBook(INITIAL_WORKSPACE_STATE, MATH);
  state = updateWorkspacePage(state, 5, 148);
  state = closeWorkspaceBook();
  assert.equal(state.openBook, null);
  assert.equal(state.pageContext, null);
  assert.equal(state.activeTab, 'chat');

  // Switching to a different book resets page context to page 1
  state = selectWorkspaceBook(state, BIO);
  assert.equal(state.openBook?.id, BIO.id);
  assert.deepEqual(state.pageContext, { page: 1, totalPages: 0 });
});
