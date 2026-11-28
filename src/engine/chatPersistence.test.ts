import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyThread,
  deriveThreadPreview,
  deriveThreadTitle,
  formatRelativeTime,
  mergeChatThreads,
  type ChatThread,
} from './chatPersistence';

test('deriveThreadTitle uses first user message and falls back cleanly', () => {
  const fromMsg = deriveThreadTitle(
    [{ id: '1', role: 'user', text: '   Explain Newton second law with clear examples   ' }],
    null
  );
  assert.equal(fromMsg, 'Explain Newton second law with clear examples');

  const truncated = deriveThreadTitle(
    [
      {
        id: '2',
        role: 'user',
        text: 'Summarize chapter four of Grade 12 Physics including equations and problems',
      },
    ],
    null
  );
  assert.ok(truncated.length <= 48);
  assert.ok(truncated.endsWith('…'));

  const fromBook = deriveThreadTitle([], {
    id: 'Source/System/Grade 12/Physics.pdf',
    title: 'Physics',
    grade: 'Grade 12',
    path: 'Source/System/Grade 12/Physics.pdf',
  });
  assert.equal(fromBook, 'Physics Study');
});

test('deriveThreadPreview skips error messages and falls back when empty', () => {
  assert.equal(deriveThreadPreview([]), 'Empty conversation');
  assert.equal(
    deriveThreadPreview([
      { id: 'u1', role: 'user', text: 'What is photosynthesis?' },
      { id: 'e1', role: 'assistant', text: 'Network error', isError: true },
    ]),
    'What is photosynthesis?'
  );
});

test('mergeChatThreads preserves newer local thread and accepts newer remote updates', () => {
  const localNewer: ChatThread = {
    ...createEmptyThread(null, 1000),
    id: 'chat-a',
    title: 'Local Edit',
    messages: [{ id: '1', role: 'user', text: 'Local message' }],
    updatedAt: 2000,
    dirty: true,
  };
  const remoteOlder: ChatThread = {
    ...createEmptyThread(null, 1000),
    id: 'chat-a',
    title: 'Remote Old',
    messages: [{ id: '1', role: 'user', text: 'Old message' }],
    updatedAt: 1500,
  };
  const remoteOnly: ChatThread = {
    ...createEmptyThread(null, 1200),
    id: 'chat-b',
    title: 'From Cloud',
    messages: [{ id: '2', role: 'user', text: 'Cloud message' }],
    updatedAt: 3000,
  };

  const merged = mergeChatThreads([localNewer], [remoteOlder, remoteOnly]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'chat-b');
  assert.equal(merged[1].id, 'chat-a');
  assert.equal(merged[1].title, 'Local Edit');
  assert.equal(merged[1].dirty, true);
});

test('mergeChatThreads propagates remote tombstone deletion when newer', () => {
  const local: ChatThread = {
    ...createEmptyThread(null, 1000),
    id: 'chat-del',
    title: 'Old chat',
    messages: [{ id: '1', role: 'user', text: 'Hi' }],
    updatedAt: 1000,
    dirty: false,
  };
  const remoteDeleted: ChatThread = {
    ...local,
    updatedAt: 2500,
    deletedAt: 2500,
  };

  const merged = mergeChatThreads([local], [remoteDeleted]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].deletedAt, 2500);
});

test('formatRelativeTime formats concise monochrome timestamps', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeTime(now - 20_000, now), 'Just now');
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5m');
  assert.equal(formatRelativeTime(now - 3 * 3600_000, now), '3h');
  assert.equal(formatRelativeTime(now - 2 * 86400_000, now), '2d');
});
