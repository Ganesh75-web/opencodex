import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import {
  comboConfigIssues,
  getCombo,
  isTeamCombo,
  normalizeComboConfig,
  resolveTeam,
  TEAM_MAX_ADVISOR_CALLS,
  TEAM_MAX_ADVISORS,
  TEAM_MAX_RISKY_PATH_CHARS,
  TEAM_MAX_RISKY_PATHS,
  TEAM_MAX_WORKERS,
} from "../../src/combos";
import { comboDependsOnProvider } from "../../src/combos/types";
import { getConfigPath, readConfigDiagnostics, saveConfig } from "../../src/config";
import { handleComboRoutes } from "../../src/server/management/combo-routes";
import type { OcxConfig } from "../../src/types";
import { createTempHome, type TempHome } from "../helpers/temp-home";

const planner = { provider: "zai", model: "glm-5.3" };
const refresh = { status: "committed" as const, changed: false, degraded: false, notices: [] };
let home: TempHome;
let output: ReturnType<typeof spyOn>;
let network: ReturnType<typeof spyOn>;
beforeEach(() => {
  home = createTempHome("ocx-team-config-");
  output = spyOn(console, "log").mockImplementation(() => {});
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "error").mockImplementation(() => {});
  network = spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("Network forbidden"); });
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  output.mockRestore(); network.mockRestore();
  home.remove();
});

function config(): OcxConfig {
  return {
    port: 10100,
    defaultProvider: "zai",
    providers: {
      zai: { adapter: "openai-chat", baseUrl: "https://zai.example/v1", apiKey: "kz", models: ["glm-5.3"], liveModels: false },
      openai: { adapter: "openai-chat", baseUrl: "https://openai.example/v1", apiKey: "ko", models: ["gpt-6-sol"], liveModels: false },
      anthropic: { adapter: "openai-chat", baseUrl: "https://anthropic.example/v1", apiKey: "ka", models: ["claude-fable-5-2"], liveModels: false },
    },
    combos: {},
  };
}

/** The brief's example config, trimmed to the fixture providers. */
function teamCombo() {
  return {
    targets: [planner],
    defaultEffort: "high",
    team: {
      workers: [
        { provider: "zai", model: "glm-5.3", effort: "medium" },
        { provider: "openai", model: "gpt-6-sol", effort: "high" },
      ],
      advisors: [{ provider: "anthropic", model: "claude-fable-5-2", effort: "high" }],
      gates: { mode: "both", maxAdvisorCalls: 3, riskyPaths: ["auth/", "payments/", "migrations/"] },
    },
  };
}

function firstIssue(id: string, raw: unknown, providers = config().providers) {
  return comboConfigIssues(id, raw, providers)[0];
}

