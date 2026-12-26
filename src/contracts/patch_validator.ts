import crypto from "node:crypto";
import { isPlainRecord } from "../lib/guards";
import { ALLOWED_PATCH_TYPES, RHYTHM_ACTIVITY_KEYS } from "../plugin_metadata";
import type {
  PersonaContractV1,
  PersonaPatchType,
  PersonaPatchV1,
  RhythmActivityKey,
  RhythmWindowPatchValue,
  RhythmWindowRange,
  WorldRhythmConstraints,
  WorldRhythmConstraintValue,
} from "../types/persona_contract";

const ALLOWED_PATCH_TYPE_SET = new Set<string>(ALLOWED_PATCH_TYPES);
const RHYTHM_ACTIVITY_KEY_SET = new Set<string>(RHYTHM_ACTIVITY_KEYS);

const PATCH_KEYS_BY_TYPE: Record<PersonaPatchType, Set<string>> = {
  relocation: new Set(["type", "city", "country", "timezone"]),
  career_change: new Set(["type", "occupation_style"]),
  durable_rhythm_change: new Set(["type", "windows"]),
  appearance_style_shift: new Set([
    "type",
    "default_home_style",
    "default_outing_style",
    "default_exercise_style",
    "aesthetic_bias",
    "style_constraints_add",
    "style_constraints_remove",
  ]),
  living_environment_change: new Set([
    "type",
    "base_environment",
    "common_zones_add",
    "common_zones_remove",
    "plausible_locations_add",
  ]),
  durable_habit_change: new Set([
    "type",
    "long_term_habits_add",
    "long_term_habits_remove",
    "durable_commitments_add",
    "important_non_temporal_facts_add",
    "plausible_activities_add",
  ]),
};

const RANGE_KEYS = new Set(["start", "end"]);
const LOCAL_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function hasOnlyKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(obj).every((key) => allowed.has(key));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeOptionalScalar(
  value: unknown,
  fieldName: string,
): { ok: true; value?: string } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string") {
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
  if (!Array.isArray(value)) {
    return { ok: false, reason: `${fieldName} must be an array of strings` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, reason: `${fieldName} must contain only strings` };
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return { ok: true, value: out.length > 0 ? out : undefined };
}

function updateStringList(
  existing: string[],
  remove?: string[],
  add?: string[],
): string[] {
  const removeSet = new Set((remove ?? []).map((s) => s.trim()).filter(Boolean));
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of existing) {
    const trimmed = item.trim();
    if (!trimmed || removeSet.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }

  for (const item of add ?? []) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }

  return out;
}

function isValidLocalTime(value: unknown): value is string {
  return typeof value === "string" && LOCAL_TIME_RE.test(value);
}

function isValidRhythmRange(value: unknown): value is RhythmWindowRange {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, RANGE_KEYS)) return false;
  return (
    isValidLocalTime(value.start) &&
    isValidLocalTime(value.end) &&
    value.start !== value.end
  );
}

function normalizeRhythmEntry(value: unknown): WorldRhythmConstraintValue | null {
  if (isValidRhythmRange(value)) {
    return { start: value.start, end: value.end };
  }
  if (Array.isArray(value)) {
    if (value.length < 1 || value.length > 3) return null;
    const normalized: RhythmWindowRange[] = [];
    for (const item of value) {
      if (!isValidRhythmRange(item)) return null;
      normalized.push({ start: item.start, end: item.end });
    }
    return normalized.length === 1 ? normalized[0] : { ranges: normalized };
  }
  if (isPlainRecord(value) && hasOnlyKeys(value, new Set(["ranges"])) && Array.isArray(value.ranges)) {
    if (value.ranges.length < 1 || value.ranges.length > 3) return null;
    const normalized: RhythmWindowRange[] = [];
    for (const item of value.ranges) {
      if (!isValidRhythmRange(item)) return null;
      normalized.push({ start: item.start, end: item.end });
    }
    return normalized.length === 1 ? normalized[0] : { ranges: normalized };
  }
  return null;
}

