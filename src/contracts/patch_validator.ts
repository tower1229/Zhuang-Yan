import crypto from "node:crypto";
import { isPlainRecord } from "../lib/guards";
import { ALLOWED_PATCH_TYPES } from "../plugin_metadata";
import type { PersonaPatchType, PersonaPatchV1 } from "../types/persona_contract";
import { validateWorldRhythmConstraints } from "./rhythm";
import { invalidRelocation, relocationHome } from "./home";

export { applyPersonaPatchToContract } from "./apply_patch";
export { validateWorldRhythmConstraints } from "./rhythm";

type Fields<T> = {
  [K in Exclude<keyof T, "type">]-?: T[K] extends string ? "required"
    : T[K] extends string | undefined ? "optional"
    : T[K] extends string[] | undefined ? "list"
    : K extends "windows" ? "windows" : never;
};

// One allowlist drives validation and normalization. New patch fields require a rule.
export const PATCH_FIELDS = {
  relocation: { city: "required", country: "optional", timezone: "optional" },
  career_change: { occupation_style: "required" },
  durable_rhythm_change: { windows: "windows" },
  appearance_style_shift: {
    default_home_style: "optional",
    default_outing_style: "optional",
    default_exercise_style: "optional",
    aesthetic_bias: "optional",
    style_constraints_add: "list",
    style_constraints_remove: "list",
  },
  living_environment_change: {
    base_environment: "optional",
    common_zones_add: "list",
    common_zones_remove: "list",
    plausible_locations_add: "list",
  },
  durable_habit_change: {
    long_term_habits_add: "list",
    long_term_habits_remove: "list",
    durable_commitments_add: "list",
    important_non_temporal_facts_add: "list",
    plausible_activities_add: "list",
  },
} as const satisfies { [T in PersonaPatchType]: Fields<Extract<PersonaPatchV1, { type: T }>> };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length <= 1024 && value.trim().length > 0 && !/[\p{Cc}\p{Zl}\p{Zp}]|<!--|-->/u.test(value);
}

function normalizeOptionalScalar(
  value: unknown,
  fieldName: string,
): { ok: true; value?: string } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string" || value.length > 1024 || /[\p{Cc}\p{Zl}\p{Zp}]|<!--|-->/u.test(value)) {
    return { ok: false, reason: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : undefined };
}

function normalizeOptionalStringArray(
  value: unknown,
  fieldName: string,
): { ok: true; value?: string[] } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value) || value.length > 64) {
    return { ok: false, reason: `${fieldName} must be an array of strings` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > 1024 || /[\p{Cc}\p{Zl}\p{Zp}]|<!--|-->/u.test(item)) {
      return { ok: false, reason: `${fieldName} must contain only strings` };
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return { ok: true, value: out.length > 0 ? out : undefined };
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (!value || typeof value !== "object") {
    return JSON.stringify(value);
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

export function computePatchDigest(patch: PersonaPatchV1): string {
  return `sha256:${crypto.createHash("sha256").update(stableJson(patch)).digest("hex")}`;
}

export type PatchValidationResult =
  | { ok: true; patch: PersonaPatchV1; digest: string }
  | { ok: false; code: "invalid_persona_patch"; reason: string };

function invalid(reason: string): PatchValidationResult {
  return { ok: false, code: "invalid_persona_patch", reason };
}

export function validatePersonaPatchV1(value: unknown): PatchValidationResult {
  if (!isPlainRecord(value)) return invalid("patch must be a plain object");
  const type = ALLOWED_PATCH_TYPES.find((name) => name === value.type);
  if (!type) {
    return invalid(`unsupported patch.type "${String(value.type)}"; allowed: ${ALLOWED_PATCH_TYPES.join(", ")}`);
  }
  const rules = PATCH_FIELDS[type];
  if (Object.keys(value).some((key) => key !== "type" && !Object.hasOwn(rules, key))) {
    return invalid(`patch for "${type}" contains unsupported fields`);
  }

  const fields: Record<string, unknown> = {};
  for (const [field, rule] of Object.entries(rules)) {
    const raw = value[field];
    const name = `${type}.${field}`;
    if (rule === "windows") {
      const checked = validateWorldRhythmConstraints(raw);
      if (!checked.ok) return invalid(checked.reason);
      // Preserve the wire representation for the v1 digest, normalize only on application.
      fields[field] = raw;
    } else if (rule === "required") {
      if (!isNonEmptyString(raw)) return invalid(`${name} must be a non-empty string`);
      fields[field] = raw.trim();
    } else {
      const normalize = rule === "list" ? normalizeOptionalStringArray : normalizeOptionalScalar;
      const result = normalize(raw, name);
      if (!result.ok) return invalid(result.reason);
      if (result.value !== undefined) fields[field] = result.value;
    }
  }
  if (Object.keys(fields).length === 0) {
    return invalid(`${type} must specify at least one non-empty field`);
  }
  const patch = { type, ...fields } as PersonaPatchV1;
  if (patch.type === "relocation" && !relocationHome(patch)) return invalid(invalidRelocation);
  return { ok: true, patch, digest: computePatchDigest(patch) };
}
