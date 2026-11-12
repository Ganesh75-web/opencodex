# Fork side-by-side workspace

This directory holds the tooling that proves this repository (a fork of
`lidge-jun/opencodex`, working branch `teams/t0-fork-setup`) can build, pass
its checks, and run as a **second proxy next to production** — without
production ever noticing.

Production keeps running from the npm global install
(`@bitkyc08/opencodex` under nvm) on port 10100. Nothing in this directory
stops, restarts, or reconfigures it. A cutover to the fork, if it ever
happens, is a separate user-approved step.

## Contents

- `smoke-side.ps1` — Windows PowerShell 5.1 smoke test (see below).
- `t0-advisor.txt` — ticket-0 test evidence (385 pass / 1 fail on the
  first run; the single failure is `advisor-core-boundary` timing out
  under parallel load, re-checked below).
- `.gitignore` — keeps the large raw test-output file out of git.

## Running the smoke

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File fork\smoke-side.ps1
```

From the repository root. What it does:

1. Creates a fresh sandbox under `%TEMP%\ocx-fork-side` with its own
   `OPENCODEX_HOME`, `USERPROFILE`, `HOME`, `CODEX_HOME` and
   `CLAUDE_CONFIG_DIR`, so nothing under the real `~/.opencodex`,
   `~/.codex` or `~/.claude` is read or written. No `auth.json` or OAuth
   token is ever copied into the sandbox; inherited data-plane token env
   vars are cleared.
2. Writes a minimal config there — the port key is the top-level `port`
   in `config.json` (`src/config/schema/config-schema.ts`) — listening on
   **10130** (production is 10100/10120; neither is touched).
3. Starts the fork from source: `bun run src/cli/index.ts start --port 10130`.
4. Waits for `GET http://127.0.0.1:10130/healthz` to answer and checks the
   reported `version` matches `package.json` (currently 2.100.0).
5. Stops only the process tree it started (by the PID it launched) and
   exits 0. Any failure exits 1.

## Syncing from upstream

This fork tracks upstream `lidge-jun/opencodex` branch `dev`. To pick up
new upstream work:

```bash
git fetch upstream
git switch dev
git rebase upstream/dev
bun install && (cd gui && bun install)
bun run typecheck
```

Then rebase topic branches (`teams/t0-fork-setup` and friends) onto the
updated `dev`.

## Status

Production still runs from the npm install until a later, user-approved
cutover.
