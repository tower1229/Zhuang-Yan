import { checkSampleBaseline, nextHistory } from "../sampling/persona_sample";
import { computePatchDigest } from "../contracts/patch_validator";
import { basis, freezePlan, PROFILE, type WorkspaceDraft } from "../profile/workspace_draft";
import { stamp } from "../profile/workspace_files";
import type { StoredPersonaRecordV2 } from "../types/persona_contract";
import { hasPending, legacySelection, legacyTargets } from "./projection_recovery";
import { EffectHistory } from "./effect_history";
import { PersonaRecords, type Guard, type Workspace, type LifecycleStore } from "./lifecycle_records";
import { ProfileSnapshots } from "./profile_snapshots";

export class PersonaStateStore extends PersonaRecords {
  readonly history: EffectHistory;
  readonly snapshots: ProfileSnapshots;
  constructor(store: LifecycleStore) {
    super(store);
    this.history = new EffectHistory(store);
    this.snapshots = new ProfileSnapshots(store);
  }

  /** The sole authority transition. The directory queue and a live invocation guard cover the final CAS. */
  async accept(ws: Workspace, draft: WorkspaceDraft, recheck: Guard) {
    const current = await this.get(ws.key);
    if (draft.workspaceKey !== ws.key || draft.version !== 1 || draft.renderVersion !== 1 ||
        draft.basis !== basis(current) || draft.expires <= Date.now()) throw new Error("Stale draft");
    const prior = current?.projection_recovery.plan;
    const legacy = current && legacyTargets(current);
    const previousId = prior?.id ?? (legacy?.length ? "legacy:" + basis(current) : undefined);
    if (hasPending(current) && (!draft.supersedes || draft.supersedes !== previousId ||
        !["correct", "resolve"].includes(draft.kind))) throw new Error("Recover pending files first");
    if (draft.supersedes && draft.supersedes !== previousId) throw new Error("Stale recovery decision");
    if (current && legacy?.length) {
      const selection = legacySelection(current, !!draft.retained?.includes("SOUL.md"));
      if (draft.kind !== "resolve" || draft.targets.some(t => t.carried) ||
          stamp(selection.targets) !== stamp(draft.targets.map(t => t.name)) ||
          stamp(selection.retained) !== stamp(draft.retained ?? [])) throw new Error("Review all pending targets");
    }
    const same = draft.kind === "sync" || draft.kind === "resolve";
    if (draft.revision !== (current?.revision ?? 0) + (same ? 0 : 1) ||
        (same && (!current || stamp(current.contract) !== stamp(draft.contract)))) throw new Error("Invalid revision");
    if (checkSampleBaseline(draft.sample, current)) throw new Error("Expired creative sample");
    recheck();
    const updated = same ? current!.updated_at : new Date().toISOString();
    const plan = freezePlan(draft, updated);
    const fresh = ["init", "rebuild", "adopt"].includes(draft.kind);
    const next: StoredPersonaRecordV2 = {
      version: 2, workspace_key: ws.key, workspace_dir: ws.dir, agent_id: ws.agent, managed: true,
      revision: plan.revision, contract: draft.contract, created_at: current?.created_at ?? updated, updated_at: updated,
      committed_events: current?.committed_events ?? {},
      last_evolutions: fresh ? {} : { ...current?.last_evolutions },
      recent_samples: draft.sample ? nextHistory(draft.sample, current) : current?.recent_samples,
      snapshot_key: current?.snapshot_key,
      projection_recovery: {
        baseline: current?.projection_recovery.baseline,
        identity_fields: current?.projection_recovery.identity_fields,
        retained_soul: fresh ? undefined : current?.projection_recovery.retained_soul,
        profile_synced_revision: current?.projection_recovery.profile_synced_revision ?? 0,
        identity_synced_revision: current?.projection_recovery.identity_synced_revision ?? 0,
        plan: plan.targets.length ? plan : undefined,
        last_receipt: { id: draft.id, request: draft.request, kind: plan.kind, revision: plan.revision,
          supersedes: plan.supersedes, retained: plan.retained },
      },
    };

    if (draft.decision?.name === "SOUL.md" && draft.decision.approved) {
      next.projection_recovery.retained_soul = { approved: draft.decision.approved, actual: draft.decision.digest };
    }
    if (draft.effect) {
      if (!current || await this.history.find(current, draft.effect.id)) throw new Error("Event already committed");
      const { id, patch } = draft.effect;
      const event = { domain: patch.type, revision: draft.revision, transition_event_id: id, patch_digest: computePatchDigest(patch) };
      next.committed_events = await this.history.append(current, { ...event, committed_at: updated });
      next.last_evolutions[patch.type] = { ...event, patch, applied_at: updated };
    }
    let staged: Awaited<ReturnType<ProfileSnapshots["stage"]>> | undefined;
    if (fresh) {
      const profile = plan.targets.find((t) => t.name === PROFILE);
      const soul = plan.targets.find((t) => t.name === "SOUL.md");
      staged = await this.snapshots.stage(ws.key, {
        profile_text: profile && "text" in profile ? profile.text : "",
        soul_text: soul && "text" in soul ? soul.text : "", memory_text: "", prose: draft.prose,
      });
      next.snapshot_key = staged.name;
      if (draft.kind === "adopt" && !profile && draft.source) {
        next.projection_recovery.profile_synced_revision = draft.revision;
        next.projection_recovery.baseline = { [PROFILE]: draft.source };
      }
    }
    let accepted: StoredPersonaRecordV2;
    try {
      accepted = await this.save(current, next, () => {
        if (draft.expires <= Date.now()) throw new Error("Expired draft");
        recheck();
      });
    } catch (error) {
      await staged?.abandon(current).catch(() => undefined);
      throw error;
    }
    if (fresh) await this.snapshots.retire(accepted, current?.snapshot_key).catch(() => undefined);
    return accepted;
  }
}
