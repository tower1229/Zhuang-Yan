import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import { canonicalDirectory, stamp } from "../profile/workspace_files";
import type { CommittedEventRecord, DraftSnapshot, StoredPersonaRecordV2 } from "../types/persona_contract";
import { buildWorkspaceScopeKey, normalizeWorkspacePath, type KeyedStoreV2Like } from "./keyed_store_adapter";

export type LifecycleValue = StoredPersonaRecordV2 | DraftSnapshot | CommittedEventRecord;
export type LifecycleStore = KeyedStoreV2Like<LifecycleValue>;
export type Workspace = { dir: string; agent: string; key: string };
export type Guard = () => void;

export function workspace(root: string, agent: string): Workspace {
  if (!agent?.trim() || agent.trim() !== agent) throw new Error("Missing agent binding");
  const dir = canonicalDirectory(root);
  return { dir, agent, key: buildWorkspaceScopeKey(dir, agent) };
}

// Serialize across overlapping gateway plugin instances. No request or persona values are published.
const WRITERS = Symbol.for("persona-plugin.workspace-writers.v3");
const registered = globalThis as typeof globalThis & { [WRITERS]?: KeyedAsyncQueue };
const writers = registered[WRITERS] ??= new KeyedAsyncQueue();

export function bounded<T>(value: T): T {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > 1024 * 1024) throw new Error("Value exceeds retained storage limit");
  return JSON.parse(json) as T;
}

function personaRecord(key: string, data?: LifecycleValue) {
  if (data === undefined) return undefined;
  if ("version" in data && data.version === 2 && data.workspace_key === key &&
      typeof data.agent_id === "string" && !!data.agent_id && typeof data.workspace_dir === "string" &&
      data.contract?.schema_version === "1.0" && data.projection_recovery && Number.isSafeInteger(data.revision) &&
      data.revision >= 0 && buildWorkspaceScopeKey(data.workspace_dir, data.agent_id) === key) return data;
  throw new Error("Invalid retained workspace binding");
}

export class PersonaRecords {
  private readonly bindings = new Set<string>();
  constructor(readonly store: LifecycleStore) {}

  async get(key: string): Promise<StoredPersonaRecordV2 | undefined> {
    return personaRecord(key, await this.store.lookup(key));
  }

  // Call within the directory queue. An absent record always requires a fresh scan.
  private async verify(ws: Workspace) {
    if (workspace(ws.dir, ws.agent).key !== ws.key) throw new Error("Invalid workspace");
    if (this.bindings.has(ws.key) && await this.get(ws.key)) return;
    if (!this.store.entriesInKeyRange) throw new Error("Workspace ownership unavailable");
    const limit = 12;
    let cursor = "persona:";
    for (;;) {
      const rows = await this.store.entriesInKeyRange({
        keyStartInclusive: cursor, exclusiveStart: cursor !== "persona:",
        keyEndExclusive: "persona;", limit, order: "asc",
      });
      if (rows.length > limit) throw new Error("Invalid ownership page");
      for (const { key, value } of rows) {
        if (key <= cursor || !key.startsWith("persona:")) throw new Error("Invalid ownership cursor");
        const binding = personaRecord(key, value);
        if (!binding || (normalizeWorkspacePath(binding.workspace_dir) === ws.dir && ws.key !== key)) {
          throw new Error("Conflicting workspace owner");
        }
        cursor = key;
      }
      if (rows.length < limit) break;
    }
    this.bindings.add(ws.key);
  }

  run<T>(ws: Workspace, guard: Guard, body: () => Promise<T>, verifyOwner = true): Promise<T> {
    return writers.enqueue(ws.dir, async () => {
      guard();
      if (verifyOwner) await this.verify(ws);
      guard();
      return body();
    });
  }

  /** Never apply a stale operation to a newer observation. */
  async save(previous: StoredPersonaRecordV2 | undefined, next: StoredPersonaRecordV2, guard: Guard) {
    const key = next.workspace_key;
    const value = bounded(next);
    const observation = await this.store.observe(key);
    if (stamp(observation.value ?? null) !== stamp(previous ?? null)) throw new Error("Stale persona revision");
    guard();
    try {
      const result = await this.store.compareAndApply(key, observation.comparison, {
        operation: "update", action: "set", value,
      });
      if (result.status === "applied") return value;
    } catch {
      // A lost reply can still mean a successful durable commit.
    }
    const readBack = await this.get(key);
    if (!readBack || stamp(readBack) !== stamp(value)) throw new Error("Unverified persona write");
    return readBack;
  }
}
