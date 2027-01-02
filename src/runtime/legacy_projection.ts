import { SUPPORT_MODE_ORDER } from "../contracts/support_reception";
import { extractIdentityFields, patchIdentityManagedFields } from "../profile/identity_card";
import { extractMemoryManagedBlock, patchMemoryManagedBlock } from "../profile/memory_file";
import { renderPersonaProfileMarkdown } from "../profile/profile_markdown";
import { extractUserManagedDigestInput, inspectUser, patchUser, planUserUpdate } from "../profile/user_file";
import { PROFILE } from "../profile/workspace_draft";
import { hash, readTarget, replaceTarget, stamp } from "../profile/workspace_files";
import type { Guard, PersonaRecords } from "../storage/lifecycle_records";
import { ProfileSnapshots } from "../storage/profile_snapshots";
import { legacyTargets } from "../storage/projection_recovery";
import type { StoredPersonaRecordV2, WorkspaceTarget } from "../types/persona_contract";
import { report } from "./workspace_projection";

function legacyDigest(name: WorkspaceTarget, text?: string) {
  if (name === "IDENTITY.md") return stamp(extractIdentityFields(text ?? ""));
  if (text === undefined) return "missing";
  if (name === "USER.md") return hash(extractUserManagedDigestInput(text));
  if (name === "MEMORY.md") return hash(extractMemoryManagedBlock(text) ?? "");
  return hash(text);
}

/** A missing/cleared old note cannot prove it was never appended. Never silently recreate it. */
function legacyUser(previous: string, approved: string) {
  const view = inspectUser(approved);
  const actual = inspectUser(previous);
  for (const note of view.items) if (!actual.count(note)) throw new Error("Uncertain old Notes");
  const fields = { ...view.fields };
  for (const key of SUPPORT_MODE_ORDER) fields[key] ??= null;
  return patchUser(previous, planUserUpdate(previous, fields));
}

export type LegacyRetention = "MEMORY.md" | "USER.md";

export async function recoverLegacy(records: PersonaRecords, initial: StoredPersonaRecordV2, guard: Guard, retain?: LegacyRetention) {
  const pending = initial.pending_initialization;
  if (!pending || !legacyTargets(initial).length) throw new Error("No approved legacy initialization");
  if (retain && pending.remaining[0] !== retain) throw new Error("No matching legacy conflict");
  const review = { ...report(initial, pending.remaining), next: "/persona review-legacy" };
  const snapshot = await new ProfileSnapshots(records.store).read(initial);
  if (!snapshot) return { ...review, keep: "/persona review-legacy --keep-soul" };
  let matches: boolean;
  try {
    matches = stamp([snapshot.profile_text, snapshot.soul_text, snapshot.memory_text,
      pending.user_text, extractIdentityFields(pending.identity_text)]) === pending.draft_digest;
  } catch {
    return review;
  }
  let record = initial;
  for (const name of pending.remaining) {
    const next = structuredClone(record);
    const recovery = next.projection_recovery;
    try {
      guard();
      if (name === retain) {
        const previous = recovery.last_receipt;
        const retained = previous?.id === pending.draft_digest ? previous.retained ?? [] : [];
        recovery.last_receipt = { id: pending.draft_digest, kind: "v2", revision: record.revision, retained: [...retained, name] };
      } else {
        if (!pending.previous_digests[name] || !matches) {
          throw new Error("Incomplete old approval evidence");
        }
        const prior = readTarget(record.workspace_dir, name);
        const before = prior.text ?? "";
        let expected: string;
        if (name === PROFILE) expected = renderPersonaProfileMarkdown(record.contract, record);
        else if (name === "SOUL.md") expected = snapshot.soul_text.replace(/\r\n/g, "\n").replace(/\n*$/, "\n");
        else if (name === "MEMORY.md") {
          if (!snapshot.memory_text || !extractMemoryManagedBlock(snapshot.memory_text)) throw new Error("Invalid old memory");
          expected = patchMemoryManagedBlock(before, snapshot.memory_text);
        } else if (name === "USER.md") expected = legacyUser(before, pending.user_text);
        else expected = patchIdentityManagedFields(before, extractIdentityFields(pending.identity_text));
        if (prior.text !== expected) {
          if (legacyDigest(name, prior.text) !== pending.previous_digests[name]) throw new Error("File changed");
          replaceTarget(record.workspace_dir, name, prior, expected);
        }
        if (name === PROFILE) {
          recovery.profile_synced_revision = record.revision;
          recovery.baseline = { ...recovery.baseline, [name]: hash(expected) };
          delete recovery.pending_profile;
        }
        if (name === "IDENTITY.md") recovery.identity_synced_revision = record.revision;
      }
      next.pending_initialization!.remaining.shift();
      if (!next.pending_initialization!.remaining.length) delete next.pending_initialization;
      record = await records.save(record, next, guard);
    } catch {
      const result = { ...report(record, record.pending_initialization!.remaining), next: "/persona review-legacy" };
      if (name === "USER.md") return { ...result, keep: "/persona retain-old-user" };
      if (name === "MEMORY.md") return { ...result, keep: "/persona retain-old-memory" };
      return result;
    }
  }
  return report(record);
}
