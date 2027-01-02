import { randomBytes } from "node:crypto";
import { applyPersonaPatchToContract, validatePersonaPatchV1 } from "../contracts/patch_validator";
import {
  assembleWorkspaceDraft, basis, canonicalProfile, evidence, PROFILE, prepareTarget, releaseField,
  type Files, type Target, type WorkspaceDraft,
} from "../profile/workspace_draft";
import { inspectUser, planUserUpdate } from "../profile/user_file";
import { hash, readTarget, stamp } from "../profile/workspace_files";
import { identityConflicts } from "../profile/ownership";
import { validateProfile } from "../quality/profile_validation";
import type { Guard, Workspace } from "../storage/lifecycle_records";
import { PersonaStateStore } from "../storage/persona_state_store";
import { hasPending, legacySelection, legacyTargets } from "../storage/projection_recovery";
import type { ActiveTarget, StoredPersonaRecordV2 } from "../types/persona_contract";
import { recoverLegacy, type LegacyRetention } from "./legacy_projection";
import { preserveReplacedFiles, projectWorkspace, report, verifySources } from "./workspace_projection";

export const nonce = () => randomBytes(12).toString("hex");

export function readFiles(ws: Workspace, names: readonly ActiveTarget[]) {
  const files: Files = {};
  for (const name of names) files[name] = readTarget(ws.dir, name).text;
  return files;
}

export function importDraft(ws: Workspace, current: StoredPersonaRecordV2 | undefined, sync: boolean, expires: number) {
  if (current?.managed || hasPending(current)) throw new Error("Already managed");
  const files = readFiles(ws, [PROFILE]);
  const text = files[PROFILE];
  if (!text) throw new Error("Missing profile");
  const validated = validateProfile(text, "legacy");
  if (validated.errors.length) throw new Error("Invalid profile");
  return assembleWorkspaceDraft({
    id: nonce(), kind: "adopt", expires, workspaceKey: ws.key, current, files,
    contract: validated.contract, source: hash(text), syncProfile: sync,
    warnings: [...(validated.parseWarnings.length ? ["legacy_fields_ignored"] : []),
      ...(sync ? ["canonicalize_profile"] : [])],
  });
}

export function syncDraft(ws: Workspace, current: StoredPersonaRecordV2, expires: number) {
  if (hasPending(current)) throw new Error("Pending projection");
  return assembleWorkspaceDraft({
    id: nonce(), kind: "sync", expires, workspaceKey: ws.key, current, contract: current.contract,
    files: readFiles(ws, [PROFILE]), warnings: [],
  });
}

function backup(target: Target, source?: string): Target {
  if (source !== undefined && target.after !== target.before) target.backup = hash(source);
  return target;
}

function carry(target: Target): Target {
  const next = { ...target, carried: true };
  delete next.backup;
  return next;
}

