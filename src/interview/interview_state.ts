import { stamp, listExistingWorkspaceTargets } from "../profile/workspace_files";
import { nonce } from "../runtime/persona_lifecycle_service";
import type { KeyedStoreV2Like } from "../storage/keyed_store_adapter";
import { bounded, type Guard, type PersonaRecords, type Workspace } from "../storage/lifecycle_records";
import type { InterviewSessionState as State } from "../types/persona_contract";
import { initOptions } from "./interview_transitions";

export interface Scope {
  ws: Workspace;
  owner: string;
  guard: Guard;
}
const INTERVIEW_TTL = 60 * 60 * 1000;
export const token = (s: State) => s.interview_id + "." + s.answers_revision;
const sessionKey = (owner: string) => "interview-v3:" + owner;

export function newInterview({ owner, ws }: Scope, options: string[]): State {
  const settings = initOptions([...options]);
  const existing = listExistingWorkspaceTargets(ws.dir);
  return {
    version: 3, answers_revision: 1, interview_id: nonce(), expires: Date.now() + INTERVIEW_TTL,
    scope: owner, workspace_key: ws.key, ...settings, existing_targets: existing,
    step: 1,
    user_facts: {}, reused: {}, rejected: [],
  };
}

export class InterviewSessions {
  private readonly running = new Map<string, AbortController>();
  private cursor = "interview-v3:";

  constructor(private readonly store: KeyedStoreV2Like<State>, private readonly records: PersonaRecords) {}

  async read(scope: Scope) {
    scope.guard();
    const state = await this.store.lookup(sessionKey(scope.owner));
    if (!state) return;
    if (state.scope !== scope.owner || state.workspace_key !== scope.ws.key || state.version !== 3 ||
        !Number.isFinite(state.expires)) throw new Error("Invalid interview binding");
    const receipt = state.draft && (await this.records.get(scope.ws.key))?.projection_recovery.last_receipt;
    if (state.expires <= Date.now() || (receipt && state.draft?.id === receipt.id)) {
      await this.save(scope, state, undefined);
      return;
    }
    scope.guard();
    if (state.step === 0 || Object.hasOwn(state, "offer") || (state.draft && !state.presented)) {
      // A v3 offer or draft never counts as presentation of the new review.
      const next = { ...state };
      if (next.step === 0) next.step = 1;
      Reflect.deleteProperty(next, "offer");
      if (!next.presented) delete next.draft;
      await this.save(scope, state, next);
      return next;
    }
    return state;
  }

  async require(scope: Scope, expected?: string) {
    const current = await this.read(scope);
    if (!current || (expected !== undefined && token(current) !== expected)) throw new Error("No matching interview");
    return current;
  }

  /** Always under the directory queue. A cancelled or stale callback cannot recreate a session. */
  async save(scope: Scope, prior: State | undefined, next?: State) {
    const key = sessionKey(scope.owner);
    const observed = await this.store.observe(key);
    if (stamp(observed.value ?? null) !== stamp(prior ?? null)) throw new Error("Interview changed");
    if (next && (next.scope !== scope.owner || next.workspace_key !== scope.ws.key ||
        next.expires <= Date.now() || next.interview_id !== (prior?.interview_id ?? next.interview_id))) {
      throw new Error("Invalid or expired session");
    }
    scope.guard();
    const result = await this.store.compareAndApply(key, observed.comparison, next ?
      { operation: "update", action: "set", value: bounded(next) } : { operation: "delete", action: "delete" });
    if (result.status !== "applied") throw new Error("Interview save conflict");
    if (prior?.synthesis && prior.synthesis.id !== next?.synthesis?.id) this.running.get(prior.synthesis.id)?.abort();
  }

  async cleanup() {
    if (!this.store.entriesInKeyRange) return;
    const first = "interview-v3:";
    const rows = await this.store.entriesInKeyRange({
      keyStartInclusive: this.cursor, exclusiveStart: this.cursor !== first, keyEndExclusive: "interview-v3;", limit: 8,
    });
    this.cursor = rows.length === 8 ? rows.at(-1)!.key : first;
    for (const { key, value } of rows) {
      if (!key.startsWith(first) || value.version !== 3 || value.expires > Date.now()) continue;
      const seen = await this.store.observe(key);
      if (seen.value?.interview_id === value.interview_id && seen.value?.expires <= Date.now()) {
        await this.store.compareAndApply(key, seen.comparison, { operation: "delete", action: "delete" });
      }
    }
  }

  watch(id: string) {
    const controller = new AbortController();
    this.running.set(id, controller);
    return controller.signal;
  }

  release(id: string) { this.running.delete(id); }

  dispose() {
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }
}
