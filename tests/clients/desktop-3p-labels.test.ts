import { describe, expect, test } from "bun:test";
import {
  configuredDesktop3pLabel,
  desktop3pModelOptions,
  displayModelId,
  generateDesktop3pModels,
  type Desktop3pLabelSource,
} from "../../src/claude/desktop-3p";
import { emptyDesktopProfile } from "../../src/claude/desktop-profile";

const SOURCE = {
  providers: {
    anthropic: { modelDisplayNames: { "claude-opus-5-5": "Opus 5.5" } },
    zai: { modelDisplayNames: { "glm-5.3": "GLM 5.3", "glm-bad": "Bad [1m]" } },
  },
  combos: {
    "opus55-med": { targets: [{ provider: "anthropic", model: "claude-opus-5-5" }], displayName: "Opus 5.5 Medium (opus)" },
  },
  customModels: [{ id: "c1", provider: "zai", modelId: "glm-5.4", displayName: "GLM 5.4" }],
} as unknown as Desktop3pLabelSource;

const ROUTED = [
  { provider: "anthropic", id: "claude-opus-5-5" },
  { provider: "anthropic", id: "claude-sonnet-5-5" },
  { provider: "combo", id: "opus55-med" },
  { provider: "zai", id: "glm-5.3" },
  { provider: "zai", id: "glm-5.4" },
  { provider: "zai", id: "glm-bad" },
];

describe("displayModelId", () => {
  test("joins hyphenated version numbers", () => {
    expect(displayModelId("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
    expect(displayModelId("claude-fable-5-2")).toBe("Claude Fable 5.2");
  });
  test("keeps dotted ids, capability markers and dated snapshots readable", () => {
    expect(displayModelId("gpt-6.2-astra")).toBe("GPT 6.2 Astra");
    expect(displayModelId("k3[1m]")).toBe("K3 1M");
    expect(displayModelId("claude-opus-4-8-20250101")).toBe("Claude Opus 4.8 20250101");
  });
});

describe("configuredDesktop3pLabel", () => {
  const label = configuredDesktop3pLabel(SOURCE);
  test("reads provider, combo and custom-model names", () => {
    expect(label("anthropic", "claude-opus-5-5")).toBe("Opus 5.5");
    expect(label("combo", "opus55-med")).toBe("Opus 5.5 Medium (opus)");
    expect(label("zai", "glm-5.4")).toBe("GLM 5.4");
  });
  test("falls back for unnamed models and names the write guard would reject", () => {
    expect(label("anthropic", "claude-sonnet-5-5")).toBeUndefined();
    expect(label("zai", "glm-bad")).toBeUndefined();
    expect(configuredDesktop3pLabel({ providers: { zai: { modelDisplayNames: { x: "y".repeat(81) } } } } as unknown as Desktop3pLabelSource)("zai", "x"))
      .toBeUndefined();
  });
});

describe("Desktop list labels", () => {
  const byRoute = (models: { labelOverride: string }[]) => models.map(model => model.labelOverride);

  for (const [mode, profile] of [["legacy", undefined], ["profile", emptyDesktopProfile()]] as const) {
    test(`${mode}: operator names win, everything else keeps the generated label`, () => {
      const labels = byRoute(generateDesktop3pModels([], ROUTED, profile, undefined, desktop3pModelOptions({}, SOURCE)));
      expect(labels).toEqual(expect.arrayContaining([
        "Opus 5.5",
        "Claude Sonnet 5.5 (anthropic)",
        "Opus 5.5 Medium (opus)",
        "GLM 5.3",
        "GLM 5.4",
        "GLM Bad (zai)",
      ]));
    });
  }

  test("native rows never take an operator name", () => {
    const options = desktop3pModelOptions({}, { providers: { native: { modelDisplayNames: { "gpt-6.2-sol": "Renamed" } } } } as unknown as Desktop3pLabelSource);
    expect(byRoute(generateDesktop3pModels(["gpt-6.2-sol"], [], undefined, undefined, options))).toEqual(["GPT 6.2 Sol (native)"]);
  });

  test("without a label source the list is unchanged", () => {
    expect(byRoute(generateDesktop3pModels([], [{ provider: "zai", id: "glm-5.3" }]))).toEqual(["GLM 5.3 (zai)"]);
  });
});
