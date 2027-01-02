import { validateWorldRhythmConstraints } from "../contracts/rhythm";
import type { WorldRhythmConstraints } from "../types/persona_contract";

export const REQUIRED_PROFILE_SECTIONS = [
  "meta",
  "identity",
  "soul",
  "stable_memory",
  "daily_rhythm_tendencies",
  "appearance_tendencies",
  "scene_anchors",
  "constraint_rules",
] as const;

export type SupportedProfileSection = (typeof REQUIRED_PROFILE_SECTIONS)[number];

const SECTION_NAME_MAP: Record<string, SupportedProfileSection | undefined> = {
  meta: "meta",
  identity: "identity",
  soul: "soul",
  "stable memory": "stable_memory",
  "daily rhythm tendencies": "daily_rhythm_tendencies",
  "appearance tendencies": "appearance_tendencies",
  "scene anchors": "scene_anchors",
  "constraint rules": "constraint_rules",
};

export type StructuredSectionValue = string | string[];
export type StructuredSection = Record<string, StructuredSectionValue>;

export interface ParsedPersonaProfile {
  found: boolean;
  raw_text: string;
  sections: Partial<Record<SupportedProfileSection, StructuredSection>>;
  parse_warnings: string[];
  raw_world_rhythm_constraints?: string;
  has_legacy_constraint_headings: boolean;
}

function normalizeEntryKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "_");
}

function parseInlineValue(raw: string): StructuredSectionValue {
  const trimmed = raw.trim();
  const arrayMatch = trimmed.match(/^\[(.*)\]$/);
  if (!arrayMatch) return trimmed;
  return arrayMatch[1]
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseYamlBlock(
  sectionName: SupportedProfileSection,
  lines: string[],
  warnings: string[],
): StructuredSection {
  const entries: StructuredSection = Object.create(null);
  let blockKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    if (!line.trim()) continue;

    if (sectionName === "daily_rhythm_tendencies" && blockKey === "world_rhythm_constraints" &&
        /^\s{2,}/.test(line)) {
      const prior = entries[blockKey];
      entries[blockKey] = typeof prior === "string" ? prior + "\n" + line.trim() : line.trim();
      continue;
    }
    const listMatch = line.match(/^\s{2,}-\s+(\S.*)$/);
    if (listMatch && blockKey) {
      const existing = entries[blockKey];
      const current = Array.isArray(existing) ? existing : [];
      current.push(listMatch[1].trim());
      entries[blockKey] = current;
      continue;
    }

    const scalarMatch = line.match(/^([A-Za-z0-9_ -]+):(.*)$/);
    if (!scalarMatch) {
      warnings.push(`Ignored malformed YAML line in section "${sectionName}"`);
      blockKey = null;
      continue;
    }

    const key = normalizeEntryKey(scalarMatch[1]);
    if (Object.hasOwn(entries, key)) warnings.push("Duplicate key in " + sectionName);
    const rawValue = scalarMatch[2];
    if (!rawValue.trim()) {
      entries[key] = [];
      blockKey = key;
      continue;
    }
    entries[key] = parseInlineValue(rawValue);
    blockKey = null;
  }

  return entries;
}

function parseRhythmInput(trimmed: string): unknown {
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      // A legacy indented block may be wrapped in braces.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }

  const candidate: Record<string, unknown> = {};
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    const cleaned = line.trim();
    if (!cleaned) continue;
    const match = cleaned.match(/^([a-z_]+)\s*:\s*(.+)$/);
    if (!match) continue;
    const key = match[1];
    const valueText = match[2].trim();
    const jsonish = valueText
      .replace(/'/g, '"')
      .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)(\s*:)/g, '$1"$2"$3');
    try {
      candidate[key] = JSON.parse(jsonish);
    } catch {
      return undefined;
    }
  }

  return candidate;
}

/**
 * Parses either single-line JSON or indented YAML-like `world_rhythm_constraints` blocks, e.g.:
 *   sleep: { start: '01:00', end: '09:00' }
 *   or {"sleep":{"start":"01:00","end":"09:00"}}
 */
export function parseWorldRhythmConstraintsText(raw: string): WorldRhythmConstraints | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const checked = validateWorldRhythmConstraints(parseRhythmInput(trimmed));
  return checked.ok ? checked.normalized : undefined;
}

