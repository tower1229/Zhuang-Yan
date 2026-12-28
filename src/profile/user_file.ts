import { MAX_USER_MD_BYTES } from "../contracts/support_reception";

const USER_SCALAR_FIELDS = [
  ["name", "Name"],
  ["call_them", "What to call them"],
  ["pronouns", "Pronouns"],
  ["timezone", "Timezone"],
] as const;

type UserScalarField = (typeof USER_SCALAR_FIELDS)[number];
type UserScalarKey = UserScalarField[0];

export interface UserScalarFields {
  name?: string;
  call_them?: string;
  pronouns?: string;
  timezone?: string;
}

const SCALAR_KEY_BY_LABEL = new Map<string, UserScalarKey>(
  USER_SCALAR_FIELDS.map(([key, label]) => [label.toLowerCase(), key]),
);

const LEGACY_USER_HEADING_RE = /^# USER\.md - About Your Human$/u;
const SUPPORT_BLOCK_HEADER_RE = /^(?:[-*][ \t]+)(?:\*{1,2})?Support reception mode\*{0,2}:\*{0,2}[ \t]*$/i;
const NOTES_BLOCK_HEADER_RE = /^(?:[-*][ \t]+)(?:\*{1,2})?Notes\*{0,2}:\*{0,2}(.*)$/i;
const INDENTED_CHILD_RE = /^[ \t]+\S/;

function parseTopLevelScalarLine(line: string): { key: UserScalarKey; value: string } | null {
  if (/^[ \t]/.test(line)) return null;
  const match = line
    .trim()
    .match(/^(?:[-*]\s+)(?:\*{1,2})?([A-Za-z][A-Za-z0-9_ ]*?)\*{0,2}:\*{0,2}\s*(.*)$/);
  if (!match) return null;
  const key = SCALAR_KEY_BY_LABEL.get(match[1].trim().toLowerCase());
  return key ? { key, value: match[2].trim() } : null;
}

function splitNormalizedLines(content: string): string[] {
  if (!content) return [];
  return content.replace(/\r\n/g, "\n").split("\n");
}

function collectBlockAt(lines: string[], startIndex: number): { block: string[]; nextIndex: number } {
  const block = [lines[startIndex]];
  let i = startIndex + 1;
  while (i < lines.length && INDENTED_CHILD_RE.test(lines[i])) {
    block.push(lines[i]);
    i++;
  }
  return { block, nextIndex: i };
}

function extractSupportReceptionBlockLines(content: string): string[] | undefined {
  const lines = splitNormalizedLines(content);
  for (let i = 0; i < lines.length; i++) {
    if (!/^[ \t]/.test(lines[i]) && SUPPORT_BLOCK_HEADER_RE.test(lines[i].trimEnd())) {
      const { block } = collectBlockAt(lines, i);
      return block.map((line) => line.trimEnd());
    }
  }
  return undefined;
}

function extractUserNotesLines(content: string): string[] | undefined {
  const lines = splitNormalizedLines(content);
  for (let i = 0; i < lines.length; i++) {
    if (!/^[ \t]/.test(lines[i]) && NOTES_BLOCK_HEADER_RE.test(lines[i])) {
      return collectBlockAt(lines, i).block;
    }
  }
  return undefined;
}

function normalizeNoteKey(line: string): string {
  return line.trim().replace(/^[-*]\s+/, "").trim();
}

function mergeNotesBlocks(existingBlock: string[], draftBlock: string[]): string[] {
  const merged = [...existingBlock];
  const seen = new Set<string>(
    existingBlock
      .slice(1)
      .map((line) => normalizeNoteKey(line))
      .filter(Boolean),
  );
  const existingInline = NOTES_BLOCK_HEADER_RE.exec(existingBlock[0])?.[1]?.trim();
  const existingInlineKey = existingInline ? normalizeNoteKey(existingInline) : "";
  if (existingInlineKey) seen.add(existingInlineKey);

  const draftInline = NOTES_BLOCK_HEADER_RE.exec(draftBlock[0])?.[1]?.trim();
  const draftInlineKey = draftInline ? normalizeNoteKey(draftInline) : "";
  if (draftInlineKey && !seen.has(draftInlineKey)) {
    seen.add(draftInlineKey);
    merged.push(`  - ${draftInlineKey}`);
  }
  for (const child of draftBlock.slice(1)) {
    const key = normalizeNoteKey(child);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(child);
  }
  return merged;
}

