import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { INTERACTION_MARKER, withInteractionGuidance } = require("../dist/src/runtime/interaction_request.js");
const guidance = INTERACTION_MARKER + "\n- rule";
const user = { role: "user", content: "literal " + INTERACTION_MARKER };
const chat = [{ role: "assistant", content: "prior response" }, user];
const fixtures = {
  "OpenAI Responses": (text) => ({ instructions: text, input: chat }),
  "OpenAI Responses input": (text) => ({
    input: [{ role: "developer", content: [{ type: "input_text", text }] }, ...chat],
  }),
  "OpenAI chat": (text) => ({ messages: [{ role: "system", content: text }, ...chat] }),
  "Anthropic": (text) => ({
    system: [{ type: "text", text: "prefix" }, { type: "text", text, cache_control: { type: "ephemeral" } }],
    messages: chat,
  }),
  "Gemini Interactions": (text) => ({ system_instruction: text, input: chat }),
  "Gemini REST": (text) => ({ systemInstruction: { role: "system", parts: [{ text }] }, contents: chat }),
  "Gemini SDK": (text) => ({ config: { temperature: 0.2, systemInstruction: { parts: [{ text }] } }, contents: chat }),
};

test("J06 add one system instruction on a copy and preserve tools, history and provider metadata", () => {
  const common = { model: "fixture", tools: [{ name: "read" }], tool_choice: "auto", stream: true };
  for (const [provider, build] of Object.entries(fixtures)) {
    const input = { ...common, ...build("baseline") };
    const snapshot = structuredClone(input);
    const result = withInteractionGuidance(input, guidance);
    assert.deepEqual(input, snapshot, provider);
    assert.deepEqual(result, { ...common, ...build("baseline\n" + guidance) }, provider);
    assert.equal(withInteractionGuidance(result, guidance), undefined, provider);
  }
});

test("J08 unsupported or missing system instructions never cause a user or tool rewrite", () => {
  for (const payload of [null, [], {}, { messages: chat }, { input: "hello" }, { instructions: " " },
    { system: [{ type: "tool_result", text: "data" }] }, { config: { systemInstruction: { parts: [] } } },
    { messages: [{ role: "system", content: null }, user] }, { system_instruction: { text: "unknown" } }]) {
    assert.equal(withInteractionGuidance(payload, guidance), undefined);
  }
});
