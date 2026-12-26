import type { PersonaContractV1 } from "../types/persona_contract";

// Existing adopted profiles may lack required draft fields. An evolution can
// repair those omissions but must not introduce new ones.
const REQUIRED_LISTS = [
  ["Identity missing common_zones", (c) => c.identity.common_zones],
  ["Identity missing routine_context", (c) => c.identity.routine_context],
  ["Soul missing values", (c) => c.soul.values],
  ["Appearance Tendencies missing change_triggers", (c) => c.appearance.change_triggers],
  ["Appearance Tendencies missing non_triggers", (c) => c.appearance.non_triggers],
  ["Appearance Tendencies missing style_constraints", (c) => c.appearance.style_constraints],
  ["Scene Anchors missing plausible_locations", (c) => c.scene.plausible_locations],
  ["Scene Anchors missing plausible_activities", (c) => c.scene.plausible_activities],
] satisfies [string, (contract: PersonaContractV1) => string[]][];

export function requiredListErrors(next: PersonaContractV1, previous?: PersonaContractV1): string[] {
  const errors: string[] = [];
  for (const [message, read] of REQUIRED_LISTS) {
    if (!read(next).length && (!previous || read(previous).length)) {
      errors.push(`PERSONA_PROFILE.md ${message}`);
    }
  }
  if ((["must", "should", "avoid"] as const).some((key) => {
    return !next.constraints[key].length && (!previous || previous.constraints[key].length);
  })) {
    errors.push("PERSONA_PROFILE.md Constraint Rules must provide non-empty must, should, and avoid lists");
  }
  return errors;
}
