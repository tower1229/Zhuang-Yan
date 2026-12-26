import { validateWorldRhythmConstraints } from "../contracts/patch_validator";
import { extractJsonObject } from "../lib/guards";
import { RHYTHM_ACTIVITY_KEYS } from "../plugin_metadata";
import { extractIdentityFields } from "../profile/identity_card";
import {
  buildPersonaContractFromProfile,
  parseClosenessPreference,
  parsePersonaProfileMarkdown,
  parseWorldRhythmConstraintsText,
  REQUIRED_PROFILE_SECTIONS,
} from "../profile/profile_markdown";
import type {
  DraftSnapshot,
  PersonaContractV1,
  PersonaWorkspaceDraftFiles,
  QualityGateResult,
} from "../types/persona_contract";

export interface LlmCompleteRuntimeLike {
  complete: (params: Record<string, unknown>) => Promise<{
    text?: string;
  }>;
}

const BANNED_GENERIC_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  { label: "AI helpdesk filler ('Great question')", regex: /\bgreat question\b/i },
  { label: "AI helpdesk filler ('I'd be happy to help')", regex: /\bi['’]?d be happy to help\b/i },
  { label: "AI self-framing ('作为AI/人工智能')", regex: /作为\s*(?:AI|人工智能|助手)/i },
  { label: "Generic companion cliché ('我会永远陪伴你')", regex: /我会永远陪伴你/ },
  { label: "Generic companion cliché ('我会一直陪伴你')", regex: /我会一直陪伴你/ },
  { label: "Generic companion cliché ('我会一直理解你')", regex: /我会一直理解你/ },
  { label: "Generic companion cliché ('我会永远支持你')", regex: /我会永远支持你/ },
  { label: "Generic companion cliché ('always here no matter what')", regex: /\balways here no matter what\b/i },
];

const BANNED_MEMORY_LABELS = /\b(companion|friend|mentor|assistant)\b|陪伴关系|朋友关系|导师关系/i;
const BANNED_MEMORY_REPLACEMENT_HISTORY = /旧人格|替换了旧|previous persona|replaced the old persona/i;
const BANNED_SOUL_OPERATING_MANUAL = /你存在的意义是|你的任务是服务|作为\s*(?:AI|人工智能|助手)/i;

const SUPPORT_MODE_ALLOWED: Record<string, Set<string>> = {
  expressiveness: new Set(["low", "medium", "high"]),
  pacing: new Set(["slow", "medium", "fast"]),
  closeness_preference: new Set(["reserved", "respectful", "proactive"]),
  emotional_intensity_tolerance: new Set(["low", "medium", "high"]),
  first_need_when_distressed: new Set(["emotion_first", "clarity_first", "mixed"]),
};

const REQUIRED_DRAFT_PATHS = [
  "persona/PERSONA_PROFILE.md",
  "SOUL.md",
  "MEMORY.md",
  "IDENTITY.md",
  "USER.md",
] as const;

function stripTemplateBoilerplateForChecks(soulText: string): string {
  // Exclude only SOUL.template.md's fixed negative-example bullets and ## Continuity,
  // while keeping Origin Paragraph, ## Core Truths, ## Boundaries, and ## Vibe inspected.
  const lines = soulText.split(/\r?\n/);
  const kept: string[] = [];
  let currentSection = "intro";
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      currentSection = heading[1].trim().toLowerCase();
      continue;
    }
    if (currentSection === "continuity") continue;
    const trimmed = line.trim();
    if (
      currentSection === "base directives" &&
      /^- Skip obvious assistant filler/i.test(trimmed)
    ) {
      continue;
    }
    if (
      currentSection === "boundaries" &&
      /^- Do not write like a/i.test(trimmed)
    ) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function extractSoulSection(soulText: string, headingName: string): string {
  const lines = soulText.split(/\r?\n/);
  const target = headingName.trim().toLowerCase();
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      inside = heading[1].trim().toLowerCase() === target;
      continue;
    }
    if (inside) out.push(line);
  }
  return out.join("\n");
}

