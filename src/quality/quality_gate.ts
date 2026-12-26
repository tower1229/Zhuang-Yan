import { readSoulTemplateMarkdown, resolvePluginRootDir } from "../interview/mbti_lookup";
import { WORKSPACE_TARGET_PATHS } from "../types/persona_contract";
import { validateDraftConsistency } from "./draft_consistency";
import { runOptionalLlmReview, type LlmCompleteRuntimeLike } from "./model_review";
import { validateProfile } from "./profile_validation";
import type {
  DraftSnapshot,
  InterviewSessionState,
  PersonaContractV1,
  PersonaWorkspaceDraftFiles,
  QualityGateResult,
} from "../types/persona_contract";

export type { LlmCompleteRuntimeLike } from "./model_review";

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

const soulTemplate = readSoulTemplateMarkdown(resolvePluginRootDir()) ?? "";
const baseDirectives = extractSoulSection(soulTemplate, "Base Directives").trim();

function stripTemplateBoilerplateForChecks(soulText: string): string {
  // Only exempt verbatim template lines in their own section, never custom prose.
  let section = "";
  let fixedLines = new Set<string>();
  return soulText.split(/\r?\n/).filter((line) => {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      section = heading[1].trim().toLowerCase();
      const fixed = extractSoulSection(soulTemplate, section);
      fixedLines = new Set(fixed.split("\n").map((entry) => entry.trim()));
      return false;
    }
    return !fixedLines.has(line.trim());
  }).join("\n");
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
  if (!baseDirectives || extractSoulSection(soulText, "Base Directives").trim() !== baseDirectives) {
    errors.push("SOUL.md Base Directives must match SOUL.template.md verbatim");
  }
  const baseIdx = soulText.indexOf("## Base Directives");
  if (baseIdx >= 0) {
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

export interface QualityGateRunResult extends QualityGateResult {
  contract?: PersonaContractV1;
}

export async function runPersonaQualityGate(params: {
  files: PersonaWorkspaceDraftFiles;
  previousSnapshot?: DraftSnapshot;
  interview?: InterviewSessionState;
  isRebuild?: boolean;
  llmRuntime?: LlmCompleteRuntimeLike;
  enableLlmQualityReview?: boolean;
  llmReviewTimeoutMs?: number;
  agentId?: string;
}): Promise<QualityGateRunResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const rel of WORKSPACE_TARGET_PATHS) {
    if (typeof params.files[rel] !== "string" || params.files[rel].trim().length === 0) {
      errors.push(`Missing or empty required draft file: ${rel}`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false };
  }

  const profile = validateProfile(params.files["persona/PERSONA_PROFILE.md"], "draft");
  errors.push(...profile.errors);
  validateSoulFile(params.files["SOUL.md"], errors);
  validateMemoryFile(params.files["MEMORY.md"], errors);
  const contract = validateDraftConsistency(
    params.files["IDENTITY.md"], params.files["USER.md"], profile.contract, errors, params.interview,
  );

  if (params.isRebuild && params.previousSnapshot) {
    runFreshnessAudit(params.files, params.previousSnapshot, errors);
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false, contract };
  }

  let llmReviewed = false;
  if (params.enableLlmQualityReview) {
    const review = await runOptionalLlmReview(params);
    llmReviewed = review.status !== "unavailable";
    if (review.status === "rejected") {
      errors.push(...review.issues.map((issue) => `LLM utility review rejected draft: ${issue}`));
    } else if (review.status === "unavailable") {
      warnings.push(`Optional utility-model quality review degraded: ${review.reason}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    llm_reviewed: llmReviewed,
    contract,
  };
}
