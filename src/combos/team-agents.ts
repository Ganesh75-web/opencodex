/**
 * Team agents and the planner instruction (ocx Teams, ticket 2).
 *
 * Each worker of a team combo becomes one dispatchable agent with the same name in every client:
 * a Claude Code agent file (~/.claude/agents/<name>.md, see src/claude/agents-inject.ts) and a
 * Codex agent role ($CODEX_HOME/agents/<name>.toml, see src/codex/team-roles.ts). A request
 * whose model is the team combo gets a planner section appended to its instructions that names
 * those agents, so the planner model can split work onto them.
 */
import type { OcxComboConfig, OcxProviderConfig, OcxTeamMember } from "../types";
import { teamForComboId, type ResolvedTeam } from "./team";

/** Every generated team agent name starts with this, in both clients. */
export const TEAM_AGENT_PREFIX = "ocx-team-";
/** Marks a planner section already appended, so a replayed body is not appended twice. */
const PLANNER_MARKER_PREFIX = "<!-- ocx-team-planner: ";

export interface TeamWorkerAgent {
  name: string;
  comboId: string;
  index: number;
  provider: string;
  model: string;
  effort?: string;
}

function slug(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "team";
}

/** Agent name for worker `index` (zero-based) of a team combo. */
export function teamWorkerAgentName(comboId: string, index: number): string {
  return `${TEAM_AGENT_PREFIX}${slug(comboId)}-worker-${index + 1}`;
}

/** Prefix of the ingress worker-route selector written into every generated worker role. */
export const TEAM_WORKER_ROUTE_PREFIX = "team-worker/";

/**
 * The ingress selector of worker `index` (zero-based) of team combo `comboId`:
 * `team-worker/<comboId>-w<index+1>`. Generated Codex roles and Claude Code agent defs pin
 * exactly this id as their model, because a real spawned-agent request is a SEPARATE request
 * that carries no internal teamComboId — the selector IS the worker's team identity, and
 * ingress (src/server/responses/request-prepare.ts) resolves it back to the configured
 * provider/model/effort plus the team id. It contains exactly one slash and no `--`, so it
 * can never collide with a concrete provider/model or a fast/effort-row synthetic id.
 */
export function teamWorkerRouteModelId(comboId: string, index: number): string {
  return `${TEAM_WORKER_ROUTE_PREFIX}${comboId}-w${index + 1}`;
}

/** A parsed worker-route selector; `workerIndex` is zero-based. */
export interface TeamWorkerRouteSelector {
  comboId: string;
  workerIndex: number;
}

/**
 * Parse a worker-route selector. The combo id is matched GREEDILY, so a combo id that itself
 * ends in `-w<digits>` still round-trips. Any other model id returns null.
 */
export function parseTeamWorkerRouteModelId(modelId: string): TeamWorkerRouteSelector | null {
  if (!modelId.startsWith(TEAM_WORKER_ROUTE_PREFIX)) return null;
  const match = /^(.+)-w([0-9]+)$/.exec(modelId.slice(TEAM_WORKER_ROUTE_PREFIX.length));
  if (!match) return null;
  const oneBased = Number(match[2]);
  if (!Number.isSafeInteger(oneBased) || oneBased < 1 || oneBased > 1_000_000) return null;
  return { comboId: match[1]!, workerIndex: oneBased - 1 };
}

/** A resolved worker route: exactly one configured worker plus the team it belongs to. */
export interface ResolvedTeamWorkerRoute {
  comboId: string;
  workerIndex: number;
  provider: string;
  model: string;
  effort?: string;
}

/** Outcome of resolving a model id as a team worker route; null means "not a worker selector". */
export type TeamWorkerRouteResolution =
  | { ok: true; route: ResolvedTeamWorkerRoute }
  | { ok: false; reason: string };

/**
 * Resolve a worker-route selector against the config. Returns null when `modelId` is not a
 * worker-route selector at all (every ordinary model keeps its current path), `{ ok: true }`
 * for exactly one configured worker, and `{ ok: false }` with a client-facing reason when the
 * selector names a missing or non-team combo, a worker index the team no longer has, or a
 * member whose provider is no longer configured — so ingress rejects stale selectors instead
 * of routing a spawned worker somewhere unintended. Read-only: never mutates saved config.
 */
