import { useState, type CSSProperties, type ReactNode } from "react";

import { useAiCatalog, useAiModels, useProjectPrefs, useProjectTemplates } from "../api/hooks";
import type { AiCatalog, ModelInfo, ProviderInfo } from "../api/types";
import { t } from "../i18n";
import { ContextMenu, SEARCH_ABOVE, type MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * An effort level's texts, each whole: its label ("xhigh" reads "XHigh"), the same in lower case for AI setup's task
 * routing, and the picker's summary. A level only a CLI lists ("none") shows its id, capitalized in the label.
 */
export function effortTexts(e: string) {
  const texts = (label: string, lower: string, summary: string) => ({ label, lower, summary });
  switch (e) {
    case "low": return texts(t("effort|Low"), t("effort|low"), t("Low effort"));
    case "medium": return texts(t("effort|Medium"), t("effort|medium"), t("Medium effort"));
    case "high": return texts(t("effort|High"), t("effort|high"), t("High effort"));
    case "xhigh": return texts(t("effort|XHigh"), t("effort|xhigh"), t("XHigh effort"));
    case "max": return texts(t("effort|Max"), t("effort|max"), t("Max effort"));
    default: {
      const label = e[0].toUpperCase() + e.slice(1);
      return texts(label, e, t("{effort} effort", { effort: label }));
    }
  }
}

export const effortLabel = (e: string) => effortTexts(e).label;

/**
 * The efforts `model` takes: its own when the provider lists it, else every level, or none for a provider that takes
 * effort only for listed models (Antigravity).
 */
export const effortsFor = (info: ProviderInfo | undefined, models: ModelInfo[], model: string) =>
  models.find((m) => m.id === model)?.efforts ?? (info?.effort ? EFFORTS : []);

/** The effort to keep after picking another model: the same if that model takes it, else its default (""). */
export const fitEffort = (efforts: string[], effort: string) => (efforts.includes(effort) ? effort : "");

type Provider = Pick<AiCatalog["providers"][number], "info" | "conf">;

/**
 * The model "Default model" runs, as the engine picks it (`resolve_route` in ai.rs): the template's when the provider has
 * it, else the provider's in AI setup, else the CLI's own. "" when the CLI doesn't say which.
 */
export const defaultModel = (prov: Provider | undefined, models: ModelInfo[], template?: string | null) => {
  const same = (id: string) => id.replaceAll(".", "-");
  return (template && models.find((m) => same(m.id) === same(template))?.id) || prov?.conf?.model || models.find((m) => m.isDefault)?.id || "";
};

/** The effort "Default effort" runs `model` at: the provider's in AI setup when the model takes it, else the CLI's own. "" when the CLI doesn't say. */
export const defaultEffort = (prov: Provider | undefined, models: ModelInfo[], model: string) =>
  fitEffort(effortsFor(prov?.info, models, model), prov?.conf?.effort ?? "") || models.find((m) => m.id === model)?.defaultEffort || "";

/** `model`'s name without its provider's: "Claude Sonnet 5.5" under Claude reads "Sonnet 5.5". */
export const shortModel = (info: ProviderInfo | undefined, models: ModelInfo[], model: string) => {
  const label = models.find((m) => m.id === model)?.label ?? model;
  return info && label.startsWith(`${info.name} `) ? label.slice(info.name.length + 1) : label;
};

/**
 * How an agent's actions get approved, "" (Bypass) by default: Claude Code's permission modes, which Copilot gets as
 * flags (`copilot_permission` in agents.rs). Both ask in the chat at Accept edits and Use agent permissions. Other CLIs
 * always bypass. A function: its texts are translated while the menu renders. `summary`: the picker button's words for it.
 */
export const permissions = () => [
  { value: "", label: t("permission|Bypass"), summary: t("Bypass permissions") },
  { value: "auto", label: t("permission|Auto-approve"), summary: t("Auto-approve permissions") },
  { value: "acceptEdits", label: t("Accept edits"), summary: t("Accept edits") },
  { value: "cli", label: t("Use agent permissions"), summary: t("Use agent permissions") },
];

/** The agent CLIs that take a level from `permissions()`. */
export const takesPermissions = (provider: string | undefined) => provider === "claude" || provider === "copilot";

/**
 * Claude Code turns ultracode on, at any effort, only for the models that take xhigh effort. A model missing from the
 * list (an older one, e.g. claude-opus-4-6) gets none; "" is the CLI's own default model.
 */
export const takesUltracode = (provider: string | undefined, models: ModelInfo[], model: string) =>
  provider === "claude" && (!model || !!models.find((m) => m.id === model)?.efforts.includes("xhigh"));

/** Provider, model, effort, permission and ultracode for a new agent session. Empty = the "Free-form agent" routing. */
export type AgentPick = { provider?: string; model?: string; effort?: string; permission?: string; ultracode?: boolean };

/** The last pick on a project, in the profile's settings of that project; a profile adding the project takes another profile's pick. */
export const useAgentPick = (projectId: string): [AgentPick, (p: AgentPick) => void] => {
  const { agent, setAgent } = useProjectPrefs(projectId);
  // No project chosen yet (new agent session dialog): held here, nowhere to save it.
  const [loose, setLoose] = useState<AgentPick>({});
  if (!projectId) return [loose, setLoose];
  const pick: AgentPick = {
    provider: agent.provider ?? undefined,
    model: agent.model ?? undefined,
    effort: agent.effort ?? undefined,
    permission: agent.permission ?? undefined,
    ultracode: agent.ultracode ?? undefined,
  };
  return [pick, setAgent];
};

/**
 * The agent's provider, model, effort, permissions and ultracode: one button showing the model and an effort meter, opening
 * every setting as a column of one menu. `compact` (a prompt bar) makes it a cell of the bar, else it is a form field.
 * `perProject`: the pick is the project's (`useAgentPick`), not a running session's: it says so.
 * `pid`: the project the agent runs on, "" while none is chosen; its agent template can set the default model.
 */
export function AgentPicker({ value: saved, onChange, pid, compact, perProject }: { value: AgentPick; onChange: (p: AgentPick) => void; pid: string; compact?: boolean; perProject?: boolean }) {
  const cat = useAiCatalog();
  const { template } = useProjectTemplates("agent", pid);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // The picks made while the menu is open: the next one builds on them, not on a value still being saved.
  const [picked, setPicked] = useState<AgentPick | null>(null);
  const value = picked ?? saved;
  const c = cat.data;
  const route = value.provider ? {} : c?.routing.agent ?? {};
  const provider = value.provider ?? route.provider ?? c?.defaultProvider;
  const listed = useAiModels(provider);
  if (!c || !provider) return null;
  const model = value.model ?? route.model ?? "";
  const effort = value.effort ?? route.effort ?? "";
  // The routing's even with another provider picked: it is a choice about you, not the model.
  const permission = value.permission ?? c.routing.agent?.permission ?? "";
  const ultracode = value.ultracode ?? c.routing.agent?.ultracode ?? false;
  // Agents only run through a local CLI: one set up that way, or one found on this computer.
  const clis = c.providers.filter((p) => (p.conf ? p.conf.method === "cli" : p.status?.status === "detected") || p.info.id === provider);
  const prov = c.providers.find((p) => p.info.id === provider);
  const set = (patch: AgentPick) => {
    const next = { provider, model, effort, permission, ultracode, ...patch };
    if (menu) setPicked(next);
    onChange(next);
  };
  const provs = clis.map((p) => ({ value: p.info.id, label: p.info.name }));
  const list = listed.data ?? prov?.info.models ?? [];
  // "Default model" takes the efforts of the model it runs.
  const usual = defaultModel(prov, list, template?.model);
  const fits = (m: string) => effortsFor(prov?.info, list, m || usual);
  const usualEffort = defaultEffort(prov, list, model || usual);
  const models = [{ value: "", label: usual ? t("Default model ({model})", { model: shortModel(prov?.info, list, usual) }) : t("Default model") }, ...list.map((m) => ({ value: m.id, label: m.label }))];
  const efforts = [{ value: "", label: usualEffort ? t("Default effort ({effort})", { effort: effortLabel(usualEffort) }) : t("Default effort") }, ...fits(model).map((x) => ({ value: x, label: effortLabel(x) }))];
  const perms = permissions();
  const listsModels = list.length > 0 || listed.isLoading;
  const canUltra = takesUltracode(provider, list, model || usual);
  const ultraOn = canUltra && ultracode;
  const pickModel = (v: string) => set({ model: v, effort: fitEffort(fits(v), effort) });
  const modelField = <input aria-label={t("Agent model")} className="input mono" style={{ width: 120 }} placeholder={t("model id")} value={model} onChange={(e) => set({ model: e.target.value })} />;
  // The CLI's own words, after the "ai error: copilot: ..." prefixes.
  const why = listed.error && <span style={{ display: "block", maxWidth: 160, whiteSpace: "normal", fontWeight: 400 }}>{t("Couldn't list its models: {error}", { error: listed.error.message.replace(/^.*: /, "") })}</span>;
  const name = (opts: Option[], v: string) => opts.find((o) => o.value === v)?.label ?? v;
  const col = (heading: string, opts: Option[], cur: string, run: (v: string) => void, head?: ReactNode): (MenuItem | { heading: ReactNode })[] => [
    { heading: head ?? heading },
    ...opts.map((o) => ({ id: `${heading}.${o.value}`, label: o.label, icon: null, hint: o.value === cur && <Icon name="check" size={13} />, keep: true, run: () => run(o.value) })),
  ];
  const ultraHead = (
    <span className="ctx-head-row">
      <span className="grow ellipsis">{t("Effort")}</span>
      <button type="button" className="ctx-ultra" aria-pressed={ultracode} onClick={() => set({ ultracode: !ultracode })}>
        Ultracode
        <span className="ctx-box" aria-hidden />
      </button>
    </span>
  );
  const agentHead = perProject ? (
    <span className="ctx-head-row">
      <span className="grow ellipsis">{t("Agent")}</span>
      <span className="faint">{t("this project")}</span>
    </span>
  ) : undefined;
  const items = [
    ...col(t("Agent"), provs, provider, (v) => set({ provider: v, model: "" }), agentHead),
    "sep" as const,
    ...(listsModels ? col(t("Model"), models, model, pickModel) : [{ heading: t("Model") }, { heading: modelField }, ...(why ? [{ heading: why }] : [])]),
    ...(efforts.length > 1 ? ["sep" as const, ...col(t("Effort"), efforts, effort, (v) => set({ effort: v }), canUltra ? ultraHead : undefined)] : []),
    ...(takesPermissions(provider) ? ["sep" as const, ...col(t("Permissions"), perms, permission, (v) => set({ permission: v }))] : []),
  ];
  const level = EFFORTS.indexOf(effort) + 1;
  const summary = [name(provs, provider), model && name(models, model), effort && effortTexts(effort).summary, takesPermissions(provider) && (perms.find((p) => p.value === permission)?.summary ?? permission), ultraOn && "Ultracode"].filter(Boolean).join(" · ");
  return (
    <>
      <button
        type="button"
        className={compact ? "picker-act agent-chip" : "select menu-select agent-chip agent-field"}
        aria-haspopup="menu"
        aria-label={t("Agent settings: {summary}", { summary })}
        data-tip={perProject ? t("{summary} · kept for this project", { summary }) : summary}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: compact ? r.right : r.left, y: r.bottom + 2 });
        }}
      >
        <Icon name="sparkle" size={13} className="c-acc" />
        <span className="agent-name">
          {ultraOn && <span className="agent-ultra">Ultracode</span>}
          <span className="ellipsis">{model ? name(models, model) : name(provs, provider)}</span>
        </span>
        {level > 0 && (
          <span className="effort-bars" aria-hidden>
            {EFFORTS.map((x, i) => <i key={x} className={i < level ? "on" : undefined} style={{ height: `${(i + 1) * 20}%` }} />)}
          </span>
        )}
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} alignRight={compact} columns label={t("Agent settings")} items={items} onClose={() => (setMenu(null), setPicked(null))} />}
    </>
  );
}

