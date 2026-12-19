/** Claude Desktop profile, model selection and line-following shapes (moved from ./config). */

/** `include`: only `routes` (new models hidden). `exclude`: all but `routes` (new models listed). */
export interface OcxClaudeDesktopModelVisibility {
  mode: "include" | "exclude";
  routes: string[];
}

export interface OcxClaudeDesktopLineFollow {
  /** false turns line following off. Default: on. */
  enabled?: boolean;
  /** Routes already seen; only a route outside this set counts as a new release. */
  known?: string[];
  /** Routes line following brought in, newest first; listed right after the family defaults. */
  promoted?: string[];
}

export type OcxClaudeDesktopFamily = "opus" | "fable" | "sonnet" | "haiku";

export interface OcxClaudeDesktopAssignment {
  family: OcxClaudeDesktopFamily;
  alias: string;
}

export interface OcxClaudeDesktopProfile {
  version: 1;
  assignments: Record<string, OcxClaudeDesktopAssignment>;
  defaults: Record<OcxClaudeDesktopFamily, string | null>;
  /** SHA-256 fingerprint of the last successfully applied 3P config content. */
  appliedFingerprint?: string;
  /** ISO timestamp of the last successful apply. */
  appliedAt?: string;
}
