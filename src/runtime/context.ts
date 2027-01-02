import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { Synthesis } from "../interview/synthesis";
import type { PersonaPluginRuntimeConfig } from "../plugin_metadata";
import type { Guard } from "../storage/lifecycle_records";
import type { PersonaLifecycleService } from "./persona_lifecycle_service";

export interface Runtime {
  api: OpenClawPluginApi;
  config: PersonaPluginRuntimeConfig;
  synthesis: Synthesis;
  lifecycle: PersonaLifecycleService;
  active: Guard;
}
