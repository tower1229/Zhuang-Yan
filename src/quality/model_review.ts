import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { extractJsonObject } from "../lib/guards";
import { DEFAULT_LLM_REVIEW_TIMEOUT_MS } from "../plugin_metadata";
import type { PersonaWorkspaceDraftFiles } from "../types/persona_contract";

type CompletionRequest = Parameters<OpenClawPluginApi["runtime"]["llm"]["complete"]>[0];

export interface LlmCompleteRuntimeLike {
  complete: (params: CompletionRequest) => Promise<{ text?: string }>;
}

type ReviewDecision =
  | { status: "accepted" }
  | { status: "rejected"; issues: string[] }
  | { status: "unavailable"; reason: string };

function reviewDecision(raw: string): ReviewDecision {
  const parsed = extractJsonObject(raw);
  if (parsed?.pass === false) {
    const issues = Array.isArray(parsed.issues)
      ? parsed.issues
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    return { status: "rejected", issues: issues.length ? issues : ["No explanation provided"] };
  }
  if (
    parsed?.pass === true &&
    Array.isArray(parsed.issues) &&
    parsed.issues.every((item) => typeof item === "string")
  ) {
    return { status: "accepted" };
  }
  return { status: "unavailable", reason: "Invalid review response" };
}

export async function runOptionalLlmReview(params: {
  files: PersonaWorkspaceDraftFiles;
  llmRuntime?: LlmCompleteRuntimeLike;
  llmReviewTimeoutMs?: number;
  agentId?: string;
}): Promise<ReviewDecision> {
  if (typeof params.llmRuntime?.complete !== "function") {
    return { status: "unavailable", reason: "Utility model unavailable" };
  }
  try {
    const timeoutMs = params.llmReviewTimeoutMs ?? DEFAULT_LLM_REVIEW_TIMEOUT_MS;
    // Never pass a model override: OpenClaw >=2026.12.21 forbids third-party plugins from overriding models.
    const response = await params.llmRuntime.complete({
      agentId: params.agentId || "main",
      systemPrompt:
        'You are a strict persona quality gate reviewer. Return JSON only: {"pass": boolean, "issues": string[]}. Flag only clear generic AI filler, persona/user leakage in SOUL.md, or broken persona consistency.',
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            profile_excerpt: params.files["persona/PERSONA_PROFILE.md"].slice(0, 2000),
            soul_excerpt: params.files["SOUL.md"].slice(0, 2000),
            memory_excerpt: params.files["MEMORY.md"].slice(0, 1500),
          }),
        },
      ],
      responseFormat: { type: "json_object" },
      temperature: 0,
      useUtilityModel: true,
      reasoning: "off",
      purpose: "persona-quality-review",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return reviewDecision(response.text || "");
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}
