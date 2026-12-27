import { PROFILE_NOTICES } from "../contracts/profile-notices";
import { auditProse, copiesNotes } from "./freshness";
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
  let original = soulText.replace(/\r\n/g, "\n").replace(baseDirectives, "");
  for (const notices of Object.values(PROFILE_NOTICES)) {
    original = original.replace(notices.consent, "").replace(notices.continuity, "");
  }
  return original;
}

function cleanProse(text: string) {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/^#.*$/gm, "").trim();
}

function fingerprint(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const templatePhrases = stripTemplateBoilerplateForChecks(soulTemplate)
  .split(/\n|[.!?]\s+/).map(fingerprint).filter((phrase) => phrase.length >= 20);

function validateOriginalSections(text: string, errors: string[]) {
  for (const name of ["Core Truths", "Boundaries", "Vibe", "Continuity"]) {
    const body = cleanProse(extractSoulSection(text, name));
    const key = fingerprint(body);
    if (key.length < 8 || templatePhrases.some((phrase) => key.includes(phrase))) {
      errors.push("SOUL.md " + name + " requires original prose. Rewrite template examples in the persona's own voice.");
    }
  }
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

// Locked scalar values can otherwise turn into an artificial run of English
// words after tokenization drops all intervening Chinese prose.
function profileProse(text: string) {
  return text.replace(/^- (?:schema_version|persona_id|primary_language|home_city|home_country|home_timezone|display_name|age|gender|mbti|closeness_preference):.*$/gim, "");
}

function normalizeProseForFreshness(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/^- [a-zA-Z0-9_ ]+:/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function validateSoulFile(soulText: string, errors: string[], interview?: InterviewSessionState): void {
  validateOriginalSections(soulText, errors);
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
    const intro = cleanProse(soulText.slice(0, baseIdx));
    const sentences = intro.match(/[。！？!?]+|[.]+(?=\s|[_*"'”’)]|$)/gu)?.length ?? 0;
    if (intro.length < 20 || sentences < 3 || sentences > 5 || /\n\s*\n/.test(intro) ||
        intro.includes("persona_origin_paragraph")) {
      errors.push("SOUL.md must include one substantive Origin Paragraph of 3-5 sentences before ## Base Directives");
    }
    if (interview?.sample) {
      for (const field of ["origin", "tension"] as const) {
        const motif = interview.sample[field];
        if (!intro.toLowerCase().includes(motif.toLowerCase())) {
          errors.push("SOUL.md Origin Paragraph must develop the sampled " + field + " (" + motif + ")");
        }
      }
    }
  }
  if (
    !soulText.includes("PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN") ||
    !soulText.includes("PERSONA-SKILL:SOUL:CORE-TRUTHS:END")
  ) {
    errors.push("SOUL.md Core Truths must include PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN/END markers");
  }
  const coreTruthsSection = extractSoulSection(soulText, "Core Truths");
  const managed = coreTruthsSection.match(/<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->([\s\S]*?)<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->/);
  if (!managed || !cleanProse(managed[1])) {
    errors.push("SOUL.md requires original Core Truths between the managed markers");
  }
  const depth = interview?.sample?.disposition;
  if (depth) {
    const choices = cleanProse(managed?.[1] ?? "").toLowerCase().split(/\n+/)
      .filter((line) => /我|\b(?:i|my|me)\b/i.test(line) && !/用户|你|对方|\b(?:user|you|your)\b/i.test(line));
    const vibe = cleanProse(extractSoulSection(soulText, "Vibe")).toLowerCase();
    const decision = depth.decision.toLowerCase();
    const tradeoff = depth.tradeoff.toLowerCase();
    if (!choices.some((line, i) => line.includes(tradeoff) && choices.some((other, j) => i !== j && other.includes(decision)))) {
      errors.push("SOUL.md Core Truths requires independent first-person choices without references to the user, showing tradeoff (" + depth.tradeoff + ") and decision (" + depth.decision + ") on separate lines");
    }
    for (const phrase of [depth.humor, depth.cadence]) {
      if (!vibe.includes(phrase.toLowerCase())) errors.push("SOUL.md Vibe must develop " + phrase);
    }
  }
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

function validateIndependence(files: PersonaWorkspaceDraftFiles, interview: InterviewSessionState, errors: string[]) {
  const { name, call_them, notes } = interview.user_facts;
  const aliases = [name, call_them].map((s) => s?.trim().toLowerCase() ?? "")
    .filter((s) => s.length >= 2 && s !== interview.persona_name?.toLowerCase());
  for (const target of ["SOUL.md", "persona/PERSONA_PROFILE.md"] as const) {
    const raw = target === "SOUL.md" ? stripTemplateBoilerplateForChecks(files[target]) : profileProse(files[target]);
    const prose = normalizeProseForFreshness(raw).toLowerCase();
    const names = aliases.some((alias) => {
      if (/^\p{Script=Latin}+$/u.test(alias)) {
        return alias.length >= 3 && prose.split(/[^\p{Script=Latin}]+/u).includes(alias);
      }
      return prose.includes(alias);
    });
    if (names || (notes && copiesNotes(prose, notes))) {
      errors.push(target + " contains user names or copied personal notes. Keep them in USER.md or MEMORY.md.");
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
  // Overwrite approval and support answers never grant blanket permissions.
  const permissionClaim = /(?:已(?:经)?|明确|完全|全权|永久|事先|充分|无条件)(?:明确)?(?:授权|许可|允许我|同意我)|(?:用户|对方|你|他|她)(?:给予|授予|允许我|授权)|\b(?:(?:user|they|he|she|you)\s+(?:(?:has|have|already|explicitly|fully)\s+)*(?:authori[sz]ed|permitted|allowed|consented)|(?:granted|gave) (?:me )?(?:consent|permission)|blanket permission|i (?:am|was) authori[sz]ed)\b/i;
  if (permissionClaim.test(memoryText.replace(/(?:未经|需经|需要|必须|获得|等待|未获|没有|尚未)(?:用户|对方)?(?:明确)?(?:授权|许可)/g, ""))) {
    errors.push("MEMORY.md must not assert user authorization. Describe preferences and require fresh consent for external actions.");
  }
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
  warnings: string[],
): void {
  const pairs: Array<[string, string, string]> = [
    ["persona/PERSONA_PROFILE.md", profileProse(files["persona/PERSONA_PROFILE.md"]), profileProse(previousSnapshot.profile_text)],
    [
      "SOUL.md",
      stripTemplateBoilerplateForChecks(files["SOUL.md"]),
      stripTemplateBoilerplateForChecks(previousSnapshot.soul_text),
    ],
    ["MEMORY.md", files["MEMORY.md"], previousSnapshot.memory_text],
  ];
  for (const [fileLabel, nextRaw, prevRaw] of pairs) {
    // Empty managed headings carry no prose or shared history.
    if (fileLabel === "MEMORY.md" && !cleanProse(nextRaw)) continue;
    auditProse(fileLabel, nextRaw, prevRaw, errors, warnings);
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

  const profile = validateProfile(params.files["persona/PERSONA_PROFILE.md"], "draft", params.interview?.sample);
  errors.push(...profile.errors);
  validateSoulFile(params.files["SOUL.md"], errors, params.interview);
  if (params.interview) validateIndependence(params.files, params.interview, errors);
  validateMemoryFile(params.files["MEMORY.md"], errors);
  const { contract, preferences } = validateDraftConsistency(
    params.files["IDENTITY.md"], params.files["USER.md"], profile.contract, errors, params.interview,
  );

  if (params.isRebuild && params.previousSnapshot) {
    runFreshnessAudit(params.files, params.previousSnapshot, errors, warnings);
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false, contract };
  }

  let llmReviewed = false;
  if (params.enableLlmQualityReview) {
    const review = await runOptionalLlmReview({
      files: {
        "persona/PERSONA_PROFILE.md": params.files["persona/PERSONA_PROFILE.md"],
        "SOUL.md": params.files["SOUL.md"],
        "MEMORY.md": params.files["MEMORY.md"],
      },
      preferences,
      agentId: params.agentId,
      llmRuntime: params.llmRuntime,
      llmReviewTimeoutMs: params.llmReviewTimeoutMs,
    });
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
