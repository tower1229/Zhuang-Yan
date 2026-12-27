import type { PersonaContractV1, PersonaPatchV1 } from "../types/persona_contract";
import { requiredListErrors } from "./contract_rules";
import { resolveHome } from "../geography";
import { invalidRelocation, relocationHome } from "./home";
import { validateWorldRhythmConstraints } from "./rhythm";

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

function applyFields(
  contract: PersonaContractV1,
  patch: Exclude<PersonaPatchV1, { type: "relocation" }>,
): PersonaContractV1 {
  const next: PersonaContractV1 = structuredClone(contract);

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
      next.identity.base_environment_city_id = resolveHome(next.identity)?.id;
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

export function tryApplyPersonaPatch(contract: PersonaContractV1, patch: PersonaPatchV1):
  | { ok: true; contract: PersonaContractV1 }
  | { ok: false; reason: string } {
  if (patch.type === "relocation") {
    const home = relocationHome(patch);
    if (!home) return { ok: false, reason: invalidRelocation };
    const next = structuredClone(contract);
    // Retain the original description for recovery and moves back home.
    // Consumers can suppress it until a matching environment is supplied.
    if (next.identity.base_environment) {
      next.identity.base_environment_city_id ??= resolveHome(next.identity)?.id ?? "unverified";
    }
    Object.assign(next.identity, home);
    return { ok: true, contract: next };
  }
  const next = applyFields(contract, patch);
  const errors = requiredListErrors(next, contract);
  return errors.length ? { ok: false, reason: errors.join(", ") } : { ok: true, contract: next };
}

export function applyPersonaPatchToContract(
  contract: PersonaContractV1,
  patch: PersonaPatchV1,
): PersonaContractV1 {
  const result = tryApplyPersonaPatch(contract, patch);
  if (!result.ok) throw new Error(result.reason);
  return result.contract;
}
