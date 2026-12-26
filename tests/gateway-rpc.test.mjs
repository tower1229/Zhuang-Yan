import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createRpcChannel } from "../scripts/integration/gateway_rpc.mjs";

function fixture(t, timeouts) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  const channel = createRpcChannel(child, timeouts);
  const requests = [];
  child.stdin.on("data", (data) => requests.push(JSON.parse(data)));
  const emit = (message) => child.stdout.write("ZY_RPC " + JSON.stringify(message) + "\n");
  t.after(() => channel.close());
  return { child, requests, emit, ...channel };
}

test("gateway RPC routes concurrent responses, including an individual error", async (t) => {
  const { rpc, emit, requests } = fixture(t);
  emit({ ready: true });
  const first = rpc("status", { agentId: "main" });
  const second = rpc("commit");
  await Promise.resolve();
  assert.deepEqual(requests[0].params, { agentId: "main" });
  emit({ id: requests[1].id, result: "committed" });
  emit({ id: requests[0].id, error: "invalid" });
  assert.equal(await second, "committed");
  await assert.rejects(first, /invalid/);
});

for (const [name, disconnect, reason] of [
  ["child exits", ({ child }) => child.emit("exit", 9), /exited/],
  ["child fails", ({ child }) => child.emit("error", new Error("spawn failed")), /spawn failed/],
  ["stdin fails", ({ child }) => child.stdin.emit("error", new Error("broken pipe")), /broken pipe/],
  ["stdout closes", ({ child }) => child.stdout.end(), /output closed/],
  ["connection lost", ({ emit }) => emit({ connectionError: "offline" }), /offline/],
  ["malformed reply", ({ child }) => child.stdout.write("ZY_RPC {\n"), /Malformed/],
]) {
  test(`gateway RPC rejects all pending and future calls when ${name}`, { timeout: 2000 }, async (t) => {
    const app = fixture(t);
    app.emit({ ready: true });
    const waiting = [app.rpc("one"), app.rpc("two")].map((call) => assert.rejects(call, reason));
    await Promise.resolve();
    assert.equal(app.requests.length, 2);
    disconnect(app);
    await Promise.all(waiting);
    await assert.rejects(app.rpc("three"), reason);
    assert.equal(app.requests.length, 2);
  });
}

test("gateway RPC reports early exit and independently bounds handshake and request time", { timeout: 2000 }, async (t) => {
  const early = fixture(t);
  early.child.emit("exit", 1);
  await assert.rejects(early.ready, /exited/);
  await assert.rejects(fixture(t, { connectTimeoutMs: 15 }).ready, /connect timeout/);
  const client = fixture(t, { requestTimeoutMs: 15 });
  client.emit({ ready: true });
  await assert.rejects(client.rpc("slow"), /timeout for slow/);
  client.emit({ id: client.requests[0].id, result: "late" });
  const next = client.rpc("next");
  await Promise.resolve();
  client.emit({ id: client.requests[1].id, result: "ok" });
  assert.equal(await next, "ok");
});
