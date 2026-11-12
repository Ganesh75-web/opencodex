import { useEffect, useMemo, useRef, useState } from "react";
import type { ComboEffort, ComboItem } from "../combo-workspace-data";
import { COMBO_EFFORTS } from "../combo-workspace-data";
import {
  type ModelRef,
  type TeamConfig,
  type TeamDraft,
  type TeamDraftIssue,
  type TeamGateMode,
  type TeamMemberDraft,
  TEAM_GATE_MODES,
  TEAM_MAX_ADVISORS,
  TEAM_MAX_WORKERS,
  groupModelsLatestLegacy,
  newMemberKey,
  seedTeamDraft,
  teamDraftFromConfig,
  teamDraftIssues,
  teamDraftToConfig,
} from "../combo-team-data";
import { IconPlus, IconTrash } from "../icons";
import { useT } from "../i18n/shared";
import { Select, Switch } from "../ui";
import { formatProviderDisplayName } from "../provider-icons";
import type { ModelOption, ProviderOption } from "./combo-workspace-types";
import { clampedNumberInput, enabledProviders } from "./combo-workspace-utils";

const ERROR_STYLE = { fontSize: 12, margin: "4px 0 0", color: "var(--danger, #b42318)" } as const;

/**
 * The Team section of the combo detail view: a make-this-combo-a-team toggle plus,
 * while on, the four role cards (Planner, Workers, Advisors, Gates). The draft state
 * lives here because gates edit raw textarea text; every edit is emitted upward as a
 * sparse wire config through onChange.
 */