function normalizeProseForFreshness(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/^- [a-zA-Z0-9_ ]+:/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasLongCjkOverlap(nextText: string, prevText: string, minRun = 12): string | null {
  const nextCjk = nextText.replace(/[^\p{Script=Han}]/gu, "");
  const prevCjk = prevText.replace(/[^\p{Script=Han}]/gu, "");
  if (nextCjk.length < minRun || prevCjk.length < minRun) return null;

  const prevWindows = new Set<string>();
  for (let i = 0; i <= prevCjk.length - minRun; i += 1) {
    prevWindows.add(prevCjk.slice(i, i + minRun));
  }
  for (let i = 0; i <= nextCjk.length - minRun; i += 1) {
    const slice = nextCjk.slice(i, i + minRun);
    if (prevWindows.has(slice)) return slice;
  }
  return null;
}

function hasLongEnglishWordOverlap(nextText: string, prevText: string, minWords = 8): string | null {
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, " ")
      .split(/\s+/)
      .filter(Boolean);
  const nextWords = tokenize(nextText);
  const prevWords = tokenize(prevText);
  if (nextWords.length < minWords || prevWords.length < minWords) return null;

  const prevNgrams = new Set<string>();
  for (let i = 0; i <= prevWords.length - minWords; i += 1) {
    prevNgrams.add(prevWords.slice(i, i + minWords).join(" "));
  }
  for (let i = 0; i <= nextWords.length - minWords; i += 1) {
    const ngram = nextWords.slice(i, i + minWords).join(" ");
    if (prevNgrams.has(ngram)) return ngram;
  }
  return null;
}

