import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAdvisorRuntimePlan } from "../../src/advisor/runtime";
import { createAdvisorTaskBudget } from "../../src/advisor/budget";
import { createAdvisorActivityStore } from "../../src/advisor/activity";
import { createAdvisorPreflightLedger } from "../../src/advisor/state";
import { parseRequest } from "../../src/responses/parser";
import { resolveTeamAdvisorPlan, advisorReplyApproves } from "../../src/advisor/team";
import { riskyPathsTouched, teamForComboId } from "../../src/combos/team";
import { teamPlannerInstructions } from "../../src/combos/team-agents";
import type { OcxConfig } from "../../src/types";

const originalFetch = globalThis.fetch;
const roots: string[] = [];
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function request(thread = "team-thread") {
  const parsed = parseRequest({
    model: "worker",
    stream: false,
    input: [
      { role: "user", content: "Ship the auth refactor." },
      { type: "function_call", call_id: "c1", name: "exec_command", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "Process exit code: 1" },
    ],
  });
  parsed._codexOwnThreadId = thread;
  return parsed;
}

function teamConfig(): OcxConfig {
  const advisors = [
    { provider: "openai", model: "gpt-6-sol", effort: "low" },
    { provider: "anthropic", model: "claude-fable-5-2" },
    { provider: "zai", model: "glm-5.3" },
  ];
  return {
    port: 10100,
    providers: {},
    advisor: { enabled: true, model: "expert", effort: "high", contextSharingConsent: "v1" },
    combos: {
      "team-alpha": {
        targets: [{ provider: "zai", model: "glm-5.3" }],
        team: { workers: [{ provider: "zai", model: "glm-5.3" }], advisors, gates: { mode: "both", maxAdvisorCalls: 3, riskyPaths: ["auth/"] } },
      },
      "team-first": {
        targets: [{ provider: "zai", model: "glm-5.3" }],
        team: { workers: [{ provider: "zai", model: "glm-5.3" }], advisors, gates: { mode: "first-approve", maxAdvisorCalls: 3 } },
      },
      "team-cap1": {
        targets: [{ provider: "zai", model: "glm-5.3" }],
        team: { workers: [{ provider: "zai", model: "glm-5.3" }], advisors: advisors.slice(0, 2), gates: { mode: "both", maxAdvisorCalls: 1 } },
      },
      "team-zero": {
        targets: [{ provider: "zai", model: "glm-5.3" }],
        team: { workers: [{ provider: "zai", model: "glm-5.3" }], advisors: advisors.slice(0, 2), gates: { mode: "both", maxAdvisorCalls: 0 } },
      },
      "team-empty": {
        targets: [{ provider: "zai", model: "glm-5.3" }],
        team: { workers: [{ provider: "zai", model: "glm-5.3" }], advisors: [] },
      },
      plain: { targets: [{ provider: "zai", model: "glm-5.3" }] },
    },
  } as OcxConfig;
}

function fixture(config = teamConfig()) {
  const root = mkdtempSync(join(tmpdir(), "advisor-team-"));
  roots.push(root);
  const budgetPath = join(root, "budget.sqlite");
  const plan = (extra: Partial<Parameters<typeof createAdvisorRuntimePlan>[0]> = {}) => createAdvisorRuntimePlan({
    config,
    ledger: createAdvisorPreflightLedger(),
    budget: createAdvisorTaskBudget(budgetPath),
    activities: createAdvisorActivityStore(),
    workerIdentity: "worker",
    workerModelId: "worker",
    baseUrlOverride: "http://advisor.test",
    ...extra,
  })!;
  return { config, budgetPath, plan };
}

/** Fake loopback: replies keyed by request body model; a missing key yields a sentinel reply. */
function loopback(byModel: Record<string, string> | Record<string, number>) {
  const calls: { model: string; effort?: string }[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string; reasoning_effort?: string };
    calls.push({ model: body.model, effort: body.reasoning_effort });
    const reply = byModel[body.model];
    if (typeof reply === "number") return new Response("upstream unavailable", { status: reply });
    return Response.json({ choices: [{ message: { content: reply ?? "never-consulted-advice" } }] });
  }) as typeof fetch;
  return calls;
}

test("team resolution is null without a team, advisors, or matching combo", () => {
  const config = teamConfig();
  expect(resolveTeamAdvisorPlan(config, undefined)).toBeNull();
  expect(resolveTeamAdvisorPlan(config, "  ")).toBeNull();
  expect(resolveTeamAdvisorPlan(config, "plain")).toBeNull();
  expect(resolveTeamAdvisorPlan(config, "no-such-combo")).toBeNull();
  expect(resolveTeamAdvisorPlan(config, "team-empty")).toBeNull();
  expect(resolveTeamAdvisorPlan(config, "team-alpha")).toEqual({
    comboId: "team-alpha",
    advisors: [
      { provider: "openai", model: "gpt-6-sol", effort: "low" },
      { provider: "anthropic", model: "claude-fable-5-2" },
      { provider: "zai", model: "glm-5.3" },
    ],
    mode: "both",
    maxAdvisorCalls: 3,
  });
});

