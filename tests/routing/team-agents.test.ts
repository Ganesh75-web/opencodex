import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildClaudeAgentDefs } from "../../src/claude/agents-inject";
import {
  applyTeamPlannerInstructions,
  teamForComboId,
  teamWorkerAgentName,
  teamWorkerAgents,
  parseTeamWorkerRouteModelId,
  resolveTeamWorkerRoute,
  teamWorkerRouteModelId,
} from "../../src/combos";
import { markSiblingStart, resetSiblingStartForTests } from "../../src/codex/sibling-start";
import { syncCodexTeamRoles, syncCodexTeamRolesBestEffort, TEAM_ROLE_MARKER } from "../../src/codex/team-roles";
import type { OcxConfig } from "../../src/types";
import { createTempHome, type TempHome } from "../helpers/temp-home";

let home: TempHome;
beforeEach(() => { home = createTempHome("ocx-team-agents-"); });
afterEach(() => { home.remove(); });

function config(withTeam = true): OcxConfig {
  return {
    port: 10100,
    defaultProvider: "zai",
    providers: {
      zai: { adapter: "openai-chat", baseUrl: "https://zai.example/v1", apiKey: "kz", models: ["glm-5.3"], liveModels: false },
      openai: { adapter: "openai-chat", baseUrl: "https://openai.example/v1", apiKey: "ko", models: ["gpt-6-sol"], liveModels: false },
    },
    combos: {
      plain: { targets: [{ provider: "zai", model: "glm-5.3" }] },
      ...(withTeam ? {
        "Team Alpha": {
          targets: [{ provider: "zai", model: "glm-5.3" }],
          team: {
            workers: [
              { provider: "zai", model: "glm-5.3", effort: "medium" },
              { provider: "openai", model: "gpt-6-sol", effort: "high" },
            ],
            gates: { riskyPaths: ["auth/"] },
          },
        },
      } : {}),
    },
  } as OcxConfig;
}

