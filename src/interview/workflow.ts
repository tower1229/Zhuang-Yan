import type { OpenClawPluginToolContext } from "openclaw/plugin-sdk/core";
import { resolveCity } from "../geography";
import { isPlainRecord } from "../lib/guards";
import { checkScalar } from "../profile/managed_document";
import { basis, PROFILE } from "../profile/workspace_draft";
import { hash, readTarget, stamp } from "../profile/workspace_files";
import { preferencePreview, type UserKey } from "../profile/user_file";
import type { Runtime } from "../runtime/context";
import { difference } from "../runtime/persona_doctor";
import { checkWritePath, completionTool } from "../runtime/tool_policy";
import { verifySources } from "../runtime/workspace_projection";
import type { InterviewSessionState as State } from "../types/persona_contract";
import { presentation } from "./draft_turns";
import { characterText, page, reviewText } from "./draft_view";
import { greeting, nextStep } from "./interview_prompts";
import { newInterview, token, type Scope } from "./interview_state";
import { ANSWERS, answer, changed, chooseUserField, collect, initOptions, jump } from "./interview_transitions";

type Input = Record<string, unknown>;
export function only(input: Input, ...allowed: string[]) {
  if (Object.keys(input).some(k => !allowed.includes(k))) throw new Error("invalid_parameters");
}

const initArgs = ({ city, region, language }: Input) => {
  const place = typeof city === "string" ? resolveCity({ city }) : undefined;
  if (language !== undefined && language !== "zh" && language !== "en") throw new Error("invalid_answer");
  if ((city !== undefined && (!place || region !== undefined)) ||
      (region !== undefined && (typeof region !== "string" || !/^[a-z]{2}$/i.test(region)))) throw new Error("invalid_location");
  return [...(language === "en" ? ["--en"] : []), ...(place ? ["--city", place.selector] : []),
    ...(region ? ["--region", String(region)] : [])];
};

function setOccupation(state: State, value: unknown) {
  if (typeof value !== "string" || value.length > 120) throw new Error("invalid_occupation");
  const occupation = checkScalar(value);
  if (state.occupation === occupation) return state;
  const edited = changed(state, false);
  edited.occupation = occupation;
  if (edited.sample) {
    edited.sample.occupation = occupation;
    if (edited.sample.ids) delete edited.sample.ids.occupation;
  }
  return edited;
}

/** Apply all explicit choices together, even when earlier interview questions are still open. */
function answers(state: State, fields: Input) {
  const { city, region, language, occupation, character_details, ...rest } = fields;
  if (city !== undefined || region !== undefined || language !== undefined) {
    const options = initOptions(initArgs({ city, region, language: language === undefined ? state.interview_language : language }));
    const current = { city_pool: state.city_pool, requested_city: state.requested_city };
    const selection = city === undefined && region === undefined ? current :
      { city_pool: options.city_pool, requested_city: options.requested_city };
    if (options.interview_language !== state.interview_language || stamp(selection) !== stamp(current)) {
      state = { ...changed(state, true), ...selection, interview_language: options.interview_language };
    }
  }
  if (occupation !== undefined) state = setOccupation(state, occupation);
  if (character_details !== undefined) {
    const details = characterDetails(character_details);
    if (details !== state.character_details) state = { ...changed(state, false), character_details: details };
  }
  return collect(state, rest);
}

