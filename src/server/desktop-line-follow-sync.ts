/**
 * Server half of Claude Desktop line following (src/claude/desktop-line-follow.ts).
 *
 * Runs after the catalog auto-refresh committed a changed model set and before that tick's client
 * fan-out rewrites the Desktop profile, so the writer — which reads the selection from config on
 * disk — picks up the followed lines in the same pass. Optional and off the request path: every
 * import is dynamic, and a failure leaves the selection as it was.
 */
import type { OcxConfig } from "../types";
import type { CatalogModel } from "../codex/catalog/parsing";

export interface DesktopLineFollowSyncDeps {
  fetchAllModels?: (config: OcxConfig) => Promise<CatalogModel[]>;
}

/** Number of lines that moved to a newer release; 0 when nothing changed or nothing could. */
export async function followDesktopLinesAfterCatalogChange(deps: DesktopLineFollowSyncDeps = {}): Promise<number> {
  // A sibling instance shares this home; the Desktop selection stays with the live owner.
  const { siblingOfLivePort } = await import("../codex/sibling-start");
  if (siblingOfLivePort() !== null) return 0;
  const [{ loadConfig, mutatePersistedConfig }, { claudeDesktopIntegrationEnabled }, { readDesktopModelVisibility }, follow] =
    await Promise.all([
      import("../config"),
      import("../codex/desired-state"),
      import("../claude/desktop-model-visibility"),
      import("../claude/desktop-line-follow"),
    ]);
  const config = loadConfig();
  if (!claudeDesktopIntegrationEnabled(config)) return 0;
  if (readDesktopModelVisibility(config.claudeCode)?.mode !== "include") return 0;
  if (follow.readDesktopLineFollow(config.claudeCode)?.enabled === false) return 0;
  const { desktopVisibleNativeSlugs, filterCatalogVisibleModels } = await import("../codex/catalog");
  const fetchAllModels = deps.fetchAllModels ?? (await import("./management/shared")).fetchInitializedModels;
  const models = await fetchAllModels(config);
  const outcome = mutatePersistedConfig(persisted => {
    // The same candidates the Desktop writer lists, judged against the config being committed.
    const routes = [
      ...desktopVisibleNativeSlugs(persisted).map(slug => `native/${slug}`),
      ...filterCatalogVisibleModels(models, persisted).map(model => `${model.provider}/${model.id}`),
    ];
    const plan = follow.planDesktopLineFollow({
      visibility: readDesktopModelVisibility(persisted.claudeCode),
      follow: follow.readDesktopLineFollow(persisted.claudeCode),
      routes,
    });
    if (!plan) return { changed: false, value: 0 };
    persisted.claudeCode = {
      ...(persisted.claudeCode ?? {}),
      desktopLineFollow: plan.follow,
      ...(plan.visibility ? { desktopModelVisibility: plan.visibility } : {}),
    };
    return { changed: true, value: plan.upgrades.length };
  });
  return outcome.status === "unavailable" ? 0 : outcome.value;
}