describe("team combo validation", () => {
  test("accepts the example team config with no issues", () => {
    expect(comboConfigIssues("team-alpha", { ...teamCombo(), alias: "team/alpha", displayName: "Team Alpha" }, config().providers)).toEqual([]);
  });

  test("accepts a minimal team with one worker and no advisors or gates", () => {
    const raw = { targets: [planner], team: { workers: [{ provider: "zai", model: "glm-5.3" }] } };
    expect(comboConfigIssues("team-min", raw, config().providers)).toEqual([]);
  });

  test("requires exactly one target (the planner)", () => {
    const extra = { provider: "openai", model: "gpt-6-sol" };
    for (const targets of [[planner, extra], []]) {
      const issue = firstIssue("team-alpha", { ...teamCombo(), targets });
      expect(issue?.path).toEqual(["targets"]);
      expect(issue?.message).toContain("exactly one target");
    }
  });

  test("rejects every strategy other than omitted or failover", () => {
    for (const strategy of ["round-robin", "random", "least-used", "reset-window", "jev"]) {
      const issue = firstIssue("team-alpha", { ...teamCombo(), strategy });
      expect(issue?.path).toEqual(["strategy"]);
      expect(issue?.message).toContain("failover");
    }
    expect(comboConfigIssues("team-alpha", { ...teamCombo(), strategy: "failover" }, config().providers)).toEqual([]);
  });

  test("rejects zero workers and more than eight", () => {
    expect(firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, workers: [] } })?.path).toEqual(["team", "workers"]);
    const nine = Array.from({ length: TEAM_MAX_WORKERS + 1 }, () => ({ provider: "zai", model: "glm-5.3" }));
    const issue = firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, workers: nine } });
    expect(issue?.path).toEqual(["team", "workers"]);
    expect(issue?.message).toContain(`1 to ${TEAM_MAX_WORKERS}`);
  });

  test("rejects more than three advisors", () => {
    const four = Array.from({ length: TEAM_MAX_ADVISORS + 1 }, () => ({ provider: "anthropic", model: "claude-fable-5-2" }));
    const issue = firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, advisors: four } });
    expect(issue?.path).toEqual(["team", "advisors"]);
    expect(issue?.message).toContain(`at most ${TEAM_MAX_ADVISORS}`);
  });

  test("rejects an unconfigured worker provider with the member path", () => {
    const raw = { ...teamCombo(), team: { ...teamCombo().team, workers: [{ provider: "missing", model: "m" }] } };
    const issue = firstIssue("team-alpha", raw);
    expect(issue?.path).toEqual(["team", "workers", 0, "provider"]);
    expect(issue?.message).toContain("is not configured");
  });

  test("rejects an unconfigured advisor provider with the member path", () => {
    const raw = { ...teamCombo(), team: { ...teamCombo().team, advisors: [{ provider: "nope", model: "m" }] } };
    const issue = firstIssue("team-alpha", raw);
    expect(issue?.path).toEqual(["team", "advisors", 0, "provider"]);
  });

  test("rejects an empty model and an invalid effort on a member", () => {
    expect(firstIssue("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, workers: [{ provider: "zai", model: "" }] },
    })?.path).toEqual(["team", "workers", 0, "model"]);
    expect(firstIssue("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, workers: [{ provider: "zai", model: "glm-5.3", effort: "extreme" }] },
    })?.path).toEqual(["team", "workers", 0, "effort"]);
  });

  test("rejects an unknown gate mode", () => {
    const raw = { ...teamCombo(), team: { ...teamCombo().team, gates: { mode: "first" } } };
    const issue = firstIssue("team-alpha", raw);
    expect(issue?.path).toEqual(["team", "gates", "mode"]);
    expect(issue?.message).toContain('"both" or "first-approve"');
  });

  test("rejects a non-integer or out-of-range maxAdvisorCalls", () => {
    for (const maxAdvisorCalls of [-1, TEAM_MAX_ADVISOR_CALLS + 1, 1.5, "3"]) {
      const raw = { ...teamCombo(), team: { ...teamCombo().team, gates: { maxAdvisorCalls } } };
      const issue = firstIssue("team-alpha", raw);
      expect(issue?.path).toEqual(["team", "gates", "maxAdvisorCalls"]);
      expect(issue?.message).toContain(`0 to ${TEAM_MAX_ADVISOR_CALLS}`);
    }
    expect(comboConfigIssues("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, gates: { maxAdvisorCalls: 0 } } }, config().providers)).toEqual([]);
  });

  test("rejects too many, empty, or overlong risky paths", () => {
    const tooMany = Array.from({ length: TEAM_MAX_RISKY_PATHS + 1 }, (_, i) => `path-${i}`);
    expect(firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, gates: { riskyPaths: tooMany } } })?.path)
      .toEqual(["team", "gates", "riskyPaths"]);
    expect(firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, gates: { riskyPaths: ["auth/", ""] } } })?.path)
      .toEqual(["team", "gates", "riskyPaths", 1]);
    expect(firstIssue("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, gates: { riskyPaths: ["x".repeat(TEAM_MAX_RISKY_PATH_CHARS + 1)] } },
    })?.path).toEqual(["team", "gates", "riskyPaths", 0]);
    expect(comboConfigIssues("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, gates: { riskyPaths: ["x".repeat(TEAM_MAX_RISKY_PATH_CHARS)] } },
    }, config().providers)).toEqual([]);
  });

  test("rejects unknown keys inside team, members and gates", () => {
    expect(firstIssue("team-alpha", { ...teamCombo(), team: { ...teamCombo().team, reviewer: {} } })?.path).toEqual(["team"]);
    expect(firstIssue("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, workers: [{ provider: "zai", model: "glm-5.3", role: "dev" }] },
    })?.path).toEqual(["team", "workers", 0]);
    expect(firstIssue("team-alpha", {
      ...teamCombo(),
      team: { ...teamCombo().team, gates: { ...teamCombo().team.gates, quorum: 2 } },
    })?.path).toEqual(["team", "gates"]);
  });

  test("reports team issues even when the targets list is missing entirely", () => {
    const raw = { team: { workers: [] } };
    const paths = comboConfigIssues("team-alpha", raw, config().providers).map(issue => issue.path.join("."));
    expect(paths).toContain("team.workers");
    expect(paths).toContain("targets");
  });
});