function revise(scope: Scope, state: State, action: string, fields: Input) {
  const user = () => readTarget(scope.ws.dir, "USER.md").text ?? "";
  if (Object.hasOwn(ANSWERS, action)) {
    const { language, ...step } = fields;
    const next = answer(state, { action, ...step });
    return language !== undefined || next.pendingAnswers ? answers(next, { language }) : next;
  }
  if (action === "answer") {
    if (!Object.keys(fields).length) throw new Error("invalid_answer");
    return answers(state, fields);
  }
  if (action === "back") {
    only(fields, "question");
    return jump(state, Number(fields.question));
  }
  if (action === "reuse" || action === "clear") {
    only(fields, "field");
    const next = chooseUserField(state, fields.field as UserKey, action === "reuse" ? user() : undefined);
    return next.pendingAnswers ? collect(next, {}) : next;
  }
  if (action === "occupation") {
    only(fields, "occupation");
    return setOccupation(state, fields.occupation);
  }
  if (action === "location") {
    only(fields, "city", "region");
    if (!fields.city && !fields.region) throw new Error("invalid_location");
    return answers(state, fields);
  }
  if (action === "replace" || action === "keep_soul") {
    only(fields, "target");
    const name = fields.target === "PROFILE" ? PROFILE : fields.target;
    if (name !== "SOUL.md" && name !== "IDENTITY.md" && name !== PROFILE) throw new Error("invalid_target");
    const text = readTarget(scope.ws.dir, name).text;
    if (text === undefined) throw new Error("missing_file");
    const next = changed(state, false);
    if (action === "keep_soul") {
      if (name !== "SOUL.md") throw new Error("invalid_target");
      next.keepSoul = hash(text);
    } else {
      if (name === "SOUL.md") delete next.keepSoul;
      next.replacements = { ...state.replacements, [name]: hash(text) };
    }
    return next;
  }
  only(fields);
  if (action === "keep_remaining" && state.step === 6) {
    const next = changed(state, false);
    next.compatibilitySkip = true;
    next.step = state.factsReviewed ? 8 : 7;
    return collect(next, {});
  }
  if (action === "repeat_note" && state.note) return { ...changed(state, false), duplicateNote: true };
  if (action === "redraw" && state.step === 8) return changed(state, true);
  throw new Error("invalid_answer");
}

function characterDetails(input: unknown) {
  if (typeof input !== "string" || input.length > 500) throw new Error("invalid_answer");
  return checkScalar(input);
}

type View = { ok: true; step: 8; sourceReply: { text: string } };
type Outcome = View | ReturnType<typeof nextStep> | { active: false } | { cancelled: true } | { preferences: string } | { draft_character: string };
type Job = { revision: string; regenerate?: boolean; resume?: boolean; notice?: string };

function visible(text: string): View {
  return { ok: true, step: 8, sourceReply: { text } };
}

export async function present(runtime: Runtime, scope: Scope, ctx: OpenClawPluginToolContext,
  state: State, requested = 1, notice?: string): Promise<View> {
  const { synthesis } = runtime;
  if (!synthesis.valid(state)) throw new Error("candidate_required");
  const prior = await synthesis.records.get(scope.ws.key);
  const initial = state;
  // A normal evolution advances the formal revision but keeps the same
  // character snapshot. Rebuild the comparison only on a new presentation.
  if (state.mode === "rebuild" && state.sample && prior?.managed && prior.snapshot_key &&
      state.rebuildSnapshot === prior.snapshot_key && prior.revision > state.sample.baseline) {
    state = { ...state, draft: undefined, presented: undefined, sample: { ...state.sample, baseline: prior.revision } };
    notice = state.interview_language === "en"
      ? "The active persona changed. Review the updated comparison before adopting."
      : "当前正式人格已有变化，请对照新差异审阅这份重建稿。";
    requested = 1;
  }
  const draft = state.draft ?? await synthesis.draft(scope, state);
  if (draft.basis !== basis(prior)) throw new Error("workspace_changed");
  verifySources(scope.ws.dir, draft);
  const text = page([notice, reviewText(state, draft, prior?.contract)].filter(Boolean).join("\n\n"), requested, "candidate");
  if (requested === 1) {
    await synthesis.sessions.save(scope, initial, { ...state, draft, presented: presentation(ctx, text, state.presented) });
  }
  return visible(text);
}

