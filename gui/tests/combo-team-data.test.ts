import { describe, expect, test } from "bun:test";
import {
  TEAM_DEFAULT_GATE_MODE,
  TEAM_DEFAULT_MAX_ADVISOR_CALLS,
  TEAM_MAX_ADVISOR_CALLS,
  TEAM_MAX_ADVISORS,
  TEAM_MAX_RISKY_PATHS,
  TEAM_MAX_RISKY_PATH_CHARS,
  TEAM_MAX_WORKERS,
  TEAM_MIN_WORKERS,
  groupModelsLatestLegacy,
  modelFamilyAndVersion,
  parseRiskyPaths,
  parseTeamBlock,
  seedTeamDraft,
  teamDraftEquals,
  teamDraftFromConfig,
  teamDraftIssues,
  teamDraftToConfig,
  teamWireKey,
  type TeamMemberDraft,
} from "../src/combo-team-data";
import {
  TEAM_DEFAULT_GATE_MODE as SERVER_TEAM_DEFAULT_GATE_MODE,
  TEAM_DEFAULT_MAX_ADVISOR_CALLS as SERVER_TEAM_DEFAULT_MAX_ADVISOR_CALLS,
  TEAM_MAX_ADVISOR_CALLS as SERVER_TEAM_MAX_ADVISOR_CALLS,
  TEAM_MAX_ADVISORS as SERVER_TEAM_MAX_ADVISORS,
  TEAM_MAX_RISKY_PATHS as SERVER_TEAM_MAX_RISKY_PATHS,
  TEAM_MAX_RISKY_PATH_CHARS as SERVER_TEAM_MAX_RISKY_PATH_CHARS,
  TEAM_MAX_WORKERS as SERVER_TEAM_MAX_WORKERS,
  TEAM_MIN_WORKERS as SERVER_TEAM_MIN_WORKERS,
} from "../../src/combos/team";

/*
 * Mirrored bounds must stay in lockstep with the server module. The gui module
 * cannot import it (node:crypto via ../reasoning-effort), so this parity test is
 * the guard.
 */
test("mirrored team bounds match src/combos/team.ts", () => {
  expect(TEAM_MIN_WORKERS).toBe(SERVER_TEAM_MIN_WORKERS);
  expect(TEAM_MAX_WORKERS).toBe(SERVER_TEAM_MAX_WORKERS);
  expect(TEAM_MAX_ADVISORS).toBe(SERVER_TEAM_MAX_ADVISORS);
  expect(TEAM_DEFAULT_GATE_MODE).toBe(SERVER_TEAM_DEFAULT_GATE_MODE);
  expect(TEAM_DEFAULT_MAX_ADVISOR_CALLS).toBe(SERVER_TEAM_DEFAULT_MAX_ADVISOR_CALLS);
  expect(TEAM_MAX_ADVISOR_CALLS).toBe(SERVER_TEAM_MAX_ADVISOR_CALLS);
  expect(TEAM_MAX_RISKY_PATHS).toBe(SERVER_TEAM_MAX_RISKY_PATHS);
  expect(TEAM_MAX_RISKY_PATH_CHARS).toBe(SERVER_TEAM_MAX_RISKY_PATH_CHARS);
});

describe("parseTeamBlock", () => {
  test("reads a full wire block", () => {
    const team = parseTeamBlock({
      workers: [{ provider: "zai", model: "glm-5.3", effort: "high" }],
      advisors: [{ provider: "openai", model: "gpt-6-astra" }],
      gates: { mode: "first-approve", maxAdvisorCalls: 5, riskyPaths: ["auth/"] },
    });
    expect(team).toEqual({
      workers: [{ provider: "zai", model: "glm-5.3", effort: "high" }],
      advisors: [{ provider: "openai", model: "gpt-6-astra" }],
      gates: { mode: "first-approve", maxAdvisorCalls: 5, riskyPaths: ["auth/"] },
    });
  });

  test("drops unknown gate values and an empty gates object", () => {
    const team = parseTeamBlock({
      workers: [{ provider: "zai", model: "glm-5.3" }],
      gates: { mode: "nope", maxAdvisorCalls: 1.5, riskyPaths: [null, "  "] },
    });
    expect(team).toEqual({ workers: [{ provider: "zai", model: "glm-5.3" }] });
  });

  test("malformed blocks read as absent", () => {
    expect(parseTeamBlock(undefined)).toBeNull();
    expect(parseTeamBlock(null)).toBeNull();
    expect(parseTeamBlock("team")).toBeNull();
    expect(parseTeamBlock({ workers: "nope" })).toBeNull();
    expect(parseTeamBlock({ workers: [{ provider: "zai" }] })).toBeNull();
  });
});

