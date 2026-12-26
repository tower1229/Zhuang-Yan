// Real OpenClaw >=2026.12.21 isolated integration test (including Windows):
// 1. npm pack -> openclaw plugins install <tgz> --accept-capabilities --force
// 2. Layer 1 (in-process host load):
//    - Verify hooks (before_tool_call, after_tool_call[matcher: timeline_transition], before_prompt_build),
//      /persona zero-LLM command, 5 tools, and openKeyedStoreV2 initialization seed (revision 1)
//    - Execute real `after_tool_call` hook with `after_tool_call_v2` payloads
//      (durable_rhythm_change -> rev 2 + idempotent retry, appearance_style_shift -> rev 3,
//       living_environment_change -> rev 4, durable_habit_change -> rev 5)
// 3. Layer 2 (real Gateway Process #1):
//    - Verify WS RPC persona.contract.get / effect.prepare / effect.commit + idempotent retry (relocation -> rev 6, career_change -> rev 7)
//    - Verify Stella-Selfie IDENTITY.md (Avatar:/AvatarsDir:) + Agent MEMORY.md coexistence
//    - Verify before_tool_call critical approval blocks unapproved POST /tools/invoke on persona_commit_initialization
// 4. Layer 3 (real Gateway Process #2 after restart):
//    - Verify openKeyedStoreV2 persistence at revision 7 with all 6 evolved domains intact
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildValidDraftFiles } from "../tests/helpers/persona-draft-fixture.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");
const pluginId = "persona-plugin";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function readNpmPackFilename(stdout) {
  const text = String(stdout || "");
  const starts = [text.indexOf("["), text.indexOf("{")].filter((i) => i >= 0);
  assert.ok(starts.length > 0, `npm pack --json produced no JSON: ${text.slice(0, 400)}`);
  const parsed = JSON.parse(text.slice(Math.min(...starts)));
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed?.filename
      ? [parsed]
      : Object.values(parsed ?? {});
  const filename = entries.find((e) => e && typeof e.filename === "string")?.filename;
  assert.ok(filename, `npm pack --json missing filename: ${text.slice(0, 400)}`);
  return filename;
}

function resolveFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function hostExport(dist, prefixes, name) {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = fs
    .readdirSync(dist)
    .filter((n) => prefixList.some((p) => n.startsWith(p)) && /\.(?:mjs|js)$/.test(n));
  for (const file of files) {
    const source = fs.readFileSync(path.join(dist, file), "utf8");
    if (!source.includes(name)) continue;
    const alias =
      source.match(new RegExp(`\\b${name} as ([\\w$]+)`))?.[1] ||
      source.match(new RegExp(`([\\w$]+) as ${name}\\b`))?.[1];
    const mod = await import(pathToFileURL(path.join(dist, file)).href);
    const resolved = mod[name] || (alias ? mod[alias] : undefined);
    if (typeof resolved === "function") return resolved;
  }
  throw new Error(`Required OpenClaw host export missing: ${name}`);
}