export function changeDraft(ws: Workspace, record: StoredPersonaRecordV2, expires: number,
  event: string, revision: number, patch: unknown, correction = false): WorkspaceDraft {
  if (!record.managed || record.revision !== revision || !event || event.length > 180 || /[\p{Cc}]/u.test(event)) {
    throw new Error("Invalid event or revision");
  }
  const prior = record.projection_recovery.plan;
  if (hasPending(record) && (!correction || !prior)) throw new Error("Pending projection");
  const clearLegacy = correction && patch === "clear-legacy-closeness";
  const result = validatePersonaPatchV1(patch);
  if (!result.ok && !clearLegacy) throw new Error("Invalid change");
  const effect = result.ok ? { id: event, patch: result.patch } : undefined;
  const contract = effect ? applyPersonaPatchToContract(record.contract, effect.patch) : structuredClone(record.contract);
  if (clearLegacy) delete contract.soul.closeness_preference;
  if (stamp(contract) === stamp(record.contract)) throw new Error("No change");
  const relocate = effect?.patch.type === "relocation";
  const files = readFiles(ws, relocate ? [PROFILE, "IDENTITY.md"] : [PROFILE]);
  const draft = assembleWorkspaceDraft({
    id: nonce(), kind: correction ? "correct" : "evolve", workspaceKey: ws.key, current: record,
    contract, expires, files, effect, warnings: [],
  });
  if (relocate && !correction) {
    const card = draft.targets.find(target => target.name === "IDENTITY.md");
    if (card?.name === "IDENTITY.md" && identityConflicts(record, files["IDENTITY.md"]!, card.values)) {
      throw new Error("existing_content:IDENTITY.md");
    }
  }
  if (correction) {
    draft.supersedes = prior?.id;
    draft.retained = prior?.retained;
    for (const target of draft.targets) backup(target, files[target.name]);
    for (const old of prior?.targets ?? []) {
      if (old.name === PROFILE) continue;
      if (old.name === "IDENTITY.md" && relocate) {
        const index = draft.targets.findIndex((t) => t.name === old.name);
        const target = draft.targets[index];
        if (target.name !== "IDENTITY.md") throw new Error("Missing relocation");
        const text = files[old.name];
        const updated = { ...old.values, ...target.values };
        draft.targets[index] = backup(prepareTarget({ name: old.name, values: updated }, text), text);
      } else draft.targets.push(carry(old));
    }
  }
  return draft;
}

export async function reviewLegacy(records: PersonaStateStore, ws: Workspace, current: StoredPersonaRecordV2,
  expires: number, keepSoul: boolean): Promise<WorkspaceDraft> {
  const pending = legacyTargets(current);
  if (!pending.length || (keepSoul && !pending.includes("SOUL.md"))) throw new Error("No prior projection");
  const { targets: names, retained } = legacySelection(current, keepSoul);
  const soul = names.includes("SOUL.md") ? (await records.snapshots.read(current))?.soul_text : undefined;
  const { identity: home, rich } = current.contract;
  const identity = Object.fromEntries(Object.entries({
    city: home.home_city, homeCountry: home.home_country, homeTimezone: home.home_timezone,
    ...(current.pending_initialization && {
      name: rich?.display_name, age: rich?.age, gender: rich?.gender, language: rich?.primary_language, mbti: rich?.mbti,
    }),
  }).filter(([, value]) => value !== undefined));
  const targets = names.map((name) => {
    const text = readTarget(ws.dir, name).text;
    if (name === "SOUL.md") {
      if (typeof soul !== "string" || !soul.trim()) throw new Error("legacy_voice_unavailable");
      return backup(prepareTarget({ name, text: soul }, text), text);
    }
    return backup(prepareTarget(name === PROFILE
      ? { name, text: canonicalProfile(current.contract, current.revision, current.updated_at) }
      : { name, values: identity }, text), text);
  });
  return {
    version: 1, renderVersion: 1, id: nonce(), kind: "resolve", expires, workspaceKey: ws.key,
    contract: current.contract, revision: current.revision, basis: basis(current),
    supersedes: "legacy:" + basis(current), targets, retained,
    warnings: ["legacy_projection_needs_review", ...(soul ? ["unverified_legacy_voice"] : []),
      ...(keepSoul ? ["retained_voice"] : [])],
  };
}

