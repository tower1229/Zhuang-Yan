import { accessSync, constants, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ActiveTarget, InterviewSessionState, StoredPersonaRecordV2 } from "../types/persona_contract";
import { extractIdentityFields, MANAGED_FIELDS, type IdentityManagedFields } from "./identity_card";
import { evidence, PROFILE, type Files } from "./workspace_draft";
import { hash, stamp } from "./workspace_files";

// Exact SOUL body in the shipped 2026.12.21 and 2026.12.26 workspace templates.
// Only line endings and the optional terminating line break may vary.
const DEFAULT_SOUL = "5cb3115c697890c368f2ef73306ca30f8507092bfbefb1d4f95f8665b2bb8523";

export function isHostSoul(text: string) {
  return hash(text.replaceAll("\r\n", "\n").replace(/\n$/, "")) === DEFAULT_SOUL;
}

export function assertWritable(dir: string, files: Files) {
  for (const name of Object.keys(files) as ActiveTarget[]) {
    const path = join(dir, name);
    const parent = dirname(path);
    accessSync(existsSync(parent) ? parent : dir, constants.W_OK);
    if (files[name] !== undefined) accessSync(path, constants.W_OK);
  }
}

export function identityConflicts(current: StoredPersonaRecordV2 | undefined, text: string, values: IdentityManagedFields) {
  const existing = extractIdentityFields(text);
  const baseline = current?.projection_recovery;
  const all = Object.fromEntries(MANAGED_FIELDS.map(([name]) => [name, existing[name]]));
  if (baseline?.baseline?.["IDENTITY.md"] === evidence({ name: "IDENTITY.md", values: all }, text)) return false;
  return MANAGED_FIELDS.some(([key]) => Object.hasOwn(values, key) && existing[key] &&
    existing[key] !== values[key] && baseline?.identity_fields?.[key] !== stamp(existing[key]));
}

export function checkOwnership(state: InterviewSessionState, current: StoredPersonaRecordV2 | undefined, files: Files,
  values: IdentityManagedFields) {
  for (const name of [PROFILE, "SOUL.md", "IDENTITY.md"] as const) {
    const text = files[name];
    if (text === undefined) continue;
    const digest = hash(text);
    if (state.replacements?.[name] === digest) continue;
    if (name === "IDENTITY.md") {
      if (!identityConflicts(current, text, values)) continue;
    } else if (current?.projection_recovery.baseline?.[name] === digest ||
        (name === "SOUL.md" && (isHostSoul(text) || state.keepSoul === digest))) continue;
    throw new Error("existing_content:" + name);
  }
}
