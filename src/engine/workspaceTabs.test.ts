import test from 'node:test';
import assert from 'node:assert/strict';
import { SubjectEntry } from './catalog';
import {
  CHAT_TAB_ID,
  closeAllBookTabs,
  closeBookTab,
  closeOtherBookTabs,
  getActiveBookTab,
  getContextBookTab,
  getTabBarLayoutMode,
  INITIAL_WORKSPACE_STATE,
  MAX_OPEN_BOOK_TABS,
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

const PHYS: SubjectEntry = {
  id: 'Source/System/Grade 12/Physics.pdf',
  title: 'Physics',
  fileName: 'Physics.pdf',
  path: 'Source/System/Grade 12/Physics.pdf',
  grade: 'Grade 12',
  gradeNumber: 12,
};

test('minimizing keeps book tab open and preserves page and scrollTop for renavigation', () => {
  let state = selectWorkspaceBook(INITIAL_WORKSPACE_STATE, MATH);
  assert.equal(state.activeTabId, MATH.id);
  assert.equal(state.bookTabs.length, 1);

  state = updateWorkspacePage(state, MATH.id, 12, 148, 2400);
  state = minimizeWorkspaceBook(state);
  assert.equal(state.activeTabId, CHAT_TAB_ID);
  assert.equal(getActiveBookTab(state), null);
  assert.equal(getContextBookTab(state)?.book.id, MATH.id);
  assert.equal(getContextBookTab(state)?.currentPage, 12);
  assert.equal(getContextBookTab(state)?.scrollTop, 2400);

  // Re-navigating via tab or sidebar restores exact page and scrollTop without resetting
  state = switchToBookTab(state, MATH.id);
  assert.equal(state.activeTabId, MATH.id);
  assert.equal(getActiveBookTab(state)?.currentPage, 12);
  assert.equal(getActiveBookTab(state)?.scrollTop, 2400);

  state = switchToChatTab(state);
  assert.equal(state.activeTabId, CHAT_TAB_ID);
  state = selectWorkspaceBook(state, MATH);
  assert.equal(state.activeTabId, MATH.id);
  assert.equal(getActiveBookTab(state)?.currentPage, 12);
  assert.equal(getActiveBookTab(state)?.scrollTop, 2400);
});

test('multi-tab switching preserves independent page states per book', () => {
  let state = selectWorkspaceBook(INITIAL_WORKSPACE_STATE, MATH);
  state = updateWorkspacePage(state, MATH.id, 15, 148, 3100);

  state = selectWorkspaceBook(state, BIO);
  state = updateWorkspacePage(state, BIO.id, 7, 210, 1450);

  state = selectWorkspaceBook(state, PHYS);
  state = updateWorkspacePage(state, PHYS.id, 42, 180, 9200);

  assert.equal(state.bookTabs.length, 3);
  assert.equal(state.activeTabId, PHYS.id);

  // Switching back to MATH renavigates to page 15, scrollTop 3100
  state = switchToBookTab(state, MATH.id);
  assert.equal(state.activeTabId, MATH.id);
  assert.equal(getActiveBookTab(state)?.currentPage, 15);
  assert.equal(getActiveBookTab(state)?.scrollTop, 3100);

  // Switching back to BIO renavigates to page 7, scrollTop 1450
  state = switchToBookTab(state, BIO.id);
  assert.equal(state.activeTabId, BIO.id);
  assert.equal(getActiveBookTab(state)?.currentPage, 7);
  assert.equal(getActiveBookTab(state)?.scrollTop, 1450);

  // Switching to permanent Chats tab retains lastFocusedBookId (BIO)
  state = switchToChatTab(state);
  assert.equal(state.activeTabId, CHAT_TAB_ID);
  assert.equal(getContextBookTab(state)?.book.id, BIO.id);
  assert.equal(getContextBookTab(state)?.currentPage, 7);
});

test('closing tabs switches cleanly and closeOther/closeAll manage open tabs', () => {
  let state = selectWorkspaceBook(INITIAL_WORKSPACE_STATE, MATH);
  state = selectWorkspaceBook(state, BIO);
  state = selectWorkspaceBook(state, PHYS);

  // Closing inactive tab keeps activeTabId untouched
  state = closeBookTab(state, MATH.id);
  assert.equal(state.activeTabId, PHYS.id);
  assert.deepEqual(
    state.bookTabs.map((t) => t.book.id),
    [BIO.id, PHYS.id]
  );

  // Closing active tab moves focus to adjacent remaining tab
  state = closeBookTab(state, PHYS.id);
  assert.equal(state.activeTabId, BIO.id);

  // Closing last remaining tab falls back to permanent Chats tab
  state = closeBookTab(state, BIO.id);
  assert.equal(state.activeTabId, CHAT_TAB_ID);
  assert.equal(state.bookTabs.length, 0);
  assert.equal(state.lastFocusedBookId, null);

  // Reopen 3 books and test closeOtherBookTabs + closeAllBookTabs
  state = selectWorkspaceBook(state, MATH);
  state = selectWorkspaceBook(state, BIO);
  state = selectWorkspaceBook(state, PHYS);
  state = closeOtherBookTabs(state, BIO.id);
  assert.equal(state.bookTabs.length, 1);
  assert.equal(state.activeTabId, BIO.id);

  state = closeAllBookTabs();
  assert.equal(state.activeTabId, CHAT_TAB_ID);
  assert.equal(state.bookTabs.length, 0);
});

test('opening beyond MAX_OPEN_BOOK_TABS evicts oldest inactive tab', () => {
  let state = INITIAL_WORKSPACE_STATE;
  for (let i = 1; i <= MAX_OPEN_BOOK_TABS + 2; i++) {
    state = selectWorkspaceBook(state, {
      id: `book-${i}`,
      title: `Book ${i}`,
      fileName: `Book${i}.pdf`,
      path: `Source/System/Grade 1/Book${i}.pdf`,
      grade: 'Grade 1',
      gradeNumber: 1,
    });
  }
  assert.equal(state.bookTabs.length, MAX_OPEN_BOOK_TABS);
  assert.equal(state.activeTabId, `book-${MAX_OPEN_BOOK_TABS + 2}`);
});

test('getTabBarLayoutMode hides tabs initially, stretches 2-6 total tabs, and fixes width for 7+ tabs', () => {
  assert.deepEqual(getTabBarLayoutMode(0), {
    visible: false,
    isScrollableFixed: false,
    totalTabs: 0,
  });

  // 1 book opened -> 2 total tabs (Chats + 1 book), stretched
  assert.deepEqual(getTabBarLayoutMode(1), {
    visible: true,
    isScrollableFixed: false,
    totalTabs: 2,
  });

  // 5 books opened -> 6 total tabs, still proportional stretched
  assert.deepEqual(getTabBarLayoutMode(5), {
    visible: true,
    isScrollableFixed: false,
    totalTabs: 6,
  });

  // 6+ books opened -> 7+ total tabs, fixed width + horizontal scroll
  assert.deepEqual(getTabBarLayoutMode(6), {
    visible: true,
    isScrollableFixed: true,
    totalTabs: 7,
  });
});
