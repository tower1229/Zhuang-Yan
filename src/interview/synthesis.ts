import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import { extractIdentityFields } from "../profile/identity_card";
import { inspectUser, planUserUpdate, type UserKey } from "../profile/user_file";
import { assertWritable, checkOwnership } from "../profile/ownership";
import { assembleWorkspaceDraft, prepareTarget, evidence, PROFILE, type Files } from "../profile/workspace_draft";
import { proseTokens, similarity } from "../quality/freshness";
import { hash, stamp } from "../profile/workspace_files";
import { modelPolicy, synthesize, type Complete } from "../quality/model_review";
import { nonce, readFiles } from "../runtime/persona_lifecycle_service";
import { checkSampleBaseline, drawSample } from "../sampling/persona_sample";
import type { PersonaStateStore } from "../storage/persona_state_store";
import { hasPending } from "../storage/projection_recovery";
import { WORKSPACE_TARGET_PATHS, type InterviewSessionState as State, type StoredPersonaRecordV2 } from "../types/persona_contract";
import { buildCreativeInput, lockedIdentity, matchesOccupation, materialize } from "./drafting";
import { InterviewSessions, type Scope } from "./interview_state";
import { complete } from "./interview_transitions";

function checkDelivery(state: State, record: StoredPersonaRecordV2 | undefined, files: Files) {
  if (hasPending(record)) throw new Error("pending_projection");
  if (record?.managed && state.mode !== "rebuild") throw new Error("rebuild_required");
  if (checkSampleBaseline(state.sample, record)) throw new Error("stale_sample");
  try {
    const card = files["IDENTITY.md"];
    const existing = extractIdentityFields(card ?? "");
    const values = lockedIdentity(state);
    // Every generated field must be editable and fit at least one byte.
    // Use a different value to exercise the real replacement even on placeholder cards.
    for (const key of ["creature", "vibe", "emoji"] as const) values[key] = existing[key] === "?" ? "!" : "?";
    prepareTarget({ name: "IDENTITY.md", values }, card);
  } catch {
    throw new Error("identity_projection_blocked");
  }
  const text = files["USER.md"] ?? "";
  const view = inspectUser(text);
  for (const key of Object.keys(state.reused) as UserKey[]) {
    if (view.fields[key] !== state.reused[key]) throw new Error("reuse_changed");
  }
  const update = planUserUpdate(text, state.user_facts, state.note, state.duplicateNote);
  prepareTarget({ name: "USER.md", update }, files["USER.md"]);
  return update;
}

function candidateDigest(state: State, config: PersonaPluginRuntimeConfig) {
  return stamp([modelPolicy, buildCreativeInput(state), config.enableLlmQualityReview]);
}

interface GenerateOptions {
  signal?: AbortSignal;
  regenerate?: boolean;
  resume?: boolean;
}

function inspect(ws: Scope["ws"], state: State, current?: StoredPersonaRecordV2) {
  const files = readFiles(ws, WORKSPACE_TARGET_PATHS);
  assertWritable(ws.dir, files);
  const user = checkDelivery(state, current, files);
  const identity = { ...lockedIdentity(state), creature: "?", vibe: "?", emoji: "?" };
  checkOwnership(state, current, files, identity);
  const basis = stamp([current?.revision, files[PROFILE], files["SOUL.md"],
    evidence({ name: "IDENTITY.md", values: identity }, files["IDENTITY.md"]),
    evidence({ name: "USER.md", update: user }, files["USER.md"])]);
  return { files, user, basis };
}

export class Synthesis {
  constructor(
    readonly records: PersonaStateStore,
    readonly sessions: InterviewSessions,
    private readonly config: PersonaPluginRuntimeConfig,
    private readonly completeModel: Complete | undefined,
  ) {}

  valid(state: State) {
    return !!(state.generated && state.step === 8 && complete(state) &&
      matchesOccupation(state, state.generated.candidate) && state.input_digest === candidateDigest(state, this.config));
  }

