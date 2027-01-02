export const MEMORY_BEGIN_MARKER = "<!-- PERSONA-SKILL:MEMORY:BEGIN -->";
export const MEMORY_END_MARKER = "<!-- PERSONA-SKILL:MEMORY:END -->";

function findManagedBlockRange(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(MEMORY_BEGIN_MARKER);
  const last = content.indexOf(MEMORY_END_MARKER);
  if (start === -1 && last === -1) return;
  const end = last + MEMORY_END_MARKER.length;
  if (start < 0 || last < start || content.lastIndexOf(MEMORY_BEGIN_MARKER) !== start ||
      content.lastIndexOf(MEMORY_END_MARKER) !== last ||
      (start > 0 && content[start - 1] !== "\n" && !(start === 1 && content[0] === "\uFEFF")) ||
      (end < content.length && !content.startsWith("\n", end) && !content.startsWith("\r\n", end))) {
    throw new Error("Ambiguous legacy memory block");
  }
  return { start, end };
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
  if (existingContent === "") {
    return `${managedBlock}\n`;
  }
  const range = findManagedBlockRange(existingContent);
  if (range) {
    const before = existingContent.slice(0, range.start);
    const after = existingContent.slice(range.end);
    return after === "" ? `${before}${managedBlock}\n` : `${before}${managedBlock}${after}`;
  }
  const bom = existingContent.startsWith("\uFEFF") ? "\uFEFF" : "";
  return bom + managedBlock + "\n\n" + existingContent.slice(bom.length);
}
