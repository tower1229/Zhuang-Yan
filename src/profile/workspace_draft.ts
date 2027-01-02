import type { PersonaContractV1, ActiveTarget, PersonaPatchV1, PersonaSample, StoredPersonaRecordV2 } from "../types/persona_contract";
import { extractIdentityFields, patchIdentityManagedFields, type IdentityKey, type IdentityManagedFields } from "./identity_card";
import { patchUser, userEvidence, type UserUpdate } from "./user_file";
import { hash, stamp, maxBytes } from "./workspace_files";
import { renderPersonaProfileMarkdown, parsePersonaProfileMarkdown, buildPersonaContractFromProfile } from "./profile_markdown";

export const PROFILE = "persona/PERSONA_PROFILE.md";
export const COMMIT_TIME = "<commit time>";
export type Review = "passed" | "unavailable" | "disabled";
export type Operation =
  | { name: typeof PROFILE | "SOUL.md"; text: string }
  | { name: "IDENTITY.md"; values: IdentityManagedFields }
  | { name: "USER.md"; update: UserUpdate };
export type Target = Operation & {
  before: string;
  after: string;
  parts?: Record<string, [string, string]>;
  attempted?: boolean;
  checked?: boolean;
  backup?: string;
  carried?: boolean;
};

export interface ProjectionPlan {
  version: 1;
  id: string;
  revision: number;
  kind: "init" | "rebuild" | "adopt" | "sync" | "evolve" | "resolve" | "correct";
  targets: Target[];
  supersedes?: string;
  retained?: string[];
}

export interface WorkspaceDraft extends ProjectionPlan {
  workspaceKey: string;
  request?: string;
  basis: string;
  contract: PersonaContractV1;
  expires: number;
  source?: string;
  decision?: { name: ActiveTarget; digest: string; approved?: string };
  prose?: string[];
  similarity?: number;
  syncProfile?: boolean;
  sample?: PersonaSample;
  effect?: { id: string; patch: PersonaPatchV1 };
  review?: Review;
  warnings: string[];
  renderVersion: 1;
}
export type Files = Partial<Record<ActiveTarget, string | undefined>>;
export type DraftInput = Omit<WorkspaceDraft, "basis" | "targets" | "version" | "revision" | "renderVersion"> & {
  current?: StoredPersonaRecordV2;
  files: Files;
  soul?: string;
  identity?: IdentityManagedFields;
  user?: UserUpdate;
};

export function basis(record?: StoredPersonaRecordV2) {
  return record ? stamp(record) : "missing";
}

export function managedView(op: Operation, current: string | undefined): unknown {
  if (op.name === "USER.md") return userEvidence(current ?? "", op.update);
  if (op.name === "IDENTITY.md") {
    const fields = extractIdentityFields(current ?? "");
    return Object.fromEntries((Object.keys(op.values) as IdentityKey[]).sort().map((key) => [key, fields[key] ?? null]));
  }
  return current;
}

type MixedTarget = Exclude<Operation, { text: string }>;

// Per-field fingerprints let a local keep decision release one field without renewing any other write.
function fieldEvidence(op: MixedTarget, text?: string) {
  const fields: Record<string, string> = {};
  if (op.name === "USER.md") {
    const view = userEvidence(text ?? "", op.update);
    for (const key of Object.keys(op.update.fields).sort()) {
      fields[key] = stamp([Object.hasOwn(view.fields, key), view.fields[key as keyof typeof view.fields]]);
    }
    if (op.update.append) fields.notes = stamp(view.count);
  } else {
    const view = managedView(op, text) as Record<string, unknown>;
    for (const [key, value] of Object.entries(view)) fields[key] = stamp(value);
  }
  return fields;
}

export function evidence(op: Operation, current: string | undefined) {
  if (current === undefined) return "missing";
  return "text" in op ? hash(current) : stamp(fieldEvidence(op, current));
}

export function releaseField(prior: Target, key: string): Target | undefined {
  const next = structuredClone(prior);
  if (!next.parts || !Object.hasOwn(next.parts, key)) throw new Error("No matching field");
  if (next.name === "USER.md") {
    if (key === "notes") {
      delete next.update.append;
      delete next.attempted;
    } else delete next.update.fields[key as keyof typeof next.update.fields];
  } else if (next.name === "IDENTITY.md" && ["creature", "vibe", "emoji"].includes(key)) {
    delete next.values[key as IdentityKey];
  } else throw new Error("Locked field");
  delete next.parts[key];
  const parts = Object.entries(next.parts);
  if (!parts.length) return;
  const digest = (index: 0 | 1) => stamp(Object.fromEntries(parts.map(([name, values]) => [name, values[index]])));
  if (next.before !== "missing") next.before = digest(0);
  next.after = digest(1);
  next.carried = true;
  delete next.backup;
  return next;
}

export function applyTarget(op: Operation, current?: string) {
  let text: string;
  if (op.name === "USER.md") text = patchUser(current ?? "", op.update);
  else if (op.name === "IDENTITY.md") text = patchIdentityManagedFields(current ?? "", op.values);
  else text = op.text;
  if (Buffer.byteLength(text) > maxBytes(op.name)) throw new Error(`${op.name} exceeds size limit`);
  return text;
}

