import { scanLines, type DocumentLine } from "../contracts/support_reception";

export type Label = readonly [key: string, label: string];

export function checkScalar(value: string): string {
  if (!value.trim() || /[\p{Cc}\p{Zl}\p{Zp}]|<!--|-->/u.test(value) || Buffer.from(value).toString("utf8") !== value) {
    throw new Error("Expected a nonempty single-line scalar without control characters or comment delimiters");
  }
  return value.trim();
}

export function parseDocument<K extends string>(
  text: string, labels: ReadonlyMap<string, K>, bareLabels = false,
) {
  const lines = scanLines(text);
  const fields = new Map<K, { row: DocumentLine; value: string }>();
  const duplicates = new Set<K>();
  for (const row of lines) {
    const m = /^([-*][ \t]+)?\*{0,2}([A-Za-z][A-Za-z0-9_ ]*?)\*{0,2}[ \t]*:\*{0,2}[ \t]*(.*)$/.exec(row.visible);
    if (!m || (!m[1] && !bareLabels)) continue;
    const key = labels.get(m[2].toLowerCase());
    if (!key) continue;
    if (fields.has(key)) duplicates.add(key);
    else fields.set(key, { row, value: m[3].trim() });
  }
  return { lines, fields, duplicates };
}

/** Apply disjoint edits to original offsets. No normalization of unowned bytes. */
export class Edits {
  private readonly edits: { start: number; end: number; text: string }[] = [];
  private readonly eol: string;
  constructor(private readonly source: string) {
    this.eol = source.includes("\r\n") ? "\r\n" : "\n";
  }

  replace(row: DocumentLine, content: string | null) {
    if (row.raw.includes("<!--") || row.raw.includes("-->")) throw new Error("Ambiguous inline comment");
    this.edits.push({ start: row.start, end: row.end, text: content === null ? "" : content + row.eol });
  }

  insert(lines: string[], after?: DocumentLine) {
    if (!lines.length) return;
    // Missing fields go before the document so an unclosed example cannot capture them.
    const start = after?.end ?? (this.source.startsWith("\uFEFF") ? 1 : 0);
    const prefix = after && !after.eol ? this.eol : "";
    this.edits.push({ start, end: start, text: prefix + lines.join(this.eol) + this.eol });
  }

  finish() {
    let pos = 0;
    let result = "";
    for (const edit of this.edits.sort((a,b) => a.start - b.start || a.end - b.end)) {
      if (edit.start < pos) throw new Error("Overlapping managed fields");
      result += this.source.slice(pos, edit.start) + edit.text;
      pos = edit.end;
    }
    return result + this.source.slice(pos);
  }
}
