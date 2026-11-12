/**
 * Pure view-model helpers for the combo team editor: read a combo's `team` block into
 * an editable draft, write it back sparsely, validate with the same bounds as the
 * server, and split the model catalog into Latest and Legacy per family.
 * No network, no React.
 */

import type { ComboEffort } from "./combo-workspace-data";

/*
 * Bounds mirrored from src/combos/team.ts. That module is not browser-safe to import
 * here — it reaches node:crypto/node:fs through ../reasoning-effort — so the values
 * are mirrored and kept honest by gui/tests/combo-team-data.test.ts, which imports
 * the real module under Bun and compares.
 */
export const TEAM_MIN_WORKERS = 1;
export const TEAM_MAX_WORKERS = 8;
export const TEAM_MAX_ADVISORS = 3;
export const TEAM_DEFAULT_GATE_MODE = "both";
export const TEAM_DEFAULT_MAX_ADVISOR_CALLS = 3;
export const TEAM_MAX_ADVISOR_CALLS = 10;
export const TEAM_MAX_RISKY_PATHS = 32;
export const TEAM_MAX_RISKY_PATH_CHARS = 200;

export type TeamGateMode = "both" | "first-approve";
export const TEAM_GATE_MODES: readonly TeamGateMode[] = ["both", "first-approve"];

/** Wire shape of OcxTeamConfig (src/types/config.ts); the server validates it again. */
export interface TeamMemberConfig {
  provider: string;
  model: string;
  effort?: ComboEffort;
}

export interface TeamGatesConfig {
  mode?: TeamGateMode;
  maxAdvisorCalls?: number;
  riskyPaths?: string[];
}

export interface TeamConfig {
  workers: TeamMemberConfig[];
  advisors?: TeamMemberConfig[];
  gates?: TeamGatesConfig;
}

/** Editable member row; clientKey is a UI-only stable React key, never sent. */
export interface TeamMemberDraft {
  provider: string;
  model: string;
  effort: ComboEffort | null;
  clientKey: string;
}

/** Gates as edited: risky paths live in a one-path-per-line textarea. */
export interface TeamGatesDraft {
  mode: TeamGateMode;
  maxAdvisorCalls: number;
  riskyPathsText: string;
}

export interface TeamDraft {
  workers: TeamMemberDraft[];
  advisors: TeamMemberDraft[];
  gates: TeamGatesDraft;
}

/** Validation issues keyed for inline display; codes reuse the cws.err.* catalog. */
export type TeamDraftErrorCode =
  | "teamWorkersRange"
  | "teamAdvisorsRange"
  | "teamMemberIncomplete"
  | "teamMemberProvider"
  | "teamAdvisorCalls"
  | "teamRiskyPathsMax"
  | "teamRiskyPathLine";

export interface TeamDraftIssue {
  code: TeamDraftErrorCode;
  scope: "workers" | "advisors" | "gates";
  /** Index into the scope's member list for member-level issues. */
  index?: number;
}

let teamMemberKeySeq = 0;

export function newMemberKey(): string {
  return `tm-${++teamMemberKeySeq}`;
}

function isEffort(value: unknown): value is ComboEffort {
  return typeof value === "string"
    && ["low", "medium", "high", "xhigh", "max", "ultra"].includes(value);
}

function parseMembers(raw: unknown): TeamMemberConfig[] | null {
  if (!Array.isArray(raw)) return null;
  const members: TeamMemberConfig[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const row = entry as Record<string, unknown>;
    const provider = typeof row.provider === "string" ? row.provider.trim() : "";
    const model = typeof row.model === "string" ? row.model.trim() : "";
    if (!provider || !model) return null;
    members.push({
      provider,
      model,
      ...(isEffort(row.effort) ? { effort: row.effort } : {}),
    });
  }
  return members;
}

/**
 * Read a GET /api/combos row's team block, or null when the row has no usable team.
 * The server validates on save, so anything malformed is treated as absent rather
 * than crashing the workspace.
 */