/** `hint`: a word on the option, at the menu row's end (the picked one shows its check there instead). */
/** `lead`: a mark drawn before the label in the menu row (a status ring, priority bars); `mark`: one after it (a news dot). */
type Option = { value: string; label: string; hint?: string; lead?: ReactNode; mark?: ReactNode };

type ChoiceProps = { label: string; value: string; options: Option[]; onChange: (v: string) => void; className?: string; id?: string; style?: CSSProperties; search?: string; lead?: ReactNode; mark?: ReactNode; alignRight?: boolean };

/**
 * A button opening the options as a menu, like a branch's right-click one; `select menu-select` styles it as a form field.
 * `search`: the placeholder of a field filtering the options, in a wider menu (e.g. branches, whose names run long); on by itself for long lists.
 * `alignRight`: the menu's right edge under the button's, for a value at the end of a row.
 */
export function MenuChoice({ label, value, options, onChange, className = "picker-act", id, style, search, lead, mark, alignRight }: ChoiceProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const shown = options.find((o) => o.value === value)?.label ?? (value || label);
  return (
    <>
      <button
        type="button"
        id={id}
        className={className}
        style={style}
        aria-haspopup="menu"
        aria-label={label}
        data-tip={shown}
        data-tip-overflow
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: alignRight ? r.right : r.left, y: r.bottom + 2 });
        }}
      >
        <span className="menu-lead">
          {lead}
          <span className="ellipsis">{shown}</span>
          {mark}
        </span>
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          alignRight={alignRight}
          label={label}
          onClose={() => setMenu(null)}
          search={search ?? (options.length > SEARCH_ABOVE ? t("Filter") : undefined)}
          items={options.map((o) => ({ id: o.value || "default", label: o.lead || o.mark ? <span className="menu-lead">{o.lead}{o.label}{o.mark}</span> : o.label, text: o.label, icon: null, hint: o.value === value ? <Icon name="check" size={13} /> : o.hint, run: () => onChange(o.value) }))}
        />
      )}
    </>
  );
}
