/**
 * Codex agent roles for team workers (ocx Teams, ticket 2).
 *
 * Each worker of a team combo gets $CODEX_HOME/agents/<ocx-team-...>.toml, so the planner can
 * dispatch it with spawn_agent(agent_type = <name>). The first line of every file this module
 * writes is TEAM_ROLE_MARKER. Only files that carry the marker and the ocx-team- prefix are
 * rewritten or removed; a user's own role is never touched, even under a team agent's name.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { TEAM_AGENT_PREFIX, teamWorkerAgents, teamWorkerRouteModelId, type TeamWorkerAgent } from "../combos/team-agents";
import { atomicWriteFileNoFollowUnclaimed } from "../config/atomic-write";
import { assertNotRealCodexHomeUnderTest } from "../lib/test-home-guard";
import { isDeclaredReasoningEffort } from "../reasoning-effort";
import type { OcxComboConfig } from "../types";
import { resolveCodexHomeDir } from "./home";
import { encodeBasicString, findInvalidCharacter } from "./prompt-layers/encoding";
import { siblingOfLivePort } from "./sibling-start";

export const TEAM_ROLE_MARKER = "# generated-by: opencodex team roles. Edit the team combo instead; this file is rewritten.";

const WORKER_INSTRUCTIONS = [
  "You are a worker on an opencodex team. The planner gives you one self-contained task.",
  "Edit only the files the brief says the task owns. Follow decisions.md when the brief includes it.",
  "Run the checks the brief names. Report what you changed, the check output, and anything you could not finish.",
].join("\n");

export interface TeamRoleSyncResult {
  written: string[];
  removed: string[];
}

function safeValue(value: string): boolean {
  return value.length > 0 && !value.includes("\n") && findInvalidCharacter(value) === null;
}

/** The TOML for one worker role, or null when its provider or model cannot be written safely. */
export function renderTeamRole(agent: TeamWorkerAgent): string | null {
  if (!safeValue(agent.provider) || !safeValue(agent.model)) return null;
  const model = agent.provider + "/" + agent.model;
  // The role pins the ingress worker-route selector, never the concrete provider/model: a real
  // spawn_agent request is separate from the planner turn and carries no teamComboId, so the
  // selector IS the worker's identity (resolved at ingress; the concrete model stays in the
  // description so a human reading the file still sees what the worker runs on).
  const routeModel = teamWorkerRouteModelId(agent.comboId, agent.index);
  const description = "Worker " + (agent.index + 1) + " of opencodex team \"" + agent.comboId + "\" (" + model
    + "). The team planner dispatches tasks to it.";
  return [
    TEAM_ROLE_MARKER,
    "name = " + encodeBasicString(agent.name),
    "description = " + encodeBasicString(description),
    "model = " + encodeBasicString(routeModel),
    ...(agent.effort && isDeclaredReasoningEffort(agent.effort)
      ? ["model_reasoning_effort = " + encodeBasicString(agent.effort)]
      : []),
    "developer_instructions = " + encodeBasicString(WORKER_INSTRUCTIONS),
    "",
  ].join("\n");
}

function isOwnedTeamRole(path: string): boolean {
  try {
    if (!lstatSync(path).isFile()) return false;
    return readFileSync(path, "utf8").startsWith(TEAM_ROLE_MARKER);
  } catch {
    return false;
  }
}

/**
 * Write a role for every team worker and remove generated team roles whose worker is gone.
 * Safe to call on every start and every combo save: unchanged files are not rewritten.
 */
export function syncCodexTeamRoles(
  config: { combos?: Record<string, OcxComboConfig> },
  codexHome: string = resolveCodexHomeDir(),
): TeamRoleSyncResult {
  assertNotRealCodexHomeUnderTest(codexHome);
  const dir = join(codexHome, "agents");
  const wanted = new Map<string, string>();
  for (const agent of teamWorkerAgents(config)) {
    const content = renderTeamRole(agent);
    if (content !== null) wanted.set(agent.name + ".toml", content);
  }
  const result: TeamRoleSyncResult = { written: [], removed: [] };
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (!file.startsWith(TEAM_AGENT_PREFIX) || !file.endsWith(".toml") || wanted.has(file)) continue;
      const path = join(dir, file);
      if (!isOwnedTeamRole(path)) continue;
      unlinkSync(path);
      result.removed.push(file);
    }
  }
  if (wanted.size === 0) return result;
  mkdirSync(dir, { recursive: true });
  for (const [file, content] of wanted) {
    const path = join(dir, file);
    if (existsSync(path)) {
      if (!isOwnedTeamRole(path)) continue;
      if (readFileSync(path, "utf8") === content) continue;
    }
    atomicWriteFileNoFollowUnclaimed(path, content);
    result.written.push(file);
  }
  return result;
}

/**
 * Best-effort wrapper for start-up and save paths: a role write failure never fails the caller.
 * A sibling instance shares CODEX_HOME with the live owner, so it leaves the roles alone.
 */
export function syncCodexTeamRolesBestEffort(config: { combos?: Record<string, OcxComboConfig> }): void {
  if (siblingOfLivePort() !== null) return;
  try {
    syncCodexTeamRoles(config);
  } catch { /* best-effort */ }
}

