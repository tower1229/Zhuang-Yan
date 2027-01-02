import path from "node:path";

export const pluginId = "persona-plugin";

export function buildIsolatedEnv(tempDir, stateDir, configPath, token) {
  const env = { ...process.env };
  const existingPath = env.Path || env.PATH || "";
  delete env.Path;
  delete env.PATH;
  env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${existingPath}`;
  env.OPENCLAW_STATE_DIR = stateDir;
  env.OPENCLAW_CONFIG_PATH = configPath;
  env.OPENCLAW_HOME = tempDir;
  env.OPENCLAW_SKIP_STARTUP_MODEL_PREWARM = "1";
  if (token) env.OPENCLAW_GATEWAY_TOKEN = token;
  return env;
}

function agentConfig(workspaceDir) {
  const root = path.dirname(workspaceDir);
  return {
    // With multiple agents, OpenClaw derives the default workspace from the root.
    defaults: { workspace: root, skipBootstrap: true, timeoutSeconds: 240 },
    entries: {
      main: { workspace: workspaceDir },
      secondary: { workspace: path.join(root, "explicit-workspace") },
    },
  };
}

export function pluginConfig(workspaceDir, pluginRoot) {
  return {
    update: { checkOnStart: false },
    agents: agentConfig(workspaceDir),
    tools: { profile: "coding" },
    memory: { search: { provider: "none" } },
    plugins: {
      allow: [pluginId, "memory-core"],
      load: { paths: [pluginRoot] },
      entries: {
        [pluginId]: { enabled: true },
      },
    },
  };
}