export function parseTeamBlock(raw: unknown): TeamConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const workers = parseMembers(row.workers);
  if (workers === null) return null;
  // Advisors are optional on the wire; only a present-but-malformed block is unusable.
  const advisors = row.advisors === undefined ? [] : parseMembers(row.advisors);
  if (advisors === null) return null;
  const gatesRaw = row.gates;
  let gates: TeamGatesConfig | undefined;
  if (gatesRaw && typeof gatesRaw === "object" && !Array.isArray(gatesRaw)) {
    const g = gatesRaw as Record<string, unknown>;
    const mode = g.mode === "first-approve" ? "first-approve" as const
      : g.mode === "both" ? "both" as const : undefined;
    const maxAdvisorCalls = typeof g.maxAdvisorCalls === "number" && Number.isInteger(g.maxAdvisorCalls)
      ? g.maxAdvisorCalls : undefined;
    const riskyPaths = Array.isArray(g.riskyPaths)
      ? g.riskyPaths.filter((path): path is string => typeof path === "string" && !!path.trim())
      : undefined;
    gates = {
      ...(mode !== undefined ? { mode } : {}),
      ...(maxAdvisorCalls !== undefined ? { maxAdvisorCalls } : {}),
      ...(riskyPaths !== undefined && riskyPaths.length > 0 ? { riskyPaths } : {}),
    };
    if (Object.keys(gates).length === 0) gates = undefined;
  }
  return {
    workers,
    ...(advisors !== null && advisors.length > 0 ? { advisors } : {}),
    ...(gates !== undefined ? { gates } : {}),
  };
}

function memberDraft(config: TeamMemberConfig): TeamMemberDraft {
  return {
    provider: config.provider,
    model: config.model,
    effort: config.effort ?? null,
    clientKey: newMemberKey(),
  };
}

/** Read the wire config into the editable draft. */
export function teamDraftFromConfig(team: TeamConfig): TeamDraft {
  const gates = team.gates ?? {};
  return {
    workers: team.workers.map(memberDraft),
    advisors: (team.advisors ?? []).map(memberDraft),
    gates: {
      mode: gates.mode ?? TEAM_DEFAULT_GATE_MODE,
      maxAdvisorCalls: gates.maxAdvisorCalls ?? TEAM_DEFAULT_MAX_ADVISOR_CALLS,
      riskyPathsText: (gates.riskyPaths ?? []).join("\n"),
    },
  };
}

/** Seed a new team from the combo's single target: the planner model becomes worker 1. */
export function seedTeamDraft(planner: { provider: string; model: string }): TeamDraft {
  return {
    workers: [{
      provider: planner.provider.trim(),
      model: planner.model.trim(),
      effort: null,
      clientKey: newMemberKey(),
    }],
    advisors: [],
    gates: {
      mode: TEAM_DEFAULT_GATE_MODE,
      maxAdvisorCalls: TEAM_DEFAULT_MAX_ADVISOR_CALLS,
      riskyPathsText: "",
    },
  };
}

/** Non-empty trimmed lines of the risky-paths textarea. */
export function parseRiskyPaths(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Write the draft back to the sparse wire shape: empty advisors and gate defaults
 * are omitted entirely, and an unset effort stays unset.
 */
export function teamDraftToConfig(draft: TeamDraft): TeamConfig {
  const member = (row: TeamMemberDraft): TeamMemberConfig => ({
    provider: row.provider.trim(),
    model: row.model.trim(),
    ...(row.effort !== null ? { effort: row.effort } : {}),
  });
  const riskyPaths = parseRiskyPaths(draft.gates.riskyPathsText);
  const gates: TeamGatesConfig = {
    ...(draft.gates.mode !== TEAM_DEFAULT_GATE_MODE ? { mode: draft.gates.mode } : {}),
    ...(draft.gates.maxAdvisorCalls !== TEAM_DEFAULT_MAX_ADVISOR_CALLS
      ? { maxAdvisorCalls: draft.gates.maxAdvisorCalls }
      : {}),
    ...(riskyPaths.length > 0 ? { riskyPaths } : {}),
  };
  return {
    workers: draft.workers.map(member),
    ...(draft.advisors.length > 0 ? { advisors: draft.advisors.map(member) } : {}),
    ...(Object.keys(gates).length > 0 ? { gates } : {}),
  };
}

/** Equality through the sparse write-back, so cosmetic edits do not dirty the draft. */
export function teamDraftEquals(a: TeamConfig | null | undefined, b: TeamConfig | null | undefined): boolean {
  return teamWireKey(a) === teamWireKey(b);
}

/** Canonical comparison key: "absent", "cleared", or the sparse config JSON. */
export function teamWireKey(team: TeamConfig | null | undefined): string {
  if (team === undefined) return "absent";
  if (team === null) return "cleared";
  return JSON.stringify(teamDraftToConfig(teamDraftFromConfig(team)));
}

/**
 * Validate the draft with the same bounds as teamComboIssues in src/combos/team.ts.
 * Cross-field rules that need the whole combo (single planner target, failover
 * strategy) live in validateComboDraft, which sees both.
 */
export function teamDraftIssues(
  draft: TeamDraft,
  providers: Readonly<Record<string, unknown>>,
): TeamDraftIssue[] {
  const issues: TeamDraftIssue[] = [];
  if (draft.workers.length < TEAM_MIN_WORKERS || draft.workers.length > TEAM_MAX_WORKERS) {
    issues.push({ code: "teamWorkersRange", scope: "workers" });
  }
  if (draft.advisors.length > TEAM_MAX_ADVISORS) {
    issues.push({ code: "teamAdvisorsRange", scope: "advisors" });
  }
  const memberIssues = (scope: "workers" | "advisors", members: readonly TeamMemberDraft[]) => {
    members.forEach((row, index) => {
      const provider = row.provider.trim();
      if (!provider || !row.model.trim()) {
        issues.push({ code: "teamMemberIncomplete", scope, index });
      } else if (!Object.hasOwn(providers, provider)) {
        issues.push({ code: "teamMemberProvider", scope, index });
      }
    });
  };
  memberIssues("workers", draft.workers);
  memberIssues("advisors", draft.advisors);
  const calls = draft.gates.maxAdvisorCalls;
  if (!Number.isInteger(calls) || calls < 0 || calls > TEAM_MAX_ADVISOR_CALLS) {
    issues.push({ code: "teamAdvisorCalls", scope: "gates" });
  }
  const paths = parseRiskyPaths(draft.gates.riskyPathsText);
  if (paths.length > TEAM_MAX_RISKY_PATHS) {
    issues.push({ code: "teamRiskyPathsMax", scope: "gates" });
  }
  if (draft.gates.riskyPathsText.split("\n").some((line) => {
    const trimmed = line.trim();
    return trimmed.length > TEAM_MAX_RISKY_PATH_CHARS;
  })) {
    issues.push({ code: "teamRiskyPathLine", scope: "gates" });
  }
  return issues;
}

export type ModelRef = { provider: string; id: string };

/** A version segment starts with an optional `v` followed by a digit (5, 5.3, 4o). */
function isVersionSegment(segment: string): boolean {
  return /^v?\d/.test(segment);
}

/** Dot-separated numeric parts, compared numerically ("5.10" > "5.3"). */
function compareVersionSegments(a: string, b: string): number {
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i];
    const r = right[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const ln = /^\d+$/.test(l) ? Number(l) : null;
    const rn = /^\d+$/.test(r) ? Number(r) : null;
    if (ln !== null && rn !== null) {
      if (ln !== rn) return ln - rn;
    } else if (l !== r) {
      return l < r ? -1 : 1;
    }
  }
  return 0;
}

