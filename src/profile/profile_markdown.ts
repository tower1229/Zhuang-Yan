import { validateWorldRhythmConstraints } from "../contracts/patch_validator";
import { PERSONA_CONTRACT_SCHEMA_VERSION } from "../plugin_metadata";
import {
  ClosenessPreference,
  emptyPersonaContract,
  PersonaContractV1,
  PersonaRichMetadata,
  WorldRhythmConstraints,
} from "../types/persona_contract";

export type SupportedProfileSection =
  | "meta"
  | "identity"
  | "soul"
  | "stable_memory"
  | "daily_rhythm_tendencies"
  | "appearance_tendencies"
  | "scene_anchors"
  | "constraint_rules";

export const REQUIRED_PROFILE_SECTIONS: readonly SupportedProfileSection[] = [
  "meta",
  "identity",
  "soul",
  "stable_memory",
  "daily_rhythm_tendencies",
  "appearance_tendencies",
  "scene_anchors",
  "constraint_rules",
];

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
  yamlText: string,
  warnings: string[],
): StructuredSection {
  const entries: StructuredSection = {};
  const lines = yamlText.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    if (!line.trim()) continue;

    const listMatch = line.match(/^\s{2,}-\s+(.+)$/);
    if (listMatch && currentListKey) {
      const current = Array.isArray(entries[currentListKey])
        ? (entries[currentListKey] as string[])
        : [];
      current.push(listMatch[1].trim());
      entries[currentListKey] = current;
      continue;
    }

    const scalarMatch = line.match(/^([A-Za-z0-9_ -]+):\s*(.*)$/);
    if (!scalarMatch) {
      warnings.push(`Ignored malformed YAML line in section "${sectionName}": ${line.trim()}`);
      currentListKey = null;
      continue;
    }

    const key = normalizeEntryKey(scalarMatch[1]);
    const rawValue = scalarMatch[2];
    if (!rawValue.trim()) {
      entries[key] = [];
      currentListKey = key;
      continue;
    }
    entries[key] = rawValue.trim() === "[]" ? [] : parseInlineValue(rawValue);
    currentListKey = null;
  }

  return entries;
}

/**
 * Parses either single-line JSON or indented YAML-like `world_rhythm_constraints` blocks, e.g.:
 *   sleep: { start: '01:00', end: '09:00' }
 *   or {"sleep":{"start":"01:00","end":"09:00"}}
 */
export function parseWorldRhythmConstraintsText(raw: string): WorldRhythmConstraints | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const checked = validateWorldRhythmConstraints(parsed);
      return checked.ok ? checked.normalized : undefined;
    } catch {
      // Fall through to loose single-quote JSON / YAML-like parsing.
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

  if (Object.keys(candidate).length === 0) return undefined;
  const checked = validateWorldRhythmConstraints(candidate);
  return checked.ok ? checked.normalized : undefined;
}