function parseStructuredSection(
  sectionName: SupportedProfileSection,
  lines: string[],
  warnings: string[],
): { entries: StructuredSection; rawWorldRhythm?: string; hasLegacyConstraintHeadings: boolean } {
  const entries: StructuredSection = Object.create(null);
  let pendingListKey: string | null = null;
  let collectingWorldRhythm = false;
  const worldRhythmLines: string[] = [];
  let activeFenceLines: string[] | null = null;
  let hasLegacyConstraintHeadings = false;

  for (const line of lines) {
    if (sectionName === "constraint_rules" && /^###\s+(must|should|avoid)\b/i.test(line.trim())) {
      hasLegacyConstraintHeadings = true;
    }

    if (/^```/.test(line.trim())) {
      if (activeFenceLines) {
        const parsedBlock = parseYamlBlock(sectionName, activeFenceLines, warnings);
        for (const [key, value] of Object.entries(parsedBlock)) {
          if (Object.hasOwn(entries, key)) warnings.push("Duplicate key in " + sectionName);
          else entries[key] = value;
        }
        activeFenceLines = null;
      } else {
        activeFenceLines = [];
      }
      pendingListKey = null;
      collectingWorldRhythm = false;
      continue;
    }
    if (activeFenceLines) {
      activeFenceLines.push(line);
      continue;
    }

    if (!line.trim()) continue;

    // Parse indentation and the list marker before the field so long spacing is consumed once.
    const item = line.match(/^\s*[-*]\s+(\S.*)$/)?.[1];
    const indented = /^\s{2,}/.test(line);
    if (collectingWorldRhythm && indented && !item) {
      worldRhythmLines.push(line.trim());
      continue;
    }
    collectingWorldRhythm = false;

    if (pendingListKey && indented && item) {
      const existing = entries[pendingListKey];
      const current = Array.isArray(existing) ? existing : [];
      current.push(item.trim());
      entries[pendingListKey] = current;
      continue;
    }
    if (indented && item) {
      warnings.push(`Ignored malformed line in section "${sectionName}"`);
      continue;
    }

    const bulletMatch = item?.match(/^\*{0,2}([^:*]+?)\*{0,2}:\*{0,2}(.*)$/);
    if (!bulletMatch) {
      warnings.push(`Ignored malformed line in section "${sectionName}"`);
      pendingListKey = null;
      continue;
    }

    const key = normalizeEntryKey(bulletMatch[1].trim());
    if (Object.hasOwn(entries, key)) warnings.push("Duplicate key in " + sectionName);
    const rawValue = bulletMatch[2];
    if (sectionName === "daily_rhythm_tendencies" && key === "world_rhythm_constraints") {
      if (rawValue.trim()) {
        entries[key] = rawValue.trim();
        worldRhythmLines.push(rawValue.trim());
      } else {
        collectingWorldRhythm = true;
      }
      pendingListKey = null;
      continue;
    }

    if (!rawValue.trim()) {
      entries[key] = [];
      pendingListKey = key;
      continue;
    }

    entries[key] = parseInlineValue(rawValue);
    pendingListKey = null;
  }

  const rawWorldRhythm =
    worldRhythmLines.length > 0 ? worldRhythmLines.join("\n") : undefined;
  if (rawWorldRhythm && !entries.world_rhythm_constraints) {
    entries.world_rhythm_constraints = rawWorldRhythm;
  }

  return { entries, rawWorldRhythm, hasLegacyConstraintHeadings };
}

// Comments can disable whole declarations or follow a value. Never join fragments
// across a comment: that could manufacture a key, heading or value the author hid.
function activeProfileLines(text: string): string[] | undefined {
  const lines = text.split(/\r\n?|\n/);
  let hidden = false;
  for (const [index, line] of lines.entries()) {
    if (!hidden && !line.includes("<!--") && !line.includes("-->")) continue;
    const parts = line.split(/(<!--|-->)/);
    lines[index] = hidden ? "" : parts[0]!;
    for (let i = 1; i < parts.length; i += 2) {
      const opening = parts[i] === "<!--";
      if (opening === hidden || (!opening && parts[i + 1]!.trim())) return;
      hidden = opening;
    }
  }
  return hidden ? undefined : lines;
}

export function parsePersonaProfileMarkdown(rawText: string): ParsedPersonaProfile {
  const lines = activeProfileLines(rawText.trim());
  if (!lines?.some(line => line.trim())) {
    return {
      found: false,
      raw_text: "",
      sections: {},
      parse_warnings: lines ? [] : ["Ambiguous profile comment"],
      has_legacy_constraint_headings: false,
    };
  }

  const sections: Partial<Record<SupportedProfileSection, StructuredSection>> = {};
  const warnings: string[] = [];
  let currentSection: SupportedProfileSection | undefined;
  let buffer: string[] = [];
  let rawWorldRhythm: string | undefined;
  let hasLegacyConstraintHeadings = false;

  const flushCurrentSection = () => {
    if (!currentSection) return;
    const parsed = parseStructuredSection(currentSection, buffer, warnings);
    if (Object.hasOwn(sections, currentSection)) warnings.push("Duplicate section " + currentSection);
    sections[currentSection] = parsed.entries;
    if (parsed.rawWorldRhythm) rawWorldRhythm = parsed.rawWorldRhythm;
    if (parsed.hasLegacyConstraintHeadings) hasLegacyConstraintHeadings = true;
    buffer = [];
  };

  for (const line of lines) {
    const sectionMatch = line.match(/^##\s+(\S.*)$/);
    if (sectionMatch) {
      flushCurrentSection();
      const label = sectionMatch[1].trim().toLowerCase();
      currentSection = Object.hasOwn(SECTION_NAME_MAP, label) ? SECTION_NAME_MAP[label] : undefined;
      buffer = [];
      continue;
    }
    if (currentSection) {
      buffer.push(line);
    }
  }
  flushCurrentSection();

  return {
    found: true,
    raw_text: rawText,
    sections,
    parse_warnings: warnings,
    raw_world_rhythm_constraints: rawWorldRhythm,
    has_legacy_constraint_headings: hasLegacyConstraintHeadings,
  };
}
