import { isPlainRecord } from "../lib/guards";
import { renderPersonaProfileMarkdown } from "../profile/profile_markdown";
import { PROFILE, type WorkspaceDraft } from "../profile/workspace_draft";
import type { Runtime } from "../runtime/context";
import { diagnose, status } from "../runtime/persona_doctor";
import { changeDraft, importDraft, nonce, resolutionDraft, reviewLegacy, syncDraft } from "../runtime/persona_lifecycle_service";
import { commandScope, type Command } from "../runtime/workspace_resolver";
import { WORKSPACE_TARGET_PATHS } from "../types/persona_contract";
import { page } from "../interview/draft_view";
import { greeting, nextStep } from "../interview/interview_prompts";
import { newInterview, type Scope } from "../interview/interview_state";
import { advance } from "../interview/workflow";
import { checkWritePath } from "../runtime/tool_policy";
import { failure } from "../tools/persona_tools";

const help = [
  "/persona init [--rebuild] [--en] [--city CC/City | --region CC | --global]",
  "/persona resume · back 1–7 · cancel · answer JSON · occupation TEXT · redraw",
  "/persona preferences · reuse FIELD · clear FIELD · keep-remaining · repeat-note",
  "/persona regenerate · candidate [PAGE] · diff [PAGE]",
  "/persona status · doctor · export [--sync] · adopt [--sync] · recover · review-legacy [--keep-soul]",
  "/persona retain-old-memory · retain-old-user",
  "/persona keep TARGET [FIELD] · restore TARGET [notes] · correct JSON · clear-legacy-closeness",
].join("\n");

function argCount(args: string[], count: number) {
  if (args.length !== count) throw new Error("Unexpected arguments");
}

function flag(args: string[], name: string) {
  if (args.length && (args.length !== 1 || args[0] !== name)) throw new Error("Unexpected arguments");
  return !!args.length;
}

function interviewInput(verb: string, args: string[], body: string) {
  switch (verb) {
    case "answer": {
      const input: unknown = JSON.parse(body);
      if (!isPlainRecord(input)) throw new Error("invalid_answer");
      return input;
    }
    case "back": argCount(args, 1); return { action: verb, question: Number(args[0]) };
    case "occupation": return { action: verb, occupation: body };
    case "reuse":
    case "clear": argCount(args, 1); return { action: verb, field: args[0] };
    case "candidate":
    case "diff":
      if (args.length > 1) throw new Error("invalid_page");
      return { action: verb, page: Number(args[0] ?? 1) };
    case "cancel": case "redraw": case "preferences": case "keep-remaining": case "repeat-note": case "regenerate":
      argCount(args, 0);
      return { action: verb.replace("-", "_") };
  }
}

async function handle(runtime: Runtime, scope: Scope, verb: string, args: string[], body: string) {
  const { ws } = scope;
  const { lifecycle, synthesis } = runtime;
  const { sessions, records } = synthesis;
  const expires = Number.MAX_SAFE_INTEGER;
  const commit = async (draft: WorkspaceDraft) => {
    await checkWritePath(runtime.api, ws.agent, "persona_apply_change");
    return { text: JSON.stringify(await lifecycle.commit(ws, draft, scope.guard)) };
  };
  switch (verb) {
    case "help":
    case "": return { text: help };
    case "init": {
      const previous = await sessions.read(scope);
      if (previous) return { text: nextStep(previous).next };
      const state = newInterview(scope, args);
      const current = await records.get(ws.key);
      if (current?.managed && state.mode !== "rebuild") throw new Error("rebuild_required");
      if (!current?.managed && state.mode === "rebuild") throw new Error("unmanaged");
      await sessions.cleanup();
      await sessions.save(scope, undefined, state);
      return { text: greeting(state) };
    }
    case "resume": {
      const state = await sessions.require(scope);
      return { text: nextStep(state).next };
    }
    case "adopt": {
      const draft = importDraft(ws, await records.get(ws.key), flag(args, "--sync"), expires);
      return commit(draft);
    }
    case "recover":
    case "retain-old-memory":
    case "retain-old-user": {
      argCount(args, 0);
      await checkWritePath(runtime.api, ws.agent, "persona_apply_change");
      const retain = { "retain-old-memory": "MEMORY.md", "retain-old-user": "USER.md", recover: undefined } as const;
      return { text: JSON.stringify(await lifecycle.recover(ws, scope.guard, retain[verb])) };
    }
  }
  const current = await records.get(ws.key);
  if (verb === "status") return { text: JSON.stringify(status(current)) };
  if (verb === "doctor") return { text: JSON.stringify(diagnose(ws.dir, current)) };
  if (!current?.managed) throw new Error("No managed persona");
  let draft: WorkspaceDraft;
  switch (verb) {
    case "export":
      if (args[0] !== "--sync") return { text: page(renderPersonaProfileMarkdown(current.contract, current), Number(args[0] ?? 1), "export") };
      argCount(args, 1);
      draft = syncDraft(ws, current, expires);
      break;
    case "correct":
    case "clear-legacy-closeness":
      draft = changeDraft(ws, current, expires, nonce(), current.revision, verb === "correct" ? JSON.parse(body) : verb, true);
      break;
    case "review-legacy":
      draft = await reviewLegacy(records, ws, current, expires, flag(args, "--keep-soul"));
      break;
    case "keep":
    case "restore": {
      const target = WORKSPACE_TARGET_PATHS.find((name) => name === args[0] || (name === PROFILE && args[0] === "PROFILE"));
      if (!target || args.length > 2) throw new Error("Invalid recovery target");
      draft = resolutionDraft(ws, current, expires, target, verb, args[1]);
      break;
    }
    default: return { text: help };
  }
  return commit(draft);
}

export function registerPersonaCommand(runtime: Runtime) {
  runtime.api.registerCommand({
    name: "persona", description: "Private persona interview, draft review and file maintenance",
    acceptsArgs: true, requireAuth: true, requiredScopes: ["operator.write"],
    async handler(ctx: Command) {
      try {
        const scope = commandScope(runtime.api, ctx, runtime.active);
        const text = ctx.args?.trim() ?? "";
        const [verb, ...args] = text.split(/\s+/);
        const body = text.slice(verb.length).trim();
        const input = interviewInput(verb, args, body);
        if (input) {
          const result = await advance(runtime, scope, { runId: "command:" + nonce() }, input);
          scope.guard();
          if ("sourceReply" in result) return result.sourceReply;
          if ("next" in result) return { text: result.next };
          if ("preferences" in result) return { text: result.preferences };
          return { text: "已取消访谈。Interview cancelled." };
        }
        const passive = ["", "help", "init", "resume", "status", "doctor"].includes(verb);
        return await runtime.synthesis.records.run(scope.ws, scope.guard, async () => {
          const result = await handle(runtime, scope, verb, args, body);
          scope.guard();
          return result;
        }, !passive);
      } catch (error) {
        const reason = (error as Error)?.message;
        if (reason === "legacy_voice_unavailable") return { text:
          "无法读取旧 SOUL 草案。保留当前文件并复核其余目标可用 /persona review-legacy --keep-soul。" };
        const known = ["Unknown or ambiguous city. Use CC/Area/City", "Use CC/City", "Choose one city source", "Unknown region"];
        const problem = failure(error);
        return { text: known.includes(reason) ? reason : problem.file ? "保留现有内容 · " + problem.file :
          problem.code === "unverified_or_stale_request" ? "本次操作未完成。请检查参数和 /persona status，必要时查看 /persona help。" : problem.code };
      }
    },
  });
}