  /** Acquire the current interview once, then perform model I/O outside the workspace queue. */
  async generate(scope: Scope, revision: string, options: GenerateOptions = {}) {
    const { ws, guard } = scope;
    const initial = await this.records.run(ws, guard, async () => {
      const state = await this.sessions.require(scope, revision);
      if (state.step !== 8 || !complete(state)) throw new Error("interview_incomplete");
      if (state.synthesis?.status === "running" && state.synthesis.deadline > Date.now()) throw new Error("already_running");
      if (state.rejected.length && !this.config.enableLlmQualityReview) throw new Error("required_review_disabled");
      const reuse = this.valid(state);
      const resume = options.resume && reuse && state.generated?.review === "unavailable";
      if (options.resume && !resume) throw new Error("candidate_required");
      if (reuse && !options.regenerate && !resume) return;
      if (!this.completeModel) throw new Error("model_unavailable");
      const current = await this.records.get(ws.key);
      const id = nonce();
      const stats = resume ? [...state.synthesis?.calls ?? []] : [];
      if (stats.length >= 4) throw new Error("attempt_budget_exhausted");
      const next: State = {
        ...state, sample: state.sample ?? drawSample(state, current),
        rebuildSnapshot: state.mode === "rebuild" ? current?.snapshot_key : undefined,
        generated: resume ? state.generated : undefined, draft: resume ? state.draft : undefined,
        presented: resume ? state.presented : undefined, input_digest: resume ? state.input_digest : undefined,
        synthesis: { id, status: "running", calls: stats, deadline: Date.now() + this.config.llmSynthesisTimeoutMs },
      };
      const { basis } = inspect(ws, next, current);
      await this.sessions.save(scope, state, next);
      // On a targeted correction the original creative material is still
      // available. A redraw, unlike a correction, has no such baseline.
      const previous = reuse ? undefined : state.generated?.candidate;
      return { id, next, basis, stats, resume, previous, cancel: this.sessions.watch(id) };
    });
    if (!initial) return;
    const { next, id, stats, resume, previous, cancel } = initial;
    const update = async (apply: (state: State) => void) => this.records.run(ws, guard, async () => {
      const state = await this.sessions.require(scope, revision);
      if (state.synthesis?.id !== id || state.synthesis.status !== "running") throw new Error("cancelled");
      const edited = structuredClone(state);
      edited.synthesis!.calls = [...stats];
      apply(edited);
      await this.sessions.save(scope, state, edited);
    });
    try {
      const generated = await synthesize({
        agentId: ws.agent, input: buildCreativeInput(next), config: this.config, complete: this.completeModel!,
        rejected: next.rejected, signal: options.signal ? AbortSignal.any([cancel, options.signal]) : cancel, stats,
        resumeReview: resume ? next.generated?.candidate : undefined, previous,
        check: () => { guard(); if (Date.now() >= next.expires) throw new Error("expired"); },
        validate: candidate => { materialize(next, candidate); },
        onReject: digest => update(s => {
          s.rejected = [...new Set([...s.rejected, digest])].slice(-16);
          delete s.generated;
          delete s.draft;
          delete s.presented;
        }),
      });
      await update(state => {
        state.generated = generated;
        state.synthesis!.status = "completed";
        state.input_digest = candidateDigest(state, this.config);
        if (state.draft && resume) {
          state.draft.review = generated.review;
          if (generated.review === "passed") {
            state.draft.warnings = state.draft.warnings.filter(w => !w.startsWith("semantics_unverified_"));
          }
        }
      });
    } catch (error) {
      const reason = ["invalid_review", "semantic_rejection", "required_review_disabled", "synthesis_timeout",
        "model_request_failed", "temporary_model_failure", "attempt_budget_exhausted"].find(code => code === (error as Error)?.message) ??
        (stats.at(-1)?.outcome === "timeout" ? "timeout" : "invalid_or_incomplete_candidate");
      await update(state => {
        state.synthesis!.status = "failed";
        state.synthesis!.reason = reason;
      });
      throw new Error(reason);
    } finally {
      this.sessions.release(id);
    }
    // Keep paid work even if the user edited a file during generation.
    const latest = await this.records.get(ws.key);
    if (inspect(ws, next, latest).basis !== initial.basis) throw new Error("workspace_changed");
  }

  /** Build the private review without changing the formal version or any workspace files. */
  async draft(scope: Scope, state: State) {
    if (!state.generated || !this.valid(state)) throw new Error("candidate_required");
    const current = await this.records.get(scope.ws.key);
    const { files, user } = inspect(scope.ws, state, current);
    const { identity, contract, soul } = materialize(state, state.generated.candidate);
    const review = state.generated.review;
    const snapshot = current ? await this.records.snapshots.read(current) : undefined;
    const draft = assembleWorkspaceDraft({
      workspaceKey: scope.ws.key, id: nonce(), kind: state.mode, current, files, user, identity, contract, soul,
      expires: state.expires, sample: state.sample, review,
      retained: state.keepSoul && files["SOUL.md"] && hash(files["SOUL.md"]) === state.keepSoul ? ["SOUL.md"] : undefined,
      prose: proseTokens(state.generated.candidate),
      similarity: similarity(state.generated.candidate, snapshot?.prose),
      warnings: [
        ...(review !== "passed" ? ["semantics_unverified_" + review] : []),
        ...(state.compatibilitySkip ? ["partial_preferences"] : []),
        ...(user.append?.before ? ["existing_note"] : []),
      ],
    });
    for (const target of draft.targets) {
      const prior = files[target.name];
      if (prior !== undefined && target.before !== target.after &&
          (target.name === "SOUL.md" || target.name === PROFILE || state.replacements?.[target.name])) {
        target.backup = hash(prior);
      }
    }
    return draft;
  }
}
