import { ParsedSkill, parseSkillMarkdown } from './skillParser';

const RAW_BUILTIN_SKILLS = [
  `---
name: textbook-qa
description: >
  Answer student and researcher questions strictly from Ethiopian Grade 1-12
  textbook PDFs using catalog search and page-range reading.
triggers: textbook, grade, chapter, exercise, explain, page
---
1. If the exact textbook path is unknown, call \`search_library\` first.
2. Call \`read_pdf_pages\` on small page ranges (1-5 pages per call) rather than guessing contents.
3. Always cite exact page numbers (e.g., Page 12) for definitions, formulas, and exercises.
4. Keep answers clear, direct, and grounded strictly in observed textbook content.`,

  `---
name: ocr-page-reader
description: >
  Read scanned or image-based textbook pages via hybrid embedded-text and
  visual OCR page rendering.
triggers: ocr, scan, scanned, image, transcribe, formula, diagram
---
1. When \`read_pdf_pages\` returns rendered page images for scanned pages, inspect every image carefully.
2. Transcribe headings, Amharic/English prose, equations, tables, and diagram labels faithfully.
3. Pass \`force_ocr: true\` to \`read_pdf_pages\` if embedded text appears garbled or incomplete.`,

  `---
name: markdown-notes
description: >
  Synthesize structured Markdown study notes from textbook pages with clear
  headings, key concepts, formulas, and page citations.
triggers: note, notes, markdown, summarize, summary, outline, study guide
---
1. Read the relevant textbook pages first using \`read_pdf_pages\`.
2. Call \`create_markdown_note\` with clean, well-structured Markdown:
   - \`# Title\`
   - \`## Key Concepts\`
   - \`## Definitions & Formulas\`
   - \`## Summary & Review\`
3. Cite source pages inline (e.g., \`(Page 14)\`) so the student can verify each point in the PDF.`,
];

export const BUILTIN_SKILLS: ParsedSkill[] = RAW_BUILTIN_SKILLS.map((raw) =>
  parseSkillMarkdown(raw)
).filter((s): s is ParsedSkill => s !== null);
