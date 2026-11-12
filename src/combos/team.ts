import { isCodexReasoningEffort } from "../reasoning-effort";
import type { OcxComboConfig, OcxProviderConfig, OcxTeamGates, OcxTeamMember } from "../types";
import { resolveComboId } from "./identifiers";
import type { ComboValidationIssue } from "./types";

/** Team worker bounds; a team needs at least one worker and at most eight. */
export const TEAM_MIN_WORKERS = 1;
export const TEAM_MAX_WORKERS = 8;
/** Team advisor bounds; advisors are optional and capped at three. */
export const TEAM_MAX_ADVISORS = 3;
/** Gate defaults applied by `resolveTeam` when the operator omits them. */
export const TEAM_DEFAULT_GATE_MODE = "both" as const;
export const TEAM_DEFAULT_MAX_ADVISOR_CALLS = 3;
export const TEAM_MAX_ADVISOR_CALLS = 10;
export const TEAM_MAX_RISKY_PATHS = 32;
export const TEAM_MAX_RISKY_PATH_CHARS = 200;

const TEAM_MEMBER_KEYS = ["provider", "model", "effort"] as const;
const TEAM_GATE_KEYS = ["mode", "maxAdvisorCalls", "riskyPaths"] as const;
const TEAM_KEYS = ["workers", "advisors", "gates"] as const;

function teamMemberIssues(
  raw: unknown,
  path: Array<string | number>,
  providers: Record<string, OcxProviderConfig>,
): ComboValidationIssue[] {
  const issues: ComboValidationIssue[] = [];
  const label = path.join(".");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push({ path, message: `${label} must be an object` });
    return issues;
  }
  const member = raw as Record<string, unknown>;
  if (Object.keys(member).some(key => !(TEAM_MEMBER_KEYS as readonly string[]).includes(key))) {
    issues.push({ path, message: `${label} supports only provider, model, and effort` });
  }
  const provider = typeof member.provider === "string" ? member.provider.trim() : "";
  if (!provider) {
    issues.push({ path: [...path, "provider"], message: `${label}.provider is required` });
  } else if (!Object.hasOwn(providers, provider)) {
    issues.push({ path: [...path, "provider"], message: `${label}.provider "${provider}" is not configured` });
  }
  if (typeof member.model !== "string" || !member.model.trim()) {
    issues.push({ path: [...path, "model"], message: `${label}.model is required` });
  }
  if (member.effort !== undefined
    && (typeof member.effort !== "string" || !isCodexReasoningEffort(member.effort))) {
    issues.push({
      path: [...path, "effort"],
      message: `${label}.effort must be one of: low, medium, high, xhigh, max, ultra`,
    });
  }
  return issues;
}

function teamGatesIssues(raw: unknown): ComboValidationIssue[] {
  const issues: ComboValidationIssue[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push({ path: ["team", "gates"], message: "team.gates must be an object" });
    return issues;
  }
  const gates = raw as Record<string, unknown>;
  if (Object.keys(gates).some(key => !(TEAM_GATE_KEYS as readonly string[]).includes(key))) {
    issues.push({ path: ["team", "gates"], message: "team.gates supports only mode, maxAdvisorCalls, and riskyPaths" });
  }
  if (gates.mode !== undefined && gates.mode !== "both" && gates.mode !== "first-approve") {
    issues.push({ path: ["team", "gates", "mode"], message: 'team.gates.mode must be "both" or "first-approve"' });
  }
  if (gates.maxAdvisorCalls !== undefined
    && (typeof gates.maxAdvisorCalls !== "number" || !Number.isInteger(gates.maxAdvisorCalls)
      || gates.maxAdvisorCalls < 0 || gates.maxAdvisorCalls > TEAM_MAX_ADVISOR_CALLS)) {
    issues.push({
      path: ["team", "gates", "maxAdvisorCalls"],
      message: `team.gates.maxAdvisorCalls must be an integer from 0 to ${TEAM_MAX_ADVISOR_CALLS}`,
    });
  }
  if (gates.riskyPaths !== undefined) {
    if (!Array.isArray(gates.riskyPaths)) {
      issues.push({ path: ["team", "gates", "riskyPaths"], message: "team.gates.riskyPaths must be an array" });
    } else {
      if (gates.riskyPaths.length > TEAM_MAX_RISKY_PATHS) {
        issues.push({
          path: ["team", "gates", "riskyPaths"],
          message: `team.gates.riskyPaths must have at most ${TEAM_MAX_RISKY_PATHS} entries`,
        });
      }
      for (let i = 0; i < gates.riskyPaths.length; i++) {
        const entry = gates.riskyPaths[i];
        if (typeof entry !== "string" || !entry.trim() || entry.length > TEAM_MAX_RISKY_PATH_CHARS) {
          issues.push({
            path: ["team", "gates", "riskyPaths", i],
            message: `team.gates.riskyPaths[${i}] must be a non-empty string of at most ${TEAM_MAX_RISKY_PATH_CHARS} characters`,
          });
        }
      }
    }
  }
  return issues;
}

/**
 * Team-block validation for a raw combo body, called from `comboConfigIssues` in
 * `src/combos/types.ts`. `raw` is the combo object, already known to be a record; this
 * function reads only its `team`, `targets`, and `strategy` fields and never mutates input.
 */