describe("team worker agents", () => {
  test("names are slugged, one-based and prefixed", () => {
    expect(teamWorkerAgentName("Team Alpha", 0)).toBe("ocx-team-team-alpha-worker-1");
    expect(teamWorkerAgentName("!!!", 1)).toBe("ocx-team-team-worker-2");
  });

  test("lists every worker of team combos and skips plain combos", () => {
    const agents = teamWorkerAgents(config());
    expect(agents.map(a => [a.name, a.provider, a.model, a.effort])).toEqual([
      ["ocx-team-team-alpha-worker-1", "zai", "glm-5.3", "medium"],
      ["ocx-team-team-alpha-worker-2", "openai", "gpt-6-sol", "high"],
    ]);
    expect(teamWorkerAgents(config(false))).toEqual([]);
  });

  test("warns when slug collisions skip another team's workers", () => {
    const cfg = config();
    cfg.combos!["Team--Alpha"] = structuredClone(cfg.combos!["Team Alpha"]!);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(teamWorkerAgents(cfg)).toHaveLength(2);
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(" ")).toContain("ocx-team-team-alpha-worker-1");
      expect(warn.mock.calls.flat().join(" ")).toContain("Team--Alpha");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("team worker route selectors", () => {
  test("round-trips, parses greedily and rejects non-routes", () => {
    expect(teamWorkerRouteModelId("Team Alpha", 0)).toBe("team-worker/Team Alpha-w1");
    expect(parseTeamWorkerRouteModelId("team-worker/Team Alpha-w1")).toEqual({ comboId: "Team Alpha", workerIndex: 0 });
    // Greedy: a combo id that itself ends in -w<digits> still round-trips.
    expect(parseTeamWorkerRouteModelId("team-worker/deep-w2-w3")).toEqual({ comboId: "deep-w2", workerIndex: 2 });
    expect(parseTeamWorkerRouteModelId("zai/glm-5.3")).toBeNull();
    expect(parseTeamWorkerRouteModelId("combo/Team Alpha")).toBeNull();
    expect(parseTeamWorkerRouteModelId("team-worker/Team Alpha")).toBeNull();
    expect(parseTeamWorkerRouteModelId("team-worker/Team Alpha-w0")).toBeNull();
    expect(parseTeamWorkerRouteModelId("team-worker/Team Alpha-what")).toBeNull();
  });

  test("resolves a configured worker exactly and rejects missing teams, indexes and providers", () => {
    const cfg = config();
    expect(resolveTeamWorkerRoute(cfg, "team-worker/Team Alpha-w2")).toEqual({
      ok: true,
      route: { comboId: "Team Alpha", workerIndex: 1, provider: "openai", model: "gpt-6-sol", effort: "high" },
    });
    const ghost = resolveTeamWorkerRoute(cfg, "team-worker/ghost-w1");
    expect(ghost?.ok).toBe(false);
    if (ghost?.ok === false) expect(ghost.reason).toContain("ghost");
    const range = resolveTeamWorkerRoute(cfg, "team-worker/Team Alpha-w9");
    expect(range?.ok).toBe(false);
    if (range?.ok === false) expect(range.reason).toContain("worker 9");
    const deleted = structuredClone(cfg);
    delete deleted.providers.openai;
    const provider = resolveTeamWorkerRoute(deleted, "team-worker/Team Alpha-w2");
    expect(provider?.ok).toBe(false);
    if (provider?.ok === false) expect(provider.reason).toContain("openai");
    // A plain combo is not a team, and anything else is not a worker selector at all.
    expect(resolveTeamWorkerRoute(cfg, "team-worker/plain-w1")?.ok).toBe(false);
    expect(resolveTeamWorkerRoute(cfg, "zai/glm-5.3")).toBeNull();
  });
});

describe("planner instructions", () => {
  test("appends the worker list once and keeps the caller's instructions first", () => {
    const team = teamForComboId(config(), "Team Alpha");
    const body: Record<string, unknown> = { model: "combo/Team Alpha", instructions: "Base prompt." };
    expect(applyTeamPlannerInstructions(body, team)).toBe(true);
    const first = body.instructions as string;
    expect(first.startsWith("Base prompt.\n\n")).toBe(true);
    expect(first).toContain("- ocx-team-team-alpha-worker-1: zai/glm-5.3 (effort medium)");
    expect(first).toContain("subagent_type");
    expect(first).toContain("spawn_agent");
    expect(first).toContain("Risky paths: auth/");
    expect(applyTeamPlannerInstructions(body, team)).toBe(false);
    expect(body.instructions).toBe(first);
  });

  test("leaves a plain combo and non-string instructions unchanged", () => {
    const plain: Record<string, unknown> = { instructions: "x" };
    expect(applyTeamPlannerInstructions(plain, teamForComboId(config(), "plain"))).toBe(false);
    expect(plain.instructions).toBe("x");
    const odd: Record<string, unknown> = { instructions: [{ type: "text" }] };
    expect(applyTeamPlannerInstructions(odd, teamForComboId(config(), "Team Alpha"))).toBe(false);
    expect(odd.instructions).toEqual([{ type: "text" }]);
    const empty: Record<string, unknown> = {};
    expect(applyTeamPlannerInstructions(empty, teamForComboId(config(), "Team Alpha"))).toBe(true);
    expect(String(empty.instructions).startsWith("<!-- ocx-team-planner: Team Alpha -->")).toBe(true);
  });
});

describe("Claude Code agent files", () => {
  test("maps a team worker's ultra effort to Claude max instead of the global fallback", () => {
    const cfg = config();
    cfg.claudeCode = { subagentEffort: "low" };
    cfg.combos!["Team Alpha"]!.team!.workers[0]!.effort = "ultra";
    const defs = buildClaudeAgentDefs(cfg, {}, home.path("claude"));
    expect(defs.find(d => d.name === "ocx-team-team-alpha-worker-1")?.effort).toBe("max");
    expect(defs.find(d => d.name === "ocx-team-team-alpha-worker-2")?.effort).toBe("high");
  });

  test("adds one ocx-prefixed agent file per team worker with the worker's effort", () => {
    const claudeDir = home.path("claude");
    mkdirSync(claudeDir, { recursive: true });
    const defs = buildClaudeAgentDefs(config(), {}, claudeDir);
    const team = defs.filter(d => d.team === "Team Alpha");
    expect(team.map(d => d.file)).toEqual(["ocx-team-team-alpha-worker-1.md", "ocx-team-team-alpha-worker-2.md"]);
    expect(team[0]!.model).toBe("team-worker/Team Alpha-w1");
    expect(team[0]!.effort).toBe("medium");
    expect(team[1]!.model).toBe("team-worker/Team Alpha-w2");
    expect(team[1]!.effort).toBe("high");
    expect(buildClaudeAgentDefs(config(false), {}, claudeDir).some(d => d.team !== undefined)).toBe(false);
  });
});

describe("Codex agent roles", () => {
  test("writes generated roles, prunes stale ones and never touches user roles", () => {
    const agents = join(home.codexHome, "agents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "fixer.toml"), 'name = "fixer"\n');
    // A user's own file under a team agent name is theirs, so it stays as written.
    writeFileSync(join(agents, "ocx-team-team-alpha-worker-2.toml"), 'name = "mine"\n');
    writeFileSync(join(agents, "ocx-team-old-worker-1.toml"), TEAM_ROLE_MARKER + '\nname = "old"\n');

    const result = syncCodexTeamRoles(config(), home.codexHome);
    expect(result).toEqual({ written: ["ocx-team-team-alpha-worker-1.toml"], removed: ["ocx-team-old-worker-1.toml"] });
    const role = readFileSync(join(agents, "ocx-team-team-alpha-worker-1.toml"), "utf8");
    expect(role.startsWith(TEAM_ROLE_MARKER + "\n")).toBe(true);
    expect(role).toContain('name = "ocx-team-team-alpha-worker-1"');
    expect(role).toContain('model = "team-worker/Team Alpha-w1"');
    expect(role).toContain('model_reasoning_effort = "medium"');
    expect(readFileSync(join(agents, "ocx-team-team-alpha-worker-2.toml"), "utf8")).toBe('name = "mine"\n');
    expect(readFileSync(join(agents, "fixer.toml"), "utf8")).toBe('name = "fixer"\n');

    expect(syncCodexTeamRoles(config(), home.codexHome)).toEqual({ written: [], removed: [] });

    expect(syncCodexTeamRoles(config(false), home.codexHome).removed).toEqual(["ocx-team-team-alpha-worker-1.toml"]);
    expect(readdirSync(agents).sort()).toEqual(["fixer.toml", "ocx-team-team-alpha-worker-2.toml"]);
  });

  test("creates nothing when no combo is a team", () => {
    expect(syncCodexTeamRoles(config(false), home.codexHome)).toEqual({ written: [], removed: [] });
    expect(existsSync(join(home.codexHome, "agents"))).toBe(false);
  });

  test("a sibling instance leaves the shared Codex home alone", () => {
    markSiblingStart(10100);
    try {
      syncCodexTeamRolesBestEffort(config());
      expect(existsSync(join(home.codexHome, "agents"))).toBe(false);
    } finally {
      resetSiblingStartForTests();
    }
    syncCodexTeamRolesBestEffort(config());
    expect(readdirSync(join(home.codexHome, "agents")).sort()).toEqual([
      "ocx-team-team-alpha-worker-1.toml",
      "ocx-team-team-alpha-worker-2.toml",
    ]);
  });
});

