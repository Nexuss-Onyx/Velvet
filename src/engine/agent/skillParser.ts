export interface ParsedSkill {
  name: string;
  description: string;
  triggers: string[];
  body: string;
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Adapted from pssah4/vault-operator `skillFrontmatterParser.ts`.
 * Splits a SKILL.md document into YAML frontmatter + Markdown body with
 * CRLF/BOM normalization and block-scalar (`>` / `|`) support.
 */
export function parseSkillMarkdown(rawInput: string): ParsedSkill | null {
  const raw = rawInput.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = raw.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/);
  if (!match) return null;

  const frontmatterBlock = match[1];
  const body = (match[2] ?? '').trim();
  const lines = frontmatterBlock.split('\n');
  const fields: Record<string, string> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }

    const key = kv[1];
    const rest = kv[2].trim();

    if (rest === '>' || rest === '|') {
      const mode = rest;
      const blockLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (/^[A-Za-z0-9_-]+:/.test(nextLine)) break;
        blockLines.push(nextLine.replace(/^[ \t]{2}/, ''));
        i += 1;
      }
      const joined =
        mode === '>'
          ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
          : blockLines.join('\n').trim();
      fields[key] = joined;
      continue;
    }

    fields[key] = stripOuterQuotes(rest);
    i += 1;
  }

  const name = fields.name?.trim();
  if (!name) return null;

  const triggers = (fields.triggers ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    name,
    description: fields.description?.trim() ?? '',
    triggers,
    body,
  };
}

export function buildSkillPromptSection(skills: ParsedSkill[]): string {
  if (skills.length === 0) return '';
  return skills
    .map((skill) => `### Skill: ${skill.name}\n${skill.description}\n\n${skill.body}`)
    .join('\n\n---\n\n');
}
