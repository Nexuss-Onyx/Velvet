import test from 'node:test';
import assert from 'node:assert/strict';
import { getSeedCatalog } from '../catalog';
import { buildSkillPromptSection, parseSkillMarkdown } from './skillParser';
import { BUILTIN_SKILLS } from './builtinSkills';
import {
  clampPageRange,
  formatExtractedPdfPages,
  searchCatalogEntries,
  shouldUseOcrFallback,
  validateReadPdfArgs,
} from './tools';
import {
  buildSystemInstruction,
  buildSystemInternalInfo,
  runAgentTurn,
  ToolRepetitionDetector,
  trimToolResultText,
} from './agentLoop';

test('parseSkillMarkdown handles folded and literal YAML blocks', () => {
  const raw = `\uFEFF---\r\nname: ocr-reader\r\ndescription: >\r\n  Reads scanned\r\n  PDF pages\r\ntriggers: ocr, scan\r\n---\r\n# Steps\r\n1. Inspect image.\r\n`;
  const parsed = parseSkillMarkdown(raw);
  assert.ok(parsed);
  assert.equal(parsed.name, 'ocr-reader');
  assert.equal(parsed.description, 'Reads scanned PDF pages');
  assert.deepEqual(parsed.triggers, ['ocr', 'scan']);
  assert.match(parsed.body, /# Steps/);
  assert.ok(BUILTIN_SKILLS.length === 3);
  assert.match(buildSkillPromptSection(BUILTIN_SKILLS), /### Skill: markdown-notes/);
});

test('shouldUseOcrFallback detects scanned/low-text pages and respects forceOcr', () => {
  assert.equal(shouldUseOcrFallback('   \n  ', false), true);
  assert.equal(shouldUseOcrFallback('Page 1', false), true);
  assert.equal(
    shouldUseOcrFallback('Photosynthesis is the process by which green plants convert light energy.', false),
    false
  );
  assert.equal(
    shouldUseOcrFallback('Photosynthesis is the process by which green plants convert light energy.', true),
    true
  );
});

test('clampPageRange caps span to MAX_PAGES_PER_READ and reports truncation', () => {
  assert.deepEqual(clampPageRange(1, 20, 100, 6), {
    startPage: 1,
    endPage: 6,
    truncatedBySpan: true,
  });
  assert.deepEqual(clampPageRange(98, 120, 100, 6), {
    startPage: 98,
    endPage: 100,
    truncatedBySpan: false,
  });
});

test('formatExtractedPdfPages preserves ## Page N layout and OCR hints', () => {
  const out = formatExtractedPdfPages(
    [
      { pageNum: 1, text: 'Unit 1 Introduction to Biology and cells.' },
      { pageNum: 2, text: '', ocrImageBase64: 'ZmFrZQ==' },
    ],
    42,
    true
  );
  assert.match(out, /^## Page 1\n\nUnit 1 Introduction/m);
  assert.match(out, /## Page 2\n\n\(Scanned\/image-based page/);
  assert.match(out, /Page 2 of 42/);
});

test('searchCatalogEntries and validateReadPdfArgs enforce strict paths', () => {
  const grades = getSeedCatalog();
  const bio = searchCatalogEntries(grades, 'biology', 9);
  assert.equal(bio.length, 1);
  assert.equal(bio[0].path, 'Source/System/Grade 9/Biology.pdf');

  const bad = validateReadPdfArgs({ path: '../../etc/passwd', start_page: 1 });
  assert.equal(bad.ok, false);

  const fallback = validateReadPdfArgs(
    { start_page: 3, end_page: 5 },
    {
      id: 'Source/System/Grade 9/Biology.pdf',
      title: 'Biology',
      fileName: 'Biology.pdf',
      path: 'Source/System/Grade 9/Biology.pdf',
      grade: 'Grade 9',
      gradeNumber: 9,
    }
  );
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    assert.equal(fallback.path, 'Source/System/Grade 9/Biology.pdf');
    assert.equal(fallback.startPage, 3);
    assert.equal(fallback.endPage, 5);
  }
});

test('ToolRepetitionDetector blocks repeated identical invocations and trimToolResultText caps output', () => {
  const det = new ToolRepetitionDetector(2);
  assert.equal(det.check('read_pdf_pages', { path: 'a', start_page: 1 }), true);
  assert.equal(det.check('read_pdf_pages', { path: 'a', start_page: 1 }), true);
  assert.equal(det.check('read_pdf_pages', { path: 'a', start_page: 1 }), false);
  assert.match(trimToolResultText('x'.repeat(200), 50), /truncated 150 chars/);
});

test('runAgentTurn executes read_pdf_pages with OCR image attachment and create_markdown_note', async () => {
  const grades = getSeedCatalog();
  let step = 0;
  const capturedInlineImages: string[] = [];
  const notesEmitted: string[] = [];

  const result = await runAgentTurn(
    [],
    'Make notes from page 1 of Grade 9 Biology',
    {
      grades,
      contextBook: null,
      readPdfPages: async (path, startPage) => ({
        path,
        totalPages: 120,
        startPage,
        endPage: startPage,
        formattedText: `## Page ${startPage}\n\n(Scanned/image-based page — JPEG image attached in this turn for visual OCR reading.)`,
        ocrImages: [{ pageNum: startPage, mimeType: 'image/jpeg', data: 'b3ZlcnZpZXc=' }],
      }),
      callModel: async (payload) => {
        step += 1;
        if (step === 1) {
          return {
            text: '',
            functionCalls: [
              {
                name: 'read_pdf_pages',
                args: { path: 'Source/System/Grade 9/Biology.pdf', start_page: 1 },
              },
            ],
            modelContent: {
              role: 'model',
              parts: [
                {
                  functionCall: {
                    name: 'read_pdf_pages',
                    args: { path: 'Source/System/Grade 9/Biology.pdf', start_page: 1 },
                  },
                },
              ],
            },
          };
        }
        if (step === 2) {
          const last = payload.contents[payload.contents.length - 1];
          for (const part of last.parts) {
            if (part.inlineData) capturedInlineImages.push(part.inlineData.data);
          }
          return {
            text: '',
            functionCalls: [
              {
                name: 'create_markdown_note',
                args: {
                  title: 'Grade 9 Biology — Unit 1',
                  markdown: '# Unit 1\n\n- Biology is the study of life (Page 1).',
                  source_path: 'Source/System/Grade 9/Biology.pdf',
                  pages: '1',
                },
              },
            ],
            modelContent: null,
          };
        }
        return {
          text: 'Created study notes for Page 1 of Grade 9 Biology.',
          functionCalls: [],
          modelContent: null,
        };
      },
    },
    {
      onNote: (n) => notesEmitted.push(n.title),
    },
    new AbortController().signal
  );

  assert.deepEqual(capturedInlineImages, ['b3ZlcnZpZXc=']);
  assert.deepEqual(notesEmitted, ['Grade 9 Biology — Unit 1']);
  assert.equal(result.notes.length, 1);
  assert.match(result.text, /Page 1/);
});

test('buildSystemInternalInfo and buildSystemInstruction include selected book and active page', () => {
  const emptyInfo = buildSystemInternalInfo(null, null, false);
  assert.deepEqual(emptyInfo, {
    selectedBook: null,
    viewerOpen: false,
    currentPage: null,
    totalPages: null,
  });

  const bio = {
    id: 'Source/System/Grade 9/Biology.pdf',
    title: 'Biology',
    fileName: 'Biology.pdf',
    path: 'Source/System/Grade 9/Biology.pdf',
    grade: 'Grade 9',
    gradeNumber: 9,
  };
  const activeInfo = buildSystemInternalInfo(bio, { page: 14, totalPages: 148 }, true);
  assert.equal(activeInfo.selectedBook?.title, 'Biology');
  assert.equal(activeInfo.viewerOpen, true);
  assert.equal(activeInfo.currentPage, 14);
  assert.equal(activeInfo.totalPages, 148);

  const instruction = buildSystemInstruction(bio, { page: 14, totalPages: 148 }, true);
  assert.match(instruction, /Grade 9 — Biology/);
  assert.match(instruction, /Page 14 of 148 \(viewer open\)/);
});
