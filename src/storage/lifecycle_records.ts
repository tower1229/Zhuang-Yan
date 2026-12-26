import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import type { CommittedEventRecord, DraftSnapshot, StoredPersonaRecordV2 } from "../types/persona_contract";
import type { KeyedStoreV2Like } from "./keyed_store_adapter";

// The retained v2 namespace contains three record kinds, distinguished by their existing keys.
export type LifecycleValue = StoredPersonaRecordV2 | DraftSnapshot | CommittedEventRecord;
export type LifecycleStore = KeyedStoreV2Like<LifecycleValue>;
export type CasDecision<R> = { write: false; result: R } | { write: true; next: StoredPersonaRecordV2; result: R };

function personaRecord(key: string, value: LifecycleValue | undefined): StoredPersonaRecordV2 | undefined {
  if (value === undefined) return undefined;
  if ("version" in value && value.version === 2 && value.workspace_key === key) return value;
  throw new Error("Unexpected lifecycle record at persona key");
}

export function stripUndefinedDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class PersonaRecords {
  constructor(
    private readonly store: LifecycleStore,
    private readonly queue = new KeyedAsyncQueue(),
    private readonly maxCasRetries = 8,
  ) {}

  async get(key: string): Promise<StoredPersonaRecordV2 | undefined> {
    return personaRecord(key, await this.store.lookup(key));
  }

  async mutate<R>(
    key: string,
    mutate: (
      current: StoredPersonaRecordV2 | undefined,
    ) => CasDecision<R> | Promise<CasDecision<R>>,
  ): Promise<R> {
    return this.queue.enqueue(key, async () => {
      for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
        const observation = await this.store.observe(key);
        const decision = await mutate(personaRecord(key, observation.value));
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
}