function buildIsolatedEnv(tempDir, stateDir, configPath, token) {
  const env = { ...process.env };
  const existingPath = env.Path || env.PATH || "";
  delete env.Path;
  delete env.PATH;
  env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${existingPath}`;
  env.OPENCLAW_STATE_DIR = stateDir;
  env.OPENCLAW_CONFIG_PATH = configPath;
  env.OPENCLAW_HOME = tempDir;
  if (token) env.OPENCLAW_GATEWAY_TOKEN = token;
  return env;
}

async function startGatewaySession({
  hostRoot,
  workspaceDir,
  env,
  configPath,
  port,
  token,
  pluginRoot,
}) {
  const gatewayLogPath = path.join(path.dirname(configPath), `gateway-${port}.log`);
  const config = {
    gateway: { mode: "local", port, bind: "loopback", auth: { mode: "token", token } },
    cron: { enabled: false },
    agents: { defaults: { workspace: workspaceDir }, entries: { main: {} } },
    tools: { profile: "coding", alsoAllow: [pluginId] },
    memory: { search: { provider: "none" } },
    plugins: {
      allow: [pluginId, "memory-core"],
      load: { paths: [pluginRoot] },
      entries: {
        [pluginId]: {
          enabled: true,
          hooks: { allowConversationAccess: true, allowPromptModification: true },
          config: {},
        },
        "memory-core": { config: { dreaming: { enabled: false } } },
      },
    },
    logging: { level: "debug", consoleLevel: "warn", file: gatewayLogPath },
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");

  let logs = "";
  const gateway = spawn(
    process.execPath,
    [path.join(hostRoot, "openclaw.mjs"), "gateway", "run", "--port", String(port), "--bind", "loopback"],
    { cwd: workspaceDir, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  gateway.stdout.on("data", (d) => {
    logs += d;
  });
  gateway.stderr.on("data", (d) => {
    logs += d;
  });

  let ready = false;
  for (let i = 0; i < 240; i += 1) {
    if (gateway.exitCode !== null) {
      throw new Error(`Gateway exited early (${gateway.exitCode}): ${logs}`);
    }
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
        signal: AbortSignal.timeout(1000),
      });
      if (resp.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait for gateway readiness.
    }
    await pause(500);
  }
  assert.ok(ready, `Gateway startup timed out: ${logs}`);

  const rpcPending = new Map();
  let rpcStderr = "";
  const rpcClient = spawn(
    process.execPath,
    [path.join(repoRoot, "scripts", "live-gateway-client.mjs")],
    {
      cwd: workspaceDir,
      env: {
        ...env,
        OPENCLAW_PACKAGE_ROOT: hostRoot,
        ZY_LIVE_GATEWAY_URL: `ws://127.0.0.1:${port}`,
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  rpcClient.stderr.on("data", (d) => {
    rpcStderr += d;
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`GatewayClient connect timeout: ${rpcStderr}`)),
      30_000,
    );
    readline.createInterface({ input: rpcClient.stdout }).on("line", (line) => {
      if (!line.startsWith("ZY_RPC ")) return;
      const msg = JSON.parse(line.slice(7));
      if (msg.ready) {
        clearTimeout(timer);
        resolve();
      }
      if (msg.connectionError) {
        clearTimeout(timer);
        reject(new Error(`GatewayClient error: ${msg.connectionError}`));
      }
      const pending = rpcPending.get(msg.id);
      if (pending) {
        rpcPending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.result);
      }
    });
  });

  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      rpcPending.set(id, { resolve, reject });
      rpcClient.stdin.write(`${JSON.stringify({ id, method, params, timeout: 30_000 })}\n`);
    });

  const stop = async () => {
    try {
      rpcClient.stdin.end();
      rpcClient.kill();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      gateway.kill();
    } catch {
      // Ignore cleanup errors.
    }
    await pause(500);
  };

  return { rpc, stop, port, getLogs: () => logs };
}