export function prepareTarget(op: Operation, current: string | undefined): Target {
  const next = applyTarget(op, current);
  if (applyTarget(op, next) !== next) throw new Error("Unstable file projection");
  const target: Target = { ...op, before: evidence(op, current), after: evidence(op, next) };
  if (!("text" in op)) {
    const before = fieldEvidence(op, current);
    const after = fieldEvidence(op, next);
    target.parts = Object.fromEntries(Object.keys(before).map((key) => [key, [before[key], after[key]]]));
  }
  return target;
}

export function canonicalProfile(contract: PersonaContractV1, revision: number, updated_at: string) {
  const meta = { revision, updated_at };
  const text = renderPersonaProfileMarkdown(contract, meta);
  const parsed = parsePersonaProfileMarkdown(text);
  if (parsed.parse_warnings.length || renderPersonaProfileMarkdown(buildPersonaContractFromProfile(parsed), meta) !== text) {
    throw new Error("PROFILE does not round-trip");
  }
  return text;
}

/** Pure. Only explicit target inputs and current managed state may influence a preview. */
export function assembleWorkspaceDraft(input: DraftInput): WorkspaceDraft {
  const { current, files, soul, identity, user, ...options } = input;
  const { kind, contract } = options;
  const initialize = kind === "init" || kind === "rebuild";
  if (initialize !== !!(soul && identity && user)) throw new Error("All four initialization projections are required");
  if (current && current.workspace_key !== options.workspaceKey) throw new Error("Workspace mismatch");
  if ((kind === "init" || kind === "adopt") && current?.managed) throw new Error("Already managed");
  if (!initialize && kind !== "adopt" && !current?.managed) throw new Error("No managed record");
  if (kind === "sync" && stamp(contract) !== stamp(current?.contract)) throw new Error("Changed contract");
  const revision = (current?.revision ?? 0) + (kind === "sync" ? 0 : 1);
  const draft: WorkspaceDraft = {
    ...options, version: 1, renderVersion: 1, revision, basis: basis(current), targets: [],
    warnings: [...options.warnings],
  };
  const add = (op: Operation) => {
    if (!Object.hasOwn(files, op.name)) throw new Error("Missing target inspection");
    draft.targets.push(prepareTarget(op, files[op.name]));
  };
  const profile = canonicalProfile(contract, revision, kind === "sync" ? current!.updated_at : COMMIT_TIME);
  const existing = files[PROFILE];
  if (kind === "adopt") {
    if (!existing || options.source !== hash(existing)) throw new Error("Adoption source changed");
    if (!options.syncProfile) return draft;
  }
  add({ name: PROFILE, text: profile });
  const baseline = current?.projection_recovery.baseline;
  if (existing !== undefined && baseline?.[PROFILE] !== hash(existing) && kind !== "adopt") {
    if (kind === "sync" && existing !== profile) throw new Error("PROFILE changed or baseline unknown. Review and correct first.");
    if (kind === "evolve") throw new Error("PROFILE changed or baseline unknown. Reconcile before evolving.");
    if (kind !== "sync") draft.warnings.push("review_existing_profile");
  }
  if (existing && draft.targets[0].before !== draft.targets[0].after &&
      (kind === "adopt" || baseline?.[PROFILE] !== hash(existing))) draft.targets[0].backup = hash(existing);
  if (initialize) {
    if (files["SOUL.md"] !== undefined) {
      draft.warnings.push(hash(files["SOUL.md"]!) === baseline?.["SOUL.md"] ? "replace_soul" : "edited_or_unverified_soul");
    }
    if (current?.contract.soul.closeness_preference) draft.warnings.push("remove_legacy_profile_closeness");
    if (!draft.retained?.includes("SOUL.md")) add({ name: "SOUL.md", text: soul! });
    add({ name: "USER.md", update: user! });
    add({ name: "IDENTITY.md", values: identity! });
  } else if (options.effect?.patch.type === "relocation") {
    const home = contract.identity;
    if (!files["IDENTITY.md"]) throw new Error("Missing IDENTITY.md for relocation");
    add({ name: "IDENTITY.md", values: {
      city: home.home_city, homeCountry: home.home_country, homeTimezone: home.home_timezone,
    } });
  }
  return draft;
}

/** Freeze the only server-derived value. Recovery never consults another renderer. */
export function freezePlan(draft: WorkspaceDraft, updated: string): ProjectionPlan {
  const { id, kind, revision, supersedes, retained } = draft;
  const targets = structuredClone(draft.targets);
  for (const target of targets) {
    if (target.name === PROFILE && target.text.includes(`\n- updated_at: ${COMMIT_TIME}\n`)) {
      target.text = target.text.replace(`\n- updated_at: ${COMMIT_TIME}\n`, `\n- updated_at: ${updated}\n`);
      target.after = hash(target.text);
    }
  }
  return { version: 1, id, kind, revision, targets, supersedes, retained };
}
