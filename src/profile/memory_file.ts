export const MEMORY_BEGIN_MARKER = "<!-- PERSONA-SKILL:MEMORY:BEGIN -->";
export const MEMORY_END_MARKER = "<!-- PERSONA-SKILL:MEMORY:END -->";

function findManagedBlockRange(content: string): { start: number; end: number } | undefined {
  const beginIndex = content.indexOf(MEMORY_BEGIN_MARKER);
  if (beginIndex === -1) return undefined;
  const searchFrom = beginIndex + MEMORY_BEGIN_MARKER.length;
  const endIndex = content.indexOf(MEMORY_END_MARKER, searchFrom);
  if (endIndex === -1) return undefined;
  const nestedBegin = content.indexOf(MEMORY_BEGIN_MARKER, searchFrom);
  if (nestedBegin !== -1 && nestedBegin < endIndex) return undefined;
  return { start: beginIndex, end: endIndex + MEMORY_END_MARKER.length };
}

export function extractMemoryManagedBlock(content: string): string | undefined {
  const range = findManagedBlockRange(content);
  return range ? content.slice(range.start, range.end) : undefined;
}

function normalizeDraftManagedBlock(draftMemoryText: string): string {
  const normalized = draftMemoryText.replace(/\r\n/g, "\n");
  const extracted = extractMemoryManagedBlock(normalized);
  if (extracted !== undefined) return extracted;
  const body = normalized.trim();
  return body
    ? `${MEMORY_BEGIN_MARKER}\n${body}\n${MEMORY_END_MARKER}`
    : `${MEMORY_BEGIN_MARKER}\n${MEMORY_END_MARKER}`;
}

export function patchMemoryManagedBlock(existingContent: string, draftMemoryText: string): string {
  const managedBlock = normalizeDraftManagedBlock(draftMemoryText);
  if (existingContent.trim() === "") {
    return `${managedBlock}\n`;
  }
  const range = findManagedBlockRange(existingContent);
  if (range) {
    const before = existingContent.slice(0, range.start);
    const after = existingContent.slice(range.end);
    return after === "" ? `${before}${managedBlock}\n` : `${before}${managedBlock}${after}`;
  }
  return `${managedBlock}\n\n${existingContent}`;
}
