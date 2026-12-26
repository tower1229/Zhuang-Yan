import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

// The child enforces the Gateway timeout. The parent also imposes its own
// deadline because a stopped or disconnected client cannot report a timeout.
export function createRpcChannel(child, { connectTimeoutMs = 30_000, requestTimeoutMs = 35_000 } = {}) {
  const ready = Promise.withResolvers();
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  const handshake = setTimeout(() => close(new Error("GatewayClient connect timeout")), connectTimeoutMs);
  let terminalError;

  function settle(id, error, result) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(result);
  }

  function close(error = new Error("GatewayClient stopped")) {
    if (terminalError) return;
    terminalError = error;
    clearTimeout(handshake);
    ready.reject(error);
    for (const id of pending.keys()) settle(id, error);
    lines.close();
  }

  child.once("error", close);
  child.once("exit", (code, signal) => close(new Error(`GatewayClient exited (${signal ?? code})`)));
  child.once("close", () => close());
  child.stdin.on("error", close);
  lines.on("error", close);
  lines.once("close", () => close(new Error("GatewayClient output closed")));
  lines.on("line", (line) => {
    if (!line.startsWith("ZY_RPC ") || terminalError) return;
    let message;
    try {
      message = JSON.parse(line.slice(7));
    } catch (error) {
      close(new Error("Malformed GatewayClient response", { cause: error }));
      return;
    }
    if (message?.ready === true) {
      clearTimeout(handshake);
      ready.resolve();
    } else if (message?.connectionError) {
      close(new Error(`GatewayClient error: ${message.connectionError}`));
    } else if (typeof message?.id === "string") {
      settle(message.id, message.error ? new Error(message.error) : undefined, message.result);
    } else {
      close(new Error("Unexpected GatewayClient message"));
    }
  });

  async function rpc(method, params = {}) {
    await ready.promise;
    if (terminalError) throw terminalError;
    const id = randomUUID();
    const payload = JSON.stringify({ id, method, params, timeout: 30_000 });
    const request = Promise.withResolvers();
    const timer = setTimeout(() => settle(id, new Error(`GatewayClient timeout for ${method}`)), requestTimeoutMs);
    pending.set(id, { ...request, timer });
    try {
      child.stdin.write(payload + "\n", (error) => {
        if (error) close(error);
      });
    } catch (error) {
      close(error);
    }
    return request.promise;
  }

  return { ready: ready.promise, rpc, close };
}
