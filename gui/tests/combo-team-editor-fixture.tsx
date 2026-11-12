import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DICTS, I18nContext, LOCALES, interpolate, type Locale, type TFn } from "../src/i18n/shared";
import { type ComboItem } from "../src/combo-workspace-data";
import { ComboTeamSection } from "../src/components/combo-team-editor";
import type { ModelOption, ProviderOption } from "../src/components/combo-workspace-types";
import "../src/styles.css";

const requested = new URLSearchParams(location.search).get("locale");
const locale: Locale = LOCALES.find((entry) => entry.code === requested)?.code ?? "en";
document.documentElement.lang = LOCALES.find((entry) => entry.code === locale)!.htmlLang;
const t: TFn = (key, vars) => interpolate(DICTS[locale][key], vars);

const providers: ProviderOption[] = [{ name: "zai" }, { name: "openai" }, { name: "anthropic" }];
const models: ModelOption[] = [
  { provider: "zai", id: "glm-5.3" },
  { provider: "zai", id: "glm-5.2" },
  { provider: "openai", id: "gpt-6.1-sol" },
  { provider: "openai", id: "gpt-6.1" },
  { provider: "openai", id: "gpt-6" },
  { provider: "openai", id: "gpt-6-astra" },
  { provider: "anthropic", id: "claude-fable-5-2" },
  { provider: "anthropic", id: "claude-fable-5" },
];

const combo: ComboItem = {
  id: "team",
  model: "combo/team",
  alias: null,
  nativeAlias: false,
  displayName: null,
  strategy: "failover",
  stickyLimit: 1,
  defaultEffort: null,
  targets: [{ provider: "zai", model: "glm-5.3", clientKey: "ct-planner" }],
  team: {
    workers: [
      { provider: "zai", model: "glm-5.3", effort: "high" },
      { provider: "openai", model: "gpt-6.1-sol", effort: "medium" },
    ],
    advisors: [
      { provider: "anthropic", model: "claude-fable-5-2" },
      { provider: "openai", model: "gpt-6-astra" },
    ],
    gates: { mode: "both", maxAdvisorCalls: 3, riskyPaths: ["auth/", "payments/", "migrations/"] },
  },
};

export function Fixture() {
  const [item, setItem] = useState(combo);
  return (
    <I18nContext.Provider value={{ locale, setLocale: () => {}, t }}>
      <main className="cwi-form-grid" style={{ padding: 24, maxWidth: 1080, gap: 16 }}>
        <ComboTeamSection
          combo={item}
          providers={providers}
          models={models}
          onChange={(patch) => setItem((draft) => ({ ...draft, ...patch }))}
        />
      </main>
    </I18nContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
