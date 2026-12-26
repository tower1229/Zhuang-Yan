import {
  ALLOWED_PATCH_TYPES,
  PERSONA_AFTER_TOOL_CALL_PROTOCOL,
  PERSONA_PATCH_VERSION,
  PERSONA_PROTOCOL_VERSION,
  RHYTHM_ACTIVITY_KEYS,
} from "../plugin_metadata";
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
