import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { isPlainRecord, readOptionalString } from "../lib/guards";
import { getPersonaCapabilities } from "../contracts/capabilities";
import { PERSONA_PLUGIN_VERSION } from "../plugin_metadata";
import {
  buildPersonaContractFromProfile,
  parsePersonaProfileMarkdown,
} from "../profile/profile_markdown";
import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import { resolveAgentId, resolveBoundWorkspace, WorkspaceScopeError } from "../runtime/workspace_resolver";

export { getPersonaCapabilities };

export interface PersonaRpcHandlers {
  handleContractGet: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  handleEffectPrepare: (params: Record<string, unknown>) => ReturnType<PersonaLifecycleService["prepareEffect"]>;
  handleEffectCommit: (params: Record<string, unknown>) => ReturnType<PersonaLifecycleService["commitReceiptAndSync"]>;
}

function createPersonaRpcHandlers(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  receiptTtlMs: number;
}): PersonaRpcHandlers {
  const { api, lifecycleService, receiptTtlMs } = deps;

  function boundScope(params: Record<string, unknown>) {
    const agent = readOptionalString(params.agentId);
    const workspace = readOptionalString(params.workspaceDir);
    if ((params.agentId !== undefined && !agent) || (params.workspaceDir !== undefined && !workspace)) {
      throw new WorkspaceScopeError("invalid_workspace_scope");
    }
    const agentId = resolveAgentId({ agentId: agent });
    return { agentId, workspaceDir: resolveBoundWorkspace(api, agentId, workspace) };
  }

  return {
    async handleContractGet(params) {
      const { agentId, workspaceDir } = boundScope(params);
      const record = await lifecycleService.getRecord(workspaceDir, agentId);
      const capabilities = getPersonaCapabilities();

      if (record?.managed) {
        return {
          ok: true,
          plugin_version: PERSONA_PLUGIN_VERSION,
          managed: true,
          revision: record.revision,
          updated_at: record.updated_at,
          contract: record.contract,
          last_evolutions: record.last_evolutions,
          capabilities,
        };
      }

      const diskProfile = readTextFileIfExists(
        resolveWorkspaceFilePath(workspaceDir, "persona/PERSONA_PROFILE.md"),
      );
      const parsed = diskProfile ? parsePersonaProfileMarkdown(diskProfile) : undefined;
      const fallbackContract = parsed?.found ? buildPersonaContractFromProfile(parsed) : null;

      return {
        ok: true,
        plugin_version: PERSONA_PLUGIN_VERSION,
        managed: false,
        revision: 0,
        updated_at: null,
        contract: fallbackContract,
        last_evolutions: {},
        capabilities,
      };
    },

    async handleEffectPrepare(params) {
      const { agentId, workspaceDir } = boundScope(params);
      const transitionEventId = readOptionalString(params.transition_event_id) ?? "";
      const expectedRevision =
        typeof params.expected_revision === "number" && Number.isSafeInteger(params.expected_revision) && params.expected_revision >= 0
          ? params.expected_revision
          : undefined;

      if (params.expected_revision !== undefined && expectedRevision === undefined) {
        return { status: "rejected", reason: "invalid_expected_revision" };
      }
      return lifecycleService.prepareEffect({
        workspaceDir,
        agentId,
        transitionEventId,
        patch: params.patch,
        expectedRevision,
        receiptTtlMs,
      });
    },

    async handleEffectCommit(params) {
      const { agentId, workspaceDir } = boundScope(params);
      const receiptId = readOptionalString(params.receipt_id) ?? "";
      const transitionEventId = readOptionalString(params.transition_event_id) ?? "";
      const patchDigest = readOptionalString(params.patch_digest) ?? "";

      return lifecycleService.commitReceiptAndSync({
        workspaceDir,
        agentId,
        receiptId,
        transitionEventId,
        patchDigest,
      });
    },
  };
}

export function registerPersonaGatewayMethods(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  receiptTtlMs: number;
}): PersonaRpcHandlers {
  const handlers = createPersonaRpcHandlers(deps);
  const { api } = deps;

  if (typeof api.registerGatewayMethod !== "function") {
    return handlers;
  }

  const methods = [
    ["persona.contract.get", handlers.handleContractGet, "operator.read"],
    ["persona.effect.prepare", handlers.handleEffectPrepare, "operator.write"],
    ["persona.effect.commit", handlers.handleEffectCommit, "operator.write"],
  ] as const;
  for (const [name, handler, scope] of methods) {
    api.registerGatewayMethod(name, async ({ params, respond }) => {
      const input = name === "persona.contract.get" && params === undefined ? {} : params;
      if (!isPlainRecord(input)) {
        respond(false, undefined, { code: "INVALID_REQUEST", message: `${name} params must be an object` });
        return;
      }
      let response;
      try {
        response = await handler(input);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof WorkspaceScopeError) {
          respond(false, undefined, { code: "INVALID_REQUEST", message });
        } else {
          api.logger?.warn?.(`${name} failed: ${message}`);
          respond(false, undefined, { code: "UNAVAILABLE", message: "Persona unavailable. Check /persona doctor." });
        }
        return;
      }
      respond(true, response);
    }, { scope });
  }

  return handlers;
}