function parseStructuredSection(
  sectionName: SupportedProfileSection,
  lines: string[],
  warnings: string[],
): { entries: StructuredSection; rawWorldRhythm?: string; hasLegacyConstraintHeadings: boolean } {
  const entries: StructuredSection = {};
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
        const parsedBlock = parseYamlBlock(sectionName, activeFenceLines.join("\n"), warnings);
        Object.assign(entries, parsedBlock);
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

    if (collectingWorldRhythm && /^\s{2,}/.test(line) && !/^- /.test(line)) {
      worldRhythmLines.push(line.trim());
      continue;
    }
    collectingWorldRhythm = false;

    const nestedListMatch = line.match(/^\s{2,}-\s+(.+)$/);
    if (pendingListKey && nestedListMatch) {
      const existing = entries[pendingListKey];
      const current = Array.isArray(existing) ? existing : [];
      current.push(nestedListMatch[1].trim());
      entries[pendingListKey] = current;
      continue;
    }
    if (nestedListMatch) {
      warnings.push(`Ignored malformed line in section "${sectionName}": ${line.trim()}`);
      continue;
    }

    const bulletMatch = line.match(/^- ([^:]+):\s*(.*)$/);
    if (!bulletMatch) {
      warnings.push(`Ignored malformed line in section "${sectionName}": ${line.trim()}`);
      pendingListKey = null;
      continue;
    }

    const key = normalizeEntryKey(bulletMatch[1]);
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

export function parsePersonaProfileMarkdown(rawText: string): ParsedPersonaProfile {
  const text = rawText.trim();
  if (!text) {
    return {
      found: false,
      raw_text: "",
      sections: {},
      parse_warnings: [],
      has_legacy_constraint_headings: false,
    };
  }

  const sections: Partial<Record<SupportedProfileSection, StructuredSection>> = {};
  const warnings: string[] = [];
  const lines = rawText.split(/\r?\n/);
  let currentSection: SupportedProfileSection | undefined;
  let buffer: string[] = [];
  let rawWorldRhythm: string | undefined;
  let hasLegacyConstraintHeadings = false;

  const flushCurrentSection = () => {
    if (!currentSection) return;
    const parsed = parseStructuredSection(currentSection, buffer, warnings);
    sections[currentSection] = parsed.entries;
    if (parsed.rawWorldRhythm) rawWorldRhythm = parsed.rawWorldRhythm;
    if (parsed.hasLegacyConstraintHeadings) hasLegacyConstraintHeadings = true;
    buffer = [];
  };

  for (const line of lines) {
    const sectionMatch = line.match(/^##\s+(.+)$/);
    if (sectionMatch) {
      flushCurrentSection();
      currentSection = SECTION_NAME_MAP[sectionMatch[1].trim().toLowerCase()];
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

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function parseClosenessPreference(value: unknown): ClosenessPreference | undefined {
  const s = asString(value)?.toLowerCase();
  if (s === "reserved" || s === "respectful" || s === "proactive") {
    return s;
  }
  return undefined;
}

function asList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim()).filter(Boolean);
  }
  const single = asString(value);
  return single ? [single] : [];
}

export function buildPersonaContractFromProfile(parsed: ParsedPersonaProfile): PersonaContractV1 {
  const contract = emptyPersonaContract();
  if (!parsed.found) return contract;

  const meta = parsed.sections.meta;
  const homeCity = asString(meta?.home_city);
  const homeCountry = asString(meta?.home_country);
  const homeTimezone = asString(meta?.home_timezone);
  if (homeCity) contract.identity.home_city = homeCity;
  if (homeCountry) contract.identity.home_country = homeCountry;
  if (homeTimezone) contract.identity.home_timezone = homeTimezone;

  const identity = parsed.sections.identity;
  const livingStyle = asString(identity?.living_style);
  const occupationStyle = asString(identity?.occupation_style);
  const baseEnvironment = asString(identity?.base_environment);
  if (livingStyle) contract.identity.living_style = livingStyle;
  if (occupationStyle) contract.identity.occupation_style = occupationStyle;
  if (baseEnvironment) contract.identity.base_environment = baseEnvironment;
  contract.identity.common_zones = asList(identity?.common_zones);
  contract.identity.routine_context = asList(identity?.routine_context);

  const soul = parsed.sections.soul;
  const temperament = asString(soul?.temperament);
  const emotionalStyle = asString(soul?.emotional_style);
  const socialStyle = asString(soul?.social_style);
  const cognitiveStyle = asString(soul?.cognitive_style);
  const aestheticBias = asString(soul?.aesthetic_bias);
  const closenessPreference = parseClosenessPreference(
    soul?.closeness_preference ?? meta?.closeness_preference,
  );
  if (temperament) contract.soul.temperament = temperament;
  if (emotionalStyle) contract.soul.emotional_style = emotionalStyle;
  if (socialStyle) contract.soul.social_style = socialStyle;
  if (cognitiveStyle) contract.soul.cognitive_style = cognitiveStyle;
  if (aestheticBias) contract.soul.aesthetic_bias = aestheticBias;
  if (closenessPreference) contract.soul.closeness_preference = closenessPreference;
  contract.soul.values = asList(soul?.values);

  const stableMemory = parsed.sections.stable_memory;
  contract.memory.long_term_habits = asList(stableMemory?.long_term_habits);
  contract.memory.long_term_preferences = asList(stableMemory?.long_term_preferences);
  contract.memory.durable_commitments = asList(stableMemory?.durable_commitments);
  contract.memory.recurring_patterns = asList(stableMemory?.recurring_patterns);
  contract.memory.important_non_temporal_facts = asList(stableMemory?.important_non_temporal_facts);

  const rhythm = parsed.sections.daily_rhythm_tendencies;
  contract.rhythm.weekday_bias = asList(rhythm?.weekday_bias);
  contract.rhythm.weekend_bias = asList(rhythm?.weekend_bias);
  contract.rhythm.morning_bias = asList(rhythm?.morning_bias);
  contract.rhythm.afternoon_bias = asList(rhythm?.afternoon_bias);
  contract.rhythm.evening_bias = asList(rhythm?.evening_bias);
  contract.rhythm.late_night_bias = asList(rhythm?.late_night_bias);

  const rawConstraints = parsed.raw_world_rhythm_constraints ?? asString(rhythm?.world_rhythm_constraints);
  if (rawConstraints) {
    const parsedConstraints = parseWorldRhythmConstraintsText(rawConstraints);
    if (parsedConstraints) {
      contract.world_rhythm_constraints = parsedConstraints;
    }
  }

  const appearance = parsed.sections.appearance_tendencies;
  const defaultHomeStyle = asString(appearance?.default_home_style);
  const defaultOutingStyle = asString(appearance?.default_outing_style);
  const defaultExerciseStyle = asString(appearance?.default_exercise_style);
  const appearancePriority = asString(appearance?.appearance_priority);
  if (defaultHomeStyle) contract.appearance.default_home_style = defaultHomeStyle;
  if (defaultOutingStyle) contract.appearance.default_outing_style = defaultOutingStyle;
  if (defaultExerciseStyle) contract.appearance.default_exercise_style = defaultExerciseStyle;
  if (appearancePriority) contract.appearance.appearance_priority = appearancePriority;
  contract.appearance.change_triggers = asList(appearance?.change_triggers);
  contract.appearance.non_triggers = asList(appearance?.non_triggers);
  contract.appearance.style_constraints = asList(appearance?.style_constraints);

  const scene = parsed.sections.scene_anchors;
  contract.scene.plausible_locations = asList(scene?.plausible_locations);
  contract.scene.plausible_activities = asList(scene?.plausible_activities);
  contract.scene.rare_but_possible_scenes = asList(scene?.rare_but_possible_scenes);
  contract.scene.implausible_or_rare_locations = asList(scene?.implausible_or_rare_locations);
  contract.scene.implausible_or_rare_activities = asList(scene?.implausible_or_rare_activities);

  const constraints = parsed.sections.constraint_rules;
  contract.constraints.must = asList(constraints?.must);
  contract.constraints.should = asList(constraints?.should);
  contract.constraints.avoid = asList(constraints?.avoid);

  const personaId = asString(meta?.persona_id);
  const primaryLanguage = asString(meta?.primary_language);
  const displayName = asString(identity?.display_name);
  const age = asString(identity?.age);
  const gender = asString(identity?.gender);
  const mbti = asString(identity?.mbti);
  const lifeStage = asString(identity?.life_stage);
  const mobilityRadius = asString(identity?.mobility_radius);

  const rich: PersonaRichMetadata = {
    ...(personaId ? { persona_id: personaId } : {}),
    ...(primaryLanguage ? { primary_language: primaryLanguage } : {}),
    ...(displayName ? { display_name: displayName } : {}),
    ...(age ? { age } : {}),
    ...(gender ? { gender } : {}),
    ...(mbti ? { mbti } : {}),
    ...(lifeStage ? { life_stage: lifeStage } : {}),
    ...(mobilityRadius ? { mobility_radius: mobilityRadius } : {}),
    ...(aestheticBias ? { aesthetic_bias: aestheticBias } : {}),
    ...(appearancePriority ? { appearance_priority: appearancePriority } : {}),
  };
  if (Object.keys(rich).length > 0) {
    contract.rich = rich;
  }

  return contract;
}

function pushScalar(lines: string[], key: string, value: string | undefined): void {
  if (value && value.trim()) {
    lines.push(`- ${key}: ${value.trim()}`);
  }
}

function pushList(lines: string[], key: string, values: string[], alwaysMultiLine = false): void {
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  if (!alwaysMultiLine && cleaned.length === 1) {
    lines.push(`- ${key}: ${cleaned[0]}`);
    return;
  }
  lines.push(`- ${key}:`);
  for (const item of cleaned) {
    lines.push(`  - ${item}`);
  }
}

/**
 * Renders an authoritative PersonaContractV1 back to canonical + rich PERSONA_PROFILE.md
 * that is 100% parseable by Her's read_persona_profile.ts and Zhuang-Yan's own parser.
 */
export function renderPersonaProfileMarkdown(
  contract: PersonaContractV1,
  meta?: { revision?: number; updated_at?: string },
): string {
  const lines: string[] = ["# PERSONA_PROFILE", "", "## Meta"];
  pushScalar(lines, "schema_version", contract.schema_version || PERSONA_CONTRACT_SCHEMA_VERSION);
  pushScalar(lines, "home_city", contract.identity.home_city);
  pushScalar(lines, "home_country", contract.identity.home_country);
  pushScalar(lines, "home_timezone", contract.identity.home_timezone);
  pushScalar(lines, "persona_id", contract.rich?.persona_id);
  pushScalar(lines, "primary_language", contract.rich?.primary_language);
  if (typeof meta?.revision === "number" && meta.revision > 0) {
    lines.push(`- revision: ${meta.revision}`);
  }
  if (meta?.updated_at) {
    lines.push(`- updated_at: ${meta.updated_at}`);
  }

  lines.push("", "## Identity");
  pushScalar(lines, "living_style", contract.identity.living_style);
  pushScalar(lines, "base_environment", contract.identity.base_environment);
  pushList(lines, "common_zones", contract.identity.common_zones);
  pushList(lines, "routine_context", contract.identity.routine_context);
  pushScalar(lines, "display_name", contract.rich?.display_name);
  pushScalar(lines, "age", contract.rich?.age);
  pushScalar(lines, "gender", contract.rich?.gender);
  pushScalar(lines, "mbti", contract.rich?.mbti);
  pushScalar(lines, "life_stage", contract.rich?.life_stage);
  pushScalar(lines, "mobility_radius", contract.rich?.mobility_radius);
  pushScalar(lines, "occupation_style", contract.identity.occupation_style);

  lines.push("", "## Soul");
  pushScalar(lines, "temperament", contract.soul.temperament);
  pushScalar(lines, "emotional_style", contract.soul.emotional_style);
  pushScalar(lines, "social_style", contract.soul.social_style);
  pushScalar(lines, "cognitive_style", contract.soul.cognitive_style);
  pushList(lines, "values", contract.soul.values);
  pushScalar(lines, "aesthetic_bias", contract.soul.aesthetic_bias ?? contract.rich?.aesthetic_bias);
  pushScalar(lines, "closeness_preference", parseClosenessPreference(contract.soul.closeness_preference));

  lines.push("", "## Stable Memory");
  pushList(lines, "long_term_habits", contract.memory.long_term_habits);
  pushList(lines, "long_term_preferences", contract.memory.long_term_preferences);
  pushList(lines, "durable_commitments", contract.memory.durable_commitments);
  pushList(lines, "recurring_patterns", contract.memory.recurring_patterns);
  pushList(lines, "important_non_temporal_facts", contract.memory.important_non_temporal_facts);

  lines.push("", "## Daily Rhythm Tendencies");
  pushList(lines, "weekday_bias", contract.rhythm.weekday_bias);
  pushList(lines, "weekend_bias", contract.rhythm.weekend_bias);
  pushList(lines, "morning_bias", contract.rhythm.morning_bias);
  pushList(lines, "afternoon_bias", contract.rhythm.afternoon_bias);
  pushList(lines, "evening_bias", contract.rhythm.evening_bias);
  pushList(lines, "late_night_bias", contract.rhythm.late_night_bias);
  if (
    contract.world_rhythm_constraints &&
    Object.keys(contract.world_rhythm_constraints).length > 0
  ) {
    lines.push(`- world_rhythm_constraints: ${JSON.stringify(contract.world_rhythm_constraints)}`);
  }

  lines.push("", "## Appearance Tendencies");
  pushScalar(lines, "default_home_style", contract.appearance.default_home_style);
  pushScalar(lines, "default_outing_style", contract.appearance.default_outing_style);
  pushScalar(lines, "default_exercise_style", contract.appearance.default_exercise_style);
  pushList(lines, "change_triggers", contract.appearance.change_triggers);
  pushList(lines, "non_triggers", contract.appearance.non_triggers);
  pushList(lines, "style_constraints", contract.appearance.style_constraints);
  pushScalar(
    lines,
    "appearance_priority",
    contract.appearance.appearance_priority ?? contract.rich?.appearance_priority,
  );

  lines.push("", "## Scene Anchors");
  pushList(lines, "plausible_locations", contract.scene.plausible_locations);
  pushList(lines, "plausible_activities", contract.scene.plausible_activities);
  pushList(lines, "rare_but_possible_scenes", contract.scene.rare_but_possible_scenes);
  pushList(lines, "implausible_or_rare_locations", contract.scene.implausible_or_rare_locations);
  pushList(lines, "implausible_or_rare_activities", contract.scene.implausible_or_rare_activities);

  lines.push("", "## Constraint Rules");
  pushList(lines, "must", contract.constraints.must, true);
  pushList(lines, "should", contract.constraints.should, true);
  pushList(lines, "avoid", contract.constraints.avoid, true);

  return `${lines.join("\n")}\n`;
}
