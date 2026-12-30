import { auditProse, copiesNotes } from "./freshness";
import { readSoulTemplateMarkdown, resolvePluginRootDir } from "../interview/mbti_lookup";
import { extractMemoryManagedBlock } from "../profile/memory_file";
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
const LEAKED_CONTROL_TOKEN_RE = /<ctrl\d+>|<\|[^|\r\n]{1,40}\|>/i;

const CORE_TRUTHS_BEGIN = "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN -->";
const CORE_TRUTHS_END = "<!-- PERSONA-SKILL:SOUL:CORE-TRUTHS:END -->";

const soulTemplate = readSoulTemplateMarkdown(resolvePluginRootDir()) ?? "";
const baseDirectives = extractMarkdownSection(soulTemplate, "Base Directives").trim();

function stripTemplateBoilerplateForChecks(soulText: string): string {
  return soulText.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
}

function cleanProse(text: string) {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/^#.*$/gm, "").trim();
}

function fingerprint(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function isPredominantlyChinese(text: string): boolean {
  const hanCount = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;
  return hanCount >= 20 && hanCount >= latinCount;
}

const baseDirectivePhrases = baseDirectives
  .split(/\n|[.!?]\s+/)
  .map(fingerprint)
  .filter((phrase) => phrase.length >= 20);

const templatePhrases = stripTemplateBoilerplateForChecks(soulTemplate)
  .split(/\n|[.!?]\s+/).map(fingerprint).filter((phrase) => phrase.length >= 20);

function validateOriginalSections(text: string, errors: string[]) {
  for (const name of ["Core Truths", "Boundaries", "Vibe", "Continuity"]) {
    const body = cleanProse(extractMarkdownSection(text, name));
    const key = fingerprint(body);
    if (key.length < 8 || templatePhrases.some((phrase) => key.includes(phrase))) {
      errors.push("SOUL.md " + name + " requires original prose. Rewrite template examples in the persona's own voice.");
    }
  }
}

function extractMarkdownSection(markdownText: string, headingName: string): string {
  const lines = markdownText.split(/\r?\n/);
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

function removeMarkdownSection(markdownText: string, headingName: string): string {
  const lines = markdownText.split(/\r?\n/);
  const target = headingName.trim().toLowerCase();
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      skipping = heading[1].trim().toLowerCase() === target;
      if (skipping) continue;
    }
    if (!skipping) out.push(line);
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
  const baseSection = extractMarkdownSection(soulText, "Base Directives");
  const baseDirectivesClean = cleanProse(baseSection);
  const baseBullets = baseDirectivesClean
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^[-*]\s+(.+)$/)?.[1]?.trim() ?? "")
    .filter((item) => item.length >= 6);
  if (baseBullets.length < 3 || /\$\{[^}]+\}/.test(baseSection)) {
    errors.push("SOUL.md Base Directives must include at least 3 substantive bullet directives without template placeholders");
  }
  const nonBaseProse = cleanProse(removeMarkdownSection(soulText, "Base Directives"));
  const isChineseSoul = interview?.interview_language === "zh" || isPredominantlyChinese(nonBaseProse);
  const baseKey = baseDirectivesClean ? fingerprint(baseDirectivesClean) : "";
  const copiesEnglishTemplate =
    Boolean(baseDirectivesClean) &&
    ((Boolean(baseDirectives) && baseSection.trim() === baseDirectives) ||
      baseDirectivePhrases.some((phrase) => baseKey.includes(phrase)));
  if (isChineseSoul && baseDirectivesClean) {
    const hasHan = /\p{Script=Han}/u.test(baseDirectivesClean);
    if (copiesEnglishTemplate || !hasHan) {
      errors.push("SOUL.md Base Directives must be written in Chinese matching the persona's voice, not copied from the English template");
    }
  }
  if (interview?.interview_language === "en") {
    const hasLatin = /[A-Za-z]/.test(baseDirectivesClean);
    const hasTemplateArtifact = /<!--[\s\S]*?-->/.test(baseSection) || /\$\{[^}]+\}/.test(baseSection);
    if (
      hasTemplateArtifact ||
      (baseDirectivesClean && (copiesEnglishTemplate || !hasLatin || isPredominantlyChinese(baseDirectivesClean)))
    ) {
      errors.push(
        "SOUL.md Base Directives must be written in English matching the persona's voice without copying template boilerplate, comments, or placeholders",
      );
    }
  }
  const baseIdx = soulText.indexOf("## Base Directives");
  if (baseIdx >= 0) {
    const intro = cleanProse(soulText.slice(0, baseIdx));
    const trimmedIntro = intro.trim();
    const sentences = intro.match(/[。！？!?]+|[.]+(?=\s|[_*"'”’)]|$)/gu)?.length ?? 0;
    if (
      intro.length < 40 ||
      sentences < 3 ||
      sentences > 5 ||
      /\n\s*\n/.test(intro) ||
      intro.includes("persona_origin_paragraph") ||
      /\$\{[^}]+\}/.test(intro)
    ) {
      errors.push("SOUL.md must include one substantive Origin Paragraph of 3-5 sentences (>= 40 chars) before ## Base Directives");
    }
    if (/^(?:_[^_]+_|\*[^*]+\*)$/u.test(trimmedIntro)) {
      errors.push("SOUL.md Origin Paragraph must not be wrapped in full-paragraph italics (_..._ or *...*)");
    }
    if (/^[^\n。！？.!?]{1,20}\s*[·•|]\s*[^\n。！？.!?]{1,20}\s*[·•|]/u.test(trimmedIntro)) {
      errors.push("SOUL.md Origin Paragraph must be natural prose without mechanical tag prefixes");
    }
  }
  const coreTruthsSection = extractMarkdownSection(soulText, "Core Truths");
  const beginCount = soulText.split(CORE_TRUTHS_BEGIN).length - 1;
  const endCount = soulText.split(CORE_TRUTHS_END).length - 1;
  const beginIdx = coreTruthsSection.indexOf(CORE_TRUTHS_BEGIN);
  const endIdx = coreTruthsSection.indexOf(CORE_TRUTHS_END);
  if (beginCount !== 1 || endCount !== 1 || beginIdx < 0 || endIdx <= beginIdx) {
    errors.push("SOUL.md Core Truths must include unique PERSONA-SKILL:SOUL:CORE-TRUTHS:BEGIN/END markers");
  } else {
    const managedBody = cleanProse(coreTruthsSection.slice(beginIdx + CORE_TRUTHS_BEGIN.length, endIdx));
    if (!managedBody) {
      errors.push("SOUL.md requires original Core Truths between the managed markers");
    } else {
      const firstPersonItems = managedBody
        .split(/\r?\n+/)
        .map((line) => line.trim().replace(/^[-*•]\s*/, "").trim())
        .filter((line) => line.length >= 8 && /我|\b(?:i|my|me|i['’](?:m|d|ve|ll))\b/i.test(line));
      if (firstPersonItems.length < 3) {
        errors.push("SOUL.md Core Truths requires at least 3 substantive first-person items inside the managed block");
      }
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

function countSubstantiveItems(sectionText: string): number {
  return cleanProse(sectionText)
    .split(/\r?\n+/)
    .map((line) => line.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((line) => line.length >= 6 && !/^(?:none|n\/a|tbd|待补充|暂无)$/i.test(line))
    .length;
}

function validateMemoryFile(memoryText: string, errors: string[], interview?: InterviewSessionState): void {
  const managedBlock = extractMemoryManagedBlock(memoryText);
  if (!managedBlock) {
    errors.push("MEMORY.md must include valid PERSONA-SKILL:MEMORY:BEGIN/END managed block markers");
    return;
  }
  for (const heading of [
    "## 1. Relationship State",
    "## 2. Effective Support Patterns",
    "## 3. Failed Or Avoided Patterns",
    "## 4. Stable Shared Context",
  ]) {
    if (!managedBlock.includes(heading)) {
      errors.push(`MEMORY.md is missing required section: ${heading}`);
    }
  }
  if (interview && Object.keys(interview.support_reception_mode).length > 0) {
    const effectiveSection = extractMarkdownSection(managedBlock, "2. Effective Support Patterns");
    const avoidedSection = extractMarkdownSection(managedBlock, "3. Failed Or Avoided Patterns");
    if (countSubstantiveItems(effectiveSection) < 2) {
      errors.push("MEMORY.md Effective Support Patterns must include at least 2 substantive items when support preferences are set");
    }
    if (countSubstantiveItems(avoidedSection) < 1) {
      errors.push("MEMORY.md Failed Or Avoided Patterns must include at least 1 substantive item when support preferences are set");
    }
  }
  const relSection = extractMarkdownSection(managedBlock, "1. Relationship State");
  // Overwrite approval and support answers never grant blanket permissions.
  const permissionClaim = /(?:已(?:经)?|明确|完全|全权|永久|事先|充分|无条件)(?:明确)?(?:授权|许可|允许我|同意我)|(?:用户|对方|你|他|她)(?:给予|授予|允许我|授权)|\b(?:(?:user|they|he|she|you)\s+(?:(?:has|have|already|explicitly|fully)\s+)*(?:authori[sz]ed|permitted|allowed|consented)|(?:granted|gave) (?:me )?(?:consent|permission)|blanket permission|i (?:am|was) authori[sz]ed)\b/i;
  if (permissionClaim.test(managedBlock.replace(/(?:未经|需经|需要|必须|获得|等待|未获|没有|尚未)(?:用户|对方)?(?:明确)?(?:授权|许可)/g, ""))) {
    errors.push("MEMORY.md must not assert user authorization. Describe preferences and require fresh consent for external actions.");
  }
  if (BANNED_MEMORY_LABELS.test(relSection)) {
    errors.push(
      "MEMORY.md Relationship State must not use generic relationship labels (companion/friend/mentor/assistant/陪伴关系/朋友关系/导师关系)",
    );
  }
  if (BANNED_MEMORY_REPLACEMENT_HISTORY.test(managedBlock)) {
    errors.push("MEMORY.md must not reference old persona replacement or migration history");
  }
  for (const rule of BANNED_GENERIC_PATTERNS) {
    if (rule.regex.test(managedBlock)) {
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
  const nextMemory = extractMemoryManagedBlock(files["MEMORY.md"]) ?? files["MEMORY.md"];
  const prevMemory = extractMemoryManagedBlock(previousSnapshot.memory_text) ?? previousSnapshot.memory_text;
  const pairs: Array<[string, string, string]> = [
    ["persona/PERSONA_PROFILE.md", profileProse(files["persona/PERSONA_PROFILE.md"]), profileProse(previousSnapshot.profile_text)],
    [
      "SOUL.md",
      stripTemplateBoilerplateForChecks(files["SOUL.md"]),
      stripTemplateBoilerplateForChecks(previousSnapshot.soul_text),
    ],
    ["MEMORY.md", nextMemory, prevMemory],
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
  existingUserText?: string;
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
      continue;
    }
    const leaked = params.files[rel].match(LEAKED_CONTROL_TOKEN_RE);
    if (leaked) {
      errors.push(`${rel} contains leaked model control token (${leaked[0]}). Remove raw control tokens before committing.`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings, llm_reviewed: false };
  }

  const profile = validateProfile(params.files["persona/PERSONA_PROFILE.md"], "draft", params.interview?.sample);
  errors.push(...profile.errors);
  validateSoulFile(params.files["SOUL.md"], errors, params.interview);
  if (params.interview) validateIndependence(params.files, params.interview, errors);
  validateMemoryFile(params.files["MEMORY.md"], errors, params.interview);
  const { contract, preferences } = validateDraftConsistency(
    params.files["IDENTITY.md"],
    params.files["USER.md"],
    profile.contract,
    errors,
    params.interview,
    params.existingUserText,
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
