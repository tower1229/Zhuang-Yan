import { definePluginEntry } from "openclaw/plugin-sdk/core";
import {
  PERSONA_PLUGIN_DESCRIPTION,
  PERSONA_PLUGIN_ID,
  PERSONA_PLUGIN_NAME,
} from "./src/plugin_metadata";
import { registerPersonaV2Plugin } from "./src/runtime/register_persona_plugin";

const personaPluginEntry = definePluginEntry({
  id: PERSONA_PLUGIN_ID,
  name: PERSONA_PLUGIN_NAME,
  description: PERSONA_PLUGIN_DESCRIPTION,
  register(api) {
    registerPersonaV2Plugin(api);
  },
});

export { personaPluginEntry };
export default personaPluginEntry;
