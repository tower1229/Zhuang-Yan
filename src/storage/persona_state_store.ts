import crypto from "node:crypto";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import {
  applyPersonaPatchToContract,
  computePatchDigest,
  validatePersonaPatchV1,
} from "../contracts/patch_validator";
import type {
  CommittedEventRecord,
  DraftSnapshot,
  PersonaContractV1,
  PersonaPatchV1,
  PreparedReceiptRecord,
  StoredPersonaRecordV2,
} from "../types/persona_contract";
import {
  buildWorkspaceScopeKey,
  KeyedStoreV2Like,
  normalizeWorkspacePath,
} from "./keyed_store_adapter";

const DEFAULT_MAX_CAS_RETRIES = 8;
const DEFAULT_RECEIPT_TTL_MS = 300_000;
export const MAX_COMMITTED_EVENTS = 200;
export const MAX_PENDING_RECEIPTS = 32;

export type PrepareEffectResult =
  | {
      status: "prepared";
      receipt_id: string;
      revision: number;
      patch_digest: string;
      expires_at: string;
    }
  | {
      status: "already_committed";
      revision: number;
      updated_at: string;
      patch_digest: string;
    }
  | {
      status: "rejected" | "unavailable";
      revision?: number;
      reason: string;
    };

export type CommitEffectResult =
  | {
      status: "committed";
      idempotent: true;
      revision: number;
      updated_at: string;
      contract: PersonaContractV1;
      record: StoredPersonaRecordV2;
    }
  | {
      status: "committed";
      idempotent: false;
      revision: number;
      updated_at: string;
      contract: PersonaContractV1;
      patch: PersonaPatchV1;
      record: StoredPersonaRecordV2;
    }
  | {
      status: "rejected" | "unavailable";
      revision?: number;
      reason: string;
    };

export type LifecycleWriteResult =
  | {
      ok: true;
      revision: number;
      updated_at: string;
      record: StoredPersonaRecordV2;
    }
  | {
      ok: false;
      code: string;
      reason: string;
      revision?: number;
    };

function stripUndefinedDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function pruneReceipts(
  receipts: Record<string, PreparedReceiptRecord>,
  nowMs: number,
  maxCount = MAX_PENDING_RECEIPTS,
): Record<string, PreparedReceiptRecord> {
  const live = Object.values(receipts).filter((receipt) => {
    const expiresMs = Date.parse(receipt.expires_at);
    return !receipt.consumed_at && Number.isFinite(expiresMs) && expiresMs > nowMs;
  });
  live.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const kept = live.length > maxCount ? live.slice(live.length - maxCount) : live;
  const next: Record<string, PreparedReceiptRecord> = {};
  for (const item of kept) {
    next[item.receipt_id] = item;
  }
  return next;
}

function pruneCommittedEvents(
  events: Record<string, CommittedEventRecord>,
  maxCount = MAX_COMMITTED_EVENTS,
): Record<string, CommittedEventRecord> {
  const entries = Object.values(events);
  if (entries.length <= maxCount) return { ...events };
  entries.sort((a, b) => Date.parse(a.committed_at) - Date.parse(b.committed_at));
  const kept = entries.slice(entries.length - maxCount);
  const next: Record<string, CommittedEventRecord> = {};
  for (const item of kept) {
    next[item.transition_event_id] = item;
  }
  return next;
}

export class PersonaStateStore {
  private readonly store: KeyedStoreV2Like<StoredPersonaRecordV2>;
  private readonly snapshotStore: KeyedStoreV2Like<DraftSnapshot>;
  private readonly queue: KeyedAsyncQueue;
  private readonly maxCasRetries: number;
  private readonly nowFn: () => number;

  constructor(
    store: KeyedStoreV2Like<StoredPersonaRecordV2>,
    options: {
      snapshotStore?: KeyedStoreV2Like<DraftSnapshot>;
      queue?: KeyedAsyncQueue;
      maxCasRetries?: number;
      now?: () => number;
    } = {},
  ) {
    this.store = store;
    this.snapshotStore =
      options.snapshotStore ?? (store as unknown as KeyedStoreV2Like<DraftSnapshot>);
    this.queue = options.queue ?? new KeyedAsyncQueue();
    this.maxCasRetries = options.maxCasRetries ?? DEFAULT_MAX_CAS_RETRIES;
    this.nowFn = options.now ?? (() => Date.now());
  }

