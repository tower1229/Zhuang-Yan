import fs from "node:fs";
import path from "node:path";
import type { MbtiLookupResult } from "../types/persona_contract";

const VALID_MBTI_RE = /^[EI][NS][FT][JP]$/;

interface RawMbtiIndex {
  reverse_lookup?: Record<
    string,
    {
      recommended: string;
      reason: string;
      social_friction_signature?: string;
      core_social_need?: string;
      ideal_counterparty_presence?: string;
      pair_core_value?: string;
      desired_emotional_impact?: string;
      base_counterparty_profile?: Record<string, unknown>;
    }
  >;
}

const indexCache = new Map<string, RawMbtiIndex>();

export function resolvePluginRootDir(): string {
  const candidateA = path.resolve(__dirname, "..", "..");
  if (fs.existsSync(path.join(candidateA, "assets", "mbti", "mbti-index.json"))) {
    return candidateA;
  }
  return path.resolve(__dirname, "..", "..", "..");
}

function normalizeMbtiCode(raw: string): string {
  return String(raw || "").trim().toUpperCase();
}

export function isValidMbtiCode(raw: string): boolean {
  return VALID_MBTI_RE.test(normalizeMbtiCode(raw));
}

function loadCachedIndex(pluginRootDir: string): RawMbtiIndex {
  const cached = indexCache.get(pluginRootDir);
  if (cached) return cached;
  const indexPath = path.join(pluginRootDir, "assets", "mbti", "mbti-index.json");
  const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8")) as RawMbtiIndex;
  indexCache.set(pluginRootDir, parsed);
  return parsed;
}

export function lookupMbtiRecommendation(
  humanMbtiRaw: string,
  pluginRootDir: string = resolvePluginRootDir(),
): MbtiLookupResult {
  const humanMbti = normalizeMbtiCode(humanMbtiRaw);
  if (!VALID_MBTI_RE.test(humanMbti)) {
    throw new Error(`Invalid MBTI code: "${humanMbtiRaw}"`);
  }
  const index = loadCachedIndex(pluginRootDir);
  const row = index.reverse_lookup?.[humanMbti];
  if (!row || !row.recommended) {
    throw new Error(`No MBTI recommendation found for ${humanMbti}`);
  }
  return {
    human_mbti: humanMbti,
    recommended: row.recommended,
    reason: row.reason,
    social_friction_signature: row.social_friction_signature,
    core_social_need: row.core_social_need,
    ideal_counterparty_presence: row.ideal_counterparty_presence,
    pair_core_value: row.pair_core_value,
    desired_emotional_impact: row.desired_emotional_impact,
    base_counterparty_profile: row.base_counterparty_profile,
  };
}

export function readMbtiReferenceMarkdown(
  mbtiRaw: string,
  pluginRootDir: string = resolvePluginRootDir(),
): string | undefined {
  const mbti = normalizeMbtiCode(mbtiRaw);
  if (!VALID_MBTI_RE.test(mbti)) return undefined;
  const filePath = path.join(pluginRootDir, "references", "mbti", `${mbti}.md`);
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

export const CREATIVE_KEYS = [
  "runtime_tone_profile", "frontstage_expression_rules", "emotion_patterns", "aesthetic_preferences",
  "default_solitude_state", "social_patterns", "usage_guardrails",
] as const;

export function personalityMaterial(code: string, root = resolvePluginRootDir()) {
  const text = readMbtiReferenceMarkdown(code, root);
  if (!text) throw new Error("Missing personality material");
  const fields = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z_]+):$/.exec(line);
    if (match) {
      if (fields.has(match[1])) throw new Error("Duplicate personality field");
      fields.set(match[1], lines = []);
    } else if (line && !line.startsWith("  ")) lines = undefined;
    else if (line) lines?.push(line);
  }
  return Object.fromEntries(CREATIVE_KEYS.map((key) => {
    const data = fields.get(key)?.join("\n").trimEnd();
    if (!data) throw new Error(`Missing ${code} ${key}`);
    return [key, data];
  }));
}