export function teamComboIssues(
  raw: Record<string, unknown>,
  providers: Record<string, OcxProviderConfig>,
): ComboValidationIssue[] {
  const issues: ComboValidationIssue[] = [];
  const team = raw.team;
  if (team === undefined || team === null) return issues;
  if (!team || typeof team !== "object" || Array.isArray(team)) {
    issues.push({ path: ["team"], message: "team must be an object" });
    return issues;
  }
  const body = team as Record<string, unknown>;
  if (Object.keys(body).some(key => !(TEAM_KEYS as readonly string[]).includes(key))) {
    issues.push({ path: ["team"], message: "team supports only workers, advisors, and gates" });
  }
  // The planner is the combo's single target, so a team combo must keep exactly one.
  if (Array.isArray(raw.targets) && raw.targets.length !== 1) {
    issues.push({ path: ["targets"], message: "a team combo must have exactly one target (the planner)" });
  }
  if (raw.strategy !== undefined && raw.strategy !== "failover") {
    issues.push({ path: ["strategy"], message: 'a team combo strategy must be omitted or "failover"' });
  }
  if (!Array.isArray(body.workers) || body.workers.length < TEAM_MIN_WORKERS || body.workers.length > TEAM_MAX_WORKERS) {
    issues.push({
      path: ["team", "workers"],
      message: `team.workers must be an array of ${TEAM_MIN_WORKERS} to ${TEAM_MAX_WORKERS} members`,
    });
  } else {
    for (let i = 0; i < body.workers.length; i++) {
      issues.push(...teamMemberIssues(body.workers[i], ["team", "workers", i], providers));
    }
  }
  if (body.advisors !== undefined) {
    if (!Array.isArray(body.advisors) || body.advisors.length > TEAM_MAX_ADVISORS) {
      issues.push({
        path: ["team", "advisors"],
        message: `team.advisors must be an array of at most ${TEAM_MAX_ADVISORS} members`,
      });
    } else {
      for (let i = 0; i < body.advisors.length; i++) {
        issues.push(...teamMemberIssues(body.advisors[i], ["team", "advisors", i], providers));
      }
    }
  }
  if (body.gates !== undefined) {
    issues.push(...teamGatesIssues(body.gates));
  }
  return issues;
}

/** Resolved gate settings with defaults filled. */
export interface ResolvedTeamGates extends Required<Omit<OcxTeamGates, "riskyPaths">> {
  riskyPaths: string[];
}

/** A resolved team: the planner target plus normalized members and gate defaults. */
export interface ResolvedTeam {
  comboId: string;
  planner: { provider: string; model: string };
  workers: OcxTeamMember[];
  advisors: OcxTeamMember[];
  gates: ResolvedTeamGates;
}

/** Whether a stored combo carries the team block. */
export function isTeamCombo(combo: Pick<OcxComboConfig, "team">): boolean {
  return !!combo.team && typeof combo.team === "object";
}

/**
 * Resolve a client-requested model id to its team definition, or null when the id is not a
 * configured team combo. Accepts both the canonical `combo/<id>` form and the combo alias,
 * through the same `resolveComboId` the router uses.
 */
export function resolveTeam(
  config: { combos?: Record<string, OcxComboConfig> },
  modelId: string,
): ResolvedTeam | null {
  const comboId = resolveComboId(config, modelId);
  if (!comboId) return null;
  return teamForComboId(config, comboId);
}

/** The team of a stored combo by its id, or null when that combo has no team block. */
export function teamForComboId(
  config: { combos?: Record<string, OcxComboConfig> },
  comboId: string,
): ResolvedTeam | null {
  if (!Object.hasOwn(config.combos ?? {}, comboId)) return null;
  const combo = config.combos?.[comboId];
  if (!combo?.team || !Array.isArray(combo.team.workers) || !combo.targets?.[0]) return null;
  const planner = combo.targets[0]!;
  const gates = combo.team.gates ?? {};
  return {
    comboId,
    planner: { provider: planner.provider.trim(), model: planner.model.trim() },
    workers: combo.team.workers,
    advisors: combo.team.advisors ?? [],
    gates: {
      mode: gates.mode ?? TEAM_DEFAULT_GATE_MODE,
      maxAdvisorCalls: gates.maxAdvisorCalls ?? TEAM_DEFAULT_MAX_ADVISOR_CALLS,
      riskyPaths: [...(gates.riskyPaths ?? [])],
    },
  };
}

function normalizeTeamPath(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");
}

function teamPathTouches(path: string, normalizedPattern: string): boolean {
  const normalizedPath = normalizeTeamPath(path);
  const prefix = normalizedPattern.endsWith("/") ? normalizedPattern : `${normalizedPattern}/`;
  return normalizedPath === normalizedPattern.replace(/\/$/, "")
    || normalizedPath.startsWith(prefix)
    || normalizedPath.includes(`/${prefix}`);
}

/**
 * Which risky-path patterns a diff's changed paths touch, in riskyPaths order. Matching works
 * on normalized forward-slash paths at SEGMENT boundaries: "auth/" matches "src/auth/x.ts" and
 * "auth/y.ts" but never "oauth/z.ts"; a bare "auth" behaves as the "auth/" directory; an exact
 * file path matches itself and anything beneath it. Windows separators are normalized first.
 */
export function riskyPathsTouched(changedPaths: string[], riskyPaths: string[]): string[] {
  const touched: string[] = [];
  for (const pattern of riskyPaths) {
    const normalized = normalizeTeamPath(pattern);
    if (!normalized || touched.includes(pattern)) continue;
    if (changedPaths.some(path => teamPathTouches(path, normalized))) touched.push(pattern);
  }
  return touched;
}