export function extractUserNotes(content: string): string | undefined {
  const lines = extractUserNotesLines(content);
  return lines ? lines.join("\n") : undefined;
}

export function extractUserScalarFields(content: string): UserScalarFields {
  const fields: UserScalarFields = {};
  const seen = new Set<UserScalarKey>();
  for (const line of splitNormalizedLines(content)) {
    const parsed = parseTopLevelScalarLine(line);
    if (!parsed || seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    if (parsed.value) fields[parsed.key] = parsed.value;
  }
  return fields;
}

export function extractUserManagedDigestInput(content: string): string {
  const scalars = extractUserScalarFields(content);
  const supportBlock = extractSupportReceptionBlockLines(content);
  return JSON.stringify({
    scalars,
    support_reception_mode: supportBlock ?? null,
  });
}

export function patchUserManagedFields(existingContent: string, draftUserText: string): string {
  const draftScalars = extractUserScalarFields(draftUserText);
  const draftSupportBlock = extractSupportReceptionBlockLines(draftUserText);
  const draftNotesBlock = extractUserNotesLines(draftUserText);

  const managedLines: string[] = USER_SCALAR_FIELDS.map(([key, label]) => {
    const value = draftScalars[key] ?? "";
    if (/[\r\n]/.test(value)) throw new Error(`Invalid multiline user field: ${key}`);
    return `- ${label}: ${value.trim()}`.trimEnd();
  });
  if (draftSupportBlock) {
    managedLines.push(...draftSupportBlock);
  }

  const existingLines = splitNormalizedLines(existingContent);
  // Drop trailing empty line caused by final \n so we do not double-count EOF newlines.
  if (existingLines.length > 0 && existingLines[existingLines.length - 1] === "") {
    existingLines.pop();
  }

  const preserved: string[] = [];
  let hasExistingNotes = false;
  let skipNextBlankAfterHeading = false;

  for (let i = 0; i < existingLines.length; i++) {
    const line = existingLines[i];
    if (LEGACY_USER_HEADING_RE.test(line.trim())) {
      skipNextBlankAfterHeading = true;
      continue;
    }
    if (skipNextBlankAfterHeading) {
      skipNextBlankAfterHeading = false;
      if (line.trim() === "") continue;
    }
    if (parseTopLevelScalarLine(line)) {
      continue;
    }
    if (!/^[ \t]/.test(line) && SUPPORT_BLOCK_HEADER_RE.test(line.trimEnd())) {
      const { nextIndex } = collectBlockAt(existingLines, i);
      i = nextIndex - 1;
      continue;
    }
    if (!/^[ \t]/.test(line) && NOTES_BLOCK_HEADER_RE.test(line)) {
      const { block, nextIndex } = collectBlockAt(existingLines, i);
      if (!hasExistingNotes) {
        hasExistingNotes = true;
        preserved.push(...(draftNotesBlock ? mergeNotesBlocks(block, draftNotesBlock) : block));
      } else {
        preserved.push(...block);
      }
      i = nextIndex - 1;
      continue;
    }
    preserved.push(line);
  }

  while (preserved.length > 0 && preserved[0].trim() === "") {
    preserved.shift();
  }

  const output: string[] = [...managedLines];
  if (!hasExistingNotes && draftNotesBlock) {
    output.push(...draftNotesBlock);
  }
  if (preserved.length > 0 && /^#{1,6}\s/.test(preserved[0])) {
    output.push("");
  }
  output.push(...preserved);

  while (output.length > 0 && output[output.length - 1] === "") {
    output.pop();
  }
  const result = `${output.join("\n")}\n`;
  if (Buffer.byteLength(result, "utf8") > MAX_USER_MD_BYTES) {
    throw new Error("USER.md exceeds the 256 KiB preference reader limit after preserving existing notes");
  }
  return result;
}
