import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { isPlainRecord } from "../lib/guards";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { PERSONA_PLUGIN_VERSION } from "../plugin_metadata";
import { resolveBoundWorkspace } from "../runtime/workspace_resolver";
import { workspace } from "../storage/lifecycle_records";
import type { PersonaStateStore } from "../storage/persona_state_store";

export function registerPersonaGatewayMethods(
  api: OpenClawPluginApi, records: PersonaStateStore, active: () => void,
) {
  for (const name of ["persona.contract.get", "persona.effect.prepare", "persona.effect.commit"]) {
    api.registerGatewayMethod(name, async ({ params, respond }) => {
      try {
        active();
        if (!isPlainRecord(params) || !params.agentId || typeof params.agentId !== "string" ||
            (params.workspaceDir !== undefined && typeof params.workspaceDir !== "string")) throw new Error("Missing scope");
        const { agentId, workspaceDir } = params;
        const ws = workspace(resolveBoundWorkspace(api, agentId, workspaceDir), agentId);
        if (name === "persona.contract.get") {
          const record = await records.get(ws.key);
          respond(true, { ok: true, plugin_version: PERSONA_PLUGIN_VERSION, revision: record?.revision ?? 0,
            managed: !!record?.managed, capabilities: getPersonaCapabilities(), private_export: "/persona export" });
        } else {
          // v2 callers can inspect a past outcome but cannot start or resume an operation.
          const record = await records.get(ws.key);
          const event = params.transition_event_id;
          const previous = record && typeof event === "string" && event.length <= 180 &&
            await records.history.find(record, event);
          respond(true, previous && previous.patch_digest === params.patch_digest
            ? { status: "committed", revision: previous.revision, idempotent: true }
            : { status: "retired", reason: "Use persona_apply_change in the current private conversation." });
        }
      } catch {
        respond(false, undefined, { code: "INVALID_REQUEST", message: "Check the agent and workspace." });
      }
    }, { scope: name === "persona.contract.get" ? "operator.read" : "operator.write" });
  }
}
