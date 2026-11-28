# Velvet (`Digital-Lib`) — Engineering Reuse & Adaptation Plan

- **Project**: Digital-Lib (Agent-First Ethiopian Grade 1–12 Digital Textbook Reader & Note Maker)
- **Target GitHub Repository**: [Nexuss-Onyx/Velvet](https://github.com/Nexuss-Onyx/Velvet)
- **Textbook Catalog Source**: [ethcocoders/Digital-Library](https://github.com/ethcocoders/Digital-Library/tree/main/Source/System)
- **Reference Agent Architecture**: [pssah4/vault-operator](https://github.com/pssah4/vault-operator) (v3.8.3, Apache-2.0)

---

## 1. Key Findings & Critical OCR Reality Check

1. **Reusable Agent & Tool Core in `vault-operator`:**
   - [`src/core/agent/AgentLoopEngine.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/AgentLoopEngine.ts), [`LoopState.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/LoopState.ts), and [`toolResultBudget.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/toolResultBudget.ts) decouple the agent loop from UI via `StreamPorts` callbacks and serializable state.
   - [`ReadDocumentTool.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/vault/ReadDocumentTool.ts), [`IngestDocumentTool.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/vault/IngestDocumentTool.ts), [`PdfMarkdownMirror.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/ingest/PdfMarkdownMirror.ts), [`OutputModeGenerator.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/ingest/OutputModeGenerator.ts), and [`skillFrontmatterParser.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/skills/skillFrontmatterParser.ts) provide clean `## Page N` page-range contracts, token/byte caps, and Markdown study-note synthesis with page-anchor citations.

2. **PDF & OCR Architecture Adjustment:**
   - [`src/core/document-parsers/parsers/PdfParser.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/document-parsers/parsers/PdfParser.ts) extracts embedded text only via `pdfjs-dist` `page.getTextContent()` (returning `"(No extractable text found — this PDF may be image-based/scanned.)"` on scanned pages) and loads the entire file buffer into RAM (`new Uint8Array(data.slice(0))`).
   - **Digital-Lib Hybrid Upgrade**: Keep `Digital-Lib`'s existing `RangeStreamTransport` (`src/engine/pdfStreamTransport.ts`) + offscreen `<canvas>` JPEG renderer (`PageExportModal` pattern) and pair it with `vault-operator`'s `start_page`/`end_page` `ReadDocumentTool` pattern:
     - **Fast path**: Extract embedded text via `page.getTextContent()` only for requested `start_page..end_page` using lazy `64 KB` HTTP `206` byte-range blocks.
     - **OCR / Scanned PDF fallback**: When extracted text density on a requested page is empty/below threshold (common in scanned textbooks), render only those pages to JPEG on the reusable `<canvas>` and route them through the server-side `/api/agent` Gemini Vision proxy (`GEMINI_API_KEY`) for accurate reading and Markdown transcription.

---

## 2. Folder & File Audit (`pssah4/vault-operator`)

### A. Keep & Adapt (~10%)

| Source in `pssah4/vault-operator` | Role | Adaptation Target in `Digital-Lib` |
|---|---|---|
| [`src/core/agent/AgentLoopEngine.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/AgentLoopEngine.ts)<br>[`LoopState.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/LoopState.ts)<br>[`splitToolBatch.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/splitToolBatch.ts)<br>[`toolResultBudget.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/agent/toolResultBudget.ts) | Multi-turn tool-calling loop, serializable conversation state, parallel-safe tool batching, aggregate result budgets (`StreamPorts`). | Strip Obsidian/multi-provider layers; implement `src/engine/agent/agentLoop.ts` backed by `/api/agent`. |
| [`src/core/tools/BaseTool.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/BaseTool.ts)<br>[`ToolRegistry.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/ToolRegistry.ts)<br>[`types.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/types.ts) | Typed JSON-schema `ToolDefinition` and registry dispatch. | Adapt into `src/engine/agent/tools.ts` with zero Obsidian `App`/`Plugin` dependencies. |
| [`src/core/tool-execution/ToolExecutionPipeline.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tool-execution/ToolExecutionPipeline.ts)<br>[`ToolRepetitionDetector.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tool-execution/ToolRepetitionDetector.ts) | Tool input validation and repetition/loop guard. | Lightweight guard inside `src/engine/agent/agentLoop.ts`. |
| [`src/core/tools/vault/ReadDocumentTool.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/vault/ReadDocumentTool.ts)<br>[`src/core/document-parsers/parsers/PdfParser.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/document-parsers/parsers/PdfParser.ts) | `start_page`/`end_page` pagination and `## Page N` Markdown text layout with page/byte limits. | Implement `src/engine/agent/pdfPageReader.ts` using HTTP `206` `RangeStreamTransport` + automatic JPEG Vision OCR fallback. |
| [`src/core/tools/vault/IngestDocumentTool.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/tools/vault/IngestDocumentTool.ts)<br>[`src/core/ingest/OutputModeGenerator.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/ingest/OutputModeGenerator.ts)<br>[`src/core/ingest/PdfMarkdownMirror.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/ingest/PdfMarkdownMirror.ts) | Structured summary + source-note Markdown generation anchored to `[[book#page=N]]` page citations without hitting output token limits. | Decouple from Obsidian `TFile`/`vault.create` into `create_markdown_note` producing copyable/downloadable `.md` notes in chat. |
| [`src/core/skills/skillFrontmatterParser.ts`](https://github.com/pssah4/vault-operator/blob/main/src/core/skills/skillFrontmatterParser.ts)<br>[`src/core/prompts/sections/`](https://github.com/pssah4/vault-operator/tree/main/src/core/prompts/sections) (`rules.ts`, `toolRules.ts`, `skillDirectory.ts`) | Frontmatter `SKILL.md` parser (`key: value`, `>`, `\|`) and concise prompt-section assembly. | Adapt into `src/engine/agent/skillParser.ts` + `builtinSkills.ts` (`textbook-qa`, `markdown-notes`, `ocr-page-reader`). |

### B. Discard (~90%)
- [`src/ui/`](https://github.com/pssah4/vault-operator/tree/main/src/ui) — Obsidian sidebar views, settings tabs, modals, diff review (~422 KB UI incompatible with minimal monochrome icon layout).
- [`src/mcp/`](https://github.com/pssah4/vault-operator/tree/main/src/mcp) & `mcp-server-worker.js` — Cloudflare/MCP bridge & relay server.
- [`src/i18n/locales/`](https://github.com/pssah4/vault-operator/tree/main/src/i18n/locales) — Multi-language Obsidian localization packs (~3 MB).
- [`src/core/office/`](https://github.com/pssah4/vault-operator/tree/main/src/core/office) & PPTX/XLSX/DOCX/Draw.io/Excalidraw parsers/generators (`Digital-Lib` serves streamed PDFs + Markdown notes).
- [`src/core/memory/`](https://github.com/pssah4/vault-operator/tree/main/src/core/memory) & [`src/core/semantic/`](https://github.com/pssah4/vault-operator/tree/main/src/core/semantic) — SQLite/vector embeddings/graphology incompatible with thin Wasmer WinterJS edge workers.
- [`src/core/sandbox/`](https://github.com/pssah4/vault-operator/tree/main/src/core/sandbox) & [`src/core/security/`](https://github.com/pssah4/vault-operator/tree/main/src/core/security) — Desktop shell execution & Electron SafeStorage.
- [`bundled-skills/`](https://github.com/pssah4/vault-operator/tree/main/bundled-skills) — Obsidian-specific bundles replaced by domain textbook/OCR/note skills.

---

## 3. Target Executable Architecture

### 1. Agent Core, Skills & Hybrid PDF/OCR Engine (`src/engine/agent/`)
- `skillParser.ts` + `builtinSkills.ts`: Frontmatter skill loader + 3 textbook skills (`textbook-qa`, `markdown-notes`, `ocr-page-reader`).
- `pdfPageReader.ts`: Opens any textbook from `src/engine/catalog.ts` via `RangeStreamTransport` (`64 KB` HTTP `206` chunks, WASM LRU cache). Extracts embedded text on `start_page..end_page`; automatically falls back to offscreen `<canvas>` JPEG rendering for scanned/image-only pages.
- `tools.ts`:
  - `search_library` — Query the 94-book Grade 1–12 catalog (`src/engine/catalog.ts`).
  - `read_pdf_pages` — Lazy page-range text + scanned-page JPEG Vision OCR reader (`start_page`, `end_page`, `force_ocr`).
  - `create_markdown_note` — Produces structured `.md` study notes with `Page N` citations, rendered cleanly with Copy and `.md` Download buttons.
- `agentLoop.ts`: Stateless tool-calling loop with repetition detector and tool-result budget caps.

### 2. Server-Side AI Proxy (Node + Wasmer WinterJS Compatible)
- `server.ts` (`POST /api/agent`): Server-side Gemini proxy reading `process.env.GEMINI_API_KEY` (no client-side keys or key-entry UI).
- `edge/edge-worker.mjs` (`POST /api/agent`): Equivalent WinterJS Web `fetch` Gemini proxy so edge deployments on Wasmer remain self-contained.

### 3. Minimal Monochrome Agent-First UI (`src/components/` & `src/App.tsx`)
- **Empty State (`selectedBook === null`)**: `<main>` displays a centered, minimal monochrome **AI Chat Window** (`src/components/AgentChat.tsx`) with clean Markdown message/note rendering and minimal icons only.
- **Book View (`selectedBook !== null`)**: Clicking any textbook in the left Grade 1–12 sidebar (`SidebarTree`) switches `<main>` to `PdfViewer` (preserving 10-page initial stream, scroll lazy-loading, and camera JPEG-to-ZIP export).
- **Minimal `X` Close Icon**: Toolbar includes a minimal `X` icon button that closes the PDF view and returns `<main>` to the AI Chat Window (preserving conversation history and active-book context for asking questions and generating Markdown study notes).

### 4. Verification Checklist
- Unit tests via `node:test` (`npx --yes tsx --test`) for `skillParser`, `agentLoop` repetition/budget guards, `tools`, and `pdfPageReader`.
- `npm run lint` (`tsc --noEmit`) + `npm run build` + `node scripts/pack-edge.mjs`.
- Live headless Playwright browser verification of centered AI chat empty state, Grade 1–12 sidebar PDF streaming, and `X` close transition back to the AI agent window.
