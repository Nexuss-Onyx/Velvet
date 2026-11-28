export type PageSelectionResult =
  | { ok: true; pages: number[] }
  | { ok: false; error: string };

/**
 * Parses a page selection expression supporting single pages, ranges, and mixed forms:
 * e.g. "1-5", "1,2,5,9", "11,17,29-50,70".
 * Rejects malformed tokens, inverted ranges, and out-of-bounds page numbers.
 */
export function parsePageSelection(input: string, maxPages: number): PageSelectionResult {
  if (!Number.isInteger(maxPages) || maxPages <= 0) {
    return { ok: false, error: 'Invalid document page count' };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty selection' };
  }

  const rawTokens = trimmed.split(',');
  const pageSet = new Set<number>();

  for (const rawToken of rawTokens) {
    const token = rawToken.trim();
    if (!token) {
      return { ok: false, error: 'Empty token in selection' };
    }

    if (token.includes('-')) {
      const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
      if (!rangeMatch) {
        return { ok: false, error: `Invalid range: ${token}` };
      }
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (start < 1 || end > maxPages || start > end) {
        return { ok: false, error: `Out of bounds range: ${token}` };
      }
      for (let p = start; p <= end; p++) {
        pageSet.add(p);
      }
    } else {
      if (!/^\d+$/.test(token)) {
        return { ok: false, error: `Invalid page: ${token}` };
      }
      const page = Number.parseInt(token, 10);
      if (page < 1 || page > maxPages) {
        return { ok: false, error: `Out of bounds page: ${token}` };
      }
      pageSet.add(page);
    }
  }

  if (pageSet.size === 0) {
    return { ok: false, error: 'No pages selected' };
  }

  return {
    ok: true,
    pages: Array.from(pageSet).sort((a, b) => a - b),
  };
}
