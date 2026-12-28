/** Claude Desktop line-following shape (src/claude/desktop-line-follow.ts). */
export interface OcxClaudeDesktopLineFollow {
  /** false turns line following off. Default: on. */
  enabled?: boolean;
  /** Routes already seen; only a route outside this set counts as a new release. */
  known?: string[];
  /** Routes line following brought in, newest first; listed right after the family defaults. */
  promoted?: string[];
}