function trigramJaccard(a: string, b: string): number {
  const trigrams = (s: string) => {
    const clean = s.replace(/\s+/g, "");
    const set = new Set<string>();
    for (let i = 0; i <= clean.length - 3; i += 1) {
      set.add(clean.slice(i, i + 3));
    }
    return set;
  };
  const sa = trigrams(a);
  const sb = trigrams(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersection = 0;
  for (const item of sa) {
    if (sb.has(item)) intersection += 1;
  }
  const union = sa.size + sb.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function validateProfileFile(profileText: string, errors: string[]): PersonaContractV1 {
  const firstProfileLine = profileText.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
  if (firstProfileLine !== "# PERSONA_PROFILE") {
    errors.push('persona/PERSONA_PROFILE.md must start with "# PERSONA_PROFILE"');
  }

  const parsedProfile = parsePersonaProfileMarkdown(profileText);
  for (const section of REQUIRED_PROFILE_SECTIONS) {
    if (!parsedProfile.sections[section]) {
      errors.push(`persona/PERSONA_PROFILE.md is missing required section: ${section}`);
    }
  }
  if (parsedProfile.has_legacy_constraint_headings) {
    errors.push(
      'persona/PERSONA_PROFILE.md Constraint Rules must use "- must:" / "- should:" / "- avoid:" instead of "### must" subheadings',
    );
  }

  if (parsedProfile.raw_world_rhythm_constraints) {
    const parsedConstraints = parseWorldRhythmConstraintsText(
      parsedProfile.raw_world_rhythm_constraints,
    );
    if (!parsedConstraints) {
      errors.push(
        `persona/PERSONA_PROFILE.md has invalid world_rhythm_constraints (allowed keys: ${RHYTHM_ACTIVITY_KEYS.join(", ")}; valid HH:MM ranges with start !== end)`,
      );
    } else {
      const strictCheck = validateWorldRhythmConstraints(parsedConstraints);
      if (!strictCheck.ok) {
        errors.push(`persona/PERSONA_PROFILE.md world_rhythm_constraints invalid: ${strictCheck.reason}`);
      }
    }
  }

  const rawCloseness = parsedProfile.sections.soul?.closeness_preference;
  if (typeof rawCloseness === "string" && rawCloseness.trim() && !parseClosenessPreference(rawCloseness)) {
    errors.push(
      `PERSONA_PROFILE.md Soul has invalid closeness_preference "${rawCloseness.trim()}" (allowed: reserved | respectful | proactive)`,
    );
  }

  const contract = buildPersonaContractFromProfile(parsedProfile);
  if (!contract.identity.home_city) errors.push("PERSONA_PROFILE.md Meta missing home_city");
  if (!contract.identity.home_country) errors.push("PERSONA_PROFILE.md Meta missing home_country");
  if (!contract.identity.home_timezone) errors.push("PERSONA_PROFILE.md Meta missing home_timezone");
  if (!contract.identity.living_style) errors.push("PERSONA_PROFILE.md Identity missing living_style");
  if (!contract.identity.base_environment) {
    errors.push("PERSONA_PROFILE.md Identity missing base_environment");
  }
  if (contract.identity.common_zones.length === 0) {
    errors.push("PERSONA_PROFILE.md Identity missing common_zones");
  }
  if (contract.identity.routine_context.length === 0) {
    errors.push("PERSONA_PROFILE.md Identity missing routine_context");
  }
  if (!contract.rich?.persona_id) errors.push("PERSONA_PROFILE.md Meta missing persona_id");
  if (!contract.rich?.display_name) errors.push("PERSONA_PROFILE.md Identity missing display_name");
  if (!contract.rich?.age) errors.push("PERSONA_PROFILE.md Identity missing age");
  if (!contract.rich?.gender) errors.push("PERSONA_PROFILE.md Identity missing gender");
  if (!contract.rich?.mbti) errors.push("PERSONA_PROFILE.md Identity missing mbti");
  if (!contract.rich?.life_stage) errors.push("PERSONA_PROFILE.md Identity missing life_stage");
  if (!contract.soul.temperament) errors.push("PERSONA_PROFILE.md Soul missing temperament");
  if (!contract.soul.emotional_style) errors.push("PERSONA_PROFILE.md Soul missing emotional_style");
  if (!contract.soul.social_style) errors.push("PERSONA_PROFILE.md Soul missing social_style");
  if (!contract.soul.cognitive_style) errors.push("PERSONA_PROFILE.md Soul missing cognitive_style");
  if (contract.soul.values.length === 0) errors.push("PERSONA_PROFILE.md Soul missing values");
  if (
    !contract.appearance.default_home_style ||
    !contract.appearance.default_outing_style ||
    !contract.appearance.default_exercise_style
  ) {
    errors.push(
      "PERSONA_PROFILE.md Appearance Tendencies missing default_home_style, default_outing_style, or default_exercise_style",
    );
  }
  if (contract.appearance.change_triggers.length === 0) {
    errors.push("PERSONA_PROFILE.md Appearance Tendencies missing change_triggers");
  }
  if (contract.appearance.non_triggers.length === 0) {
    errors.push("PERSONA_PROFILE.md Appearance Tendencies missing non_triggers");
  }
  if (contract.appearance.style_constraints.length === 0) {
    errors.push("PERSONA_PROFILE.md Appearance Tendencies missing style_constraints");
  }
  if (contract.scene.plausible_locations.length === 0) {
    errors.push("PERSONA_PROFILE.md Scene Anchors missing plausible_locations");
  }
  if (contract.scene.plausible_activities.length === 0) {
    errors.push("PERSONA_PROFILE.md Scene Anchors missing plausible_activities");
  }
  if (
    contract.constraints.must.length === 0 ||
    contract.constraints.should.length === 0 ||
    contract.constraints.avoid.length === 0
  ) {
    errors.push("PERSONA_PROFILE.md Constraint Rules must provide non-empty must, should, and avoid lists");
  }

  return contract;
}

function validateSoulFile(soulText: string, errors: string[]): void {
  for (const heading of [
    "## Base Directives",
    "## Core Truths",
    "## Boundaries",
    "## Vibe",
    "## Continuity",
  ]) {
    if (!soulText.includes(heading)) {
      errors.push(`SOUL.md is missing required section: ${heading}`);
    }
  }
  const baseIdx = soulText.indexOf("## Base Directives");
  if (baseIdx > 0) {
    const introBlock = soulText
      .slice(0, baseIdx)
      .replace(/^#.*$/m, "")
      .trim();
    if (introBlock.length < 20) {
      errors.push("SOUL.md must include a substantive Origin Paragraph before ## Base Directives");
    }
  }
  if (
    !soulText.includes("PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN") ||
    !soulText.includes("PERSONA-SKILL:SOUL:CORE-TRUTHS:END")
  ) {
    errors.push("SOUL.md Core Truths must include PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN/END markers");
  }
  const coreTruthsSection = extractSoulSection(soulText, "Core Truths");
  if (BANNED_SOUL_OPERATING_MANUAL.test(coreTruthsSection)) {
    errors.push("SOUL.md Core Truths must stay first-person instead of second-person operating manual framing");
  }
  const soulInspectable = stripTemplateBoilerplateForChecks(soulText);
  for (const rule of BANNED_GENERIC_PATTERNS) {
    if (rule.regex.test(soulInspectable)) {
      errors.push(`SOUL.md failed quality gate: ${rule.label}`);
    }
  }
}

function validateMemoryFile(memoryText: string, errors: string[]): void {
  if (
    !memoryText.includes("PERSONA-SKILL:MEMORY:BEGIN") ||
    !memoryText.includes("PERSONA-SKILL:MEMORY:END")
  ) {
    errors.push("MEMORY.md must include PERSONA-SKILL:MEMORY:BEGIN/END managed block markers");
  }
  for (const heading of [
    "## 1. Relationship State",
    "## 2. Effective Support Patterns",
    "## 3. Failed Or Avoided Patterns",
    "## 4. Stable Shared Context",
  ]) {
    if (!memoryText.includes(heading)) {
      errors.push(`MEMORY.md is missing required section: ${heading}`);
    }
  }
  const relStart = memoryText.indexOf("## 1. Relationship State");
  const relEnd = memoryText.indexOf("## 2. Effective Support Patterns");
  const relSection =
    relStart >= 0 ? memoryText.slice(relStart, relEnd > relStart ? relEnd : undefined) : memoryText;
  if (BANNED_MEMORY_LABELS.test(relSection)) {
    errors.push(
      "MEMORY.md Relationship State must not use generic relationship labels (companion/friend/mentor/assistant/陪伴关系/朋友关系/导师关系)",
    );
  }
  if (BANNED_MEMORY_REPLACEMENT_HISTORY.test(memoryText)) {
    errors.push("MEMORY.md must not reference old persona replacement or migration history");
  }
  for (const rule of BANNED_GENERIC_PATTERNS) {
    if (rule.regex.test(memoryText)) {
      errors.push(`MEMORY.md failed quality gate: ${rule.label}`);
    }
  }
}

function validateIdentityAndUserFiles(
  identityText: string,
  userText: string,
  contract: PersonaContractV1,
  errors: string[],
): void {
  const identityFields = extractIdentityFields(identityText);
  for (const reqField of [
    "name",
    "age",
    "gender",
    "city",
    "homeCountry",
    "homeTimezone",
    "language",
    "mbti",
  ] as const) {
    if (!identityFields[reqField]) {
      errors.push(`IDENTITY.md is missing managed field: ${reqField}`);
    }
  }
  if (
    identityFields.name &&
    contract.rich?.display_name &&
    identityFields.name.trim().toLowerCase() !== contract.rich.display_name.trim().toLowerCase()
  ) {
    errors.push(
      `IDENTITY.md Name ("${identityFields.name}") does not match PERSONA_PROFILE.md display_name ("${contract.rich.display_name}")`,
    );
  }

  const firstUserLine = userText.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
  if (!firstUserLine || !firstUserLine.startsWith("- Name:")) {
    errors.push('USER.md must start with "- Name:"');
  }
  if (!/Support reception mode:/i.test(userText)) {
    errors.push('USER.md must include structured "Support reception mode:"');
  } else {
    for (const [field, allowedValues] of Object.entries(SUPPORT_MODE_ALLOWED)) {
      const match = userText.match(new RegExp(`-\\s*${field}:\\s*([a-z_]+)`, "i"));
      const val = match?.[1]?.trim().toLowerCase();
      if (!val || !allowedValues.has(val)) {
        errors.push(
          `USER.md Support reception mode missing or invalid "${field}" (allowed: ${[...allowedValues].join(" | ")})`,
        );
      } else if (field === "closeness_preference" && !contract.soul.closeness_preference) {
        const parsedCloseness = parseClosenessPreference(val);
        if (parsedCloseness) {
          contract.soul.closeness_preference = parsedCloseness;
        }
      }
    }
  }
}

function runFreshnessAudit(
  files: PersonaWorkspaceDraftFiles,
  previousSnapshot: DraftSnapshot,
  errors: string[],
): void {
  const pairs: Array<[string, string, string]> = [
    ["persona/PERSONA_PROFILE.md", files["persona/PERSONA_PROFILE.md"], previousSnapshot.profile_text],
    [
      "SOUL.md",
      stripTemplateBoilerplateForChecks(files["SOUL.md"]),
      stripTemplateBoilerplateForChecks(previousSnapshot.soul_text),
    ],
    ["MEMORY.md", files["MEMORY.md"], previousSnapshot.memory_text],
  ];
  for (const [fileLabel, nextRaw, prevRaw] of pairs) {
    const nextNorm = normalizeProseForFreshness(nextRaw);
    const prevNorm = normalizeProseForFreshness(prevRaw);
    const cjkHit = hasLongCjkOverlap(nextNorm, prevNorm, 12);
    if (cjkHit) {
      errors.push(
        `${fileLabel} failed freshness audit: >=12 consecutive CJK characters reused from previous persona ("${cjkHit}")`,
      );
    }
    const engHit = hasLongEnglishWordOverlap(nextNorm, prevNorm, 8);
    if (engHit) {
      errors.push(
        `${fileLabel} failed freshness audit: >=8 consecutive English words reused from previous persona ("${engHit}")`,
      );
    }
    const sim = trigramJaccard(nextNorm, prevNorm);
    if (sim > 0.65) {
      errors.push(
        `${fileLabel} failed freshness audit: prose similarity too high (${sim.toFixed(2)} > 0.65)`,
      );
    }
  }
}

async function runOptionalLlmReview(params: {
  files: PersonaWorkspaceDraftFiles;
  llmRuntime: LlmCompleteRuntimeLike;
  llmReviewTimeoutMs?: number;
  agentId?: string;
  errors: string[];
  warnings: string[];
}): Promise<boolean> {
  try {
    const timeoutMs = params.llmReviewTimeoutMs ?? 15_000;
    // Never pass a model override: OpenClaw >=2026.12.21 forbids third-party plugins from overriding models.
    const response = await params.llmRuntime.complete({
      agentId: params.agentId || "main",
      systemPrompt:
        'You are a strict persona quality gate reviewer. Return JSON only: {"pass": boolean, "issues": string[]}. Flag only clear generic AI filler, persona/user leakage in SOUL.md, or broken persona consistency.',
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            profile_excerpt: params.files["persona/PERSONA_PROFILE.md"].slice(0, 2000),
            soul_excerpt: params.files["SOUL.md"].slice(0, 2000),
            memory_excerpt: params.files["MEMORY.md"].slice(0, 1500),
          }),
        },
      ],
      responseFormat: { type: "json_object" },
      temperature: 0,
      useUtilityModel: true,
      reasoning: "off",
      purpose: "persona-quality-review",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = extractJsonObject(response.text || "");
    if (parsed && parsed.pass === false && Array.isArray(parsed.issues)) {
      const llmIssues = parsed.issues.map((item) => String(item).trim()).filter(Boolean);
      for (const issue of llmIssues) {
        params.errors.push(`LLM utility review rejected draft: ${issue}`);
      }
    }
    return true;
  } catch (error) {
    params.warnings.push(
      `Optional utility-model quality review degraded: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}

export interface QualityGateRunResult extends QualityGateResult {
  contract?: PersonaContractV1;
}

export async function runPersonaQualityGate(params: {
  files: PersonaWorkspaceDraftFiles;
  previousSnapshot?: DraftSnapshot;
  isRebuild?: boolean;
  llmRuntime?: LlmCompleteRuntimeLike;
  enableLlmQualityReview?: boolean;
  llmReviewTimeoutMs?: number;
  agentId?: string;
}): Promise<QualityGateRunResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const rel of REQUIRED_DRAFT_PATHS) {
    if (typeof params.files[rel] !== "string" || params.files[rel].trim().length === 0) {
      errors.push(`Missing or empty required draft file: ${rel}`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false };
  }

  const contract = validateProfileFile(params.files["persona/PERSONA_PROFILE.md"], errors);
  validateSoulFile(params.files["SOUL.md"], errors);
  validateMemoryFile(params.files["MEMORY.md"], errors);
  validateIdentityAndUserFiles(params.files["IDENTITY.md"], params.files["USER.md"], contract, errors);

  if (params.isRebuild && params.previousSnapshot) {
    runFreshnessAudit(params.files, params.previousSnapshot, errors);
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false, contract };
  }

  let llmReviewed = false;
  if (
    params.enableLlmQualityReview &&
    params.llmRuntime &&
    typeof params.llmRuntime.complete === "function"
  ) {
    llmReviewed = await runOptionalLlmReview({
      files: params.files,
      llmRuntime: params.llmRuntime,
      llmReviewTimeoutMs: params.llmReviewTimeoutMs,
      agentId: params.agentId,
      errors,
      warnings,
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    llm_reviewed: llmReviewed,
    contract,
  };
}
