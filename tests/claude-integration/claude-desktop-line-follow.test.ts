import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareModelVersions,
  parseDesktopLineFollow,
  parseDesktopModelLine,
  planDesktopLineFollow,
} from "../../src/claude/desktop-line-follow";
import { filterDesktopModelsByVisibility } from "../../src/claude/desktop-model-visibility";
import type { DesktopModelVisibility } from "../../src/claude/desktop-model-visibility";
import { desktop3pAlias, desktop3pModelOptions, generateDesktop3pModels } from "../../src/claude/desktop-3p";
import { followDesktopLinesAfterCatalogChange } from "../../src/server/desktop-line-follow-sync";
import type { CatalogModel } from "../../src/codex/catalog/parsing";
import { removeTreeWithRetry } from "../helpers/remove-tree";
import { markSiblingStart, resetSiblingStartForTests } from "../../src/codex/sibling-start";

/*
 * Follow the lines the operator shows in the Claude Desktop picker: a newly released, newer
 * version of a shown line replaces the older versions and moves to the top. Lines that were
 * never shown never appear, and models already known when the selection was made are left alone.
 */

describe("parseDesktopModelLine", () => {
  test.each([
    ["native/gpt-6.2-astra", "native/gpt-*-astra", [6, 2]],
    ["native/gpt-6.3-astra", "native/gpt-*-astra", [6, 3]],
    ["native/gpt-6-astra", "native/gpt-*-astra", [6]],
    ["native/gpt-6-astra-minor", "native/gpt-*-astra-minor", [6]],
    ["native/gpt-6.1-sol", "native/gpt-*-sol", [6, 1]],
    ["anthropic/claude-opus-5-5", "anthropic/claude-opus-*", [5, 5]],
    ["anthropic/claude-opus-5", "anthropic/claude-opus-*", [5]],
    ["anthropic/claude-fable-5-2", "anthropic/claude-fable-*", [5, 2]],
    ["zai/glm-5.3", "zai/glm-*", [5, 3]],
    ["zai/glm-5.3-flash", "zai/glm-*-flash", [5, 3]],
    ["zai-chat/glm-5.3", "zai-chat/glm-*", [5, 3]],
    ["google-antigravity/gemini-3.8-flash", "google-antigravity/gemini-*-flash", [3, 8]],
  ])("%s is line %s at version %j", (route, line, version) => {
    expect(parseDesktopModelLine(route)).toEqual({ line, version });
  });

  test.each([
    "combo/glm53-ultra",
    "combo/opus55-med",
    "anthropic/claude-opus-4-5-20251101",
    "zai/glm-5v-turbo",
    "native/gpt-daybreak-blue-latest",
    "native/gpt-reserve",
    "no-slash-5.3",
    "/glm-5.3",
    "native/5.3",
  ])("%s has no followable version", route => {
    expect(parseDesktopModelLine(route)).toBeNull();
  });

  test("versions compare numerically, padding missing parts with zero", () => {
    expect(compareModelVersions([6, 3], [6, 2])).toBeGreaterThan(0);
    expect(compareModelVersions([6, 10], [6, 9])).toBeGreaterThan(0);
    expect(compareModelVersions([5], [5, 5])).toBeLessThan(0);
    expect(compareModelVersions([5, 0], [5])).toBe(0);
  });
});

const SHOWN: DesktopModelVisibility = {
  mode: "include",
  routes: [
    "anthropic/claude-opus-5-5",
    "combo/opus55-med",
    "native/gpt-6.3-astra",
    "zai/glm-5.3",
    "zai/glm-5.3-flash",
    "zai/glm-5.4",
  ],
};
const KNOWN = [
  ...SHOWN.routes,
  "anthropic/claude-fable-5-2",
  "native/gpt-6-astra",
  "native/gpt-6.2-astra",
].sort();

