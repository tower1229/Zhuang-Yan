import { randomUUID } from "node:crypto";
import { bindHome, invalidHome } from "../contracts/home";
import { checkSampleBaseline, nextHistory } from "../sampling/persona_sample";
import type {
  DraftSnapshot,
  PendingInitialization,
  PersonaContractV1,
  PersonaSample,
  StoredPersonaRecordV2,
} from "../types/persona_contract";
import { buildWorkspaceScopeKey, normalizeWorkspacePath } from "./keyed_store_adapter";
import { type LifecycleStore, type PersonaRecords, stripUndefinedDeep } from "./lifecycle_records";

export type ProfileWrite = {
  workspaceDir: string;
  agentId?: string;
  contract: PersonaContractV1;
  draftSnapshot: DraftSnapshot;
  projection?: PendingInitialization;
  sample?: PersonaSample;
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

function snapshotKeyFor(record: StoredPersonaRecordV2): string {
  const legacyKey = record.workspace_key.replace(/^persona:/, "snapshot:");
  if (!record.snapshot_key || record.snapshot_key === legacyKey) return legacyKey;
  if (!record.snapshot_key.startsWith(legacyKey + ":")) {
    throw new Error("Invalid snapshot key for persona workspace");
  }
  return record.snapshot_key;
}

export class ProfileSnapshots {
  constructor(
    private readonly records: PersonaRecords,
    private readonly snapshotStore: Pick<LifecycleStore, "lookup" | "register" | "delete">,
    private readonly nowFn: () => number,
    private readonly logger?: { warn: (message: string) => void },
  ) {}

  async read(record: StoredPersonaRecordV2): Promise<DraftSnapshot | undefined> {
    const value = await this.snapshotStore.lookup(snapshotKeyFor(record));
    if (value === undefined) return undefined;
    if ("profile_text" in value && "soul_text" in value && "memory_text" in value) return value;
    throw new Error("Unexpected lifecycle record at snapshot key");
  }

  async write(
    params: ProfileWrite & { syncProfileMarkdown?: boolean },
    mode: "init" | "rebuild" | "adopt",
  ): Promise<LifecycleWriteResult> {
    const agentId = params.agentId || "main";
    const key = buildWorkspaceScopeKey(params.workspaceDir, agentId);
    const legacyKey = key.replace(/^persona:/, "snapshot:");
    const snapshotKey = `${legacyKey}:${randomUUID()}`;
    let staged = false;
    let previousKey: string | undefined;
    try {
      const result = await this.records.mutate<LifecycleWriteResult>(key, async (current) => {
        if (current?.pending_initialization) {
          return { write: false, result: { ok: false, code: "projection_pending", reason: "Run /persona recover first." } };
        }
        if (current?.managed && mode !== "rebuild") {
          return {
            write: false,
            result: {
              ok: false, code: "already_managed", revision: current.revision,
              reason: "Workspace already has a managed persona profile.",
            },
          };
        }
        const stale = checkSampleBaseline(params.sample, current);
        if (stale) return { write: false, result: stale };
        const contract = structuredClone(params.contract);
        if (!bindHome(contract.identity, params.sample)) {
          return { write: false, result: { ok: false, code: "unverified_home_city", reason: invalidHome } };
        }
        // Publish a pointer only after the new snapshot is durable. Never replace
        // the previous revision's freshness baseline on a failed write or CAS.
        if (!staged) {
          await this.snapshotStore.register(snapshotKey, stripUndefinedDeep(params.draftSnapshot));
          staged = true;
        }
        previousKey = current && snapshotKeyFor(current);
        const now = new Date(this.nowFn()).toISOString();
        const revision = (current?.revision ?? 0) + 1;
        const next: StoredPersonaRecordV2 = {
          version: 2,
          workspace_key: key,
          workspace_dir: normalizeWorkspacePath(params.workspaceDir),
          agent_id: agentId,
          managed: true,
          revision,
          created_at: current?.created_at ?? now,
          updated_at: now,
          contract,
          last_evolutions: {},
          committed_events: current?.committed_events ?? {},
          pending_receipts: {},
          snapshot_key: snapshotKey,
          recent_samples: params.sample ? nextHistory(params.sample, current) : current?.recent_samples,
          pending_initialization: params.projection,
          projection_recovery: {
            profile_synced_revision: mode === "adopt" && !params.syncProfileMarkdown ? revision : 0,
            identity_synced_revision: mode === "adopt" ? revision : 0,
          },
        };
        return {
          write: true, next,
          result: { ok: true, revision, updated_at: now, record: next },
        };
      });
      if (staged) await this.removeUnusedSnapshot(result.ok ? previousKey : snapshotKey);
      return result;
    } catch (error) {
      // A transport failure can occur after the host committed the CAS.
      if (staged && (await this.records.get(key))?.snapshot_key !== snapshotKey) {
        await this.removeUnusedSnapshot(snapshotKey);
      }
      throw error;
    }
  }

  private async removeUnusedSnapshot(key?: string): Promise<void> {
    if (!key) return;
    try {
      await this.snapshotStore.delete(key);
    } catch {
      // An unreachable old snapshot must not turn an acknowledged commit into a retry.
      this.logger?.warn("Unable to prune an obsolete persona snapshot");
    }
  }
}
