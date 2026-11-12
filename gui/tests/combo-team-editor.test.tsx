import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, StrictMode, useState } from "react";
import type { Root } from "react-dom/client";
import { type ComboItem, toPutBody, validateComboDraft } from "../src/combo-workspace-data";
import { ComboTeamSection } from "../src/components/combo-team-editor";
import type { ModelOption, ProviderOption } from "../src/components/combo-workspace-types";
import { LanguageProvider } from "../src/i18n/provider";

const globals = ["document", "window", "navigator", "localStorage", "IS_REACT_ACT_ENVIRONMENT"] as const;
let previousGlobals: Record<(typeof globals)[number], unknown>;
let testWindow: Window;

const providers: ProviderOption[] = [{ name: "zai" }, { name: "openai" }, { name: "anthropic" }];
const providerRecord = Object.fromEntries(providers.map((provider) => [provider.name, provider]));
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

function sampleCombo(overrides: Partial<ComboItem> = {}): ComboItem {
  return {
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
    ...overrides,
  };
}

beforeEach(() => {
  previousGlobals = Object.fromEntries(globals.map((key) => [key, Reflect.get(globalThis, key)])) as typeof previousGlobals;
  testWindow = new Window({ url: "http://localhost/" });
  Object.defineProperty(testWindow.navigator, "language", { configurable: true, value: "en-US" });
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: testWindow.document },
    window: { configurable: true, value: testWindow },
    navigator: { configurable: true, value: testWindow.navigator },
    localStorage: { configurable: true, value: testWindow.localStorage },
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  testWindow.close();
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, value: previousGlobals[key] });
  }
});

async function flushTimers() {
  await act(async () => {
    await new Promise<void>((resolve) => testWindow.setTimeout(resolve, 0));
  });
}

async function mount(combo: ComboItem): Promise<{ root: Root; container: HTMLElement; item: () => ComboItem }> {
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.append(container);
  let current = combo;
  function Harness() {
    const [item, setItem] = useState(combo);
    current = item;
    return (
      <LanguageProvider>
        <ComboTeamSection
          combo={item}
          providers={providers}
          models={models}
          onChange={(patch) => setItem((draft) => ({ ...draft, ...patch }))}
        />
      </LanguageProvider>
    );
  }
  let root!: Root;
  await act(async () => {
    root = createRoot(container);
    root.render(<StrictMode><Harness /></StrictMode>);
  });
  await flushTimers();
  return { root, container, item: () => current };
}

async function pickOption(trigger: HTMLButtonElement, label: string): Promise<void> {
  await act(async () => {
    trigger.click();
  });
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((el) => el.textContent?.includes(label));
  expect(option).toBeTruthy();
  await act(async () => {
    option!.click();
  });
}