describe("planDesktopLineFollow", () => {
  test("a newer release of a shown line replaces the older version and is promoted", () => {
    const plan = planDesktopLineFollow({
      visibility: SHOWN,
      follow: { known: KNOWN },
      routes: [...KNOWN, "anthropic/claude-opus-5-6"],
    });
    expect(plan?.visibility?.routes).toContain("anthropic/claude-opus-5-6");
    expect(plan?.visibility?.routes).not.toContain("anthropic/claude-opus-5-5");
    expect(plan?.visibility?.mode).toBe("include");
    expect(plan?.follow.promoted).toEqual(["anthropic/claude-opus-5-6"]);
    expect(plan?.follow.known).toContain("anthropic/claude-opus-5-6");
    expect(plan?.upgrades).toEqual([{ route: "anthropic/claude-opus-5-6", replaced: ["anthropic/claude-opus-5-5"] }]);
  });

  test("a new version replaces every older version of its line, and only that line", () => {
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: { known: KNOWN }, routes: [...KNOWN, "zai/glm-5.5"] });
    const routes = plan?.visibility?.routes ?? [];
    expect(routes).toContain("zai/glm-5.5");
    expect(routes).not.toContain("zai/glm-5.3");
    expect(routes).not.toContain("zai/glm-5.4");
    expect(routes).toContain("zai/glm-5.3-flash");
    expect(plan?.upgrades).toEqual([{ route: "zai/glm-5.5", replaced: ["zai/glm-5.3", "zai/glm-5.4"] }]);
  });

  test("the newest of several new releases in one line wins", () => {
    const plan = planDesktopLineFollow({
      visibility: SHOWN,
      follow: { known: KNOWN },
      routes: [...KNOWN, "native/gpt-6.4-astra", "native/gpt-6.5-astra"],
    });
    expect(plan?.visibility?.routes).toContain("native/gpt-6.5-astra");
    expect(plan?.visibility?.routes).not.toContain("native/gpt-6.4-astra");
    expect(plan?.visibility?.routes).not.toContain("native/gpt-6.3-astra");
  });

  test("a new release of a line that is not shown stays hidden but becomes known", () => {
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: { known: KNOWN }, routes: [...KNOWN, "anthropic/claude-fable-5-3"] });
    expect(plan?.visibility).toBeUndefined();
    expect(plan?.upgrades).toEqual([]);
    expect(plan?.follow.known).toContain("anthropic/claude-fable-5-3");
  });

  test("a new release that is older than what is shown changes nothing visible", () => {
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: { known: KNOWN }, routes: [...KNOWN, "native/gpt-6.1-astra"] });
    expect(plan?.visibility).toBeUndefined();
    expect(plan?.follow.known).toContain("native/gpt-6.1-astra");
  });

  test("a newer model that was already known is left alone (the operator chose not to show it)", () => {
    const visibility: DesktopModelVisibility = { mode: "include", routes: ["native/gpt-6.2-astra"] };
    const known = ["native/gpt-6.2-astra", "native/gpt-6.3-astra"];
    expect(planDesktopLineFollow({ visibility, follow: { known }, routes: known })).toBeNull();
  });

  test("the first run records a baseline and changes nothing visible", () => {
    const routes = [...KNOWN, "anthropic/claude-opus-5-6"];
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: undefined, routes });
    expect(plan?.visibility).toBeUndefined();
    expect(plan?.upgrades).toEqual([]);
    expect(plan?.follow.known).toEqual([...new Set(routes)].sort());
  });

  test("nothing new means nothing to persist", () => {
    expect(planDesktopLineFollow({ visibility: SHOWN, follow: { known: KNOWN }, routes: KNOWN })).toBeNull();
  });

  test("off, exclude mode and an unset selection never follow", () => {
    const routes = [...KNOWN, "anthropic/claude-opus-5-6"];
    expect(planDesktopLineFollow({ visibility: SHOWN, follow: { enabled: false, known: KNOWN }, routes })).toBeNull();
    expect(planDesktopLineFollow({ visibility: { mode: "exclude", routes: [] }, follow: { known: KNOWN }, routes })).toBeNull();
    expect(planDesktopLineFollow({ visibility: undefined, follow: { known: KNOWN }, routes })).toBeNull();
  });

  test("combos never follow, even when their name carries digits", () => {
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: { known: KNOWN }, routes: [...KNOWN, "combo/opus56-med"] });
    expect(plan?.visibility).toBeUndefined();
  });

  test("promoted keeps the newest upgrade first and drops routes no longer shown", () => {
    const plan = planDesktopLineFollow({
      visibility: SHOWN,
      follow: { known: KNOWN, promoted: ["native/gpt-6.3-astra", "zai/glm-5.4"] },
      routes: [...KNOWN, "zai/glm-5.5"],
    });
    expect(plan?.follow.promoted).toEqual(["zai/glm-5.5", "native/gpt-6.3-astra"]);
  });

  test("an explicit enabled flag survives the plan", () => {
    const plan = planDesktopLineFollow({ visibility: SHOWN, follow: { enabled: true, known: KNOWN }, routes: [...KNOWN, "zai/glm-5.5"] });
    expect(plan?.follow.enabled).toBe(true);
  });
});

