/**
 * Claude Desktop line following: the include-mode picker keeps up with new model releases.
 *
 * A model line is a route with its version taken out (`native/gpt-6.2-astra` and
 * `native/gpt-6.3-astra` are both `native/gpt-*-astra`). When a route the picker has never seen
 * before is a newer version of a line the operator shows, it replaces every shown version of that
 * line and is promoted to the top of the list. The operator's own selection is the budget signal:
 * a line that was never shown never appears, and a model that was already known when the
 * selection was made is left alone, so removing a newer model by hand sticks.
 *
 * Persisted as `claudeCode.desktopLineFollow`. Absent means on with no baseline yet: the first
 * plan records every available route as known and changes nothing visible. `enabled: false` turns
 * it off. Exclude mode already lists new models, and an unset selection lists everything, so
 * both are left alone. Pure: the server owns the catalog read and the config write.
 */
import type { OcxClaudeDesktopLineFollow } from "../types";
import { MAX_DESKTOP_VISIBILITY_ROUTES, type DesktopModelVisibility } from "./desktop-model-visibility";

export type DesktopLineFollow = OcxClaudeDesktopLineFollow;

export interface DesktopModelLine {
  /** Provider-qualified route with the version replaced by `*`. */
  line: string;
  version: number[];
}

export interface DesktopLineUpgrade {
  route: string;
  replaced: string[];
}

export interface DesktopLineFollowPlan {
  /** Present only when the shown routes change. */
  visibility?: DesktopModelVisibility;
  follow: DesktopLineFollow;
  upgrades: DesktopLineUpgrade[];
}

/** Combos name an operator-built mix; their digits are not a release version. */
const UNFOLLOWED_PROVIDERS = new Set(["combo"]);
const VERSION_PART = /^\d{1,3}(?:\.\d{1,3})*$/;
const DASH_VERSION_CONTINUATION = /^\d{1,2}$/;
/** Dated snapshot ids (`claude-opus-4-5-20251101`) pin one build; they never follow. */
const DATE_PART = /^\d{6,}$/;
const NUMERIC_PART = /^\d+(?:\.\d+)*$/;

/**
 * The line and version a route belongs to, or null when its name carries no unambiguous version.
 * Dot versions (`glm-5.3`) and dash versions (`claude-opus-5-5`) are both read; a name with a
 * second number, a date, or no name before the version is not followed.
 */
export function parseDesktopModelLine(route: string): DesktopModelLine | null {
  const slash = route.indexOf("/");
  if (slash <= 0 || slash === route.length - 1) return null;
  const provider = route.slice(0, slash);
  if (UNFOLLOWED_PROVIDERS.has(provider)) return null;
  const parts = route.slice(slash + 1).split("-");
  if (parts.some(part => DATE_PART.test(part))) return null;
  const start = parts.findIndex(part => VERSION_PART.test(part));
  if (start <= 0) return null;
  const version = parts[start]!.split(".").map(Number);
  let end = start + 1;
  if (!parts[start]!.includes(".")) {
    while (end < parts.length && DASH_VERSION_CONTINUATION.test(parts[end]!)) version.push(Number(parts[end++]));
  }
  if (parts.slice(end).some(part => NUMERIC_PART.test(part))) return null;
  return { line: `${provider}/${[...parts.slice(0, start), "*", ...parts.slice(end)].join("-")}`, version };
}

/** Numeric comparison; a missing part counts as zero (`5` equals `5.0`). */
export function compareModelVersions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function isRouteList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_DESKTOP_VISIBILITY_ROUTES && value.every(route =>
    typeof route === "string" && route.includes("/") && !/\s/.test(route) && !route.startsWith("/") && !route.endsWith("/"));
}