test("both mode consults every advisor and merges labelled replies with per-member effort", async () => {
  const f = fixture();
  const calls = loopback({
    "openai/gpt-6-sol": "advice one",
    "anthropic/claude-fable-5-2": "advice two",
    "zai/glm-5.3": "advice three",
  });
  const parsed = request();
  const outcome = await f.plan({ teamComboId: "team-alpha" }).consult(parsed, "manual", "Review the diff");
  expect(outcome.ok).toBe(true);
  expect(calls.map(call => call.model)).toEqual(["openai/gpt-6-sol", "anthropic/claude-fable-5-2", "zai/glm-5.3"]);
  expect(calls.map(call => call.effort)).toEqual(["low", "high", "high"]);
  expect(outcome.content).toContain("team:team-alpha");
  expect(outcome.content).toContain("--- advisor openai/gpt-6-sol ---");
  expect(outcome.content).toContain("--- advisor anthropic/claude-fable-5-2 ---");
  expect(outcome.content).toContain("--- advisor zai/glm-5.3 ---");
  expect(outcome.content).toContain("advice one");
  expect(outcome.content).toContain("advice three");
});

test("first-approve stops at the first clearly approving reply", async () => {
  const f = fixture();
  const calls = loopback({
    "openai/gpt-6-sol": "Request changes: add a test for the token path.",
    "anthropic/claude-fable-5-2": "Approved. Ship it.",
  });
  const outcome = await f.plan({ teamComboId: "team-first" }).consult(request(), "manual", "Review the diff");
  expect(outcome.ok).toBe(true);
  expect(calls).toHaveLength(2);
  expect(outcome.content).toContain("Request changes: add a test for the token path.");
  expect(outcome.content).toContain("Approved. Ship it.");
  expect(outcome.content).not.toContain("never-consulted-advice");
});

test("a failing advisor is reported in the merge and never aborts the others", async () => {
  const f = fixture();
  const calls = loopback({
    "openai/gpt-6-sol": 500,
    "anthropic/claude-fable-5-2": "advice two",
    "zai/glm-5.3": "advice three",
  });
  const outcome = await f.plan({ teamComboId: "team-alpha" }).consult(request(), "manual", "Review the diff");
  expect(outcome.ok).toBe(true);
  expect(calls).toHaveLength(3);
  expect(outcome.content).toContain("(no advice:");
  expect(outcome.content).toContain("advice two");
  expect(outcome.content).toContain("advice three");
});

test("one gate with two advisors spends one unit; the next gate is budget-blocked", async () => {
  const f = fixture();
  const calls = loopback({ "openai/gpt-6-sol": "advice one", "anthropic/claude-fable-5-2": "advice two" });
  const parsed = request("budget-thread");
  const first = await f.plan({ teamComboId: "team-cap1" }).consult(parsed, "manual", "first question");
  expect(first.ok).toBe(true);
  expect(calls).toHaveLength(2);
  // A fresh plan on the same durable budget file, same task identity, new question.
  const second = await f.plan({ teamComboId: "team-cap1" }).consult(parsed, "manual", "second question");
  expect(second.ok).toBe(false);
  expect(second.blocked).toBe("budget");
  expect(second.content).toContain("task consultation budget is exhausted or unavailable");
  expect(calls).toHaveLength(2);
});

test("a team cap already reached skips consulting entirely", async () => {
  const f = fixture();
  const calls = loopback({ "openai/gpt-6-sol": "advice one", "anthropic/claude-fable-5-2": "advice two" });
  const outcome = await f.plan({
    teamComboId: "team-cap1",
    budget: { reserve: () => ({ ok: false, reason: "exhausted" }) },
  }).consult(request(), "manual", "Review the diff");
  expect(outcome.ok).toBe(false);
  expect(outcome.blocked).toBe("budget");
  expect(calls).toHaveLength(0);
});

test("maxAdvisorCalls 0 disables team advice before any reservation or fetch", async () => {
  const f = fixture();
  const calls = loopback({ "openai/gpt-6-sol": "advice one", "anthropic/claude-fable-5-2": "advice two" });
  const outcome = await f.plan({ teamComboId: "team-zero" }).consult(request(), "manual", "Review the diff");
  expect(outcome.ok).toBe(false);
  expect(outcome.blocked).toBe("budget");
  expect(outcome.content).toContain("task consultation budget is exhausted or unavailable");
  expect(calls).toHaveLength(0);
});

test("riskyPathsTouched matches normalized forward-slash segment prefixes", () => {
  expect(riskyPathsTouched(["src/auth/x.ts", "auth/y.ts", "oauth/z.ts"], ["auth/"])).toEqual(["auth/"]);
  expect(riskyPathsTouched(["oauth/z.ts"], ["auth/"])).toEqual([]);
  expect(riskyPathsTouched(["src/auth/keys.ts"], ["auth"])).toEqual(["auth"]);
  expect(riskyPathsTouched(["src/auth/keys.ts"], ["src/auth/keys.ts"])).toEqual(["src/auth/keys.ts"]);
  expect(riskyPathsTouched(["src\\auth\\x.ts"], ["auth/"])).toEqual(["auth/"]);
  expect(riskyPathsTouched(["src/core/a.ts"], ["auth/", "src/core/"])).toEqual(["src/core/"]);
  expect(riskyPathsTouched([], ["auth/"])).toEqual([]);
  expect(riskyPathsTouched(["src/auth/x.ts"], [])).toEqual([]);
  const team = teamForComboId(teamConfig(), "team-alpha")!;
  const planner = teamPlannerInstructions(team);
  expect(planner).toContain("Risky paths: auth/");
  expect(planner).toContain("Gate 3 advisor review");
});

test("advisorReplyApproves parses conservative verdicts", () => {
  for (const approving of ["Approved. Ship it.", "- **Verdict: approve**", "LGTM", "Looks good to me.", "Ship it."]) {
    expect(advisorReplyApproves(approving)).toBe(true);
  }
  for (const notApproving of ["Not ready to ship", "I would approve after changes", "Request changes", "Verdict: needs changes", "", "   "]) {
    expect(advisorReplyApproves(notApproving)).toBe(false);
  }
});