  scopeKey(workspaceDir: string, agentId = "main"): string {
    return buildWorkspaceScopeKey(workspaceDir, agentId);
  }

  private snapshotKey(workspaceDir: string, agentId = "main"): string {
    return this.scopeKey(workspaceDir, agentId).replace(/^persona:/, "snapshot:");
  }

  private async runCasMutation<R>(
    key: string,
    mutate: (
      current: StoredPersonaRecordV2 | undefined,
    ) => { write: false; result: R } | { write: true; next: StoredPersonaRecordV2; result: R },
  ): Promise<R> {
    return this.queue.enqueue(key, async () => {
      for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
        const observation = await this.store.observe(key);
        const decision = mutate(observation.value);
        if (!decision.write) {
          return decision.result;
        }
        const applied = await this.store.compareAndApply(key, observation.comparison, {
          operation: "update",
          action: "set",
          value: stripUndefinedDeep(decision.next),
        });
        if (applied.status === "applied" || applied.status === "unchanged") {
          return decision.result;
        }
      }
      throw new Error(
        `persona-lifecycle-v2 CAS conflict persisted after ${this.maxCasRetries} attempts`,
      );
    });
  }

  async getRecord(
    workspaceDir: string,
    agentId = "main",
  ): Promise<StoredPersonaRecordV2 | undefined> {
    return this.store.lookup(this.scopeKey(workspaceDir, agentId));
  }

  async getDraftSnapshot(
    workspaceDir: string,
    agentId = "main",
  ): Promise<DraftSnapshot | undefined> {
    return this.snapshotStore.lookup(this.snapshotKey(workspaceDir, agentId));
  }

  async saveDraftSnapshot(
    workspaceDir: string,
    agentId: string,
    snapshot: DraftSnapshot,
  ): Promise<void> {
    await this.snapshotStore.register(
      this.snapshotKey(workspaceDir, agentId),
      stripUndefinedDeep(snapshot),
    );
  }

  async commitInitialization(params: {
    workspaceDir: string;
    agentId?: string;
    contract: PersonaContractV1;
    draftSnapshot: DraftSnapshot;
  }): Promise<LifecycleWriteResult> {
    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const normalizedDir = normalizeWorkspacePath(params.workspaceDir);

    const res = await this.runCasMutation<LifecycleWriteResult>(key, (current) => {
      if (current?.managed) {
        return {
          write: false,
          result: {
            ok: false,
            code: "already_managed",
            reason:
              "Workspace already has a managed persona profile; use persona_rebuild_managed_profile to rebuild.",
            revision: current.revision,
          },
        };
      }
      const nowIso = new Date(this.nowFn()).toISOString();
      const next: StoredPersonaRecordV2 = {
        version: 2,
        workspace_key: key,
        workspace_dir: normalizedDir,
        agent_id: agentId,
        managed: true,
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
        contract: structuredClone(params.contract),
        last_evolutions: {},
        committed_events: {},
        pending_receipts: {},
        projection_recovery: {
          profile_synced_revision: 0,
          identity_synced_revision: 0,
        },
      };
      return {
        write: true,
        next,
        result: {
          ok: true,
          revision: next.revision,
          updated_at: next.updated_at,
          record: next,
        },
      };
    });

    if (res.ok) {
      await this.saveDraftSnapshot(params.workspaceDir, agentId, params.draftSnapshot);
    }
    return res;
  }

  /**
   * Safely adopts an existing legacy v1.2.0 workspace PERSONA_PROFILE.md into v2 managed state
   * at revision 1 without overwriting an already-managed workspace record.
   */
  async adoptLegacyRecord(params: {
    workspaceDir: string;
    agentId?: string;
    contract: PersonaContractV1;
    draftSnapshot?: DraftSnapshot;
  }): Promise<LifecycleWriteResult> {
    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const normalizedDir = normalizeWorkspacePath(params.workspaceDir);

    const res = await this.runCasMutation<LifecycleWriteResult>(key, (current) => {
      if (current?.managed) {
        return {
          write: false,
          result: {
            ok: false,
            code: "already_managed",
            reason:
              "Workspace already has a managed persona profile; adoption is skipped to protect existing managed state.",
            revision: current.revision,
          },
        };
      }
      const nowIso = new Date(this.nowFn()).toISOString();
      const next: StoredPersonaRecordV2 = {
        version: 2,
        workspace_key: key,
        workspace_dir: normalizedDir,
        agent_id: agentId,
        managed: true,
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
        contract: structuredClone(params.contract),
        last_evolutions: {},
        committed_events: {},
        pending_receipts: {},
        projection_recovery: {
          profile_synced_revision: 1,
          identity_synced_revision: 1,
          last_synced_at: nowIso,
        },
      };
      return {
        write: true,
        next,
        result: {
          ok: true,
          revision: next.revision,
          updated_at: next.updated_at,
          record: next,
        },
      };
    });

    if (res.ok && params.draftSnapshot) {
      await this.saveDraftSnapshot(params.workspaceDir, agentId, params.draftSnapshot);
    }
    return res;
  }

  async rebuildManagedRecord(params: {
    workspaceDir: string;
    agentId?: string;
    contract: PersonaContractV1;
    draftSnapshot: DraftSnapshot;
  }): Promise<LifecycleWriteResult> {
    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const normalizedDir = normalizeWorkspacePath(params.workspaceDir);

    const res = await this.runCasMutation<LifecycleWriteResult>(key, (current) => {
      const nowIso = new Date(this.nowFn()).toISOString();
      const nextRevision = (current?.revision ?? 0) + 1;
      const next: StoredPersonaRecordV2 = {
        version: 2,
        workspace_key: key,
        workspace_dir: normalizedDir,
        agent_id: agentId,
        managed: true,
        revision: nextRevision,
        created_at: current?.created_at ?? nowIso,
        updated_at: nowIso,
        contract: structuredClone(params.contract),
        last_evolutions: {},
        committed_events: pruneCommittedEvents(current?.committed_events ?? {}),
        pending_receipts: {},
        projection_recovery: {
          profile_synced_revision: 0,
          identity_synced_revision: 0,
        },
      };
      return {
        write: true,
        next,
        result: {
          ok: true,
          revision: next.revision,
          updated_at: next.updated_at,
          record: next,
        },
      };
    });

    if (res.ok) {
      await this.saveDraftSnapshot(params.workspaceDir, agentId, params.draftSnapshot);
    }
    return res;
  }

  async prepareEffect(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    expectedRevision?: number;
    receiptTtlMs?: number;
  }): Promise<PrepareEffectResult> {
    if (typeof params.transitionEventId !== "string" || !params.transitionEventId.trim()) {
      return { status: "rejected", reason: "transition_event_id must be a non-empty string" };
    }
    const validation = validatePersonaPatchV1(params.patch);
    if (!validation.ok) {
      return { status: "rejected", reason: validation.reason };
    }

    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const transitionEventId = params.transitionEventId.trim();
    const ttlMs = params.receiptTtlMs ?? DEFAULT_RECEIPT_TTL_MS;

    return this.runCasMutation<PrepareEffectResult>(key, (current) => {
      if (!current || !current.managed) {
        return {
          write: false,
          result: { status: "unavailable", reason: "managed_profile_required" },
        };
      }
      if (
        params.expectedRevision !== undefined &&
        params.expectedRevision !== current.revision
      ) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: `revision_mismatch: expected ${params.expectedRevision}, current ${current.revision}`,
          },
        };
      }

      const existingCommitted = current.committed_events[transitionEventId];
      if (existingCommitted) {
        if (existingCommitted.patch_digest === validation.digest) {
          return {
            write: false,
            result: {
              status: "already_committed",
              revision: existingCommitted.revision,
              updated_at: existingCommitted.committed_at,
              patch_digest: existingCommitted.patch_digest,
            },
          };
        }
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: `transition_event_id "${transitionEventId}" already committed with a different patch_digest`,
          },
        };
      }

      const nowMs = this.nowFn();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + ttlMs).toISOString();
      const receiptId = `rcpt_${crypto.randomBytes(16).toString("hex")}`;

      const nextReceipts = pruneReceipts(
        {
          ...current.pending_receipts,
          [receiptId]: {
            receipt_id: receiptId,
            transition_event_id: transitionEventId,
            patch: validation.patch,
            patch_digest: validation.digest,
            expected_revision: current.revision,
            created_at: createdAt,
            expires_at: expiresAt,
          },
        },
        nowMs,
      );

      const next: StoredPersonaRecordV2 = {
        ...structuredClone(current),
        pending_receipts: nextReceipts,
      };

      return {
        write: true,
        next,
        result: {
          status: "prepared",
          receipt_id: receiptId,
          revision: current.revision,
          patch_digest: validation.digest,
          expires_at: expiresAt,
        },
      };
    });
  }

  async commitEffect(params: {
    workspaceDir: string;
    agentId?: string;
    receiptId: string;
    transitionEventId: string;
    patchDigest: string;
  }): Promise<CommitEffectResult> {
    if (
      typeof params.receiptId !== "string" ||
      !params.receiptId.trim() ||
      typeof params.transitionEventId !== "string" ||
      !params.transitionEventId.trim() ||
      typeof params.patchDigest !== "string" ||
      !params.patchDigest.trim()
    ) {
      return {
        status: "rejected",
        reason: "receipt_id, transition_event_id, and patch_digest are required",
      };
    }

    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const receiptId = params.receiptId.trim();
    const transitionEventId = params.transitionEventId.trim();
    const patchDigest = params.patchDigest.trim();

    return this.runCasMutation<CommitEffectResult>(key, (current) => {
      if (!current || !current.managed) {
        return {
          write: false,
          result: { status: "unavailable", reason: "managed_profile_required" },
        };
      }

      const existingCommitted = current.committed_events[transitionEventId];
      if (existingCommitted) {
        if (existingCommitted.patch_digest === patchDigest) {
          return {
            write: false,
            result: {
              status: "committed",
              idempotent: true,
              revision: existingCommitted.revision,
              updated_at: existingCommitted.committed_at,
              contract: structuredClone(current.contract),
              record: structuredClone(current),
            },
          };
        }
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: `transition_event_id "${transitionEventId}" already committed with different patch_digest`,
          },
        };
      }

      const receipt = current.pending_receipts[receiptId];
      if (!receipt) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: "receipt_not_found_or_consumed",
          },
        };
      }

      const nowMs = this.nowFn();
      if (receipt.consumed_at) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: "receipt_already_consumed",
          },
        };
      }
      if (Date.parse(receipt.expires_at) <= nowMs) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: "receipt_expired",
          },
        };
      }
      if (
        receipt.transition_event_id !== transitionEventId ||
        receipt.patch_digest !== patchDigest ||
        computePatchDigest(receipt.patch) !== patchDigest
      ) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: "receipt_correlation_mismatch",
          },
        };
      }
      if (receipt.expected_revision !== current.revision) {
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: `revision_stale: receipt prepared for revision ${receipt.expected_revision}, current is ${current.revision}`,
          },
        };
      }

      const nowIso = new Date(nowMs).toISOString();
      const nextRevision = current.revision + 1;
      const nextContract = applyPersonaPatchToContract(current.contract, receipt.patch);

      const remainingReceipts = pruneReceipts(current.pending_receipts, nowMs);
      delete remainingReceipts[receiptId];

      const next: StoredPersonaRecordV2 = {
        ...structuredClone(current),
        revision: nextRevision,
        updated_at: nowIso,
        contract: nextContract,
        last_evolutions: {
          ...current.last_evolutions,
          [receipt.patch.type]: {
            domain: receipt.patch.type,
            transition_event_id: transitionEventId,
            patch_digest: patchDigest,
            patch: receipt.patch,
            applied_at: nowIso,
            revision: nextRevision,
          },
        },
        committed_events: pruneCommittedEvents({
          ...current.committed_events,
          [transitionEventId]: {
            transition_event_id: transitionEventId,
            patch_digest: patchDigest,
            domain: receipt.patch.type,
            revision: nextRevision,
            committed_at: nowIso,
          },
        }),
        pending_receipts: remainingReceipts,
      };

      return {
        write: true,
        next,
        result: {
          status: "committed",
          idempotent: false,
          revision: nextRevision,
          updated_at: nowIso,
          contract: nextContract,
          patch: receipt.patch,
          record: next,
        },
      };
    });
  }

  /**
   * Single-CAS atomic effect application for trusted in-process hooks (`after_tool_call`),
   * eliminating the 2-step TOCTOU window and preventing orphan receipts on idempotent retries.
   */
  async applyDirectEffect(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    patchDigest: string;
  }): Promise<CommitEffectResult> {
    if (
      typeof params.transitionEventId !== "string" ||
      !params.transitionEventId.trim() ||
      typeof params.patchDigest !== "string" ||
      !params.patchDigest.trim()
    ) {
      return {
        status: "rejected",
        reason: "transition_event_id and patch_digest are required",
      };
    }

    const validation = validatePersonaPatchV1(params.patch);
    if (!validation.ok) {
      return { status: "rejected", reason: validation.reason };
    }
    const patchDigest = params.patchDigest.trim();
    if (validation.digest !== patchDigest) {
      return { status: "rejected", reason: "patch_digest_mismatch" };
    }

    const agentId = params.agentId || "main";
    const key = this.scopeKey(params.workspaceDir, agentId);
    const transitionEventId = params.transitionEventId.trim();

    return this.runCasMutation<CommitEffectResult>(key, (current) => {
      if (!current || !current.managed) {
        return {
          write: false,
          result: { status: "unavailable", reason: "managed_profile_required" },
        };
      }

      const existingCommitted = current.committed_events[transitionEventId];
      if (existingCommitted) {
        if (existingCommitted.patch_digest === patchDigest) {
          return {
            write: false,
            result: {
              status: "committed",
              idempotent: true,
              revision: existingCommitted.revision,
              updated_at: existingCommitted.committed_at,
              contract: structuredClone(current.contract),
              record: structuredClone(current),
            },
          };
        }
        return {
          write: false,
          result: {
            status: "rejected",
            revision: current.revision,
            reason: `transition_event_id "${transitionEventId}" already committed with different patch_digest`,
          },
        };
      }

      const nowMs = this.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      const nextRevision = current.revision + 1;
      const nextContract = applyPersonaPatchToContract(current.contract, validation.patch);

      const next: StoredPersonaRecordV2 = {
        ...structuredClone(current),
        revision: nextRevision,
        updated_at: nowIso,
        contract: nextContract,
        last_evolutions: {
          ...current.last_evolutions,
          [validation.patch.type]: {
            domain: validation.patch.type,
            transition_event_id: transitionEventId,
            patch_digest: patchDigest,
            patch: validation.patch,
            applied_at: nowIso,
            revision: nextRevision,
          },
        },
        committed_events: pruneCommittedEvents({
          ...current.committed_events,
          [transitionEventId]: {
            transition_event_id: transitionEventId,
            patch_digest: patchDigest,
            domain: validation.patch.type,
            revision: nextRevision,
            committed_at: nowIso,
          },
        }),
        pending_receipts: pruneReceipts(current.pending_receipts, nowMs),
      };

      return {
        write: true,
        next,
        result: {
          status: "committed",
          idempotent: false,
          revision: nextRevision,
          updated_at: nowIso,
          contract: nextContract,
          patch: validation.patch,
          record: next,
        },
      };
    });
  }

  async recordProjectionRecovery(params: {
    workspaceDir: string;
    agentId?: string;
    profileSyncedRevision?: number;
    identitySyncedRevision?: number;
    lastError?: string;
  }): Promise<void> {
    const key = this.scopeKey(params.workspaceDir, params.agentId || "main");
    await this.runCasMutation<void>(key, (current) => {
      if (!current) return { write: false, result: undefined };
      const nowIso = new Date(this.nowFn()).toISOString();
      const nextProfileRev =
        params.profileSyncedRevision !== undefined
          ? Math.max(current.projection_recovery.profile_synced_revision, params.profileSyncedRevision)
          : current.projection_recovery.profile_synced_revision;
      const nextIdentityRev =
        params.identitySyncedRevision !== undefined
          ? Math.max(current.projection_recovery.identity_synced_revision, params.identitySyncedRevision)
          : current.projection_recovery.identity_synced_revision;

      const nextRecovery = {
        profile_synced_revision: nextProfileRev,
        identity_synced_revision: nextIdentityRev,
        ...(params.lastError ? { last_projection_error: params.lastError } : {}),
        last_synced_at: nowIso,
      };
      const next: StoredPersonaRecordV2 = {
        ...structuredClone(current),
        projection_recovery: nextRecovery,
      };
      return { write: true, next, result: undefined };
    });
  }
}
