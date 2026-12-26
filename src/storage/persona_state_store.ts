import type { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import { validatePersonaPatchV1 } from "../contracts/patch_validator";
import { readOptionalString } from "../lib/guards";
import { DEFAULT_RECEIPT_TTL_MS } from "../plugin_metadata";
import type { DraftSnapshot, StoredPersonaRecordV2 } from "../types/persona_contract";
import { EffectHistory } from "./effect_history";
import { EffectMutations, type CommitEffectResult, type PrepareEffectResult } from "./effect_mutations";
import { buildWorkspaceScopeKey, type KeyedStoreV2Like } from "./keyed_store_adapter";
import { PersonaRecords, type LifecycleStore } from "./lifecycle_records";
import { ProfileSnapshots, type ProfileWrite } from "./profile_snapshots";
import { checkpointProjection, type ProjectionOutcome } from "./projection_recovery";

export { MAX_COMMITTED_EVENTS } from "./effect_history";
export { MAX_PENDING_RECEIPTS, type CommitEffectResult, type PrepareEffectResult } from "./effect_mutations";
export type { LifecycleWriteResult } from "./profile_snapshots";

export class PersonaStateStore {
  private readonly records: PersonaRecords;
  private readonly snapshots: ProfileSnapshots;
  private readonly effects: EffectMutations;
  private readonly now: () => number;

  constructor(
    store: LifecycleStore,
    options: {
      snapshotStore?: KeyedStoreV2Like<DraftSnapshot>;
      queue?: KeyedAsyncQueue;
      maxCasRetries?: number;
      now?: () => number;
      logger?: { warn: (message: string) => void };
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.records = new PersonaRecords(store, options.queue, options.maxCasRetries);
    this.snapshots = new ProfileSnapshots(this.records, options.snapshotStore ?? store, this.now, options.logger);
    this.effects = new EffectMutations(new EffectHistory(store), this.now);
  }

  scopeKey(workspaceDir: string, agentId = "main"): string {
    return buildWorkspaceScopeKey(workspaceDir, agentId);
  }

  async getRecord(
    workspaceDir: string,
    agentId = "main",
  ): Promise<StoredPersonaRecordV2 | undefined> {
    return this.records.get(this.scopeKey(workspaceDir, agentId));
  }

  async getDraftSnapshot(
    workspaceDir: string,
    agentId = "main",
  ): Promise<DraftSnapshot | undefined> {
    const record = await this.getRecord(workspaceDir, agentId);
    return record ? this.snapshotForRecord(record) : undefined;
  }

  async snapshotForRecord(record: StoredPersonaRecordV2): Promise<DraftSnapshot | undefined> {
    return this.snapshots.read(record);
  }

  async commitInitialization(params: ProfileWrite) {
    return this.snapshots.write(params, "init");
  }

  async adoptLegacyRecord(params: ProfileWrite & { syncProfileMarkdown?: boolean }) {
    return this.snapshots.write(params, "adopt");
  }

  async rebuildManagedRecord(params: ProfileWrite) {
    return this.snapshots.write(params, "rebuild");
  }

  async prepareEffect(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    expectedRevision?: number;
    receiptTtlMs?: number;
  }): Promise<PrepareEffectResult> {
    const id = readOptionalString(params.transitionEventId);
    if (!id) return { status: "rejected", reason: "transition_event_id must be a non-empty string" };
    const validation = validatePersonaPatchV1(params.patch);
    if (!validation.ok) return { status: "rejected", reason: validation.reason };
    const key = this.scopeKey(params.workspaceDir, params.agentId);
    return this.records.mutate(key, (current) => this.effects.prepare(current, id, validation.digest, {
      patch: validation.patch,
      ttlMs: params.receiptTtlMs ?? DEFAULT_RECEIPT_TTL_MS,
      expectedRevision: params.expectedRevision,
    }));
  }

  async commitEffect(params: {
    workspaceDir: string;
    agentId?: string;
    receiptId: string;
    transitionEventId: string;
    patchDigest: string;
  }): Promise<CommitEffectResult> {
    const receiptId = readOptionalString(params.receiptId);
    const id = readOptionalString(params.transitionEventId);
    const digest = readOptionalString(params.patchDigest);
    if (!receiptId || !id || !digest) {
      return { status: "rejected", reason: "receipt_id, transition_event_id, and patch_digest are required" };
    }
    const key = this.scopeKey(params.workspaceDir, params.agentId);
    return this.records.mutate(key, (current) => this.effects.commit(current, id, digest, { receiptId }));
  }

  async applyDirectEffect(params: {
    workspaceDir: string;
    agentId?: string;
    transitionEventId: string;
    patch: unknown;
    patchDigest: string;
  }): Promise<CommitEffectResult> {
    const id = readOptionalString(params.transitionEventId);
    const digest = readOptionalString(params.patchDigest);
    if (!id || !digest) {
      return { status: "rejected", reason: "transition_event_id and patch_digest are required" };
    }
    const validation = validatePersonaPatchV1(params.patch);
    if (!validation.ok) return { status: "rejected", reason: validation.reason };
    if (validation.digest !== digest) return { status: "rejected", reason: "patch_digest_mismatch" };
    const key = this.scopeKey(params.workspaceDir, params.agentId);
    return this.records.mutate(key, (current) => this.effects.commit(current, id, digest, { patch: validation.patch }));
  }

  async checkpointProjection(record: StoredPersonaRecordV2, outcome: ProjectionOutcome): Promise<void> {
    await this.records.mutate(record.workspace_key, (current) => ({
      write: true, next: checkpointProjection(current, record.revision, outcome, this.now()), result: undefined,
    }));
  }
}