describe("parseDesktopLineFollow", () => {
  test("accepts the persisted shape and normalizes route lists", () => {
    expect(parseDesktopLineFollow({ enabled: true, known: ["b/y", "a/x", "a/x"], promoted: ["a/x"] }))
      .toEqual({ enabled: true, known: ["a/x", "b/y"], promoted: ["a/x"] });
    expect(parseDesktopLineFollow({})).toEqual({});
  });

  // One-element rows: a bare null or [] row hangs Bun's test.each argument spreading.
  test.each([
    [null], [[]], ["on"], [{ enabled: "yes" }], [{ known: "a/x" }], [{ known: ["no-slash"] }], [{ promoted: [1] }], [{ extra: true }],
  ] as Array<[unknown]>)("rejects %j", value => {
    expect(() => parseDesktopLineFollow(value)).toThrow();
  });
});

describe("promoted rows sort first after the family defaults", () => {
  const rows = [
    { anthropicFamilyTier: "opus", isFamilyDefault: true, name: "default" },
    { anthropicFamilyTier: "opus", name: "glm" },
    { anthropicFamilyTier: "opus", name: "opus" },
    { anthropicFamilyTier: "opus", name: "astra" },
  ];
  const routes = ["combo/opus55-med", "zai/glm-5.3", "anthropic/claude-opus-5-6", "native/gpt-6.4-astra"];
  const all: DesktopModelVisibility = { mode: "include", routes };

  test("promoted order wins even when nothing is hidden", () => {
    const listed = filterDesktopModelsByVisibility(rows, routes, all, ["native/gpt-6.4-astra", "anthropic/claude-opus-5-6"]);
    expect(listed.map(row => row.name)).toEqual(["default", "astra", "opus", "glm"]);
    expect(listed[0]?.isFamilyDefault).toBe(true);
  });

  test("a promoted route that is hidden or is a family default does not move", () => {
    const narrowed: DesktopModelVisibility = { mode: "include", routes: routes.filter(route => route !== "native/gpt-6.4-astra") };
    const listed = filterDesktopModelsByVisibility(rows, routes, narrowed, ["native/gpt-6.4-astra", "combo/opus55-med", "zai/glm-5.3"]);
    expect(listed.map(row => row.name)).toEqual(["default", "glm", "opus"]);
  });

  test("without promoted routes the existing order is unchanged", () => {
    expect(filterDesktopModelsByVisibility(rows, routes, all)).toEqual(rows);
  });
});

describe("the written Desktop list follows the persisted state", () => {
  const routed = [
    { provider: "zai", id: "glm-5.3" },
    { provider: "anthropic", id: "claude-opus-5-6" },
    { provider: "xai", id: "grok-5" },
  ];
  const visibility = { mode: "include", routes: ["anthropic/claude-opus-5-6", "xai/grok-5", "zai/glm-5.3"] };

  test("a promoted route leads the non-default rows", () => {
    const options = desktop3pModelOptions({ desktopModelVisibility: visibility, desktopLineFollow: { promoted: ["anthropic/claude-opus-5-6"] } });
    const names = generateDesktop3pModels([], routed, undefined, undefined, options).map(model => model.name);
    expect(names.indexOf("claude-opus-5-6")).toBe(1);
  });

  test("following switched off writes the plain order", () => {
    const plain = generateDesktop3pModels([], routed, undefined, undefined, desktop3pModelOptions({ desktopModelVisibility: visibility }));
    const off = generateDesktop3pModels([], routed, undefined, undefined,
      desktop3pModelOptions({ desktopModelVisibility: visibility, desktopLineFollow: { enabled: false, promoted: ["anthropic/claude-opus-5-6"] } }));
    expect(off.map(model => model.name)).toEqual(plain.map(model => model.name));
    expect(plain.map(model => model.name)).toContain(desktop3pAlias("zai", "glm-5.3"));
  });
});