export function ComboTeamSection({
  combo,
  providers,
  models,
  disabled,
  onChange,
}: {
  combo: ComboItem;
  providers: ProviderOption[];
  models: ModelOption[];
  disabled?: boolean;
  onChange: (patch: { team?: TeamConfig | null }) => void;
}) {
  const t = useT();
  const errText = (code: TeamDraftIssue["code"] | "teamPlannerTargets" | "teamStrategy") => t(`cws.err.${code}`);
  const teamOn = combo.team != null;
  const planner = combo.targets[0];
  const singleTarget = combo.targets.length === 1;

  // The internal draft is the editing surface; the parent only stores the emitted
  // sparse config. Resync when the team changes from outside (baseline reload, toggle),
  // never right after our own emit.
  const lastEmitted = useRef<string | null>(null);
  const [draft, setDraft] = useState<TeamDraft>(() => teamDraftFromConfig(
    combo.team ?? teamDraftToConfig(seedTeamDraft(planner ?? { provider: "", model: "" })),
  ));
  const incomingKey = JSON.stringify(combo.team ?? null) ?? "null";
  useEffect(() => {
    if (incomingKey === lastEmitted.current) return;
    setDraft(teamDraftFromConfig(
      combo.team ?? teamDraftToConfig(seedTeamDraft(planner ?? { provider: "", model: "" })),
    ));
    // planner shape is captured by incomingKey's source; re-seeding only reads it fresh.
    // oxlint-disable-next-line react/react-compiler -- existing exhaustive-deps exception is intentional
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingKey]);

  const providerRecord = useMemo(
    () => Object.fromEntries(providers.map((provider) => [provider.name, provider])),
    [providers],
  );
  const issues = useMemo(() => teamDraftIssues(draft, providerRecord), [draft, providerRecord]);
  const issueFor = (scope: TeamDraftIssue["scope"], index: number) =>
    issues.find((issue) => issue.scope === scope && issue.index === index);
  const scopeIssues = (scope: TeamDraftIssue["scope"]) =>
    issues.filter((issue) => issue.scope === scope && issue.index === undefined);

  const emit = (next: TeamDraft) => {
    setDraft(next);
    const config = teamDraftToConfig(next);
    lastEmitted.current = JSON.stringify(config);
    onChange({ team: config });
  };

  const toggleTeam = () => {
    if (teamOn) {
      onChange({ team: null });
      return;
    }
    const seed = teamDraftToConfig(seedTeamDraft(planner ?? { provider: "", model: "" }));
    lastEmitted.current = JSON.stringify(seed);
    onChange({ team: seed });
  };

  const refs = useMemo(() => {
    const usable = new Set(enabledProviders(providers).map((provider) => provider.name));
    return models.filter((model) => usable.has(model.provider) && model.id);
  }, [models, providers]);
  const generations = useMemo(
    () => groupModelsLatestLegacy(refs.map((model) => ({ provider: model.provider, id: model.id }))),
    [refs],
  );

  const focusPlannerEditor = () => {
    const field = document.getElementById("cwi-team-targets-field");
    const trigger = field?.querySelector<HTMLButtonElement>(".select-trigger");
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    trigger?.focus();
  };

  const updateMembers = (role: "workers" | "advisors", next: TeamMemberDraft[]) => {
    emit(role === "workers" ? { ...draft, workers: next } : { ...draft, advisors: next });
  };

  return (
    <section className="cwi-field cwi-team" aria-labelledby="cwi-team-title">
      <span className="field-label" id="cwi-team-title">{t("cws.team.title")}</span>
      {singleTarget || teamOn ? (
        <>
          <Switch
            on={teamOn}
            disabled={disabled}
            label={t("cws.team.toggle")}
            showLabel
            onClick={toggleTeam}
          />
          <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
            {t("cws.team.toggleHint")}
          </p>
        </>
      ) : (
        <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
          {t("cws.team.multiTargetHint")}
        </p>
      )}
      {teamOn && (
        <>
          {combo.targets.length !== 1 && (
            <p className="muted" style={ERROR_STYLE}>{errText("teamPlannerTargets")}</p>
          )}
          {combo.strategy !== "failover" && (
            <p className="muted" style={ERROR_STYLE}>{errText("teamStrategy")}</p>
          )}
          <div className="cwi-team-grid">
            <div className="cwi-team-card" role="group" aria-labelledby="cwi-team-planner-title">
              <span className="cwi-team-card-title" id="cwi-team-planner-title">{t("cws.team.planner")}</span>
              {planner && (planner.provider || planner.model) ? (
                <span className="chip mono">{planner.provider}/{planner.model}</span>
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>{t("cws.team.noPlanner")}</span>
              )}
              <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
                {t("cws.team.plannerHint")}
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ alignSelf: "flex-start" }}
                onClick={focusPlannerEditor}
              >
                {t("cws.team.plannerEdit")}
              </button>
            </div>

            <TeamMembersCard
              role="workers"
              draft={draft}
              disabled={disabled}
              generations={generations}
              issueFor={issueFor}
              scopeIssues={scopeIssues}
              onChange={updateMembers}
            />
            <TeamMembersCard
              role="advisors"
              draft={draft}
              disabled={disabled}
              generations={generations}
              issueFor={issueFor}
              scopeIssues={scopeIssues}
              onChange={updateMembers}
            />

            <div className="cwi-team-card" role="group" aria-labelledby="cwi-team-gates-title">
              <span className="cwi-team-card-title" id="cwi-team-gates-title">{t("cws.team.gates")}</span>
              <label className="cwi-team-gate-label" htmlFor="cwi-team-gates-mode">{t("cws.team.gates.mode")}</label>
              <Select
                id="cwi-team-gates-mode"
                fullWidth
                value={draft.gates.mode}
                disabled={disabled}
                label={t("cws.team.gates.mode")}
                onChange={(mode) => emit({ ...draft, gates: { ...draft.gates, mode: mode as TeamGateMode } })}
                options={TEAM_GATE_MODES.map((mode) => ({
                  value: mode,
                  label: mode === "both" ? t("cws.team.gates.modeBoth") : t("cws.team.gates.modeFirstApprove"),
                }))}
              />
              <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
                {t("cws.team.gates.modeHint")}
              </p>
              <label className="cwi-team-gate-label" htmlFor="cwi-team-gates-calls">{t("cws.team.gates.maxAdvisorCalls")}</label>
              <input
                id="cwi-team-gates-calls"
                className="input mono"
                type="number"
                min={0}
                max={10}
                value={draft.gates.maxAdvisorCalls}
                disabled={disabled}
                onChange={(event) => {
                  const next = clampedNumberInput(event.target.value, 0, 10);
                  if (next === undefined) return;
                  emit({ ...draft, gates: { ...draft.gates, maxAdvisorCalls: next } });
                }}
              />
              {scopeIssues("gates").map((issue) => (
                <p key={issue.code} className="muted" style={ERROR_STYLE}>{errText(issue.code)}</p>
              ))}
              <label className="cwi-team-gate-label" htmlFor="cwi-team-gates-paths">{t("cws.team.gates.riskyPaths")}</label>
              <textarea
                id="cwi-team-gates-paths"
                className="input mono"
                rows={3}
                spellCheck={false}
                value={draft.gates.riskyPathsText}
                disabled={disabled}
                placeholder={t("cws.team.gates.riskyPathsPlaceholder")}
                onChange={(event) => emit({ ...draft, gates: { ...draft.gates, riskyPathsText: event.target.value } })}
              />
              <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
                {t("cws.team.gates.riskyPathsHint")}
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function TeamMembersCard({
  role,
  draft,
  disabled,
  generations,
  issueFor,
  scopeIssues,
  onChange,
}: {
  role: "workers" | "advisors";
  draft: TeamDraft;
  disabled?: boolean;
  generations: { latest: ModelRef[]; legacy: ModelRef[] };
  issueFor: (scope: TeamDraftIssue["scope"], index: number) => TeamDraftIssue | undefined;
  scopeIssues: (scope: TeamDraftIssue["scope"]) => TeamDraftIssue[];
  onChange: (role: "workers" | "advisors", next: TeamMemberDraft[]) => void;
}) {
  const t = useT();
  const errText = (code: TeamDraftIssue["code"]) => t(`cws.err.${code}`);
  const members = role === "workers" ? draft.workers : draft.advisors;
  const cap = role === "workers" ? TEAM_MAX_WORKERS : TEAM_MAX_ADVISORS;
  const [pickerOpen, setPickerOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const closePicker = () => {
    setPickerOpen(false);
    addButtonRef.current?.focus();
  };
  const addMember = (model: ModelRef) => {
    onChange(role, [...members, { provider: model.provider, model: model.id, effort: null, clientKey: newMemberKey() }]);
    setPickerOpen(false);
    addButtonRef.current?.focus();
  };

  const groupByProvider = (refs: ModelRef[]) => {
    const groups = new Map<string, ModelRef[]>();
    for (const ref of refs) {
      const list = groups.get(ref.provider) ?? [];
      list.push(ref);
      groups.set(ref.provider, list);
    }
    return [...groups.entries()];
  };

  return (
    <div className="cwi-team-card" role="group" aria-labelledby={`cwi-team-${role}-title`}>
      <span className="cwi-team-card-title" id={`cwi-team-${role}-title`}>
        {t(role === "workers" ? "cws.team.workers" : "cws.team.advisors")}
      </span>
      <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
        {t(role === "workers" ? "cws.team.workersHint" : "cws.team.advisorsHint")}
      </p>
      {scopeIssues(role).map((issue) => (
        <p key={issue.code} className="muted" style={ERROR_STYLE}>{errText(issue.code)}</p>
      ))}
      <div className="cwi-team-members">
        {members.map((member, index) => {
          const issue = issueFor(role, index);
          // eslint-disable-next-line local-i18n/no-hardcoded-ui-strings -- element id suffix, not UI text
          const id = `cwi-team-${role}-${index}-effort`;
          return (
            <div key={member.clientKey} className="cwi-team-member">
              <span className="chip mono" title={`${member.provider}/${member.model}`}>{member.provider}/{member.model}</span>
              <Select
                id={id}
                size="sm"
                value={member.effort ?? ""}
                disabled={disabled}
                label={t("cws.team.effortLabel", { model: member.model })}
                onChange={(effort) => onChange(role, members.map((row, i) => (
                  i === index ? { ...row, effort: effort === "" ? null : effort as ComboEffort } : row
                )))}
                options={[
                  { value: "", label: t("cws.team.effortNone") },
                  ...COMBO_EFFORTS.map((effort) => ({ value: effort, label: effort })),
                ]}
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={disabled}
                aria-label={t("cws.team.removeMember", { model: `${member.provider}/${member.model}` })}
                onClick={() => onChange(role, members.filter((_, i) => i !== index))}
              >
                <IconTrash width={14} height={14} aria-hidden="true" />
              </button>
              {issue && (
                <p className="muted cwi-team-member-issue" style={ERROR_STYLE}>{errText(issue.code)}</p>
              )}
            </div>
          );
        })}
      </div>
      {members.length >= cap ? (
        <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
          {t(role === "workers" ? "cws.team.maxWorkersReached" : "cws.team.maxAdvisorsReached", { max: cap })}
        </p>
      ) : (
        <>
          <button
            ref={addButtonRef}
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ alignSelf: "flex-start" }}
            disabled={disabled}
            aria-expanded={pickerOpen}
            aria-controls={`cwi-team-${role}-picker`}
            onClick={() => setPickerOpen(!pickerOpen)}
          >
            <IconPlus width={14} height={14} aria-hidden="true" /> {t("cws.team.addModel")}
          </button>
          {pickerOpen && (
            <div
              id={`cwi-team-${role}-picker`}
              className="cwi-team-picker"
              onKeyDown={(event) => {
                if (event.key === "Escape") closePicker();
              }}
            >
              {generations.latest.length === 0 && generations.legacy.length === 0 && (
                <p className="muted" style={{ fontSize: 12, margin: 0 }}>{t("cws.team.noModels")}</p>
              )}
              {generations.latest.length > 0 && (
                <div className="cwi-team-picker-group">
                  <span className="cwi-team-picker-heading">{t("cws.team.latest")}</span>
                  {groupByProvider(generations.latest).map(([provider, refs]) => (
                    <div key={provider} className="cwi-team-picker-provider">
                      <span className="muted" style={{ fontSize: 12 }}>
                        {formatProviderDisplayName(provider, t)}
                      </span>
                      <div className="cwi-team-picker-models">
                        {refs.map((ref) => (
                          <button
                            key={`${ref.provider}/${ref.id}`}
                            type="button"
                            className="chip mono cwi-team-picker-model"
                            onClick={() => addMember(ref)}
                          >
                            {ref.id}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {generations.legacy.length > 0 && (
                <details className="cwi-team-picker-legacy">
                  <summary>{t("cws.team.legacy")}</summary>
                  {groupByProvider(generations.legacy).map(([provider, refs]) => (
                    <div key={provider} className="cwi-team-picker-provider">
                      <span className="muted" style={{ fontSize: 12 }}>
                        {formatProviderDisplayName(provider, t)}
                      </span>
                      <div className="cwi-team-picker-models">
                        {refs.map((ref) => (
                          <button
                            key={`${ref.provider}/${ref.id}`}
                            type="button"
                            className="chip mono cwi-team-picker-model"
                            onClick={() => addMember(ref)}
                          >
                            {ref.id}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </details>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
