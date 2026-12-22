/**
 * Claude Opus 5.6 and Sonnet 5.6 request contract (platform.claude.com 5.6 migration guides and
 * progress-updates availability, read 2026-12-22).
 *
 * Both accept only adaptive thinking: `disabled` and `between_tools` return 400, so Sonnet 5.6 loses
 * the Sonnet 5.5 `between_tools` floor. Forced tool choice and non-default sampling return 400 on both.
 * Opus 5.6 keeps the Opus 5.5 native `display: "updates"` default.
 */
import { describe, expect, test } from "bun:test";
import { createAnthropicAdapter } from "../../../src/adapters/anthropic";
import { rejectsForcedToolChoice, sidecarThinkingOff, usesBetweenToolsFloor } from "../../../src/adapters/anthropic-model-contract";
import { parseRequest } from "../../../src/responses/parser";
import { ANTHROPIC_MODELS, ANTHROPIC_MODEL_CONTEXT_WINDOWS, ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS } from "../../../src/providers/registry/model-seeds";
import { DESKTOP_PICKER_ID_SUGGESTIONS } from "../../../src/claude/intercept/model-bindings";
import type { OcxParsedRequest, OcxProviderConfig, OcxTool } from "../../../src/types";

const provider = { adapter: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-x", authMode: "apiKey" } as unknown as OcxProviderConfig;
const TOOL = { name: "lookup", description: "Look something up", parameters: { type: "object", properties: {} } } as OcxTool;
const MODELS_56 = ["claude-opus-5-6", "claude-sonnet-5-6"] as const;
const UPDATES_BETA = "thinking-display-updates-2026-08-18";

async function wireBody(modelId: string, options: Record<string, unknown>, tools?: OcxTool[]): Promise<Record<string, unknown>> {
  const parsed = {
    modelId,
    stream: false,
    options,
    context: { messages: [{ role: "user", content: "hi", timestamp: 0 }], ...(tools ? { tools } : {}) },
  } as unknown as OcxParsedRequest;
  const { body } = await createAnthropicAdapter(provider).buildRequest(parsed);
  return JSON.parse(typeof body === "string" ? body : JSON.stringify(body)) as Record<string, unknown>;
}

describe("Claude 5.6 wire contract", () => {
  test("reasoning none never sends an off switch either model rejects", async () => {
    for (const modelId of [...MODELS_56, "anthropic/claude-sonnet-5.6"]) {
      const body = await wireBody(modelId, { reasoning: "none", temperature: 0.2, topP: 0.9 });
      const type = (body.thinking as { type?: string } | undefined)?.type;
      expect(type === "disabled" || type === "between_tools", `${modelId} sent ${type}`).toBe(false);
      expect(body.temperature, modelId).toBeUndefined();
      expect(body.top_p, modelId).toBeUndefined();
    }
  });

  test("Sonnet 5.5 keeps its between_tools floor and Sonnet 5.6 does not inherit it", async () => {
    expect((await wireBody("claude-sonnet-5-5", { reasoning: "none" })).thinking).toEqual({ type: "between_tools" });
    expect(usesBetweenToolsFloor("claude-sonnet-5-5")).toBe(true);
    expect(usesBetweenToolsFloor("claude-sonnet-5-6")).toBe(false);
    expect(usesBetweenToolsFloor("anthropic/claude-sonnet-5.6")).toBe(false);
  });

  test("Sonnet 5.6 uses the adaptive wire at every documented effort rung", async () => {
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
      const body = await wireBody("claude-sonnet-5-6", { reasoning: effort });
      expect((body.thinking as { type?: string }).type, effort).toBe("adaptive");
      expect(body.output_config, effort).toEqual({ effort });
    }
  });

  test("forced tool choices degrade to auto on both 5.6 models", async () => {
    for (const modelId of MODELS_56) {
      expect(rejectsForcedToolChoice(modelId), modelId).toBe(true);
      expect((await wireBody(modelId, { toolChoice: "required" }, [TOOL])).tool_choice, modelId).toEqual({ type: "auto" });
      expect((await wireBody(modelId, { toolChoice: { name: "lookup" } }, [TOOL])).tool_choice, modelId).toEqual({ type: "auto" });
    }
    expect((await wireBody("claude-opus-5", { toolChoice: "required" }, [TOOL])).tool_choice).toEqual({ type: "any" });
  });

  test("sampling parameters are dropped even when no reasoning is requested", async () => {
    for (const modelId of MODELS_56) {
      const body = await wireBody(modelId, { temperature: 0.2, topP: 0.9 });
      expect(body.temperature, modelId).toBeUndefined();
      expect(body.top_p, modelId).toBeUndefined();
    }
  });

  test("sidecars send a low effort with no thinking field to both 5.6 models", () => {
    for (const modelId of MODELS_56) {
      expect(sidecarThinkingOff(modelId), modelId).toEqual({ output_config: { effort: "low" } });
    }
    expect(sidecarThinkingOff("claude-sonnet-5-5")).toEqual({ thinking: { type: "between_tools" } });
  });
});

describe("Claude 5.6 progress-updates display", () => {
  const native = { adapter: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "synthetic" };

  test("native Opus 5.6 defaults to the updates display with its beta, like Opus 5.5", async () => {
    for (const model of ["anthropic/claude-opus-5-6", "anthropic/claude-opus-5-5"]) {
      for (const reasoning of [undefined, { effort: "high" }, { effort: "none" }]) {
        const request = await createAnthropicAdapter(native).buildRequest(parseRequest({ model, input: "question", reasoning }));
        expect(JSON.parse(request.body as string).thinking, `${model} ${JSON.stringify(reasoning)}`).toEqual({ type: "adaptive", display: "updates" });
        expect(new Headers(request.headers).get("anthropic-beta")).toContain(UPDATES_BETA);
      }
    }
  });

  test("Sonnet 5.6 keeps the summarized display and sends no updates beta", async () => {
    const request = await createAnthropicAdapter(native).buildRequest(parseRequest({ model: "anthropic/claude-sonnet-5-6", input: "question", reasoning: { effort: "high" } }));
    expect(JSON.parse(request.body as string).thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(new Headers(request.headers).get("anthropic-beta") ?? "").not.toContain(UPDATES_BETA);
  });
});

describe("Claude 5.6 catalog seeds", () => {
  test("both models are seeded at 1M context and 128K output and suggested in the Desktop picker", () => {
    for (const modelId of MODELS_56) {
      expect(ANTHROPIC_MODELS, modelId).toContain(modelId);
      expect(ANTHROPIC_MODEL_CONTEXT_WINDOWS[modelId], modelId).toBe(1_000_000);
      expect(ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS[modelId], modelId).toBe(128_000);
      expect(DESKTOP_PICKER_ID_SUGGESTIONS, modelId).toContain(modelId);
    }
  });
});
