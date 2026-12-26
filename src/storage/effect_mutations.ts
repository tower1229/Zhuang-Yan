import { randomBytes } from "node:crypto";
import { tryApplyPersonaPatch } from "../contracts/apply_patch";
import { validatePersonaPatchV1 } from "../contracts/patch_validator";
import type {
  CommittedEventRecord, PersonaContractV1, PersonaPatchV1, PreparedReceiptRecord, StoredPersonaRecordV2,
} from "../types/persona_contract";
import type { EffectHistory } from "./effect_history";
import type { CasDecision } from "./lifecycle_records";
import { pendingLocation } from "./projection_recovery";

export const MAX_PENDING_RECEIPTS = 32;

type Failure = { status: "rejected" | "unavailable"; revision?: number; reason: string };

// On replay revision and updated_at identify the event, while the contract and
// workspace projection always come from the current record.
type EventVersions = {
  revision: number;
  updated_at: string;
  current_revision: number;
  current_updated_at: string;
};

export type PrepareEffectResult =
  | { status: "prepared"; receipt_id: string; revision: number; patch_digest: string; expires_at: string }
  | ({ status: "already_committed"; patch_digest: string } & EventVersions)
  | Failure;

export type CommitEffectResult =
  | ({ status: "committed"; contract: PersonaContractV1; record: StoredPersonaRecordV2 }
    & EventVersions
    & ({ idempotent: true } | { idempotent: false; patch: PersonaPatchV1 }))
  | Failure;

function eventVersions(record: StoredPersonaRecordV2, event: CommittedEventRecord): EventVersions {
  return {
    revision: event.revision,
    updated_at: event.committed_at,
    current_revision: record.revision,
    current_updated_at: record.updated_at,
  };
}

function pruneReceipts(
  receipts: Record<string, PreparedReceiptRecord>,
  nowMs: number,
): Record<string, PreparedReceiptRecord> {
  const live = Object.values(receipts).filter((receipt) => {
    const expiresMs = Date.parse(receipt.expires_at);
    return !receipt.consumed_at && Number.isFinite(expiresMs) && expiresMs > nowMs;
  });
  live.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const next: Record<string, PreparedReceiptRecord> = {};
  for (const item of live.slice(-MAX_PENDING_RECEIPTS)) {
    next[item.receipt_id] = item;
  }
  return next;
}

function reject(revision: number, reason: string): CasDecision<Failure> {
  return { write: false, result: { status: "rejected", revision, reason } };
}

function checkReceipt(
  receipt: PreparedReceiptRecord | undefined,
  eventId: string,
  digest: string,
  revision: number,
  now: number,
): { ok: true; patch: PersonaPatchV1 } | { ok: false; reason: string } {
  if (!receipt) return { ok: false, reason: "receipt_not_found_or_consumed" };
  if (receipt.consumed_at) return { ok: false, reason: "receipt_already_consumed" };
  const expires = Date.parse(receipt.expires_at);
  if (!Number.isFinite(expires) || expires <= now) return { ok: false, reason: "receipt_expired" };
  if (receipt.transition_event_id !== eventId || receipt.patch_digest !== digest) {
    return { ok: false, reason: "receipt_correlation_mismatch" };
  }
  // Older versions could prepare multiline values. Enforce today's field rules
  // before these values enter a contract or a managed Markdown file.
  const validated = validatePersonaPatchV1(receipt.patch);
  if (!validated.ok) return validated;
  if (validated.digest !== digest) return { ok: false, reason: "receipt_correlation_mismatch" };
  if (receipt.expected_revision !== revision) {
    return { ok: false, reason: `revision_stale: receipt prepared for revision ${receipt.expected_revision}, current is ${revision}` };
  }
  return { ok: true, patch: validated.patch };
}

export class EffectMutations {
  constructor(private readonly history: EffectHistory, private readonly now: () => number) {}

  private async inspect(
    current: StoredPersonaRecordV2 | undefined, eventId: string, digest: string,
  ): Promise<CasDecision<Failure> | { record: StoredPersonaRecordV2; event?: CommittedEventRecord }> {
    if (!current?.managed || current.pending_initialization) {
      const reason = current?.managed ? "projection_pending" : "managed_profile_required";
      return { write: false, result: { status: "unavailable", reason } };
    }
    const event = await this.history.find(current, eventId);
    if (event && event.patch_digest !== digest) {
      return reject(current.revision, `transition_event_id "${eventId}" already committed with a different patch_digest`);
    }
    return { record: current, event };
  }

