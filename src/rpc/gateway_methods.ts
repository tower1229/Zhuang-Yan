import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { isPlainRecord, readOptionalString } from "../lib/guards";
import {
  ALLOWED_PATCH_TYPES,
  PERSONA_PATCH_VERSION,
  PERSONA_PLUGIN_VERSION,
  PERSONA_PROTOCOL_VERSION,
  RHYTHM_ACTIVITY_KEYS,
} from "../plugin_metadata";
import {
  buildPersonaContractFromProfile,
  parsePersonaProfileMarkdown,
} from "../profile/profile_markdown";
import { readTextFileIfExists, resolveWorkspaceFilePath } from "../profile/workspace_files";
import { PERSONA_AFTER_TOOL_CALL_PROTOCOL } from "../runtime/after_tool_call_effect";
import type { PersonaLifecycleService } from "../runtime/persona_lifecycle_service";
import { resolveAgentId, resolveWorkspaceDir } from "../runtime/workspace_resolver";
import type { PersonaCapabilities } from "../types/persona_contract";

export function getPersonaCapabilities(): PersonaCapabilities {
  return {
    protocol_version: PERSONA_PROTOCOL_VERSION,
    patch_version: PERSONA_PATCH_VERSION,
    allowed_change_types: ALLOWED_PATCH_TYPES,
    rhythm_activity_keys: RHYTHM_ACTIVITY_KEYS,
    transport: "gateway_rpc",
    transports: ["after_tool_call", "gateway_rpc"],
    after_tool_call_protocol: PERSONA_AFTER_TOOL_CALL_PROTOCOL,
  };
}

export interface PersonaRpcHandlers {
  handleContractGet: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  handleEffectPrepare: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  handleEffectCommit: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

function createPersonaRpcHandlers(deps: {
  api: OpenClawPluginApi;
  lifecycleService: PersonaLifecycleService;
  receiptTtlMs: number;
}): PersonaRpcHandlers {
  const { api, lifecycleService, receiptTtlMs } = deps;

  return {
    async handleContractGet(params) {
      const workspaceDir = resolveWorkspaceDir(api, {
        workspaceDir: readOptionalString(params.workspaceDir),
        agentId: readOptionalString(params.agentId),
      });
      const agentId = resolveAgentId({ agentId: readOptionalString(params.agentId) });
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
      const workspaceDir = resolveWorkspaceDir(api, {
        workspaceDir: readOptionalString(params.workspaceDir),
        agentId: readOptionalString(params.agentId),
      });
      const agentId = resolveAgentId({ agentId: readOptionalString(params.agentId) });
      const transitionEventId = readOptionalString(params.transition_event_id) ?? "";
      const expectedRevision =
        typeof params.expected_revision === "number" && Number.isInteger(params.expected_revision)
          ? params.expected_revision
          : undefined;

      const result = await lifecycleService.prepareEffect({
        workspaceDir,
        agentId,
        transitionEventId,
        patch: params.patch,
        expectedRevision,
        receiptTtlMs,
      });

      return result as unknown as Record<string, unknown>;
    },

    async handleEffectCommit(params) {
      const workspaceDir = resolveWorkspaceDir(api, {
        workspaceDir: readOptionalString(params.workspaceDir),
        agentId: readOptionalString(params.agentId),
      });
      const agentId = resolveAgentId({ agentId: readOptionalString(params.agentId) });
      const receiptId = readOptionalString(params.receipt_id) ?? "";
      const transitionEventId = readOptionalString(params.transition_event_id) ?? "";
      const patchDigest = readOptionalString(params.patch_digest) ?? "";

      const result = await lifecycleService.commitReceiptAndSync({
        workspaceDir,
        agentId,
        receiptId,
        transitionEventId,
        patchDigest,
      });
      return result as unknown as Record<string, unknown>;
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

  api.registerGatewayMethod(
    "persona.contract.get",
    async ({ params, respond }) => {
      if (params !== undefined && !isPlainRecord(params)) {
        respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "persona.contract.get params must be an object",
        });
        return;
      }
      respond(true, await handlers.handleContractGet(params ?? {}));
    },
    { scope: "operator.read" },
  );

  api.registerGatewayMethod(
    "persona.effect.prepare",
    async ({ params, respond }) => {
      if (!isPlainRecord(params)) {
        respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "persona.effect.prepare params must be an object",
        });
        return;
      }
      respond(true, await handlers.handleEffectPrepare(params));
    },
    { scope: "operator.write" },
  );

  api.registerGatewayMethod(
    "persona.effect.commit",
    async ({ params, respond }) => {
      if (!isPlainRecord(params)) {
        respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "persona.effect.commit params must be an object",
        });
        return;
      }
      respond(true, await handlers.handleEffectCommit(params));
    },
    { scope: "operator.write" },
  );

  return handlers;
}
