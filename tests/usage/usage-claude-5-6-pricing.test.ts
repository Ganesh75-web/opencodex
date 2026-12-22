/** Claude Opus 5.6 and Sonnet 5.6 list prices, official pricing and provider listings read 2026-12-22. */
import { expect, test } from "bun:test";
import { resolveMatchedPrice } from "../../src/usage/cost";
import { findExpectedPriceOverlay } from "../../src/usage/expected-prices";

// Both keep their 5.5 predecessors' prices, including the 0.05x cache-hit footnote.
const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const SONNET = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const OPUS_GEO = { input: 4.4, output: 22, cacheRead: 0.22, cacheWrite: 5.5 };
const SONNET_GEO = { input: 2.2, output: 11, cacheRead: 0.11, cacheWrite: 2.75 };

test.each([
  ["claude-opus-5-6", OPUS],
  ["claude-sonnet-5-6", SONNET],
] as const)("%s resolves to the official Anthropic price", (modelId, cost4) => {
  for (const provider of ["anthropic", "anthropic-apikey"]) {
    expect(findExpectedPriceOverlay(provider, modelId)?.cost4, provider).toEqual(cost4);
    expect(resolveMatchedPrice(provider, modelId), provider).toMatchObject({ provider, modelId, cost4, status: "verified" });
  }
  // An account-label namespace reaches the same row.
  expect(resolveMatchedPrice("anthropic-pb51d9b", modelId)?.cost4).toEqual(cost4);
});

test("gateway and cloud rows carry each surface's published 5.6 price", () => {
  for (const [provider, model, cost4] of [
    ["openrouter", "anthropic/claude-opus-5.6", OPUS],
    ["openrouter", "anthropic/claude-sonnet-5.6", SONNET],
    ["kilo", "anthropic/claude-opus-5.6", OPUS],
    ["kilo", "anthropic/claude-sonnet-5.6", SONNET],
    ["vercel-ai-gateway", "anthropic/claude-opus-5.6", OPUS],
    ["vercel-ai-gateway", "anthropic/claude-sonnet-5.6", SONNET],
    ["venice", "claude-opus-5-6", OPUS],
    ["venice", "claude-sonnet-5-6", SONNET],
    ["opencode-zen", "claude-opus-5-6", OPUS],
    ["opencode-zen", "claude-sonnet-5-6", SONNET],
    ["github-copilot", "claude-opus-5-6", OPUS],
    ["github-copilot", "claude-sonnet-5-6", SONNET],
    ["amazon-bedrock", "global.anthropic.claude-opus-5-6", OPUS],
    ["amazon-bedrock", "global.anthropic.claude-sonnet-5-6", SONNET],
    ["amazon-bedrock", "us.anthropic.claude-opus-5-6", OPUS_GEO],
    ["amazon-bedrock", "us.anthropic.claude-sonnet-5-6", SONNET_GEO],
    ["amazon-bedrock", "in.anthropic.claude-sonnet-5-6", SONNET_GEO],
  ] as const) {
    expect(resolveMatchedPrice(provider, model)?.cost4, `${provider}/${model}`).toEqual(cost4);
  }
});
