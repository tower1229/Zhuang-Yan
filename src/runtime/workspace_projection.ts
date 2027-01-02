import { setTimeout as delay } from "node:timers/promises";
import { applyTarget, evidence, PROFILE, type Target, type WorkspaceDraft } from "../profile/workspace_draft";
import { hash, preserveTarget, readTarget, replaceTarget } from "../profile/workspace_files";
import type { Guard, PersonaRecords } from "../storage/lifecycle_records";
import type { StoredPersonaRecordV2 } from "../types/persona_contract";

export type ProjectionResult = {
  committed: true;
  revision: number;
  synchronized: boolean;
  host_loaded: "unknown";
  pending: string[];
  retained?: string[];
};

export function report(record: StoredPersonaRecordV2, pending: string[] = []): ProjectionResult {
  return {
    committed: true, revision: record.revision, synchronized: !pending.length, host_loaded: "unknown",
    pending, retained: record.projection_recovery.last_receipt?.retained,
  };
}

export function verifySources(dir: string, draft: WorkspaceDraft) {
  if (draft.decision) {
    const source = readTarget(dir, draft.decision.name).text;
    if ((source === undefined ? "missing" : hash(source)) !== draft.decision.digest) throw new Error("Decision source changed");
  }
  if (draft.source) {
    const original = readTarget(dir, PROFILE).text;
    if (!original || hash(original) !== draft.source) throw new Error("Adoption source changed");
  }
  for (const target of draft.targets) {
    if (target.carried) continue;
    const { text } = readTarget(dir, target.name);
    if (evidence(target, text) !== target.before) throw new Error("Managed content changed. Review the new diff.");
    if (evidence(target, applyTarget(target, text)) !== target.after) throw new Error("Projected content changed");
    if (target.backup && (text === undefined || hash(text) !== target.backup)) throw new Error("Backup source changed");
  }
}

export function preserveReplacedFiles(dir: string, draft: WorkspaceDraft) {
  for (const target of draft.targets) {
    if (!target.carried && target.backup) preserveTarget(dir, target.name, target.backup);
  }
}

function status(dir: string, target: Target) {
  const current = readTarget(dir, target.name);
  const actual = evidence(target, current.text);
  if (actual === target.after) return { done: true as const };
  if (target.checked || target.before !== actual) throw new Error("Projection conflict");
  const next = applyTarget(target, current.text);
  if (evidence(target, next) !== target.after) throw new Error("Projection mismatch");
  return { done: false as const, current, next };
}

async function replace(dir: string, target: Target, guard: Guard) {
  for (let attempt = 0; ; attempt++) {
    guard();
    const check = status(dir, target);
    if (check.done) return;
    try {
      replaceTarget(dir, target.name, check.current, check.next);
      if (!status(dir, target).done) throw new Error("Projection not verified");
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (target.attempted || attempt >= 2 || !code || !["EBUSY", "EPERM", "EACCES"].includes(code)) throw error;
      await delay(10 * (attempt + 1));
    }
  }
}

/** The public profile is the last step, including recovery of older profile-first plans. */
export async function projectWorkspace(records: PersonaRecords, initial: StoredPersonaRecordV2, guard: Guard) {
  let record = initial;
  const dir = initial.workspace_dir;
  const plan = initial.projection_recovery.plan;
  if (!plan || plan.version !== 1 || plan.revision !== initial.revision ||
      initial.projection_recovery.last_receipt?.id !== plan.id) throw new Error("No matching committed plan");

  const checkpoint = async (index: number, action: "attempted" | "checked") => {
    const next = structuredClone(record);
    const target = next.projection_recovery.plan!.targets[index];
    target[action] = true;
    record = await records.save(record, next, guard);
  };

  const failures = new Set<string>();
  const ordered = plan.targets.map((target, index) => ({ target, index }))
    .sort((a, b) => Number(a.target.name === PROFILE) - Number(b.target.name === PROFILE));
  for (const { target, index: i } of ordered) {
    try {
      guard();
      if (target.name === PROFILE) {
        if (failures.size || plan.targets.some(t => t.name !== PROFILE && !status(dir, t).done)) {
          throw new Error("Prerequisite files not synchronized");
        }
      }
      if (!status(dir, target).done) {
        const append = target.name === "USER.md" && target.update.append;
        if (append && append.expected > append.before) {
          if (target.attempted) throw new Error("Uncertain Notes append. Check the original note.");
          await checkpoint(i, "attempted");
        }
        await replace(dir, record.projection_recovery.plan!.targets[i], guard);
      }
      if (!target.checked) await checkpoint(i, "checked");
    } catch {
      failures.add(target.name);
    }
  }

  const next = structuredClone(record);
  const recovery = next.projection_recovery;
  recovery.baseline ??= {};
  for (const target of plan.targets) {
    try {
      guard();
      if (!status(dir, target).done) throw new Error("Recheck failed");
      recovery.baseline[target.name] = target.after;
      if (target.name === PROFILE) recovery.profile_synced_revision = record.revision;
      if (target.name === "IDENTITY.md") {
        recovery.identity_synced_revision = record.revision;
        recovery.identity_fields = { ...recovery.identity_fields,
          ...Object.fromEntries(Object.entries(target.parts ?? {}).map(([k, v]) => [k, v[1]])) };
      }
    } catch {
      failures.add(target.name);
    }
  }
  if (failures.size) return report(record, [...failures]);
  delete recovery.plan;
  delete recovery.last_projection_error;
  recovery.last_synced_at = new Date().toISOString();
  try {
    const saved = await records.save(record, next, () => {
      guard();
      for (const target of plan.targets) if (!status(dir, target).done) throw new Error("Target changed");
    });
    return report(saved);
  } catch {
    // The authority transition succeeded. Do not suggest starting another paid interview.
    return { ...report(record, plan.targets.map(t => t.name)), code: "checkpoint_pending", next: "/persona recover" };
  }
}
