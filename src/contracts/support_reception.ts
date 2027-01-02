// Object insertion order is the interview order and the tool schema's field order.
export const SUPPORT_MODE_VALUES = {
  expressiveness: ["low", "medium", "high"],
  pacing: ["slow", "medium", "fast"],
  closeness_preference: ["reserved", "respectful", "proactive"],
  emotional_intensity_tolerance: ["low", "medium", "high"],
  first_need_when_distressed: ["emotion_first", "clarity_first", "mixed"],
} as const;

export type SupportReceptionMode = {
  [K in keyof typeof SUPPORT_MODE_VALUES]: (typeof SUPPORT_MODE_VALUES)[K][number];
};

export const SUPPORT_MODE_ORDER = Object.keys(SUPPORT_MODE_VALUES) as (keyof SupportReceptionMode)[];

// Bound synchronous prompt-time I/O. The writer must not produce an unreadable projection.
export const MAX_USER_MD_BYTES = 256 * 1024;

export function isSupportValue<K extends keyof SupportReceptionMode>(
  field: K,
  value: unknown,
): value is SupportReceptionMode[K] {
  return SUPPORT_MODE_VALUES[field].some((option) => option === value);
}

export function parseClosenessPreference(value: unknown): SupportReceptionMode["closeness_preference"] | undefined {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  return isSupportValue("closeness_preference", normalized) ? normalized : undefined;
}

export function nextMissingSupportField(
  changes: Partial<Record<keyof SupportReceptionMode, string | null>>,
): keyof SupportReceptionMode | null {
  for (const field of SUPPORT_MODE_ORDER) {
    if (changes[field] === undefined) return field;
  }
  return null;
}

type SupportDiagnostic = "absent" | "multiple_blocks" | "invalid_version" | "no_fields"
  | "duplicate_field" | "invalid_field" | "noncanonical" | "ok";

export interface SupportBlock {
  preferences: Partial<SupportReceptionMode>;
  diagnostic: SupportDiagnostic;
}

// A hidden line still ends a list. Never join real fields across examples or comments.
export interface DocumentLine {
  raw: string;
  visible: string;
  start: number;
  end: number;
  eol: string;
}

export function scanLines(text: string): DocumentLine[] {
  let start = text.startsWith("\uFEFF") ? 1 : 0;
  const result: DocumentLine[] = [];
  let fence = "";
  let comment = false;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline + 1;
    const width = newline < 0 ? 0 : text[newline - 1] === "\r" ? 2 : 1;
    const line = text.slice(start, end - width);
    let visible = line;
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      visible = "";
    } else if (!comment && marker) {
      fence = marker;
      visible = "";
    } else if (comment || line.includes("<!--")) {
      const hidden = comment || line.trimStart().startsWith("<!--");
      for (const token of line.matchAll(/<!--|-->/g)) comment = token[0] === "<!--";
      // A comment after a scalar does not make an invalid field or version disappear.
      if (hidden) visible = "";
    }
    result.push({ raw: line, visible, start, end, eol: text.slice(end - width, end) });
    start = end;
  }
  return result;
}

function normalizedToken(token: string): string {
  return /^[\t\x20-\x7e]+$/.test(token) ? token.trim().toLowerCase() : "";
}

/** OpenClaw's v1 USER.md binding. Only known enums and fixed diagnostics leave this parser. */
export function parseSupportReceptionBlock(text: string): SupportBlock {
  return scanSupport(scanLines(text)).result;
}

export function scanSupport(lines: DocumentLine[]) {
  const spans = new Map<string, DocumentLine[]>();
  const remember = (key: string, line: DocumentLine) => spans.set(key, [...spans.get(key) ?? [], line]);
  const finish = (result: SupportBlock) => ({ result, spans });
  const preferences: Partial<SupportReceptionMode> = {};
  const seen = new Set<string>();
  let found = false;
  let active = false;
  let invalidVersion = false;
  let duplicate = false;
  let invalid = false;
  let legacy = false;
  for (const row of lines) {
    const line = row.visible;
    if (/^-[ \t]+Support reception mode[ \t]*:[ \t]*$/i.test(line)) {
      remember('$header', row);
      if (found) return finish({ preferences: {}, diagnostic: "multiple_blocks" });
      found = active = true;
      legacy = line !== "- Support reception mode:";
      continue;
    }
    if (!active) continue;
    const child = /^[ \t]+-[ \t]+([^ \t:][^:]*):(.*)$/.exec(line);
    if (!child) {
      active = false;
      continue;
    }
    const key = normalizedToken(child[1]);
    if (key !== "version" && !Object.hasOwn(SUPPORT_MODE_VALUES, key)) continue;
    remember(key, row);
    const value = normalizedToken(child[2]);
    if (line !== `  - ${key}: ${value}`) legacy = true;
    if (key === "version") {
      if (seen.has(key) || value !== "1") invalidVersion = true;
    } else {
      const field = key as keyof SupportReceptionMode;
      if (seen.has(field)) {
        delete preferences[field];
        duplicate = true;
      } else if (isSupportValue(field, value)) {
        Object.assign(preferences, { [field]: value });
      } else {
        invalid = true;
      }
    }
    seen.add(key);
  }
  if (!found) return finish({ preferences, diagnostic: "absent" });
  if (invalidVersion) return finish({ preferences: {}, diagnostic: "invalid_version" });
  if (duplicate) return finish({ preferences, diagnostic: "duplicate_field" });
  if (invalid) return finish({ preferences, diagnostic: "invalid_field" });
  if (!Object.keys(preferences).length) return finish({ preferences, diagnostic: "no_fields" });
  return finish({ preferences, diagnostic: legacy ? "noncanonical" : "ok" });
}