async function runHostProbe(hostRoot, pluginRoot, workspaceDir) {
  const dist = path.join(hostRoot, "dist");
  const config = {
    agents: { defaults: { workspace: workspaceDir } },
    memory: { search: { provider: "none" } },
    plugins: {
      allow: [pluginId, "memory-core"],
      load: { paths: [pluginRoot] },
      entries: {
        [pluginId]: {
          enabled: true,
          hooks: { allowPromptModification: true, allowConversationAccess: true },
          config: {},
        },
      },
    },
    tools: { profile: "coding", alsoAllow: [pluginId] },
  };
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");

  const load = await hostExport(dist, "loader-", "loadOpenClawPlugins");
  const resolveTools = await hostExport(
    dist,
    ["tools-", "plugin-tools-", "resolve-"],
    "resolvePluginTools",
  );

  const registry = await load({ config, workspaceDir, cache: false });
  const plugin = registry.plugins.find((p) => p.id === pluginId);
  assert.equal(plugin?.status, "loaded", JSON.stringify({ plugin, diagnostics: registry.diagnostics }));

  const hooks = registry.typedHooks.filter((h) => h.pluginId === pluginId);
  const hookNames = hooks.map((h) => h.hookName);
  assert.ok(hookNames.includes("before_tool_call"), `Missing before_tool_call hook: ${JSON.stringify(hookNames)}`);
  assert.ok(hookNames.includes("after_tool_call"), `Missing after_tool_call hook: ${JSON.stringify(hookNames)}`);
  assert.ok(hookNames.includes("before_prompt_build"), `Missing before_prompt_build hook: ${JSON.stringify(hookNames)}`);

  // Verify /persona command registered & works zero-LLM
  const personaCmdEntry = (registry.commands ?? []).find(
    (c) => (c.command?.name ?? c.name) === "persona",
  );
  assert.ok(personaCmdEntry, `Missing /persona command registration in host registry`);
  const personaCmdHandler = personaCmdEntry.command?.handler ?? personaCmdEntry.handler;
  const cmdBefore = JSON.parse(
    (await personaCmdHandler({ args: "status", commandBody: "/persona status", agentId: "main", sessionKey: "agent:main:probe", config })).text,
  );
  assert.equal(cmdBefore.managed, false);

  // Verify before_prompt_build returns undefined on casual chat (zero overhead)
  const promptHook = hooks.find((h) => h.hookName === "before_prompt_build");
  const casualRes = await promptHook.handler(
    { prompt: "今天天气不错", messages: [] },
    { workspaceDir, agentId: "main", sessionKey: "agent:main:probe" },
  );
  assert.equal(casualRes, undefined);

  const tools = await resolveTools({
    context: { config, workspaceDir, agentId: "main", sessionKey: "agent:main:main", sandboxed: false },
    runtimeRegistry: registry,
    existingToolNames: new Set(),
    toolAllowlist: [pluginId],
  });
  for (const name of [
    "persona_lifecycle_status",
    "persona_lifecycle_doctor",
    "persona_interview_advance",
    "persona_commit_initialization",
    "persona_rebuild_managed_profile",
  ]) {
    assert.ok(tools.some((t) => t.name === name), `Missing tool ${name}`);
  }

  // Seed initial managed persona into real openKeyedStoreV2 SQLite DB + 5 workspace files (revision 1)
  const files = buildValidDraftFiles();
  const commitTool = tools.find((t) => t.name === "persona_commit_initialization");
  const initRaw = await commitTool.execute("integration-init-1", {
    profile: files["persona/PERSONA_PROFILE.md"],
    projections: {
      "SOUL.md": files["SOUL.md"],
      "MEMORY.md": files["MEMORY.md"],
      "IDENTITY.md": files["IDENTITY.md"],
      "USER.md": files["USER.md"],
    },
  });
  const initRes = initRaw.details ?? JSON.parse(initRaw.content[0].text);
  assert.equal(initRes.ok, true, JSON.stringify(initRes));
  assert.equal(initRes.revision, 1);
  assert.equal(initRes.lifecycle_event?.protocol, "persona_lifecycle_v2");
  assert.equal(initRes.lifecycle_event?.action, "initialized");
  assert.equal(initRes.lifecycle_event?.avatar_missing, true);
  assert.equal(initRes.lifecycle_event?.avatar_prompt_seed?.display_name, "Iris");

  // Verify real after_tool_call hook (Her timeline_transition -> after_tool_call_v2 -> revision 2 + idempotent retry)
  const { computePatchDigest } = createRequire(import.meta.url)(
    path.join(pluginRoot, "dist", "src", "contracts", "patch_validator.js"),
  );
  const rhythmPatch = {
    type: "durable_rhythm_change",
    windows: {
      sleep: { start: "01:30", end: "09:30" },
      work_or_study: [{ start: "10:30", end: "18:00" }],
    },
  };
  const rhythmDigest = computePatchDigest(rhythmPatch);
  const afterToolCallHook = hooks.find((h) => h.hookName === "after_tool_call");
  const transitionPayload = {
    ok: true,
    trace_id: "tlt-int-rhythm-1",
    transition: {
      event_id: "int-atc-rhythm-1",
      requires_persona_update: true,
      persona_patch: rhythmPatch,
      persona_patch_digest: rhythmDigest,
      persona_effect: {
        protocol: "after_tool_call_v2",
        transition_event_id: "int-atc-rhythm-1",
        patch: rhythmPatch,
        patch_digest: rhythmDigest,
        workspace_dir: workspaceDir,
        agent_id: "main",
      },
    },
  };
  const atcEvent = {
    toolName: "timeline_transition",
    result: {
      content: [{ type: "text", text: JSON.stringify(transitionPayload) }],
      details: transitionPayload,
    },
  };
  await afterToolCallHook.handler(atcEvent, { agentId: "main", sessionKey: "agent:main:probe" });
  // Idempotent duplicate fire must not bump revision again
  await afterToolCallHook.handler(atcEvent, { agentId: "main", sessionKey: "agent:main:probe" });

  // Also verify one of the 3 new closed domains (appearance_style_shift) via after_tool_call_v2 -> revision 3
  const appearancePatch = {
    type: "appearance_style_shift",
    default_home_style: "浅米色针织家居服",
    aesthetic_bias: "暖阳自然胶片感",
    style_constraints_add: ["偏爱温暖自然光线"],
  };
  const appearanceDigest = computePatchDigest(appearancePatch);
  const appearancePayload = {
    ok: true,
    trace_id: "tlt-int-appearance-1",
    transition: {
      event_id: "int-atc-appearance-1",
      requires_persona_update: true,
      persona_patch: appearancePatch,
      persona_patch_digest: appearanceDigest,
      persona_effect: {
        protocol: "after_tool_call_v2",
        transition_event_id: "int-atc-appearance-1",
        patch: appearancePatch,
        patch_digest: appearanceDigest,
        workspace_dir: workspaceDir,
        agent_id: "main",
      },
    },
  };
  await afterToolCallHook.handler(
    {
      toolName: "timeline_transition",
      result: {
        content: [{ type: "text", text: JSON.stringify(appearancePayload) }],
        details: appearancePayload,
      },
    },
    { agentId: "main", sessionKey: "agent:main:probe" },
  );

  // Also verify living_environment_change (rev 4) and durable_habit_change (rev 5) via after_tool_call_v2
  const envPatch = {
    type: "living_environment_change",
    base_environment: "西湖边带阳台的阁楼画室",
    common_zones_add: ["阳台阳光角"],
    plausible_locations_add: ["运河独立书店"],
  };
  const envDigest = computePatchDigest(envPatch);
  const envPayload = {
    ok: true,
    trace_id: "tlt-int-env-1",
    transition: {
      event_id: "int-atc-env-1",
      requires_persona_update: true,
      persona_patch: envPatch,
      persona_patch_digest: envDigest,
      persona_effect: {
        protocol: "after_tool_call_v2",
        transition_event_id: "int-atc-env-1",
        patch: envPatch,
        patch_digest: envDigest,
        workspace_dir: workspaceDir,
        agent_id: "main",
      },
    },
  };
  await afterToolCallHook.handler(
    {
      toolName: "timeline_transition",
      result: {
        content: [{ type: "text", text: JSON.stringify(envPayload) }],
        details: envPayload,
      },
    },
    { agentId: "main", sessionKey: "agent:main:probe" },
  );

  const habitPatch = {
    type: "durable_habit_change",
    long_term_habits_add: ["每晚睡前写三句观察日记"],
    plausible_activities_add: ["在阳台整理水彩颜料"],
  };
  const habitDigest = computePatchDigest(habitPatch);
  const habitPayload = {
    ok: true,
    trace_id: "tlt-int-habit-1",
    transition: {
      event_id: "int-atc-habit-1",
      requires_persona_update: true,
      persona_patch: habitPatch,
      persona_patch_digest: habitDigest,
      persona_effect: {
        protocol: "after_tool_call_v2",
        transition_event_id: "int-atc-habit-1",
        patch: habitPatch,
        patch_digest: habitDigest,
        workspace_dir: workspaceDir,
        agent_id: "main",
      },
    },
  };
  await afterToolCallHook.handler(
    {
      toolName: "timeline_transition",
      result: {
        content: [{ type: "text", text: JSON.stringify(habitPayload) }],
        details: habitPayload,
      },
    },
    { agentId: "main", sessionKey: "agent:main:probe" },
  );

  const cmdAfter = JSON.parse(
    (await personaCmdHandler({ args: "doctor", commandBody: "/persona doctor", agentId: "main", sessionKey: "agent:main:probe", config })).text,
  );
  assert.equal(cmdAfter.healthy, true);
  assert.equal(cmdAfter.revision, 5);
  console.log("[integration] Layer 1 host probe + /persona command + before_prompt_build + after_tool_call_v2 (4 domains) passed (revision 5).");
}

