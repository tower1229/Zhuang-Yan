export const PERSONA_PLUGIN_ID = "persona-plugin";
export const PERSONA_PLUGIN_NAME = "Zhuang-Yan Persona Plugin";
export const PERSONA_PLUGIN_VERSION = "2.0.0";
export const PERSONA_PLUGIN_DESCRIPTION =
  "OpenClaw >=2026.12.21 persona lifecycle plugin owning initialization, rebuild, structured PersonaContractV1 state (openKeyedStoreV2), controlled evolution RPCs, and deterministic quality gates.";

export const PERSONA_LIFECYCLE_NAMESPACE = "persona-lifecycle-v2";
export const PERSONA_AFTER_TOOL_CALL_PROTOCOL = "after_tool_call_v2" as const;
export const PERSONA_LIFECYCLE_EVENT_PROTOCOL = "persona_lifecycle_v2" as const;
export const PERSONA_INTERVIEW_NAMESPACE = "persona-interview-v2";
export const PERSONA_SESSION_EXTENSION_NAMESPACE = "persona_interview";

export const PERSONA_CONTRACT_SCHEMA_VERSION = "1.0" as const;
export const PERSONA_PROTOCOL_VERSION = "2" as const;
export const PERSONA_PATCH_VERSION = "1" as const;
export const DEFAULT_RECEIPT_TTL_MS = 300_000;
export const DEFAULT_LLM_REVIEW_TIMEOUT_MS = 15_000;

export const ALLOWED_PATCH_TYPES = [
  "relocation",
  "career_change",
  "durable_rhythm_change",
  "appearance_style_shift",
  "living_environment_change",
  "durable_habit_change",
] as const;

export const RHYTHM_ACTIVITY_KEYS = [
  "sleep",
  "breakfast",
  "lunch",
  "dinner",
  "work_or_study",
  "exercise",
  "errands",
  "nightlife",
] as const;

export interface PersonaPluginRuntimeConfig {
  enablePromptInjection: boolean;
  enableInteractionPreferences: boolean;
  ownerDeviceId: string;
  enableLlmQualityReview: boolean;
  llmReviewTimeoutMs: number;
  receiptTtlMs: number;
}

const ALLOWED_CONFIG_KEYS = new Set<string>([
  "enablePromptInjection",
  "enableInteractionPreferences",
  "ownerDeviceId",
  "enableLlmQualityReview",
  "llmReviewTimeoutMs",
  "receiptTtlMs",
]);

function readBool(value: unknown, fallback: boolean, name: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new Error(`persona-plugin config "${name}" must be a boolean`);
  }
  return value;
}

function readBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`persona-plugin config "${name}" must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function resolvePersonaPluginConfig(
  rawConfig?: Record<string, unknown>,
): PersonaPluginRuntimeConfig {
  if (rawConfig !== undefined) {
    if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
      throw new Error("persona-plugin configuration must be an object");
    }
    for (const key of Object.keys(rawConfig)) {
      if (!ALLOWED_CONFIG_KEYS.has(key)) {
        throw new Error(`persona-plugin unknown configuration field: ${key}`);
      }
    }
  }

  const ownerDeviceId = rawConfig?.ownerDeviceId === undefined ? "" : rawConfig.ownerDeviceId;
  if (typeof ownerDeviceId !== "string" || !/^(?:[0-9a-f]{64})?$/.test(ownerDeviceId)) {
    throw new Error('persona-plugin config "ownerDeviceId" must be empty or a 64-character lowercase hex device ID');
  }
  return {
    ownerDeviceId,
    enableInteractionPreferences: readBool(
      rawConfig?.enableInteractionPreferences,
      true,
      "enableInteractionPreferences",
    ),
    enablePromptInjection: readBool(
      rawConfig?.enablePromptInjection,
      true,
      "enablePromptInjection",
    ),
    enableLlmQualityReview: readBool(
      rawConfig?.enableLlmQualityReview,
      false,
      "enableLlmQualityReview",
    ),
    llmReviewTimeoutMs: readBoundedInt(
      rawConfig?.llmReviewTimeoutMs,
      DEFAULT_LLM_REVIEW_TIMEOUT_MS,
      1_000,
      60_000,
      "llmReviewTimeoutMs",
    ),
    receiptTtlMs: readBoundedInt(
      rawConfig?.receiptTtlMs,
      DEFAULT_RECEIPT_TTL_MS,
      5_000,
      3_600_000,
      "receiptTtlMs",
    ),
  };
}
