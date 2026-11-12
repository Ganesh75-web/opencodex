/**
 * Team advisor resolution (ocx Teams, ticket 3).
 *
 * A team combo replaces the single configured advisor with the team's advisor members: every
 * gate consults each member and spends ONE budget unit per gate. This module is pure
 * config-only resolution; src/advisor/runtime.ts owns dispatch, merging and the budget.
 */
import type { OcxConfig } from "../types";
import { teamForComboId } from "../combos/team";

/** One team advisor member as the consult loop needs it. */
export interface TeamAdvisorMember {
  provider: string;
  model: string;
  effort?: string;
}

/** The advisor-relevant slice of a resolved team. */
export interface TeamAdvisorPlan {
  comboId: string;
  advisors: TeamAdvisorMember[];
  mode: "both" | "first-approve";
  maxAdvisorCalls: number;
}

/**
 * Resolve the advisor members of team combo `teamComboId`, or null when the request names no
 * team, the combo is not a team, or the team declares no advisors. A null result keeps the
 * ordinary single-advisor path unchanged.
 */
export function resolveTeamAdvisorPlan(
  config: Pick<OcxConfig, "combos">,
  teamComboId: string | undefined,
): TeamAdvisorPlan | null {
  const trimmed = teamComboId?.trim();
  if (!trimmed) return null;
  const team = teamForComboId(config, trimmed);
  if (!team || team.advisors.length === 0) return null;
  return {
    comboId: team.comboId,
    advisors: team.advisors.map(member => ({
      provider: member.provider.trim(),
      model: member.model.trim(),
      ...(member.effort ? { effort: member.effort } : {}),
    })),
    mode: team.gates.mode,
    maxAdvisorCalls: team.gates.maxAdvisorCalls,
  };
}

/**
 * Conservative verdict parse for the "first-approve" gate mode: true only when the reply's
 * first non-empty line clearly STATES an approving verdict. Leading markdown decoration, an
 * optional "verdict:" label and quoting are stripped; what remains must START with an
 * unambiguous approve/ship/LGTM stem. Anything hesitant ("not ready", "approve after changes",
 * "request changes") parses as not-approve, so the gate keeps consulting the next advisor.
 */
export function advisorReplyApproves(reply: string): boolean {
  const line = reply
    .split(/\r?\n/)
    .map(part => part.trim())
    .find(part => part.length > 0);
  if (!line) return false;
  const stripped = line
    .replace(/^[#>\-*\u2013\u2014\s_*`]+/, "")
    .replace(/^verdict\s*[:\-]?\s*/i, "")
    .replace(/^[#>\-*\u2013\u2014\s_*`]+/, "")
    .toLowerCase();
  return /^(?:approves?|approved|ship(?:\s+it)?|lgtm|looks\s+good)\b/.test(stripped);
}
