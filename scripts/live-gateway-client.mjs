// Test-only persistent Gateway RPC client using OpenClaw's public gateway-runtime SDK.
import { createRequire } from "node:module";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const require = createRequire(path.join(process.env.OPENCLAW_PACKAGE_ROOT, "package.json"));
const { GatewayClient } = await import(
  pathToFileURL(require.resolve("openclaw/plugin-sdk/gateway-runtime")).href
);

const emit = (value) => process.stdout.write(`ZY_RPC ${JSON.stringify(value)}\n`);

const replies = new Map();
const client = new GatewayClient({
  url: process.env.ZY_LIVE_GATEWAY_URL,
  token: process.env.OPENCLAW_GATEWAY_TOKEN,
  clientName: "cli",
  mode: "cli",
  role: "operator",
  scopes: ["operator.admin", "operator.read", "operator.write"],
  onEvent({ event, payload }) {
    if (event === "chat" && ["final", "aborted", "error"].includes(payload?.state)) {
      if (payload.message || !replies.has(payload.runId)) replies.set(payload.runId, payload);
    }
  },
  onHelloOk: () => emit({ ready: true }),
  onConnectError: (error) => emit({ connectionError: error.message }),
});

client.start();

async function turn({ sessionKey, message }) {
  const { runId } = await client.request("chat.send", { sessionKey, message, idempotencyKey: randomUUID() }, { timeoutMs: 60_000 });
  const until = Date.now() + 300_000;
  while (!replies.has(runId) && Date.now() < until) await pause(100);
  await pause(500);
  const reply = replies.get(runId);
  replies.delete(runId);
  if (reply?.sessionKey !== sessionKey || reply.state !== "final") throw new Error("Missing final chat result");
  return { text: reply.message?.content?.map(p => p.text).filter(Boolean).join("\n") ?? "" };
}

const input = readline.createInterface({ input: process.stdin });
input.on("line", async (line) => {
  const request = JSON.parse(line);
  try {
    const result = request.method === "test.turn" ? await turn(request.params) : await client.request(request.method, request.params, {
      timeoutMs: request.timeout ?? 30_000,
    });
    emit({ id: request.id, result });
  } catch (error) {
    emit({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});

input.on("close", async () => {
  await client.stopAndWait({ timeoutMs: 3000 });
  process.exit(0);
});