describe("team resolution", () => {
  test("resolveTeam fills gate defaults and reads members", () => {
    const cfg = config();
    cfg.combos = { alpha: { ...teamCombo(), team: { workers: [{ provider: "zai", model: "glm-5.3" }] } } };
    const team = resolveTeam(cfg, "combo/alpha")!;
    expect(team).not.toBeNull();
    expect(team.comboId).toBe("alpha");
    expect(team.planner).toEqual(planner);
    expect(team.workers).toEqual([{ provider: "zai", model: "glm-5.3" }]);
    expect(team.advisors).toEqual([]);
    expect(team.gates).toEqual({ mode: "both", maxAdvisorCalls: 3, riskyPaths: [] });
  });

  test("resolveTeam resolves by alias and carries configured gates", () => {
    const cfg = config();
    cfg.combos = { alpha: { ...teamCombo(), alias: "team/alpha" } };
    const team = resolveTeam(cfg, "team/alpha")!;
    expect(team.comboId).toBe("alpha");
    expect(team.gates).toEqual({ mode: "both", maxAdvisorCalls: 3, riskyPaths: ["auth/", "payments/", "migrations/"] });
    expect(team.workers).toHaveLength(2);
    expect(team.advisors).toEqual([{ provider: "anthropic", model: "claude-fable-5-2", effort: "high" }]);
  });

  test("resolveTeam returns null for an unknown id and a non-team combo", () => {
    const cfg = config();
    cfg.combos = { alpha: teamCombo(), plain: { targets: [planner] } };
    expect(resolveTeam(cfg, "combo/unknown")).toBeNull();
    expect(resolveTeam(cfg, "combo/plain")).toBeNull();
  });

  test("isTeamCombo distinguishes a team combo from an ordinary one", () => {
    expect(isTeamCombo(teamCombo())).toBe(true);
    expect(isTeamCombo({ targets: [planner] })).toBe(false);
  });

  test("comboDependsOnProvider counts team workers and advisors", () => {
    const combo = teamCombo() as OcxConfig["combos"] extends Record<string, infer T> ? T : never;
    expect(comboDependsOnProvider(combo, "zai")).toBe(true);
    expect(comboDependsOnProvider(combo, "openai")).toBe(true);
    expect(comboDependsOnProvider(combo, "anthropic")).toBe(true);
    expect(comboDependsOnProvider(combo, "other")).toBe(false);
  });
});