  async prepare(
    current: StoredPersonaRecordV2 | undefined,
    eventId: string,
    digest: string,
    request: { patch: PersonaPatchV1; expectedRevision?: number; ttlMs: number },
  ): Promise<CasDecision<PrepareEffectResult>> {
    const check = await this.inspect(current, eventId, digest);
    if ("result" in check) return check;
    const { record, event } = check;
    if (event) {
      return {
        write: false,
        result: { status: "already_committed", ...eventVersions(record, event), patch_digest: digest },
      };
    }
    if (request.expectedRevision !== undefined && request.expectedRevision !== record.revision) {
      return reject(record.revision, `revision_mismatch: expected ${request.expectedRevision}, current ${record.revision}`);
    }
    const preview = tryApplyPersonaPatch(record.contract, request.patch);
    if (!preview.ok) return reject(record.revision, preview.reason);

    const now = this.now();
    const receiptId = `rcpt_${randomBytes(16).toString("hex")}`;
    const expires = new Date(now + request.ttlMs).toISOString();
    const receipt: PreparedReceiptRecord = {
      receipt_id: receiptId,
      transition_event_id: eventId,
      patch: request.patch,
      patch_digest: digest,
      expected_revision: record.revision,
      created_at: new Date(now).toISOString(),
      expires_at: expires,
    };
    const live = pruneReceipts({ ...record.pending_receipts, [receiptId]: receipt }, now);
    return {
      write: true,
      next: { ...record, pending_receipts: live },
      result: {
        status: "prepared", receipt_id: receiptId, revision: record.revision,
        patch_digest: digest, expires_at: expires,
      },
    };
  }

  async commit(
    current: StoredPersonaRecordV2 | undefined,
    eventId: string,
    digest: string,
    request: { receiptId: string } | { patch: PersonaPatchV1 },
  ): Promise<CasDecision<CommitEffectResult>> {
    const check = await this.inspect(current, eventId, digest);
    if ("result" in check) return check;
    const { record, event } = check;
    if (event) {
      return {
        write: false,
        result: {
          status: "committed", idempotent: true, ...eventVersions(record, event),
          contract: structuredClone(record.contract), record: structuredClone(record),
        },
      };
    }
    const now = this.now();
    let patch: PersonaPatchV1;
    if ("receiptId" in request) {
      const receipt = Object.hasOwn(record.pending_receipts, request.receiptId)
        ? record.pending_receipts[request.receiptId] : undefined;
      const checked = checkReceipt(receipt, eventId, digest, record.revision, now);
      if (!checked.ok) return reject(record.revision, checked.reason);
      patch = checked.patch;
    } else {
      patch = request.patch;
    }

    // Recheck even pre-upgrade receipts on every CAS observation before archiving anything.
    const applied = tryApplyPersonaPatch(record.contract, patch);
    if (!applied.ok) return reject(record.revision, applied.reason);
    const appliedAt = new Date(now).toISOString();
    const revision = record.revision + 1;
    const change = { transition_event_id: eventId, patch_digest: digest, domain: patch.type, revision };
    const committed = { ...change, committed_at: appliedAt };
    const receipts = pruneReceipts(record.pending_receipts, now);
    if ("receiptId" in request) delete receipts[request.receiptId];
    const projection = { ...record.projection_recovery };
    if (patch.type === "relocation") {
      projection.pending_location = { ...pendingLocation(record), ...patch };
    }
    const next: StoredPersonaRecordV2 = {
      ...record,
      contract: applied.contract,
      revision,
      updated_at: appliedAt,
      committed_events: await this.history.append(record, committed),
      pending_receipts: receipts,
      last_evolutions: {
        ...record.last_evolutions,
        [patch.type]: { ...change, patch, applied_at: appliedAt },
      },
      projection_recovery: projection,
    };
    return {
      write: true, next,
      result: {
        status: "committed", idempotent: false, ...eventVersions(next, committed),
        contract: next.contract, patch, record: next,
      },
    };
  }
}
