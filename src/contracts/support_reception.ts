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
  mode: Partial<SupportReceptionMode>,
): keyof SupportReceptionMode | null {
  for (const field of SUPPORT_MODE_ORDER) {
    if (!mode[field]) return field;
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
function* visibleLines(text: string): Generator<string> {
  let fence = "";
  let comment = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      yield "";
    } else if (!comment && marker) {
      fence = marker;
      yield "";
    } else if (comment || line.includes("<!--")) {
      const hidden = comment || line.trimStart().startsWith("<!--");
      for (const token of line.matchAll(/<!--|-->/g)) comment = token[0] === "<!--";
      // A comment after a scalar does not make an invalid field or version disappear.
      yield hidden ? "" : line;
    } else {
      yield line;
    }
  }
}

function normalizedToken(token: string): string {
  return /^[\t\x20-\x7e]+$/.test(token) ? token.trim().toLowerCase() : "";
}

/** OpenClaw's v1 USER.md binding. Only known enums and fixed diagnostics leave this parser. */
export function parseSupportReceptionBlock(text: string): SupportBlock {
  const preferences: Partial<SupportReceptionMode> = {};
  const seen = new Set<string>();
  let found = false;
  let active = false;
  let invalidVersion = false;
  let duplicate = false;
  let invalid = false;
  let legacy = false;
  for (const line of visibleLines(text)) {
    if (/^-[ \t]+Support reception mode[ \t]*:[ \t]*$/i.test(line)) {
      if (found) return { preferences: {}, diagnostic: "multiple_blocks" };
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
  if (!found) return { preferences, diagnostic: "absent" };
  if (invalidVersion) return { preferences: {}, diagnostic: "invalid_version" };
  if (duplicate) return { preferences, diagnostic: "duplicate_field" };
  if (invalid) return { preferences, diagnostic: "invalid_field" };
  if (!Object.keys(preferences).length) return { preferences, diagnostic: "no_fields" };
  return { preferences, diagnostic: legacy ? "noncanonical" : "ok" };
}