async function prepare(runtime: Runtime, scope: Scope, ctx: OpenClawPluginToolContext, raw: Input): Promise<Job | Outcome> {
  const { synthesis } = runtime;
  const { sessions } = synthesis;
  const { action, ...fields } = raw;
  if (typeof action !== "string") throw new Error("invalid_parameters");
  const current = await sessions.read(scope);
  // Empty form values are omissions. Only an explicit decision can finish step 7.
  if (action === "start" || action === "rebuild" || action === "answer" || action === "set_user_facts") {
    for (const key of ANSWERS.set_user_facts) if (fields[key] === "") delete fields[key];
    // The dedicated step already means the owner has answered this question.
    if (action === "set_user_facts" && fields.keep_personal_details === true) delete fields.keep_personal_details;
  }
  if (action === "status") {
    only(fields);
    return current ? nextStep(current) : { active: false };
  }
  const singleAnswer = Object.hasOwn(ANSWERS, action);
  const digest = stamp({ action, ...(singleAnswer && { language: current?.interview_language }), ...fields });
  const run = ctx.runId!;
  if (current?.lastAnswer?.digest === digest && (current.lastAnswer.run === run ||
      action === "answer" || singleAnswer)) {
    return current.draft ? present(runtime, scope, ctx, current) : nextStep(current);
  }
  if (action === "start" || action === "rebuild") {
    if (current) return nextStep(current);
    const options = action === "rebuild" ? ["--rebuild"] : [];
    const record = await runtime.synthesis.records.get(scope.ws.key);
    if (record?.managed && action === "start") throw new Error("rebuild_required");
    if (!record?.managed && action === "rebuild") throw new Error("unmanaged");
    const state = newInterview(scope, options);
    const next = answers(state, fields);
    next.lastAnswer = { run, digest };
    await sessions.cleanup();
    await sessions.save(scope, undefined, next);
    const notice = greeting(next, false);
    return next.step === 8 ? { revision: token(next), notice } : { ...nextStep(next), notice };
  }
  if (!current) throw new Error("no_interview");
  switch (action) {
    case "cancel":
      only(fields);
      await sessions.save(scope, current);
      return { cancelled: true };
    case "preferences":
      only(fields);
      if (current.step < 6) throw new Error("invalid_answer");
      return { preferences: preferencePreview(readTarget(scope.ws.dir, "USER.md").text ?? "",
        current.user_facts, current.interview_language === "en") };
    case "read_draft":
    case "diff":
    case "candidate": {
      only(fields, "page");
      if (fields.page !== undefined && typeof fields.page !== "number") throw new Error("invalid_page");
      if (action === "read_draft") {
        if (!current.draft || !synthesis.valid(current)) throw new Error("candidate_required");
        return { draft_character: page(characterText(current, current.draft), fields.page, "") };
      }
      if (action === "candidate" || (current.draft && current.draft.basis !== basis(await synthesis.records.get(scope.ws.key)))) {
        return present(runtime, scope, ctx, current, fields.page);
      }
      if (!current.draft) throw new Error("candidate_required");
      return visible(page(difference(scope.ws.dir, current.draft), fields.page));
    }
    case "regenerate":
      if (Object.keys(fields).length) throw new Error("use_interview_fields");
      await sessions.save(scope, current, { ...current, lastAnswer: { run, digest } });
      return { revision: token(current), regenerate: true };
    case "review":
    case "draft":
      only(fields);
      if (action === "review") await sessions.save(scope, current, { ...current, lastAnswer: { run, digest } });
      if (action === "draft" && current.draft && synthesis.valid(current)) return present(runtime, scope, ctx, current);
      return { revision: token(current), resume: action === "review" };
  }
  const next = revise(scope, current, action, fields);
  next.lastAnswer = { run, digest };
  await sessions.save(scope, current, next);
  return next.step === 8 ? { revision: token(next) } : nextStep(next);
}

export async function advance(runtime: Runtime, scope: Scope, ctx: OpenClawPluginToolContext, raw: Input, signal?: AbortSignal) {
  if (!isPlainRecord(raw)) throw new Error("invalid_parameters");
  const { synthesis } = runtime;
  const { sessions, records } = synthesis;
  const job = await records.run(scope.ws, scope.guard, () => prepare(runtime, scope, ctx, raw), false);
  if (!("revision" in job)) return job;
  const state = await sessions.require(scope, job.revision);
  await checkWritePath(runtime.api, scope.ws.agent, completionTool(state.mode));
  await synthesis.generate(scope, job.revision, { ...job, signal });
  return records.run(scope.ws, scope.guard, async () =>
    present(runtime, scope, ctx, await sessions.require(scope, job.revision), 1, job.notice));
}