describe("team config load and management persistence", () => {
  async function api(cfg: OcxConfig, method: string, body?: unknown): Promise<Response> {
    const req = new Request("http://localhost/api/combos", {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await handleComboRoutes({
      req, url: new URL(req.url), config: cfg, deps: {}, version: "fixture",
      trustedLoopbackIngress: true, guiSessionIssuance: null,
      convergeCodexCatalog: async () => refresh,
      syncClaudeAgentDefsBestEffort: async () => {},
    });
    expect(response).not.toBeNull();
    return response!;
  }

  test("config load accepts a team combo and reports invalid team paths", () => {
    const cfg = config();
    cfg.combos = { alpha: teamCombo() };
    saveConfig(cfg);
    const loaded = readConfigDiagnostics();
    expect(loaded.error).toBeNull();
    expect(loaded.config.combos?.alpha?.team).toEqual(teamCombo().team);

    const broken = config();
    broken.combos = { alpha: { targets: [planner], team: { workers: [{ provider: "nope", model: "m" }] } } };
    writeFileSync(getConfigPath(), JSON.stringify(broken));
    const salvaged = readConfigDiagnostics();
    expect(salvaged.source).toBe("fallback");
    expect(salvaged.error).toContain("combos.alpha.team.workers.0.provider");
    expect(salvaged.config.combos).not.toHaveProperty("alpha");
  });

  test("management PUT persists the team block and an omitted field keeps it on a round trip", async () => {
    const cfg = config();
    cfg.combos = { alpha: { targets: [planner] } };
    saveConfig(cfg);
    const saved = await api(cfg, "PUT", { id: "alpha", combo: teamCombo() });
    expect(saved.status).toBe(200);
    expect(cfg.combos?.alpha?.team).toEqual(teamCombo().team);
    expect(JSON.parse(readFileSync(getConfigPath(), "utf8")).combos.alpha.team).toEqual(teamCombo().team);
    const listed = await (await api(cfg, "GET")).json();
    expect(listed.combos[0].team).toEqual(teamCombo().team);

    // A partial update that omits `team` keeps it.
    const roundTrip = await api(cfg, "PUT", { id: "alpha", combo: { targets: [planner] } });
    expect(roundTrip.status).toBe(200);
    expect(cfg.combos?.alpha?.team).toEqual(teamCombo().team);
  });

  test("management PUT team null clears the team in memory, on disk and in the catalog", async () => {
    const cfg = config();
    cfg.combos = { alpha: teamCombo() };
    saveConfig(cfg);
    const cleared = await api(cfg, "PUT", { id: "alpha", combo: { targets: [planner], team: null } });
    expect(cleared.status).toBe(200);
    expect(cfg.combos?.alpha).not.toHaveProperty("team");
    expect(JSON.parse(readFileSync(getConfigPath(), "utf8")).combos.alpha).not.toHaveProperty("team");
    const listed = await (await api(cfg, "GET")).json();
    expect(listed.combos[0]).not.toHaveProperty("team");
    expect(resolveTeam(cfg, "combo/alpha")).toBeNull();
  });

  test("management PUT rejects an invalid team with a 400 and a field label", async () => {
    const cfg = config();
    cfg.combos = { alpha: { targets: [planner] } };
    saveConfig(cfg);
    const before = structuredClone(cfg);
    const bad = { ...teamCombo(), team: { ...teamCombo().team, workers: [{ provider: "nope", model: "m" }] } };
    const response = await api(cfg, "PUT", { id: "alpha", combo: bad });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("is not configured");
    expect(body.field).toBe("team");
    expect(cfg).toEqual(before);
  });

  test("a combo without team behaves exactly as before", () => {
    const cfg = config();
    cfg.combos = { plain: { targets: [planner, { provider: "openai", model: "gpt-6-sol" }], strategy: "round-robin" } };
    expect(comboConfigIssues("plain", cfg.combos.plain, cfg.providers)).toEqual([]);
    const normalized = getCombo(cfg, "plain")!;
    expect(normalized.targets).toHaveLength(2);
    expect(normalized.team).toBeUndefined();
    expect(isTeamCombo(cfg.combos.plain!)).toBe(false);
    expect(resolveTeam(cfg, "combo/plain")).toBeNull();
    // normalizeComboConfig does not grow a team key for an ordinary combo.
    expect(normalizeComboConfig(cfg.combos.plain!)).not.toHaveProperty("team");
    // Multi-target strategies stay valid without the team block.
    for (const strategy of ["round-robin", "random", "least-used", "reset-window", "jev", "failover"]) {
      expect(firstIssue("plain", { targets: [planner, { provider: "openai", model: "gpt-6-sol" }], strategy })).toBeUndefined();
    }
  });
});