export function parseDesktopLineFollow(value: unknown): DesktopLineFollow {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("desktopLineFollow: must be an object");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "enabled" && key !== "known" && key !== "promoted") throw new Error(`desktopLineFollow: unknown field "${key}"`);
  }
  if (record.enabled !== undefined && typeof record.enabled !== "boolean") throw new Error("desktopLineFollow.enabled: must be a boolean");
  for (const key of ["known", "promoted"] as const) {
    if (record[key] !== undefined && !isRouteList(record[key])) {
      throw new Error(`desktopLineFollow.${key}: must be at most ${MAX_DESKTOP_VISIBILITY_ROUTES} provider/model strings`);
    }
  }
  return {
    ...(record.enabled !== undefined ? { enabled: record.enabled as boolean } : {}),
    ...(record.known !== undefined ? { known: [...new Set(record.known as string[])].sort() } : {}),
    ...(record.promoted !== undefined ? { promoted: [...new Set(record.promoted as string[])] } : {}),
  };
}

/** The persisted state, or undefined when unset or unreadable (unreadable starts a new baseline). */
export function readDesktopLineFollow(claudeCode: { desktopLineFollow?: unknown } | undefined): DesktopLineFollow | undefined {
  if (claudeCode?.desktopLineFollow === undefined) return undefined;
  try {
    return parseDesktopLineFollow(claudeCode.desktopLineFollow);
  } catch {
    return undefined;
  }
}

/** Known routes stay bounded: past the cap, routes no longer offered are forgotten first. */
function boundedKnown(known: readonly string[], available: readonly string[]): string[] {
  const merged = [...new Set([...known, ...available])].sort();
  if (merged.length <= MAX_DESKTOP_VISIBILITY_ROUTES) return merged;
  const offered = new Set(available);
  return merged.filter(route => offered.has(route)).slice(0, MAX_DESKTOP_VISIBILITY_ROUTES);
}

/**
 * What following the shown lines changes, given every route Desktop could list right now.
 * Null when there is nothing to persist.
 */
export function planDesktopLineFollow(input: {
  visibility: DesktopModelVisibility | undefined;
  follow: DesktopLineFollow | undefined;
  routes: readonly string[];
}): DesktopLineFollowPlan | null {
  const { visibility, follow } = input;
  if (follow?.enabled === false || visibility?.mode !== "include") return null;
  const available = [...new Set(input.routes)].sort();
  const enabled = follow?.enabled !== undefined ? { enabled: follow.enabled } : {};
  if (follow?.known === undefined) {
    return { follow: { ...enabled, known: boundedKnown([], available), ...(follow?.promoted ? { promoted: follow.promoted } : {}) }, upgrades: [] };
  }
  const known = new Set(follow.known);
  const fresh = available.filter(route => !known.has(route));
  if (fresh.length === 0) return null;

  const shown = new Map<string, Array<{ route: string; version: number[] }>>();
  for (const route of visibility.routes) {
    const parsed = parseDesktopModelLine(route);
    if (!parsed) continue;
    const members = shown.get(parsed.line) ?? [];
    members.push({ route, version: parsed.version });
    shown.set(parsed.line, members);
  }
  const newest = new Map<string, { route: string; version: number[] }>();
  for (const route of fresh) {
    const parsed = parseDesktopModelLine(route);
    if (!parsed || !shown.has(parsed.line)) continue;
    const current = newest.get(parsed.line);
    if (!current || compareModelVersions(parsed.version, current.version) > 0) newest.set(parsed.line, { route, version: parsed.version });
  }

  const next = new Set(visibility.routes);
  const upgrades: DesktopLineUpgrade[] = [];
  for (const [line, candidate] of [...newest].sort(([a], [b]) => a.localeCompare(b))) {
    const members = shown.get(line)!;
    if (!members.every(member => compareModelVersions(candidate.version, member.version) > 0)) continue;
    for (const member of members) next.delete(member.route);
    next.add(candidate.route);
    upgrades.push({ route: candidate.route, replaced: members.map(member => member.route).sort() });
  }

  const promoted = [...new Set([...upgrades.map(upgrade => upgrade.route), ...(follow.promoted ?? [])])].filter(route => next.has(route));
  return {
    ...(upgrades.length > 0 ? { visibility: { mode: "include" as const, routes: [...next].sort() } } : {}),
    follow: { ...enabled, known: boundedKnown(follow.known, available), ...(promoted.length > 0 ? { promoted } : {}) },
    upgrades,
  };
}