describe("draft round-trip", () => {
  test("write-back is sparse: empty advisors, default gates, and null effort are omitted", () => {
    const draft = teamDraftFromConfig({
      workers: [{ provider: "zai", model: "glm-5.3", effort: "high" }],
      advisors: [],
      gates: { mode: "both", maxAdvisorCalls: 3, riskyPaths: [] },
    });
    draft.workers[0]!.effort = null;
    expect(teamDraftToConfig(draft)).toEqual({ workers: [{ provider: "zai", model: "glm-5.3" }] });
  });

  test("non-default gates survive the round trip", () => {
    const wire = {
      workers: [{ provider: "zai", model: "glm-5.3" }, { provider: "openai", model: "gpt-6.1-sol", effort: "medium" }],
      advisors: [{ provider: "anthropic", model: "claude-fable-5-2" }],
      gates: { mode: "first-approve", maxAdvisorCalls: 0, riskyPaths: ["auth/", "payments/"] },
    };
    expect(teamDraftToConfig(teamDraftFromConfig(wire))).toEqual(wire);
  });

  test("risky path text trims lines and drops empties", () => {
    const draft = teamDraftFromConfig(parseTeamBlock({ workers: [{ provider: "zai", model: "glm-5.3" }] })!);
    draft.gates.riskyPathsText = "  auth/  \n\n payments/ \n";
    expect(teamDraftToConfig(draft).gates).toEqual({ riskyPaths: ["auth/", "payments/"] });
    expect(parseRiskyPaths("a\n \nb")).toEqual(["a", "b"]);
  });

  test("seed uses the planner model as worker 1", () => {
    const draft = seedTeamDraft({ provider: "zai", model: "glm-5.3" });
    expect(draft.workers).toHaveLength(1);
    expect(draft.workers[0]).toMatchObject({ provider: "zai", model: "glm-5.3", effort: null });
    expect(draft.advisors).toEqual([]);
    expect(draft.gates).toEqual({ mode: "both", maxAdvisorCalls: 3, riskyPathsText: "" });
    expect(teamDraftToConfig(draft)).toEqual({ workers: [{ provider: "zai", model: "glm-5.3" }] });
  });
});

describe("teamWireKey and equality", () => {
  test("absent, cleared, and configured are distinct", () => {
    expect(teamWireKey(undefined)).toBe("absent");
    expect(teamWireKey(null)).toBe("cleared");
    expect(teamWireKey({ workers: [{ provider: "zai", model: "glm-5.3" }] })).toBe(
      JSON.stringify({ workers: [{ provider: "zai", model: "glm-5.3" }] }),
    );
  });

  test("cosmetic differences do not dirty the draft", () => {
    expect(teamDraftEquals(
      { workers: [{ provider: "zai", model: "glm-5.3" }], advisors: [] },
      { workers: [{ provider: "zai", model: "glm-5.3" }], gates: {} },
    )).toBe(true);
    expect(teamDraftEquals(
      { workers: [{ provider: "zai", model: "glm-5.3" }] },
      null,
    )).toBe(false);
  });
});

