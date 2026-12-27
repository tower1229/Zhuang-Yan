// Standalone offline check against the provider adapters shipped with OpenClaw.
// Stop at payload construction. All model names and messages here are fixtures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createLlmRuntime } from '@openclaw/ai';
import { registerBuiltInApiProviders } from '@openclaw/ai/providers';

const require = createRequire(import.meta.url);
const { withInteractionGuidance, INTERACTION_MARKER } = require('../../dist/src/runtime/interaction_request.js');
const runtime = createLlmRuntime();
registerBuiltInApiProviders(runtime.registry);
const providers = [
  ['google-generative-ai', 'google', 'gemini-4-neon'],
  ['google-interactions', 'google', 'gemini-4-neon'],
  ['openai-completions', 'openai', 'gpt-4.1'],
  ['openai-responses', 'openai', 'gpt-4.1'],
  ['anthropic-messages', 'anthropic', 'claude-sonnet-4-6'],
];

async function check([api, provider, id]) {
  const model = {
    api, provider, id, name: id, baseUrl: 'http://127.0.0.1:1', input: ['text'], reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 4096,
  };
  const context = {
    systemPrompt: 'baseline-system', messages: [{ role: 'user', content: 'synthetic user message', timestamp: 1 }],
  };
  let payload;
  await runtime.complete(model, context, {
    apiKey: 'offline-placeholder',
    onPayload(body) {
      payload = body;
      throw new Error('Stop before transport');
    },
  });
  assert.ok(payload, api);
  const before = JSON.stringify(payload);
  const amended = withInteractionGuidance(payload, INTERACTION_MARKER);
  assert.equal(JSON.stringify(payload), before, api);
  assert.equal(JSON.stringify(amended), before.replace('baseline-system', 'baseline-system\\n' + INTERACTION_MARKER), api);
  assert.equal(withInteractionGuidance(amended, INTERACTION_MARKER), undefined, api);
}

const originalFetch = globalThis.fetch;
let requests = 0;
try {
  globalThis.fetch = async () => { requests++; throw new Error('Network disabled'); };
  for (const provider of providers) await check(provider);
  assert.equal(requests, 0);
  console.log(JSON.stringify({ adapters: providers.map(([name]) => name), requests }));
} finally {
  globalThis.fetch = originalFetch;
}