function compareVersionTuples(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const l = a[i];
    const r = b[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const compared = compareVersionSegments(l, r);
    if (compared !== 0) return compared;
  }
  return 0;
}

/**
 * Split a model id into its family and trailing version segments: the family is the
 * id minus the maximal suffix of version-like segments.
 * claude-opus-5-5 → ("claude-opus", ["5", "5"]); glm-5.3-flash → ("glm-5.3-flash", []).
 */
export function modelFamilyAndVersion(id: string): { family: string; version: readonly string[] } {
  const segments = id.split("-");
  let cut = segments.length;
  while (cut > 0 && isVersionSegment(segments[cut - 1]!)) cut--;
  return { family: segments.slice(0, cut).join("-"), version: segments.slice(cut) };
}

export interface ModelGenerations {
  latest: ModelRef[];
  legacy: ModelRef[];
}

/**
 * Group the catalog per provider: within one family (same provider + family key),
 * only the highest version is Latest — claude-opus-5-5 outranks claude-opus-5 —
 * while glm-5.3 and glm-5.3-flash are distinct families, each keeping its own
 * Latest entry. Single-member families are Latest by definition.
 */
export function groupModelsLatestLegacy(models: readonly ModelRef[]): ModelGenerations {
  const families = new Map<string, { best: ModelRef; version: readonly string[]; members: number }>();
  const seen = new Set<string>();
  for (const model of models) {
    if (!model.provider || !model.id) continue;
    const key = `${model.provider}/${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { family, version } = modelFamilyAndVersion(model.id);
    const familyKey = `${model.provider}/${family}`;
    const existing = families.get(familyKey);
    if (!existing) {
      families.set(familyKey, { best: model, version, members: 1 });
    } else {
      existing.members++;
      if (compareVersionTuples(version, existing.version) > 0) {
        families.set(familyKey, { best: model, version, members: existing.members });
      }
    }
  }
  const latestKeys = new Set<string>();
  for (const entry of families.values()) {
    latestKeys.add(`${entry.best.provider}/${entry.best.id}`);
  }
  const sortRef = (a: ModelRef, b: ModelRef) =>
    a.provider === b.provider ? a.id.localeCompare(b.id) : a.provider.localeCompare(b.provider);
  const all = [...seen].map((key) => {
    const slash = key.indexOf("/");
    return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
  }).sort(sortRef);
  return {
    latest: all.filter((model) => latestKeys.has(`${model.provider}/${model.id}`)),
    legacy: all.filter((model) => !latestKeys.has(`${model.provider}/${model.id}`)),
  };
}
