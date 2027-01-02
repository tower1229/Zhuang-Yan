import { randomUUID } from "node:crypto";
import type { DraftSnapshot, StoredPersonaRecordV2 } from "../types/persona_contract";
import { stamp } from "../profile/workspace_files";
import { bounded, type LifecycleStore } from "./lifecycle_records";

function snapshotKeyFor(record: StoredPersonaRecordV2): string {
  const legacyKey = record.workspace_key.replace(/^persona:/, "snapshot:");
  if (!record.snapshot_key || record.snapshot_key === legacyKey) return legacyKey;
  if (!record.snapshot_key.startsWith(legacyKey + ":")) {
    throw new Error("Invalid snapshot key for persona workspace");
  }
  return record.snapshot_key;
}

export class ProfileSnapshots {
  constructor(private readonly store: LifecycleStore) {}

  async read(record: StoredPersonaRecordV2): Promise<DraftSnapshot | undefined> {
    const value = await this.store.lookup(snapshotKeyFor(record));
    if (value === undefined) return undefined;
    if ("profile_text" in value && "soul_text" in value && "memory_text" in value) return value;
    throw new Error("Unexpected snapshot");
  }

  async stage(key: string, data: DraftSnapshot) {
    const name = key.replace(/^persona:/, "snapshot:") + ":" + randomUUID();
    const snapshot = bounded(data);
    const prior = await this.store.observe(name);
    if (prior.value) throw new Error("Snapshot collision");
    const applied = await this.store.compareAndApply(name, prior.comparison, {
      operation: "update", action: "set", value: snapshot,
    });
    if (applied.status !== "applied") throw new Error("Snapshot collision");
    try {
      if (stamp(await this.store.lookup(name) ?? null) !== stamp(snapshot)) throw new Error("Unverified snapshot");
      return {
        name,
        abandon: async (previous?: StoredPersonaRecordV2) => {
          const current = await this.store.observe(key);
          if (stamp(current.value ?? null) === stamp(previous ?? null)) await this.discard(name, snapshot);
        },
      };
    } catch (error) {
      // This random key was never returned to a caller and cannot have been committed.
      await this.discard(name, snapshot).catch(() => undefined);
      throw error;
    }
  }

  private async discard(name: string, snapshot: DraftSnapshot) {
    const seen = await this.store.observe(name);
    if (stamp(seen.value ?? null) !== stamp(snapshot)) return;
    await this.store.compareAndApply(name, seen.comparison, { operation: "delete", action: "delete" });
  }

  /** Only a confirmed replacement may retire a previous pointer, while still holding its directory lock. */
  async retire(current: StoredPersonaRecordV2, obsolete?: string) {
    if (!obsolete || obsolete === current.snapshot_key || !obsolete.startsWith(current.workspace_key.replace(/^persona:/, "snapshot:") + ":")) return;
    const record = await this.store.lookup(current.workspace_key);
    if (record && "snapshot_key" in record && record.snapshot_key === current.snapshot_key) await this.store.delete(obsolete);
  }
}