export function validateWorldRhythmConstraints(
  value: unknown,
): { ok: true; normalized: WorldRhythmConstraints } | { ok: false; reason: string } {
  if (!isPlainRecord(value)) {
    return { ok: false, reason: "world_rhythm_constraints must be a non-empty object" };
  }
  const keys = Object.keys(value);
  if (keys.length === 0) {
    return { ok: false, reason: "world_rhythm_constraints must specify at least one activity window" };
  }
  const normalized: WorldRhythmConstraints = {};
  for (const key of keys) {
    if (!RHYTHM_ACTIVITY_KEY_SET.has(key)) {
      return {
        ok: false,
        reason: `unsupported rhythm activity key "${key}"; allowed: ${RHYTHM_ACTIVITY_KEYS.join(", ")}`,
      };
    }
    const entry = normalizeRhythmEntry(value[key]);
    if (!entry) {
      return {
        ok: false,
        reason: `invalid time window for rhythm activity "${key}"; expected HH:MM start/end with start !== end (1-3 ranges)`,
      };
    }
    normalized[key as RhythmActivityKey] = entry;
  }
  return { ok: true, normalized };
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

export function validatePersonaPatchV1(value: unknown): PatchValidationResult {
  if (!isPlainRecord(value)) {
    return { ok: false, code: "invalid_persona_patch", reason: "patch must be a plain object" };
  }
  const type = value.type;
  if (typeof type !== "string" || !ALLOWED_PATCH_TYPE_SET.has(type)) {
    return {
      ok: false,
      code: "invalid_persona_patch",
      reason: `unsupported patch.type "${String(type)}"; allowed: ${ALLOWED_PATCH_TYPES.join(", ")}`,
    };
  }
  const patchType = type as PersonaPatchType;
  if (!hasOnlyKeys(value, PATCH_KEYS_BY_TYPE[patchType])) {
    return {
      ok: false,
      code: "invalid_persona_patch",
      reason: `patch for "${patchType}" contains unsupported fields`,
    };
  }

  if (patchType === "relocation") {
    if (!isNonEmptyString(value.city)) {
      return { ok: false, code: "invalid_persona_patch", reason: "relocation.city must be a non-empty string" };
    }
    const country = normalizeOptionalScalar(value.country, "relocation.country");
    if (!country.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: country.reason };
    }
    const timezone = normalizeOptionalScalar(value.timezone, "relocation.timezone");
    if (!timezone.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: timezone.reason };
    }
    const patch: PersonaPatchV1 = {
      type: "relocation",
      city: value.city.trim(),
      ...(country.value ? { country: country.value } : {}),
      ...(timezone.value ? { timezone: timezone.value } : {}),
    };
    return { ok: true, patch, digest: computePatchDigest(patch) };
  }

  if (patchType === "career_change") {
    if (!isNonEmptyString(value.occupation_style)) {
      return {
        ok: false,
        code: "invalid_persona_patch",
        reason: "career_change.occupation_style must be a non-empty string",
      };
    }
    const patch: PersonaPatchV1 = {
      type: "career_change",
      occupation_style: value.occupation_style.trim(),
    };
    return { ok: true, patch, digest: computePatchDigest(patch) };
  }

  if (patchType === "durable_rhythm_change") {
    const rhythmCheck = validateWorldRhythmConstraints(value.windows);
    if (!rhythmCheck.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: rhythmCheck.reason };
    }
    const windows = value.windows as Partial<Record<RhythmActivityKey, RhythmWindowPatchValue>>;
    const patch: PersonaPatchV1 = {
      type: "durable_rhythm_change",
      windows,
    };
    return { ok: true, patch, digest: computePatchDigest(patch) };
  }

  if (patchType === "appearance_style_shift") {
    const defaultHomeStyle = normalizeOptionalScalar(
      value.default_home_style,
      "appearance_style_shift.default_home_style",
    );
    if (!defaultHomeStyle.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: defaultHomeStyle.reason };
    }
    const defaultOutingStyle = normalizeOptionalScalar(
      value.default_outing_style,
      "appearance_style_shift.default_outing_style",
    );
    if (!defaultOutingStyle.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: defaultOutingStyle.reason };
    }
    const defaultExerciseStyle = normalizeOptionalScalar(
      value.default_exercise_style,
      "appearance_style_shift.default_exercise_style",
    );
    if (!defaultExerciseStyle.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: defaultExerciseStyle.reason };
    }
    const aestheticBias = normalizeOptionalScalar(
      value.aesthetic_bias,
      "appearance_style_shift.aesthetic_bias",
    );
    if (!aestheticBias.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: aestheticBias.reason };
    }
    const styleConstraintsAdd = normalizeOptionalStringArray(
      value.style_constraints_add,
      "appearance_style_shift.style_constraints_add",
    );
    if (!styleConstraintsAdd.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: styleConstraintsAdd.reason };
    }
    const styleConstraintsRemove = normalizeOptionalStringArray(
      value.style_constraints_remove,
      "appearance_style_shift.style_constraints_remove",
    );
    if (!styleConstraintsRemove.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: styleConstraintsRemove.reason };
    }
    if (
      !defaultHomeStyle.value &&
      !defaultOutingStyle.value &&
      !defaultExerciseStyle.value &&
      !aestheticBias.value &&
      !styleConstraintsAdd.value &&
      !styleConstraintsRemove.value
    ) {
      return {
        ok: false,
        code: "invalid_persona_patch",
        reason: "appearance_style_shift must specify at least one non-empty field",
      };
    }
    const patch: PersonaPatchV1 = {
      type: "appearance_style_shift",
      ...(defaultHomeStyle.value ? { default_home_style: defaultHomeStyle.value } : {}),
      ...(defaultOutingStyle.value ? { default_outing_style: defaultOutingStyle.value } : {}),
      ...(defaultExerciseStyle.value ? { default_exercise_style: defaultExerciseStyle.value } : {}),
      ...(aestheticBias.value ? { aesthetic_bias: aestheticBias.value } : {}),
      ...(styleConstraintsAdd.value ? { style_constraints_add: styleConstraintsAdd.value } : {}),
      ...(styleConstraintsRemove.value
        ? { style_constraints_remove: styleConstraintsRemove.value }
        : {}),
    };
    return { ok: true, patch, digest: computePatchDigest(patch) };
  }

  if (patchType === "living_environment_change") {
    const baseEnvironment = normalizeOptionalScalar(
      value.base_environment,
      "living_environment_change.base_environment",
    );
    if (!baseEnvironment.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: baseEnvironment.reason };
    }
    const commonZonesAdd = normalizeOptionalStringArray(
      value.common_zones_add,
      "living_environment_change.common_zones_add",
    );
    if (!commonZonesAdd.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: commonZonesAdd.reason };
    }
    const commonZonesRemove = normalizeOptionalStringArray(
      value.common_zones_remove,
      "living_environment_change.common_zones_remove",
    );
    if (!commonZonesRemove.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: commonZonesRemove.reason };
    }
    const plausibleLocationsAdd = normalizeOptionalStringArray(
      value.plausible_locations_add,
      "living_environment_change.plausible_locations_add",
    );
    if (!plausibleLocationsAdd.ok) {
      return { ok: false, code: "invalid_persona_patch", reason: plausibleLocationsAdd.reason };
    }
    if (
      !baseEnvironment.value &&
      !commonZonesAdd.value &&
      !commonZonesRemove.value &&
      !plausibleLocationsAdd.value
    ) {
      return {
        ok: false,
        code: "invalid_persona_patch",
        reason: "living_environment_change must specify at least one non-empty field",
      };
    }
    const patch: PersonaPatchV1 = {
      type: "living_environment_change",
      ...(baseEnvironment.value ? { base_environment: baseEnvironment.value } : {}),
      ...(commonZonesAdd.value ? { common_zones_add: commonZonesAdd.value } : {}),
      ...(commonZonesRemove.value ? { common_zones_remove: commonZonesRemove.value } : {}),
      ...(plausibleLocationsAdd.value
        ? { plausible_locations_add: plausibleLocationsAdd.value }
        : {}),
    };
    return { ok: true, patch, digest: computePatchDigest(patch) };
  }

  // durable_habit_change
  const longTermHabitsAdd = normalizeOptionalStringArray(
    value.long_term_habits_add,
    "durable_habit_change.long_term_habits_add",
  );
  if (!longTermHabitsAdd.ok) {
    return { ok: false, code: "invalid_persona_patch", reason: longTermHabitsAdd.reason };
  }
  const longTermHabitsRemove = normalizeOptionalStringArray(
    value.long_term_habits_remove,
    "durable_habit_change.long_term_habits_remove",
  );
  if (!longTermHabitsRemove.ok) {
    return { ok: false, code: "invalid_persona_patch", reason: longTermHabitsRemove.reason };
  }
  const durableCommitmentsAdd = normalizeOptionalStringArray(
    value.durable_commitments_add,
    "durable_habit_change.durable_commitments_add",
  );
  if (!durableCommitmentsAdd.ok) {
    return { ok: false, code: "invalid_persona_patch", reason: durableCommitmentsAdd.reason };
  }
  const importantFactsAdd = normalizeOptionalStringArray(
    value.important_non_temporal_facts_add,
    "durable_habit_change.important_non_temporal_facts_add",
  );
  if (!importantFactsAdd.ok) {
    return { ok: false, code: "invalid_persona_patch", reason: importantFactsAdd.reason };
  }
  const plausibleActivitiesAdd = normalizeOptionalStringArray(
    value.plausible_activities_add,
    "durable_habit_change.plausible_activities_add",
  );
  if (!plausibleActivitiesAdd.ok) {
    return { ok: false, code: "invalid_persona_patch", reason: plausibleActivitiesAdd.reason };
  }
  if (
    !longTermHabitsAdd.value &&
    !longTermHabitsRemove.value &&
    !durableCommitmentsAdd.value &&
    !importantFactsAdd.value &&
    !plausibleActivitiesAdd.value
  ) {
    return {
      ok: false,
      code: "invalid_persona_patch",
      reason: "durable_habit_change must specify at least one non-empty field",
    };
  }
  const patch: PersonaPatchV1 = {
    type: "durable_habit_change",
    ...(longTermHabitsAdd.value ? { long_term_habits_add: longTermHabitsAdd.value } : {}),
    ...(longTermHabitsRemove.value ? { long_term_habits_remove: longTermHabitsRemove.value } : {}),
    ...(durableCommitmentsAdd.value ? { durable_commitments_add: durableCommitmentsAdd.value } : {}),
    ...(importantFactsAdd.value
      ? { important_non_temporal_facts_add: importantFactsAdd.value }
      : {}),
    ...(plausibleActivitiesAdd.value
      ? { plausible_activities_add: plausibleActivitiesAdd.value }
      : {}),
  };
  return { ok: true, patch, digest: computePatchDigest(patch) };
}