export function resolveTeamWorkerRoute(
  config: { combos?: Record<string, OcxComboConfig>; providers?: Record<string, OcxProviderConfig> },
  modelId: string,
): TeamWorkerRouteResolution | null {
  const selector = parseTeamWorkerRouteModelId(modelId);
  if (!selector) return null;
  const team = teamForComboId(config, selector.comboId);
  if (!team) {
    return { ok: false, reason: `no team combo "${selector.comboId}" is configured` };
  }
  const member = team.workers[selector.workerIndex];
  if (!member) {
    return { ok: false, reason: `team "${selector.comboId}" has no worker ${selector.workerIndex + 1}` };
  }
  const provider = member.provider.trim();
  const model = member.model.trim();
  if (!provider || !model || !Object.hasOwn(config.providers ?? {}, provider)) {
    return {
      ok: false,
      reason: `worker ${selector.workerIndex + 1} of team "${selector.comboId}" names provider "${provider}", which is not configured`,
    };
  }
  return {
    ok: true,
    route: {
      comboId: selector.comboId,
      workerIndex: selector.workerIndex,
      provider,
      model,
      ...(member.effort ? { effort: member.effort } : {}),
    },
  };
}

function workerAgent(comboId: string, member: OcxTeamMember, index: number): TeamWorkerAgent {
  return {
    name: teamWorkerAgentName(comboId, index),
    comboId,
    index,
    provider: member.provider.trim(),
    model: member.model.trim(),
    ...(member.effort ? { effort: member.effort } : {}),
  };
}

/** Worker agents of every team combo, in combo then worker order; a duplicate name keeps the first. */
export function teamWorkerAgents(config: { combos?: Record<string, OcxComboConfig> }): TeamWorkerAgent[] {
  const agents: TeamWorkerAgent[] = [];
  const seen = new Set<string>();
  for (const comboId of Object.keys(config.combos ?? {})) {
    const team = teamForComboId(config, comboId);
    if (!team) continue;
    team.workers.forEach((member, index) => {
      const agent = workerAgent(comboId, member, index);
      if (seen.has(agent.name)) {
        console.warn(`[teams] Skipped worker ${agent.name} for combo ${JSON.stringify(comboId)}: name collides with another team. Rename the combo to use a distinct slug.`);
        return;
      }
      seen.add(agent.name);
      agents.push(agent);
    });
  }
  return agents;
}

/** The planner section for one resolved team. Deterministic, so it keeps the prompt cache stable. */
export function teamPlannerInstructions(team: ResolvedTeam): string {
  const workers = team.workers.map((member, index) => {
    const agent = workerAgent(team.comboId, member, index);
    return `- ${agent.name}: ${agent.provider}/${agent.model}${agent.effort ? ` (effort ${agent.effort})` : ""}`;
  });
  const risky = team.gates.riskyPaths.length > 0
    ? [
      `4. Risky paths: ${team.gates.riskyPaths.join(", ")}. Give a task that touches them to`,
      `   ${teamWorkerAgentName(team.comboId, 0)} and review its diff yourself before you report it done.`,
      `   When the final diff still touches one of them, request a Gate 3 advisor review before done.`,
    ]
    : [];
  return [
    `${PLANNER_MARKER_PREFIX}${team.comboId} -->`,
    `# opencodex team "${team.comboId}"`,
    "",
    "You are the planner of this team. You read the code, split the job into tasks, dispatch them",
    "to the workers below, and verify the results. Write code yourself only for a change too small",
    "to brief (a few lines).",
    "",
    "Workers:",
    ...workers,
    "",
    "Dispatch: in Claude Code, call the Agent tool with subagent_type set to the worker name. In",
    "Codex, call spawn_agent with agent_type set to the worker name. If the client has no agent by",
    "that name, do the task yourself and say that the team agents are not installed.",
    "",
    "Rules:",
    "1. Before the first dispatch, write the agreed interfaces, names and data shapes to decisions.md",
    "   at the repository root, under 2,000 tokens. Only you edit it. Paste it into every brief.",
    "2. Each brief is self-contained: the files the task owns, what it must provide, and the checks",
    "   to run. Never give two parallel tasks the same file. Run at most 2 workers at a time.",
    "3. Run each task's checks yourself after the worker returns. Retry a failed task once with a",
    "   sharper brief, then report it as failed with the check output.",
    ...risky,
    "",
  ].join("\n");
}

/**
 * Append the planner section to a Responses-shaped body addressed to a team combo. Returns whether
 * the body changed. A body that already carries this team's section is left alone, and so is one
 * whose instructions are not a string.
 */
export function applyTeamPlannerInstructions(body: unknown, team: ResolvedTeam | null): boolean {
  if (!team || !body || typeof body !== "object" || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  const existing = record.instructions;
  if (existing !== undefined && existing !== null && typeof existing !== "string") return false;
  const current = typeof existing === "string" ? existing : "";
  if (current.includes(`${PLANNER_MARKER_PREFIX}${team.comboId} -->`)) return false;
  const section = teamPlannerInstructions(team);
  record.instructions = current.trim() ? `${current}\n\n${section}` : section;
  return true;
}