export function resolutionDraft(ws: Workspace, current: StoredPersonaRecordV2, expires: number,
  name: ActiveTarget, action: "keep" | "restore", key?: string): WorkspaceDraft {
  if (current.pending_initialization || legacyTargets(current).length) throw new Error("Legacy recovery required");
  const plan = current.projection_recovery.plan;
  const old = plan?.targets.find((t) => t.name === name);
  const text = readTarget(ws.dir, name).text;
  const digest = text === undefined ? "missing" : hash(text);
  const targets = (plan?.targets ?? []).filter((t) => t.name !== name).map(carry);
  const retained = [...plan?.retained ?? []];
  if (!old && (plan || name !== PROFILE || action !== "restore")) throw new Error("No matching target");
  if (action === "keep") retained.push([name, key].filter(Boolean).join("."));
  if (name === PROFILE) {
    if (key || action !== "restore") throw new Error("Correct the contract or restore the canonical PROFILE");
    targets.push(backup(prepareTarget({ name, text: canonicalProfile(current.contract, current.revision, current.updated_at) }, text), text));
  } else if (old?.name === "SOUL.md") {
    if (key) throw new Error("SOUL is a whole-file decision");
    if (action === "restore") targets.push(backup(prepareTarget({ name: old.name, text: old.text }, text), text));
  } else if (action === "keep" && old && key) {
    const next = releaseField(old, key);
    if (next) targets.push(next);
  } else if (action === "restore" && old?.name === "IDENTITY.md") {
    if (key) throw new Error("Review the complete managed identity");
    targets.push(backup(prepareTarget({ name: old.name, values: old.values }, text), text));
  } else if (action === "restore" && old?.name === "USER.md") {
    const update = structuredClone(old.update);
    if (key && key !== "notes") throw new Error("Invalid USER decision");
    if (old.attempted && update.append && key !== "notes") throw new Error("Resolve Notes first");
    if (key === "notes") {
      if (!update.append) throw new Error("No approved note");
      const count = inspectUser(text ?? "").count(update.append.value);
      if (count >= update.append.expected) throw new Error("Approved note already present");
      const fields = releaseField(old, "notes");
      if (fields) {
        const actual = evidence(fields, text);
        if (actual !== fields.after && (fields.checked || actual !== fields.before)) {
          throw new Error("Resolve conflicting fields before appending");
        }
      }
      update.append = planUserUpdate(text ?? "", {}, update.append.value, true).append;
    }
    if (Object.keys(update.fields).length || update.append) targets.push(prepareTarget({ name: old.name, update }, text));
  } else throw new Error("Invalid recovery decision");
  return {
    version: 1, renderVersion: 1, id: nonce(), kind: "resolve", expires, workspaceKey: ws.key,
    contract: current.contract, revision: current.revision, basis: basis(current), supersedes: plan?.id,
    targets, retained, decision: { name, digest, approved: action === "keep" ? old?.after : undefined },
    warnings: ["local_recovery_review", ...(name === "SOUL.md" && action === "keep" ? ["retained_voice"] : [])],
  };
}

export class PersonaLifecycleService {
  constructor(readonly records: PersonaStateStore) {}

  /** The caller holds the workspace queue. Validate sources again at the final CAS. */
  async commit(ws: Workspace, draft: WorkspaceDraft, guard: Guard) {
    guard();
    if (draft.kind === "init" || draft.kind === "rebuild") {
      // Managed fields are rechecked below. Back up the latest independent metadata too.
      const card = draft.targets.find(t => t.name === "IDENTITY.md" && t.backup);
      if (card) {
        const { text } = readTarget(ws.dir, card.name);
        if (text === undefined || evidence(card, text) !== card.before) throw new Error("Managed content changed");
        draft = { ...draft, targets: draft.targets.map(t => t === card ? { ...t, backup: hash(text) } : t) };
      }
    }
    const verify = () => {
      guard();
      verifySources(ws.dir, draft);
    };
    verify();
    preserveReplacedFiles(ws.dir, draft);
    const record = await this.records.accept(ws, draft, verify);
    if (!record.projection_recovery.plan) return report(record);
    return projectWorkspace(this.records, record, guard);
  }

  async recover(ws: Workspace, guard: Guard, retain?: LegacyRetention) {
    const current = await this.records.get(ws.key);
    if (!current) throw new Error("No managed record");
    if (current.pending_initialization) return recoverLegacy(this.records, current, guard, retain);
    if (retain) throw new Error("No legacy write pending");
    if (current.projection_recovery.plan) return projectWorkspace(this.records, current, guard);
    if (hasPending(current)) return { ...report(current, legacyTargets(current)), next: "/persona review-legacy" };
    return { ...report(current), synchronized: "unknown", action: "nothing_pending" };
  }
}