describe("teamDraftIssues", () => {
  const providers = { zai: {}, openai: {}, anthropic: {} };
  const member = (provider: string, model: string): TeamMemberDraft => ({
    provider, model, effort: null, clientKey: `${provider}/${model}`,
  });

  const issuesFor = (patch: {
    workers?: TeamMemberDraft[];
    advisors?: TeamMemberDraft[];
    gates?: Partial<ReturnType<typeof seedTeamDraft>["gates"]>;
  }) => teamDraftIssues(
    {
      workers: patch.workers ?? [member("zai", "glm-5.3")],
      advisors: patch.advisors ?? [],
      gates: { mode: "both", maxAdvisorCalls: 3, riskyPathsText: "", ...patch.gates },
    },
    providers,
  );

  test("a seeded draft is clean", () => {
    expect(issuesFor({})).toEqual([]);
  });

  test("worker and advisor counts", () => {
    expect(issuesFor({ workers: [] }).map((i) => i.code)).toContain("teamWorkersRange");
    expect(issuesFor({ workers: Array.from({ length: 9 }, (_, i) => member("zai", `m${i}`)) }).map((i) => i.code))
      .toContain("teamWorkersRange");
    expect(issuesFor({ advisors: Array.from({ length: 4 }, (_, i) => member("openai", `m${i}`)) }).map((i) => i.code))
      .toContain("teamAdvisorsRange");
  });

  test("member completeness and provider configuration", () => {
    expect(issuesFor({ workers: [member("", "glm-5.3")] }).map((i) => i.code)).toContain("teamMemberIncomplete");
    expect(issuesFor({ workers: [member("zai", " ")] }).map((i) => i.code)).toContain("teamMemberIncomplete");
    expect(issuesFor({ workers: [member("nope", "glm-5.3")] }).map((i) => i.code)).toContain("teamMemberProvider");
  });

  test("gate bounds", () => {
    expect(issuesFor({ gates: { maxAdvisorCalls: -1 } }).map((i) => i.code)).toContain("teamAdvisorCalls");
    expect(issuesFor({ gates: { maxAdvisorCalls: 11 } }).map((i) => i.code)).toContain("teamAdvisorCalls");
    expect(issuesFor({ gates: { maxAdvisorCalls: 1.5 } }).map((i) => i.code)).toContain("teamAdvisorCalls");
    expect(issuesFor({ gates: { maxAdvisorCalls: 0 } })).toEqual([]);
    expect(issuesFor({ gates: { riskyPathsText: Array.from({ length: 33 }, () => "p").join("\n") } }).map((i) => i.code))
      .toContain("teamRiskyPathsMax");
    expect(issuesFor({ gates: { riskyPathsText: "a".repeat(201) } }).map((i) => i.code))
      .toContain("teamRiskyPathLine");
    expect(issuesFor({ gates: { riskyPathsText: "a".repeat(200) } })).toEqual([]);
  });
});

describe("modelFamilyAndVersion and grouping", () => {
  test("families shed maximal trailing version segments", () => {
    expect(modelFamilyAndVersion("claude-opus-5-5")).toEqual({ family: "claude-opus", version: ["5", "5"] });
    expect(modelFamilyAndVersion("claude-opus-5")).toEqual({ family: "claude-opus", version: ["5"] });
    expect(modelFamilyAndVersion("glm-5.3")).toEqual({ family: "glm", version: ["5.3"] });
    expect(modelFamilyAndVersion("glm-5.3-flash")).toEqual({ family: "glm-5.3-flash", version: [] });
    expect(modelFamilyAndVersion("gpt-6-astra")).toEqual({ family: "gpt-6-astra", version: [] });
  });

  test("highest version per family is Latest; older siblings are Legacy", () => {
    const groups = groupModelsLatestLegacy([
      { provider: "anthropic", id: "claude-opus-5-5" },
      { provider: "anthropic", id: "claude-opus-5" },
    ]);
    expect(groups.latest).toEqual([{ provider: "anthropic", id: "claude-opus-5-5" }]);
    expect(groups.legacy).toEqual([{ provider: "anthropic", id: "claude-opus-5" }]);
  });

  test("glm-5.3 and glm-5.3-flash are separate families, each Latest", () => {
    const groups = groupModelsLatestLegacy([
      { provider: "zai", id: "glm-5.3" },
      { provider: "zai", id: "glm-5.3-flash" },
    ]);
    expect(groups.latest.map((m) => m.id).sort()).toEqual(["glm-5.3", "glm-5.3-flash"]);
    expect(groups.legacy).toEqual([]);
  });

  test("versions compare numerically (5.10 outranks 5.3) and duplicates collapse", () => {
    const groups = groupModelsLatestLegacy([
      { provider: "zai", id: "glm-5.3" },
      { provider: "zai", id: "glm-5.10" },
      { provider: "zai", id: "glm-5.10" },
    ]);
    expect(groups.latest).toEqual([{ provider: "zai", id: "glm-5.10" }]);
    expect(groups.legacy).toEqual([{ provider: "zai", id: "glm-5.3" }]);
  });

  test("grouping is per provider", () => {
    const groups = groupModelsLatestLegacy([
      { provider: "a", id: "solo-model" },
      { provider: "b", id: "solo-model" },
    ]);
    expect(groups.latest).toHaveLength(2);
    expect(groups.legacy).toEqual([]);
  });
});

