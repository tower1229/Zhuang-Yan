import crypto from "node:crypto";
import type { CommittedEventRecord, StoredPersonaRecordV2 } from "../types/persona_contract";
import type { LifecycleStore } from "./lifecycle_records";

export const MAX_COMMITTED_EVENTS = 200;

// The bounded record is a hot cache. Eviction must not make an event executable again.
function archiveKey(scope: string, eventId: string): string {
  return "event:" + crypto.createHash("sha256").update(scope).update("\0").update(eventId).digest("hex");
}

export class EffectHistory {
  constructor(private readonly archive: Pick<LifecycleStore, "lookup" | "register">) {}

  async find(record: StoredPersonaRecordV2, eventId: string): Promise<CommittedEventRecord | undefined> {
    if (Object.hasOwn(record.committed_events, eventId)) return record.committed_events[eventId];
    if (Object.keys(record.committed_events).length < MAX_COMMITTED_EVENTS) return undefined;
    const value = await this.archive.lookup(archiveKey(record.workspace_key, eventId));
    if (value === undefined) return undefined;
    if ("transition_event_id" in value && value.transition_event_id === eventId) return value;
    throw new Error("Unexpected lifecycle record at event key");
  }

  async append(current: StoredPersonaRecordV2, event: CommittedEventRecord) {
    const events = { ...current.committed_events };
    const recent = Object.values(events);
    if (recent.length >= MAX_COMMITTED_EVENTS) {
      const oldest = recent.reduce((a, b) => a.revision < b.revision ? a : b);
      // Only archive previously committed data. A failed CAS can safely repeat this write.
      await this.archive.register(archiveKey(current.workspace_key, oldest.transition_event_id), oldest);
      delete events[oldest.transition_event_id];
    }

    return { ...events, [event.transition_event_id]: event };
  }
}