function card(container: HTMLElement, role: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[aria-labelledby="cwi-team-${role}-title"]`);
  if (!el) throw new Error(`team card not found: ${role}`);
  return el;
}

function addButton(container: HTMLElement, role: "workers" | "advisors"): HTMLButtonElement {
  const button = [...card(container, role).querySelectorAll<HTMLButtonElement>("button")]
    .find((el) => el.textContent?.includes("Add model"));
  if (!button) throw new Error(`add-model button not found: ${role}`);
  return button;
}

function effortTrigger(container: HTMLElement, model: string): HTMLButtonElement {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>("button.select-trigger")]
    .find((el) => el.getAttribute("aria-label") === `Effort for ${model}`);
  if (!trigger) throw new Error(`effort select not found: ${model}`);
  return trigger;
}

function removeButton(container: HTMLElement, model: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button[aria-label]") ]
    .find((el) => el.getAttribute("aria-label") === `Remove ${model}`);
  if (!button) throw new Error(`remove button not found: ${model}`);
  return button;
}

function chipTexts(el: HTMLElement): string[] {
  return [...el.querySelectorAll(".cwi-team-member > .chip")].map((chip) => chip.textContent ?? "");
}

function comboIsValid(item: ComboItem): boolean {
  return validateComboDraft(item, {
    existingIds: [],
    isCreate: false,
    providers: providerRecord,
  }) === null;
}

test("renders a team as four role cards with the planner read-only", async () => {
  const { root, container, item } = await mount(sampleCombo());

  expect(container.querySelector("#cwi-team-title")?.textContent).toBe("Team");
  expect(card(container, "planner").querySelector(".chip")?.textContent).toBe("zai/glm-5.3");
  expect(card(container, "planner").querySelector("button")?.textContent).toContain("Edit target");
  expect(chipTexts(card(container, "workers"))).toEqual(["zai/glm-5.3", "openai/gpt-6.1-sol"]);
  expect(chipTexts(card(container, "advisors"))).toEqual(["anthropic/claude-fable-5-2", "openai/gpt-6-astra"]);

  const gates = card(container, "gates");
  expect(gates.querySelector("button.select-trigger")?.textContent).toContain("Both");
  expect(gates.querySelector<HTMLInputElement>("#cwi-team-gates-calls")?.value).toBe("3");
  expect(gates.querySelector<HTMLTextAreaElement>("#cwi-team-gates-paths")?.value)
    .toBe("auth/\npayments/\nmigrations/");

  const saved = item();
  expect(comboIsValid(saved)).toBe(true);
  expect(toPutBody(saved).combo.team).toEqual({
    workers: [
      { provider: "zai", model: "glm-5.3", effort: "high" },
      { provider: "openai", model: "gpt-6.1-sol", effort: "medium" },
    ],
    advisors: [
      { provider: "anthropic", model: "claude-fable-5-2" },
      { provider: "openai", model: "gpt-6-astra" },
    ],
    // An untouched team round-trips as loaded; sparse defaults are only dropped
    // on edits the operator actually makes.
    gates: { mode: "both", maxAdvisorCalls: 3, riskyPaths: ["auth/", "payments/", "migrations/"] },
  });

  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test("add-model picker adds a worker; effort changes and removes round-trip", async () => {
  const { root, container, item } = await mount(sampleCombo());

  await act(async () => {
    addButton(container, "workers").click();
  });
  const picker = container.querySelector("#cwi-team-workers-picker")!;
  expect(picker).toBeTruthy();
  // Latest is open and grouped by provider; older siblings sit in the collapsed Legacy group.
  expect([...picker.querySelectorAll(".cwi-team-picker-model")].map((el) => el.textContent))
    .toContain("gpt-6.1");
  expect(picker.querySelector(".cwi-team-picker-legacy")?.textContent).toContain("gpt-6");
  const pick = [...picker.querySelectorAll<HTMLButtonElement>(".cwi-team-picker-model")]
    .find((el) => el.textContent === "gpt-6.1")!;
  await act(async () => {
    pick.click();
  });

  expect(chipTexts(card(container, "workers"))).toEqual([
    "zai/glm-5.3",
    "openai/gpt-6.1-sol",
    "openai/gpt-6.1",
  ]);
  let saved = item();
  expect(comboIsValid(saved)).toBe(true);
  expect(toPutBody(saved).combo.team?.workers).toEqual([
    { provider: "zai", model: "glm-5.3", effort: "high" },
    { provider: "openai", model: "gpt-6.1-sol", effort: "medium" },
    { provider: "openai", model: "gpt-6.1" },
  ]);

  await pickOption(effortTrigger(container, "gpt-6.1"), "low");
  expect(toPutBody(item()).combo.team?.workers[2]).toEqual({
    provider: "openai",
    model: "gpt-6.1",
    effort: "low",
  });

  await act(async () => {
    removeButton(container, "anthropic/claude-fable-5-2").click();
  });
  saved = item();
  expect(chipTexts(card(container, "advisors"))).toEqual(["openai/gpt-6-astra"]);
  expect(comboIsValid(saved)).toBe(true);
  expect(toPutBody(saved).combo.team?.advisors).toEqual([{ provider: "openai", model: "gpt-6-astra" }]);

  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test("re-adding a model after a remove keeps member rows distinct", async () => {
  const { root, container, item } = await mount(sampleCombo());

  // Add gpt-6.1, remove a different worker (list shrinks back), then add
  // gpt-6.1 again: both rows must stay independent despite the reused model.
  await act(async () => {
    addButton(container, "workers").click();
  });
  const picker = container.querySelector("#cwi-team-workers-picker")!;
  const firstPick = [...picker.querySelectorAll<HTMLButtonElement>(".cwi-team-picker-model")]
    .find((el) => el.textContent === "gpt-6.1")!;
  await act(async () => {
    firstPick.click();
  });
  await act(async () => {
    removeButton(container, "zai/glm-5.3").click();
  });
  await act(async () => {
    addButton(container, "workers").click();
  });
  const secondPicker = container.querySelector("#cwi-team-workers-picker")!;
  const secondPick = [...secondPicker.querySelectorAll<HTMLButtonElement>(".cwi-team-picker-model")]
    .find((el) => el.textContent === "gpt-6.1")!;
  await act(async () => {
    secondPick.click();
  });

  expect(chipTexts(card(container, "workers"))).toEqual([
    "openai/gpt-6.1-sol",
    "openai/gpt-6.1",
    "openai/gpt-6.1",
  ]);
  const saved = item();
  expect(comboIsValid(saved)).toBe(true);
  expect(toPutBody(saved).combo.team?.workers).toEqual([
    { provider: "openai", model: "gpt-6.1-sol", effort: "medium" },
    { provider: "openai", model: "gpt-6.1" },
    { provider: "openai", model: "gpt-6.1" },
  ]);

  // The duplicated model keeps two independent effort selects: editing the
  // second row must leave the first row untouched.
  const triggers = [...container.querySelectorAll<HTMLButtonElement>("button.select-trigger")]
    .filter((el) => el.getAttribute("aria-label") === "Effort for gpt-6.1");
  expect(triggers).toHaveLength(2);
  await pickOption(triggers[1]!, "low");
  expect(toPutBody(item()).combo.team?.workers).toEqual([
    { provider: "openai", model: "gpt-6.1-sol", effort: "medium" },
    { provider: "openai", model: "gpt-6.1" },
    { provider: "openai", model: "gpt-6.1", effort: "low" },
  ]);

  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test("gates edits flow into the saved team block", async () => {
  const { root, container, item } = await mount(sampleCombo());

  await pickOption(card(container, "gates").querySelector<HTMLButtonElement>("button.select-trigger")!, "First approve");
  expect(toPutBody(item()).combo.team?.gates?.mode).toBe("first-approve");

  const calls = card(container, "gates").querySelector<HTMLInputElement>("#cwi-team-gates-calls")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(testWindow.HTMLInputElement.prototype, "value")!.set!.call(calls, "11");
    calls.dispatchEvent(new testWindow.Event("input", { bubbles: true }));
  });
  // Out-of-range values clamp to the 0-10 bound instead of saving an invalid draft.
  expect(toPutBody(item()).combo.team?.gates?.maxAdvisorCalls).toBe(10);

  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test("toggle-on seeds workers from the planner; toggle-off clears the team on save", async () => {
  const noTeam = sampleCombo({ team: undefined });
  const { root, container, item } = await mount(noTeam);

  expect(container.querySelector(".cwi-team-grid")).toBeNull();
  const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"]')!;
  expect(toggle.textContent).toContain("Make this combo a team");

  await act(async () => {
    toggle.click();
  });
  let saved = item();
  expect(chipTexts(card(container, "workers"))).toEqual(["zai/glm-5.3"]);
  expect(comboIsValid(saved)).toBe(true);
  expect(toPutBody(saved).combo.team).toEqual({ workers: [{ provider: "zai", model: "glm-5.3" }] });

  await act(async () => {
    toggle.click();
  });
  saved = item();
  expect(container.querySelector(".cwi-team-grid")).toBeNull();
  expect(toPutBody(saved).combo.team).toBeNull();

  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test("multi-target combos without a team explain why the toggle is hidden", async () => {
  const multi = sampleCombo({
    targets: [
      { provider: "zai", model: "glm-5.3", clientKey: "ct-a" },
      { provider: "openai", model: "gpt-6.1", clientKey: "ct-b" },
    ],
    team: undefined,
  });
  const { root, container } = await mount(multi);

  expect(container.querySelector('button[role="switch"]')).toBeNull();
  expect(container.textContent).toContain("cannot be enabled while this combo has several");

  await act(async () => {
    root.unmount();
  });
  container.remove();
});