export function applyPersonaPatchToContract(
  contract: PersonaContractV1,
  patch: PersonaPatchV1,
): PersonaContractV1 {
  const next: PersonaContractV1 = structuredClone(contract);

  if (patch.type === "relocation") {
    next.identity.home_city = patch.city.trim();
    if (patch.country) next.identity.home_country = patch.country.trim();
    if (patch.timezone) next.identity.home_timezone = patch.timezone.trim();
    return next;
  }

  if (patch.type === "career_change") {
    next.identity.occupation_style = patch.occupation_style.trim();
    return next;
  }

  if (patch.type === "durable_rhythm_change") {
    const validated = validateWorldRhythmConstraints(patch.windows);
    if (!validated.ok) {
      throw new Error(validated.reason);
    }
    next.world_rhythm_constraints = {
      ...(next.world_rhythm_constraints ?? {}),
      ...validated.normalized,
    };
    return next;
  }

  if (patch.type === "appearance_style_shift") {
    if (patch.default_home_style) {
      next.appearance.default_home_style = patch.default_home_style.trim();
    }
    if (patch.default_outing_style) {
      next.appearance.default_outing_style = patch.default_outing_style.trim();
    }
    if (patch.default_exercise_style) {
      next.appearance.default_exercise_style = patch.default_exercise_style.trim();
    }
    if (patch.aesthetic_bias) {
      const bias = patch.aesthetic_bias.trim();
      next.soul.aesthetic_bias = bias;
      next.rich = { ...(next.rich ?? {}), aesthetic_bias: bias };
    }
    if (patch.style_constraints_remove || patch.style_constraints_add) {
      next.appearance.style_constraints = updateStringList(
        next.appearance.style_constraints,
        patch.style_constraints_remove,
        patch.style_constraints_add,
      );
    }
    return next;
  }

  if (patch.type === "living_environment_change") {
    if (patch.base_environment) {
      next.identity.base_environment = patch.base_environment.trim();
    }
    if (patch.common_zones_remove || patch.common_zones_add) {
      next.identity.common_zones = updateStringList(
        next.identity.common_zones,
        patch.common_zones_remove,
        patch.common_zones_add,
      );
    }
    if (patch.plausible_locations_add) {
      next.scene.plausible_locations = updateStringList(
        next.scene.plausible_locations,
        undefined,
        patch.plausible_locations_add,
      );
    }
    return next;
  }

  // durable_habit_change
  if (patch.long_term_habits_remove || patch.long_term_habits_add) {
    next.memory.long_term_habits = updateStringList(
      next.memory.long_term_habits,
      patch.long_term_habits_remove,
      patch.long_term_habits_add,
    );
  }
  if (patch.durable_commitments_add) {
    next.memory.durable_commitments = updateStringList(
      next.memory.durable_commitments,
      undefined,
      patch.durable_commitments_add,
    );
  }
  if (patch.important_non_temporal_facts_add) {
    next.memory.important_non_temporal_facts = updateStringList(
      next.memory.important_non_temporal_facts,
      undefined,
      patch.important_non_temporal_facts_add,
    );
  }
  if (patch.plausible_activities_add) {
    next.scene.plausible_activities = updateStringList(
      next.scene.plausible_activities,
      undefined,
      patch.plausible_activities_add,
    );
  }
  return next;
}