if (process.argv.includes("--probe")) {
  const [hostRoot, pluginRoot, workspaceDir] = process.argv.slice(-3);
  await runHostProbe(hostRoot, pluginRoot, workspaceDir);
  process.exit(0);
}

// Main orchestrator
const hostRoot = path.resolve(
  process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, "node_modules", "openclaw"),
);
const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, "package.json"), "utf8")).version;
const pluginApiRange = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))
  .openclaw?.compat?.pluginApi;
const semver = createRequire(path.join(hostRoot, "package.json"))("semver");
assert.ok(
  semver.satisfies(hostVersion, pluginApiRange, { includePrerelease: true }),
  `OpenClaw host ${hostVersion} does not satisfy ${pluginApiRange}`,
);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zy-v2-openclaw-int-"));
const workspaceDir = path.join(tempDir, "workspace");
const stateDir = path.join(tempDir, "state");
const configPath = path.join(tempDir, "openclaw.json");
const token = randomUUID();
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(stateDir, { recursive: true });

let session1;
let session2;

try {
  // 1. npm pack
  const npmCli = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((p) => p && fs.existsSync(p));
  assert.ok(npmCli, "npm CLI not found");

  const packed = spawnSync(
    process.execPath,
    [npmCli, "pack", "--ignore-scripts", "--json", "--pack-destination", tempDir],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
  const tarballPath = path.join(tempDir, readNpmPackFilename(packed.stdout));
  assert.equal(fs.existsSync(tarballPath), true, `Tarball not found: ${tarballPath}`);
  console.log(`[integration] Packed tarball: ${path.basename(tarballPath)}`);

  // 2. Real `openclaw plugins install <tgz> --accept-capabilities --force` in isolated env
  const env = buildIsolatedEnv(tempDir, stateDir, configPath, token);
  const installed = spawnSync(
    process.execPath,
    [
      path.join(hostRoot, "openclaw.mjs"),
      "plugins",
      "install",
      tarballPath,
      "--accept-capabilities",
      "--force",
    ],
    { cwd: workspaceDir, env, encoding: "utf8" },
  );
  assert.equal(
    installed.status,
    0,
    `openclaw plugins install failed (${installed.status}):\nSTDOUT:\n${installed.stdout}\nSTDERR:\n${installed.stderr}`,
  );
  console.log("[integration] openclaw plugins install --accept-capabilities succeeded.");

  const installedPluginRoot = path.join(stateDir, "extensions", pluginId);
  assert.equal(
    fs.existsSync(path.join(installedPluginRoot, "openclaw.plugin.json")),
    true,
    `Installed plugin not found at ${installedPluginRoot}`,
  );

  // 3. Layer 1: In-process host probe using the installed plugin directory
  const probe = spawnSync(
    process.execPath,
    [scriptPath, "--probe", hostRoot, installedPluginRoot, workspaceDir],
    { cwd: tempDir, env, stdio: "inherit" },
  );
  assert.equal(probe.status, 0, "Layer 1 host probe failed");

  // 4. Layer 2: Real OpenClaw Gateway Process #1
  const port1 = await resolveFreePort();
  session1 = await startGatewaySession({
    hostRoot,
    workspaceDir,
    env,
    configPath,
    port: port1,
    token,
    pluginRoot: installedPluginRoot,
  });

  // 4a. WS RPC persona.contract.get
  const got1 = await session1.rpc("persona.contract.get", { workspaceDir });
  assert.equal(got1.ok, true, JSON.stringify(got1));
  assert.equal(got1.managed, true);
  assert.equal(got1.revision, 5);
  assert.equal(got1.contract.identity.home_city, "成都");
  assert.equal(got1.contract.appearance.default_home_style, "浅米色针织家居服");
  assert.equal(got1.contract.soul.aesthetic_bias, "暖阳自然胶片感");
  assert.equal(got1.contract.identity.base_environment, "西湖边带阳台的阁楼画室");
  assert.ok(got1.contract.memory.long_term_habits.includes("每晚睡前写三句观察日记"));
  assert.deepEqual(got1.capabilities.transports, ["after_tool_call", "gateway_rpc"]);
  assert.equal(got1.capabilities.after_tool_call_protocol, "after_tool_call_v2");
  assert.equal(got1.capabilities.allowed_change_types.length, 6);

  // 4b. Real Gateway before_tool_call critical approval blocks unapproved persona_commit_initialization
  const draftFiles = buildValidDraftFiles();
  const unapprovedTool = await fetch(`http://127.0.0.1:${port1}/tools/invoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      tool: "persona_commit_initialization",
      sessionKey: "agent:main:approval-check",
      args: {
        profile: draftFiles["persona/PERSONA_PROFILE.md"],
        projections: {
          "SOUL.md": draftFiles["SOUL.md"],
          "MEMORY.md": draftFiles["MEMORY.md"],
          "IDENTITY.md": draftFiles["IDENTITY.md"],
          "USER.md": draftFiles["USER.md"],
        },
      },
    }),
  });
  const unapprovedBody = await unapprovedTool.json();
  assert.equal(
    unapprovedBody.ok,
    false,
    `Expected unapproved persona_commit_initialization to be blocked by before_tool_call approval gate: ${JSON.stringify(unapprovedBody)}`,
  );

  // 4c. Simulate Stella-Selfie writing Avatar: to IDENTITY.md + Agent appending to MEMORY.md
  const identityPath = path.join(workspaceDir, "IDENTITY.md");
  fs.writeFileSync(
    identityPath,
    fs
      .readFileSync(identityPath, "utf8")
      .replace(/^- Avatar:.*$/m, "- Avatar: avatars/stella-selfie-live.png\n- AvatarsDir: avatars/"),
    "utf8",
  );
  const memoryPath = path.join(workspaceDir, "MEMORY.md");
  fs.appendFileSync(memoryPath, "\n- Runtime memory appended by OpenClaw agent.\n", "utf8");

  // 4d. WS RPC relocation prepare -> commit -> idempotent retry (revision 6)
  const prep1 = await session1.rpc("persona.effect.prepare", {
    workspaceDir,
    transition_event_id: "int-evt-reloc-1",
    patch: { type: "relocation", city: "杭州", timezone: "Asia/Shanghai" },
  });
  assert.equal(prep1.status, "prepared", JSON.stringify(prep1));

  const commit1 = await session1.rpc("persona.effect.commit", {
    workspaceDir,
    receipt_id: prep1.receipt_id,
    transition_event_id: "int-evt-reloc-1",
    patch_digest: prep1.patch_digest,
  });
  assert.equal(commit1.status, "committed", JSON.stringify(commit1));
  assert.equal(commit1.idempotent, false);
  assert.equal(commit1.revision, 6);
  assert.equal(commit1.contract.identity.home_city, "杭州");

  const identityAfter = fs.readFileSync(identityPath, "utf8");
  assert.match(identityAfter, /^- City: 杭州$/m);
  assert.match(identityAfter, /^- Avatar: avatars\/stella-selfie-live\.png$/m);
  assert.match(identityAfter, /^- AvatarsDir: avatars\/$/m);
  assert.match(fs.readFileSync(memoryPath, "utf8"), /Runtime memory appended by OpenClaw agent/);

  const commit1Retry = await session1.rpc("persona.effect.commit", {
    workspaceDir,
    receipt_id: prep1.receipt_id,
    transition_event_id: "int-evt-reloc-1",
    patch_digest: prep1.patch_digest,
  });
  assert.equal(commit1Retry.status, "committed");
  assert.equal(commit1Retry.idempotent, true);
  assert.equal(commit1Retry.revision, 6);

  // 4e. WS RPC career_change prepare -> commit (revision 7)
  const prep2 = await session1.rpc("persona.effect.prepare", {
    workspaceDir,
    transition_event_id: "int-evt-career-1",
    patch: { type: "career_change", occupation_style: "独立绘本作者与策展顾问" },
  });
  assert.equal(prep2.status, "prepared", JSON.stringify(prep2));
  const commit2 = await session1.rpc("persona.effect.commit", {
    workspaceDir,
    receipt_id: prep2.receipt_id,
    transition_event_id: "int-evt-career-1",
    patch_digest: prep2.patch_digest,
  });
  assert.equal(commit2.status, "committed", JSON.stringify(commit2));
  assert.equal(commit2.revision, 7);
  console.log("[integration] Layer 2 Gateway Process #1 WS RPC + approval gate + unlocked Avatar/MEMORY coexistence passed (revision 7).");

  // 5. Layer 3: Stop Gateway Process #1 and restart Gateway Process #2 to verify openKeyedStoreV2 persistence
  await session1.stop();
  session1 = undefined;

  const port2 = await resolveFreePort();
  session2 = await startGatewaySession({
    hostRoot,
    workspaceDir,
    env,
    configPath,
    port: port2,
    token,
    pluginRoot: installedPluginRoot,
  });

  const gotAfterRestart = await session2.rpc("persona.contract.get", { workspaceDir });
  assert.equal(gotAfterRestart.ok, true, JSON.stringify(gotAfterRestart));
  assert.equal(gotAfterRestart.managed, true);
  assert.equal(gotAfterRestart.revision, 7);
  assert.equal(gotAfterRestart.contract.identity.home_city, "杭州");
  assert.equal(gotAfterRestart.contract.identity.occupation_style, "独立绘本作者与策展顾问");
  assert.equal(gotAfterRestart.contract.appearance.default_home_style, "浅米色针织家居服");
  assert.equal(gotAfterRestart.contract.soul.aesthetic_bias, "暖阳自然胶片感");
  assert.equal(gotAfterRestart.contract.identity.base_environment, "西湖边带阳台的阁楼画室");
  assert.ok(gotAfterRestart.contract.memory.long_term_habits.includes("每晚睡前写三句观察日记"));
  assert.deepEqual(gotAfterRestart.contract.world_rhythm_constraints.sleep, {
    start: "01:30",
    end: "09:30",
  });
  console.log("[integration] Layer 3 Gateway Process #2 restart persistence check passed (revision 7, all 6 domains retained).");
} finally {
  if (session1) await session1.stop();
  if (session2) await session2.stop();
  await pause(300);
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore Windows file lock cleanup race.
  }
}
