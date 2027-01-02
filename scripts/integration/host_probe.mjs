import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pluginConfig, pluginId } from "./host_config.mjs";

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

export async function runHostProbe(hostRoot, pluginRoot, workspaceDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, "package.json"), "utf8"));
  assert.deepEqual(pkg.dependencies, {});
  const docs = path.join(pluginRoot, "docs");
  assert.ok(fs.statSync(path.join(docs, "README.md")).size > 0);
  const verifier = path.join(docs, "protocols", "interaction-preferences", "v1", "examples", "verify.mjs");
  execFileSync(process.execPath, [verifier], { timeout: 15_000, windowsHide: true });
  const dist = path.join(hostRoot, "dist");
  const config = pluginConfig(workspaceDir, pluginRoot);
  const installed = JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH, "utf8"));
  const entry = installed.plugins.entries[pluginId];
  assert.equal(entry.enabled, true);
  assert.equal(entry.hooks?.allowModelRequest, undefined);
  assert.equal(entry.config?.ownerDeviceId, undefined);
  config.plugins.entries[pluginId] = entry;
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

  const hooks = registry.typedHooks.filter(h => h.pluginId === pluginId);
  assert.ok(!hooks.some(h => h.hookName === "before_tool_call"));
  assert.ok(!hooks.some(h => h.hookName === "after_tool_call"));
  const prompt = hooks.find(h => h.hookName === "before_prompt_build");
  assert.ok(prompt);
  const ownerless = { workspaceDir, agentId: "main", sessionKey: "agent:main:main" };
  assert.equal(await prompt.handler({ prompt: "/persona init", messages: [] }, ownerless), undefined);
  const command = registry.commands.find(c => (c.command?.name ?? c.name) === "persona");
  assert.ok(command);
  const denied = await (command.command?.handler ?? command.handler)({ ...ownerless, args: "init", config });
  assert.doesNotMatch(denied.text, /MBTI/);
  const tools = await resolveTools({
    context: { ...ownerless, config, sandboxed: false }, runtimeRegistry: registry,
    existingToolNames: new Set(),
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, "openclaw.plugin.json"), "utf8"));
  for (const name of manifest.contracts.tools) {
    const tool = tools.find(t => t.name === name);
    assert.ok(tool, "Missing " + name);
    assert.equal(tool.parameters.additionalProperties, false);
    await assert.rejects(async () => tool.execute("ownerless", {}), /invocation authority is unavailable/);
  }
  assert.equal(fs.existsSync(path.join(workspaceDir, "persona/PERSONA_PROFILE.md")), false);
  console.log("[integration] Installed hooks, command, closed tool contracts and ownerless rejection verified.");
}
