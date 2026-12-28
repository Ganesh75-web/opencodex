# Claude Desktop Model Visibility

`claudeCode.desktopModelVisibility` chooses which rows the Claude Desktop 3P `inferenceModels`
list carries (#7702). It is parsed and applied in `src/claude/desktop-model-visibility.ts`.

The selection has two shapes. `include` lists only its `routes`, so a model discovered later stays
hidden until someone selects it. `exclude` lists everything except its `routes`, so a new model is
listed. Unset means every available model is listed, which is what installs did before the
setting existed. Routes are stored sorted and unique, capped at `MAX_DESKTOP_VISIBILITY_ROUTES`.

The selection is kept apart from three other settings:

- **The Desktop profile.** `claudeCode.desktopProfile` holds tier families, aliases and family
  defaults. A hidden model keeps its assignment and alias, so showing it again restores the same
  Desktop id. Profile saves never rewrite the selection, and the selection never rewrites the
  profile.
- **Provider-wide visibility.** `disabledModels` and provider model lists still decide what is
  available at all. The selection can only narrow what Desktop lists from that set.
- **Other clients.** The static and hybrid Desktop writers and the first-party picker catalog loader (`loadPickerRoutesFromCatalog` in `src/server/index/claude-intercept-lifecycle.ts`) read the selection. Codex and `/v1/models` discovery are unchanged. Discovery-only mode emits no static list, so the
  selection does not apply to it.

## Where it applies

`generateDesktop3pModels` builds the full list and the alias registry first, then filters only
the emitted rows by route. Every writer gets the selection through `desktop3pModelOptions(claudeCode)`:
the local gateway writer (`writeDesktop3pConfig`, which reads the latest config under its locks),
catalog-driven refreshes, and the hub's `wantsDesktopConfig` export, which connected clients
write verbatim. The decode registry keeps hidden routes, so a running Desktop session that still
sends a just-hidden alias keeps routing.

`src/server/index/serve-options.ts` checks whether the shared discovery inputs are still current.
`src/server/index/anthropic-model-listing.ts` renders the Desktop snapshot and Anthropic listings,
and installs Desktop aliases only while those inputs are current.
When discovery is superseded or uses a detached policy projection, the Desktop config endpoint
returns HTTP 503 with `desktop_snapshot_busy` and `Retry-After: 1`. Connected apply leaves the
current profile byte-identical.
Anthropic discovery with Desktop IDs still returns the visible rows whose IDs resolve to the same
routes through the installed registry. `tests/server/server-new-model-policy-arrival.test.ts`
covers cold and warm retries, alias registry isolation, and entitlement withdrawal.

When a hidden row was a family default, the first remaining member of that family takes the role.
Defaults are moved back to the front, which keeps the order `renderDesktopProfile` writes. A
selection that would leave the list empty writes the full list and logs a warning, because Desktop
with an empty static list has no usable picker. The management API refuses to save such a selection.

## Persistence and the dashboard

`PUT /api/claude-desktop` (`src/server/management/agent-settings-routes.ts`) accepts `visibility`
alongside `profile`. An absent field keeps the
stored selection, `null` clears it, and an object replaces it. The selection is written in the
same field-scoped config mutation as the profile. A supplied replacement or clear compares the
selection again inside that mutation; a concurrent visibility edit during discovery returns 409.
An omitted selection preserves the latest persisted value. `GET /api/claude-desktop` (`buildClaudeDesktopState` in
`src/server/management/shared.ts`) returns the selection,
a per-model `visible` flag, and `listed`, the rows the next apply writes. `GET
/api/claude-desktop/status` returns `appliedModels`, the selected profile's on-disk names and labels,
read through the verified library reader. This nullable list does not prove which models the
Desktop process has loaded; a restart or managed policy can affect that. The dashboard derives its selected, available and applied
counts and its added/removed preview from these fields. `listed` includes the writer's full-list
fallback when every selected model is unavailable, without changing the saved selection or default.
When the saved selection differs from the applied list, the status bar reports a pending apply even
while a newer draft has unsaved edits.

A malformed hand-edited selection fails config validation at
`claudeCode.desktopModelVisibility`. Salvage drops that one field, so the rest of the config loads.

## Line following

An `include` selection keeps up with new model releases through `claudeCode.desktopLineFollow`
(`src/claude/desktop-line-follow.ts`). A line is a route with its version taken out:
the native `gpt-6.2-astra` and `gpt-6.3-astra` routes are both line `native/gpt-*-astra`, and
`anthropic/claude-opus-5-5` is `anthropic/claude-opus-*`. Dot and dash versions are read; a name
with a date, a second number, or no name before the version has no line, and `combo/*` never
follows. `glm-5.3-flash` is its own line, apart from `glm-5.3`.

The state holds `known`, every route already seen, and `promoted`, the routes following brought in.
A route outside `known` that is newer than every shown version of a shown line replaces all of
them; the newest of several new releases wins. A new line that was never shown stays hidden, and a
newer route that was already known stays hidden too, so removing a model by hand sticks. Absent
state is on with no baseline: the first pass records every available route as `known` and changes
nothing visible, so upgrading an install never reshuffles its picker. `enabled: false` turns it
off. Exclude mode and an unset selection are left alone. `known` is capped at
`MAX_DESKTOP_VISIBILITY_ROUTES`, forgetting routes no longer offered first.

`followDesktopLinesAfterCatalogChange` (`src/server/desktop-line-follow-sync.ts`) runs from the
catalog auto-refresh's client fan-out in `src/server/background-lifecycle.ts`, after a tick
committed a changed model set and before `syncEnabledClientIntegrations` snapshots config. The
same path also runs once a minute after the process loops start, and re-applies clients only
when a line moved. Without that run the baseline would be recorded by the very tick that brought
the release, absorbing it, and a release that landed while the proxy was stopped would never
count as new. The timer is unref'd and cleared with the loops. It
computes the same candidates the writer lists (`desktopVisibleNativeSlugs` plus
`filterCatalogVisibleModels`) and commits the plan in one `mutatePersistedConfig`, judged against
the config being committed. The Desktop writer then reads the followed selection from disk in the
same tick. Every import is dynamic and a failure leaves the selection unchanged; the log line
carries a count only.

`desktop3pModelOptions` passes `promoted` to `filterDesktopModelsByVisibility`, which lists those
rows right after the family defaults, in order, and leaves every other row in place. A promoted
route that is hidden or is a family default does not move. With following off, `promoted` is
ignored. A malformed hand-edited state fails validation at `claudeCode.desktopLineFollow`; salvage
drops that field, and the next pass records a fresh baseline.

## Codex and Claude Code CLI visibility (#9848)

`src/config/client-model-visibility.ts` shares the `{ mode: "include" | "exclude", routes: string[] }`
contract across three client-scoped listing selectors, all evaluated strictly after global
`providers.<name>.disabled`, `disabledModels`, and `providers.<name>.selectedModels`:

- **`codexModelVisibility`** (top-level): narrows routed models projected into the Codex catalog
  and most-used picker snapshot via `filterCodexCatalogVisibleModels` (`src/codex/convergence.ts`,
  `src/codex/catalog/retained-sync.ts`). Global `filterCatalogVisibleModels`, native Codex OpenAI
  rows, and Claude Code/Desktop discovery stay unchanged. Malformed candidate writes are rejected
  by `codexModelVisibilityConfigError` (`src/config/diagnostics.ts`); malformed disk values degrade
  to unset with a warning (`src/config/load-degrade.ts`).
- **`claudeCode.cliModelVisibility`**: narrows Claude Code CLI model discovery
  (`GET /v1/models?ids=cli` or `claude-code/*` User-Agent in
  `src/server/index/anthropic-model-listing.ts`) and `GET /api/claude-code` (`forceAvailable`,
  `available`, `aliases` in `src/server/management/agent-settings-routes.ts`, editable through
  `PUT /api/claude-code` via `src/server/management/claude-code-settings-patch.ts`). Native OpenAI
  entries match as `native/<slug>` and routed/combo entries match raw or Codex-encoded
  `provider/model` slugs. `buildDesktop3pRegistry` still installs every globally visible route so
  active sessions and `modelMap` targets continue routing, and Desktop 3P (`wantsDesktopConfig` /
  `?ids=desktop`) stays governed exclusively by `claudeCode.desktopModelVisibility`. A malformed
  hand-edited `claudeCode.cliModelVisibility` fails candidate validation and is salvaged alone on
  load (`src/config/salvage.ts`).

Tests: `tests/claude-integration/claude-desktop-model-visibility.test.ts`,
`tests/claude-integration/claude-desktop-line-follow.test.ts`,
`tests/claude-integration/client-model-visibility.test.ts`,
`gui/tests/claude-desktop-visibility.test.ts`, and `gui/tests/claude-desktop-visibility-card.test.tsx`.
