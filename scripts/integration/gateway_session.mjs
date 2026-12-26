import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createRpcChannel } from "./gateway_rpc.mjs";
import { pluginConfig } from "./host_config.mjs";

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

async function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  let killTimer;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      child.once("close", resolve);
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
      timeout = setTimeout(() => reject(new Error(`Process ${child.pid} did not stop`)), 10_000);
      child.kill();
    });
  } finally {
    clearTimeout(killTimer);
    clearTimeout(timeout);
  }
}

async function awaitHealth(port, failure) {
  const deadline = Date.now() + 120_000;
  let lastFailure;
  while (Date.now() < deadline) {
    const startupFailure = failure();
    if (startupFailure) throw startupFailure;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) });
      await response.body?.cancel();
      if (response.ok) return;
      lastFailure = new Error(`Gateway health check returned HTTP ${response.status}`);
    } catch (error) {
      lastFailure = error;
    }
    await pause(500);
  }
  throw new Error("Gateway startup timed out", { cause: lastFailure });
}

export async function withGatewaySession({ hostRoot, workspaceDir, env, configPath, token, pluginRoot }, run) {
  const port = await resolveFreePort();
  const config = pluginConfig(workspaceDir, pluginRoot);
  config.plugins.entries["memory-core"] = { config: { dreaming: { enabled: false } } };
  const gatewayLogPath = path.join(path.dirname(configPath), `gateway-${port}.log`);
  fs.writeFileSync(configPath, JSON.stringify({
    ...config,
    gateway: { mode: "local", port, bind: "loopback", auth: { mode: "token", token } },
    cron: { enabled: false },
    logging: { level: "debug", consoleLevel: "warn", file: gatewayLogPath },
  }, null, 2));

  let channel;
  let rpcClient;
  let failure;
  let logs = "";
  const appendLog = (data) => { logs = (logs + data).slice(-8192); };
  function fail(error) {
    failure ??= error;
    channel?.close(error);
  }
  const gateway = spawn(
    process.execPath,
    [path.join(hostRoot, "openclaw.mjs"), "gateway", "run", "--port", String(port), "--bind", "loopback"],
    { cwd: workspaceDir, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  gateway.stdout.on("data", appendLog);
  gateway.stderr.on("data", appendLog);
  gateway.on("error", fail);
  gateway.once("exit", (code, signal) => fail(new Error(`Gateway exited (${signal ?? code})`)));

  try {
    await awaitHealth(port, () => failure);
    if (failure) throw failure;
    rpcClient = spawn(
      process.execPath,
      [fileURLToPath(new URL("../live-gateway-client.mjs", import.meta.url))],
      {
        cwd: workspaceDir,
        env: { ...env, OPENCLAW_PACKAGE_ROOT: hostRoot, ZY_LIVE_GATEWAY_URL: `ws://127.0.0.1:${port}` },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    rpcClient.stderr.on("data", appendLog);
    channel = createRpcChannel(rpcClient);
    await channel.ready;
    return await run({ rpc: channel.rpc, port });
  } catch (error) {
    throw new Error(`Gateway integration failed: ${error.message}\n${logs}`, { cause: error });
  } finally {
    channel?.close();
    const stopped = await Promise.allSettled([stopChild(rpcClient), stopChild(gateway)]);
    for (const result of stopped) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}