describe("followDesktopLinesAfterCatalogChange persists the plan", () => {
  let home: string;
  let previousHome: string | undefined;
  beforeEach(() => {
    previousHome = process.env.OPENCODEX_HOME;
    home = mkdtempSync(join(tmpdir(), "ocx-desktop-follow-"));
    process.env.OPENCODEX_HOME = home;
  });
  afterEach(() => {
    if (previousHome === undefined) delete process.env.OPENCODEX_HOME;
    else process.env.OPENCODEX_HOME = previousHome;
    removeTreeWithRetry(home);
  });

  const writeConfig = (claudeCode: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    writeFileSync(join(home, "config.json"), JSON.stringify({
      port: 10100,
      providers: { mock: { adapter: "openai-chat", baseUrl: "https://example.test/v1", models: ["test"], liveModels: false } },
      defaultProvider: "mock",
      claudeCode,
      ...extra,
    }));
  const readClaudeCode = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")).claudeCode;
  const catalog = (ids: string[]) => async () => ids.map(id => ({ provider: "anthropic", id })) as CatalogModel[];
  const shown = { mode: "include", routes: ["anthropic/claude-opus-5-5"] };

  test("records a baseline first, then swaps in the next release", async () => {
    writeConfig({ desktopModelVisibility: shown });
    expect(await followDesktopLinesAfterCatalogChange({ fetchAllModels: catalog(["claude-opus-5-5", "claude-fable-5-2"]) })).toBe(0);
    const baseline = readClaudeCode();
    expect(baseline.desktopModelVisibility).toEqual(shown);
    expect(baseline.desktopLineFollow.known).toContain("anthropic/claude-opus-5-5");

    expect(await followDesktopLinesAfterCatalogChange({ fetchAllModels: catalog(["claude-opus-5-5", "claude-opus-5-6", "claude-fable-5-2"]) })).toBe(1);
    const followed = readClaudeCode();
    expect(followed.desktopModelVisibility).toEqual({ mode: "include", routes: ["anthropic/claude-opus-5-6"] });
    expect(followed.desktopLineFollow.promoted).toEqual(["anthropic/claude-opus-5-6"]);
  });

  test("a sibling instance never writes the selection", async () => {
    writeConfig({ desktopModelVisibility: shown, desktopLineFollow: { known: ["anthropic/claude-opus-5-5"] } });
    const before = readFileSync(join(home, "config.json"), "utf8");
    markSiblingStart(12344);
    try {
      expect(await followDesktopLinesAfterCatalogChange({ fetchAllModels: catalog(["claude-opus-5-5", "claude-opus-5-6"]) })).toBe(0);
    } finally { resetSiblingStartForTests(); }
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe(before);
  });

  test("leaves config untouched when off, in exclude mode, or with the integration disabled", async () => {
    const known = ["anthropic/claude-opus-5-5"];
    for (const [claudeCode, extra] of [
      [{ desktopModelVisibility: shown, desktopLineFollow: { enabled: false, known } }, {}],
      [{ desktopModelVisibility: { mode: "exclude", routes: [] }, desktopLineFollow: { known } }, {}],
      [{ desktopModelVisibility: shown, desktopLineFollow: { known } }, { clientIntegrations: { "claude-desktop": false } }],
    ] as const) {
      writeConfig(claudeCode, extra);
      const before = readFileSync(join(home, "config.json"), "utf8");
      expect(await followDesktopLinesAfterCatalogChange({ fetchAllModels: catalog(["claude-opus-5-5", "claude-opus-5-6"]) })).toBe(0);
      expect(readFileSync(join(home, "config.json"), "utf8")).toBe(before);
    }
  });
});
