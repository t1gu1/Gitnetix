import { Fragment, useEffect, useState } from "react";

import { useAction, useAiCatalog, useAiModels } from "../api/hooks";
import type { AiCatalog, ConnectMethod } from "../api/types";
import { defaultEffort, defaultModel, effortLabel, effortsFor, effortTexts, fitEffort, MenuChoice, permissions, shortModel, takesPermissions, takesUltracode } from "../components/AgentPicker";
import { Icon } from "../components/Icon";
import { SheetBox, SheetChoice, SheetKey, SheetLabel, SheetRow, tilde } from "../components/Sheet";
import { Loading, Seg } from "../components/ui";
import { num, t, tn, tx } from "../i18n";
import { toast } from "../lib/toast";

// Functions, not constants: their texts are translated while the page renders.

/** Each task, by what it asks of the AI: writing, thinking, or working as an agent. Its texts: `taskTexts`. */
const tasks = (): [string, string[]][] => [
  [t("Writing"), ["commit", "branch", "pr", "ticket", "release", "dictation"]],
  [t("Thinking"), ["conflict", "triage", "criteria", "analytics"]],
  [t("Agents"), ["agent"]],
];

/** A task's name and the names of its model and effort menus, each a whole text. */
function taskTexts(task: string) {
  const texts = (label: string, model: string, effort: string) => ({ label, model, effort });
  switch (task) {
    case "commit": return texts(t("Commit messages"), t("Commit messages model"), t("Commit messages effort"));
    case "branch": return texts(t("Branch names"), t("Branch names model"), t("Branch names effort"));
    case "pr": return texts(t("PR title & description"), t("PR title & description model"), t("PR title & description effort"));
    case "ticket": return texts(t("Ticket writing"), t("Ticket writing model"), t("Ticket writing effort"));
    case "release": return texts(t("Release notes"), t("Release notes model"), t("Release notes effort"));
    case "dictation": return texts(t("Voice dictation"), t("Voice dictation model"), t("Voice dictation effort"));
    case "conflict": return texts(t("Conflict resolution"), t("Conflict resolution model"), t("Conflict resolution effort"));
    case "triage": return texts(t("Ticket triage"), t("Ticket triage model"), t("Ticket triage effort"));
    case "criteria": return texts(t("Acceptance criteria check"), t("Acceptance criteria check model"), t("Acceptance criteria check effort"));
    case "analytics": return texts(t("Sprint questions"), t("Sprint questions model"), t("Sprint questions effort"));
    default: return texts(t("Free-form agent"), t("Free-form agent model"), t("Free-form agent effort"));
  }
}

const methodTexts = (): Record<ConnectMethod, [string, string]> => ({
  cli: [t("Local CLI"), t("Uses the CLI installed on this computer and its own sign-in. No key stored in Gitnetix.")],
  api: [t("API key"), t("Talks to the provider directly with your key. Billed to your API account.")],
});

/** `ms` in seconds with one decimal, written the interface language's way. */
const seconds = (ms: number) => num(ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * AI setup in the settings panel: the providers (each opens its own page), the default AI, and which AI runs each task.
 * `sub`: a provider's id, when its page is the one open; `open` opens it.
 */
export function AISetupPanes({ sub, open }: { sub?: string; open: (id: string, title?: string) => void }) {
  const cat = useAiCatalog();
  if (!cat.data) return <Loading />;
  const c = cat.data;
  if (sub) return c.providers.some((p) => p.info.id === sub) ? <ProviderPage key={sub} cat={c} id={sub} /> : null;
  const connected = c.providers.filter((p) => p.status?.status === "connected").length;
  return (
    <div className="ais-grid">
      <div className="ais-stack">
        <SheetBox title={t("Providers")} sub={tn(connected, "{n} connected", "{n} connected")}>
          <div className="sheet-col">
            {c.providers.map((p) => (
              <button key={p.info.id} type="button" className="sheet-row sheet-link ais-prow" onClick={() => open(`ai:${p.info.id}`, p.info.name)}>
                <span className="mono-badge ais-badge" aria-hidden="true">{p.info.mono}</span>
                <span className="sheet-k">{p.info.name}</span>
                {c.defaultProvider === p.info.id && <span className="tag inv">{t("Default")}</span>}
                <StatusText s={p.status?.status} method={p.conf?.method} local={p.info.local} />
                <Icon name="chevronRight" size={12} />
              </button>
            ))}
          </div>
        </SheetBox>
        <p className="hint">{t("Connect as many as you like, then choose which one does what in Task routing.")}</p>
      </div>
      <div className="ais-stack">
        <DefaultBox cat={c} />
        <Routing cat={c} />
      </div>
    </div>
  );
}

function StatusText({ s, method, local }: { s?: string; method?: ConnectMethod; local: boolean }) {
  if (s === "connected") return <span className="ais-status c-add">{local ? t("Running locally") : method === "api" ? t("API key") : t("Local CLI")}</span>;
  if (s === "detected") return <span className="ais-status c-warn">{t("CLI found · not tested")}</span>;
  return <span className="ais-status faint">{t("Not connected")}</span>;
}

/** The default AI, and the model and effort it runs a task with when the task has none of its own. */
function DefaultBox({ cat }: { cat: AiCatalog }) {
  const setDef = useAction("ai.setDefault", { invalidate: [["ai"], ["config"]] });
  const def = cat.providers.find((p) => p.info.id === cat.defaultProvider);
  return (
    <SheetBox title={t("Default")} sub={t("every project, when a task has no AI of its own")}>
      <div className="sheet-col">
        <SheetChoice
          label={t("AI")}
          tip={t("The AI every task runs on in every project, unless Task routing picks another. Changing it puts every task on the model and effort Gitnetix recommends for it, and resets the agent each project kept from its last pick.")}
          value={cat.defaultProvider}
          options={cat.providers.map((p) => ({ value: p.info.id, label: p.info.name }))}
          onChange={(id) => setDef.mutate({ id }, { onSuccess: () => toast(t("{provider} is now the default AI for every project", { provider: cat.providers.find((p) => p.info.id === id)?.info.name ?? id }), "ok") })}
        />
        {def && <ModelRows key={def.info.id} cat={cat} id={def.info.id} />}
      </div>
    </SheetBox>
  );
}

/** Steps of effort as small bars, the picked one and those under it filled. */
function Pips({ steps, at }: { steps: number; at: number }) {
  return (
    <span className="ais-pips" aria-hidden="true">
      {Array.from({ length: steps }, (_, i) => (
        <i key={i} className={i <= at ? "on" : undefined} />
      ))}
    </span>
  );
}

/** A provider's own model and effort, as rows: what a task without a model of its own runs with. A model keeps an effort it takes. */
function ModelRows({ cat, id }: { cat: AiCatalog; id: string }) {
  const { info, conf } = cat.providers.find((x) => x.info.id === id)!;
  const saveP = useAction("ai.saveProvider", { invalidate: [["ai"], ["config"]] });
  const [model, setModel] = useState(conf?.model ?? info.models[0]?.id ?? "");
  useEffect(() => setModel(conf?.model ?? info.models[0]?.id ?? ""), [conf?.model, info.models]);
  const listed = useAiModels(id);
  const models = listed.data ?? info.models;
  const efforts = effortsFor(info, models, model);
  const effort = conf?.effort ?? "medium";
  // None picked here leaves the choice to the CLI.
  const cliModel = models.find((m) => m.isDefault)?.id ?? "";
  const cliEffort = models.find((m) => m.id === (model || cliModel))?.defaultEffort;
  const save = (patch: Record<string, unknown>) => saveP.mutate({ id, ...patch });
  // A provider always keeps an effort: a model without the saved one moves to medium, else its lowest.
  const pickModel = (v: string) => {
    setModel(v);
    const fit = effortsFor(info, models, v);
    save(!fit.length || fit.includes(effort) ? { model: v } : { model: v, effort: fit.includes("medium") ? "medium" : fit[0] });
  };
  return (
    <>
      <SheetRow label={t("Model")} tip={t("Used when a task has no model of its own")} className="sheet-wrap">
        {models.length > 0 || listed.isLoading ? (
          <MenuChoice
            className="sheet-val"
            alignRight
            label={t("{provider} model", { provider: info.name })}
            value={model}
            // None picked ("") runs the CLI's own default model, which a list read from the CLI may not hold.
            options={[{ value: "", label: cliModel ? t("Default model ({model})", { model: shortModel(info, models, cliModel) }) : info.models.length ? t("Default model") : t("{provider}'s default", { provider: info.name }) }, ...models.map((m) => ({ value: m.id, label: m.label }))]}
            onChange={pickModel}
          />
        ) : (
          <input aria-label={t("{provider} model", { provider: info.name })} className="input mono ais-input" placeholder={info.local ? "llama3.2" : t("model id")} value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => save({ model })} />
        )}
      </SheetRow>
      <SheetRow label={t("Effort")} tip={t("Higher effort thinks longer: better for conflicts and agent work, slower for commit messages")}>
        {efforts.length ? (
          <>
            <Pips steps={efforts.length} at={efforts.indexOf(effort)} />
            <MenuChoice className="sheet-val" alignRight label={t("{provider} effort", { provider: info.name })} value={effort} options={[...(efforts.includes(effort) ? [] : [{ value: effort, label: cliEffort ? t("Default effort ({effort})", { effort: effortLabel(cliEffort) }) : t("Default") }]), ...efforts.map((e) => ({ value: e, label: effortLabel(e) }))]} onChange={(v) => save({ effort: v })} />
          </>
        ) : (
          <span className="sheet-v none">{info.effort || models.some((m) => m.efforts.length) ? t("Not available for this model") : t("Not available for this provider")}</span>
        )}
      </SheetRow>
    </>
  );
}

/** One provider's page: how Gitnetix connects to it, and the model and effort it runs a task with when the task has none. */
function ProviderPage({ cat, id }: { cat: AiCatalog; id: string }) {
  const { info, status, conf } = cat.providers.find((x) => x.info.id === id)!;
  const inv = [["ai"], ["config"]];
  const saveP = useAction("ai.saveProvider", { invalidate: inv });
  const setDef = useAction("ai.setDefault", { invalidate: inv, success: t("{provider} is now the default AI for every project", { provider: info.name }) });
  const test = useAction<{ ms: number; model: string; reply: string }>("ai.test", { invalidate: inv, success: (r) => t("Responded in {seconds} s with {model}", { seconds: seconds(r.ms), model: r.model }) });
  const signIn = useAction("ai.signIn", { success: t("Opened a terminal — sign in there, then press Test") });
  const method: ConnectMethod = conf?.method && info.methods.includes(conf.method) ? conf.method : info.methods[0];
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(conf?.baseUrl ?? "");
  const methodText =
    method === "cli" && info.local
      ? t("Runs models on this computer through {bin}. Nothing leaves your machine.", { bin: info.bin ?? "" })
      : method === "api" && id === "gemini"
        ? t("Talks to Google's Gemini API with your Gemini API key. Billed to your API account.")
        : methodTexts()[method][1];
  return (
    <div className="ais-grid">
      <SheetBox
        title={t("Connection")}
        sub={info.maker}
        aside={cat.defaultProvider === id ? <span className="tag inv">{t("Default AI for every project")}</span> : <button className="btn btn-sm" onClick={() => setDef.mutate({ id })}>{t("Use as default AI")}</button>}
      >
        <div className="sheet-col">
          {info.methods.length > 1 && (
            <SheetRow label={t("Connects with")}>
              <Seg label={t("Connection method")} value={method} onChange={(m) => saveP.mutate({ id, method: m })} options={info.methods.map((m) => ({ value: m, label: methodTexts()[m][0] }))} />
            </SheetRow>
          )}
          <p className="hint ais-note">{methodText}</p>
          {method === "cli" && (
            <>
              <SheetRow label={status?.cliBin ?? info.bin ?? "CLI"}>
                <span className={`sheet-v${status?.cliPath ? " mono" : " none"}`} title={status?.cliPath ?? undefined}>
                  {status?.cliPath ? tilde(status.cliPath) : t("Not found on your PATH")}
                </span>
              </SheetRow>
              {!status?.cliPath && <p className="hint ais-note">{t("Install it, then come back: Gitnetix checks again automatically.")}</p>}
              {status?.cliBin === "gemini" && (
                <p className="hint ais-note">
                  {tx("This is the older Gemini CLI, which works only with a paid Gemini API key. Install Antigravity ({bin}) to use your Google account.", { bin: <span className="mono">agy</span> })}
                </p>
              )}
              {status?.cliPath && (
                <div className="ais-actions">
                  <button className="btn btn-sm" onClick={() => signIn.mutate({ id })}>{t("Sign in with the CLI")}</button>
                  <button className="btn btn-sm btn-primary" disabled={test.isPending} onClick={() => test.mutate({ id })}>
                    {test.isPending && <span className="spinner" />}
                    {t("Test connection")}
                  </button>
                </div>
              )}
              <p className="hint ais-note">{t("Gitnetix runs the CLI in the background for each task and uses its own sign-in.")}</p>
            </>
          )}
          {method === "api" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveP.mutate({ id, apiKey: key, baseUrl: info.needsUrl ? url : undefined }, { onSuccess: () => { setKey(""); test.mutate({ id }); } });
              }}
            >
              {info.needsUrl && (
                <SheetRow label={t("Base URL")}>
                  <input aria-label={t("Base URL")} className="input mono ais-field" placeholder="https://your-endpoint/v1" value={url} onChange={(e) => setUrl(e.target.value)} />
                </SheetRow>
              )}
              <SheetRow label={t("API key")} tip={status?.hasKey ? t("Saved in your OS keychain") : undefined}>
                {status?.hasKey && <span className="ais-status c-add">{t("Saved in keychain")}</span>}
                <input aria-label={t("API key")} type="password" className="input mono ais-field" placeholder={status?.hasKey ? t("Paste a new key to replace it") : t("Paste your key")} value={key} onChange={(e) => setKey(e.target.value)} />
              </SheetRow>
              <div className="ais-actions">
                <span className="hint grow">{t("Encrypted in your OS keychain. Never written to disk in plain text.")}</span>
                <button className="btn btn-sm btn-primary" disabled={(!key && !status?.hasKey) || saveP.isPending || test.isPending}>
                  {(saveP.isPending || test.isPending) && <span className="spinner" />}
                  {key ? t("Save & test") : t("Test")}
                </button>
              </div>
            </form>
          )}
          {status?.status === "connected" && test.data && <p className="hint ais-note">{t("Last test: “{reply}” in {seconds} s", { reply: test.data.reply, seconds: seconds(test.data.ms) })}</p>}
        </div>
      </SheetBox>
      <SheetBox title={t("Model")} sub={t("when a task has no model of its own")}>
        <div className="sheet-col">
          <ModelRows cat={cat} id={id} />
        </div>
      </SheetBox>
    </div>
  );
}

/** Which AI, model and effort runs each task, by group; a task left on Default AI follows the default. Reset puts each back on the recommendation. */
function Routing({ cat }: { cat: AiCatalog }) {
  const set = useAction("ai.setRoute", { invalidate: [["ai"], ["config"]] });
  const usable = cat.providers.filter((p) => p.conf || p.status?.status !== "none");
  const def = cat.defaultProvider;
  const defName = cat.providers.find((p) => p.info.id === def)?.info.name ?? def;
  const reset = useAction("ai.setDefault", { invalidate: [["ai"], ["config"]], success: t("Every task is back on what Gitnetix recommends for {provider}", { provider: defName }) });
  const tip = t("Which AI handles each job. Each task starts on the model and effort Gitnetix recommends for the default AI. A task left on Default AI runs the default AI's own model. Agents need a CLI provider.");
  return (
    <SheetBox
      title={t("Task routing")}
      sub={
        <span className="ais-tipped" data-tip={tip} tabIndex={0}>
          {t("AI · model · effort")}
        </span>
      }
      aside={
        <button
          className="btn btn-sm"
          disabled={reset.isPending}
          data-tip={t("Every task back on the model and effort Gitnetix recommends for {provider}. Also resets the agent each project kept from its last pick.", { provider: defName })}
          onClick={() => reset.mutate({ id: def })}
        >
          {reset.isPending && <span className="spinner" />}
          {t("Reset to default recommendation")}
        </button>
      }
    >
      <div className="sheet-col">
        <p className="hint sheet-lab-tip">{tip}</p>
        {tasks().map(([group, ids]) => (
          <Fragment key={group}>
            <SheetLabel>{group}</SheetLabel>
            {ids.map((task) => (
              <RouteRow key={task} cat={cat} task={task} usable={usable} set={(r) => set.mutate({ task, ...r })} />
            ))}
          </Fragment>
        ))}
      </div>
    </SheetBox>
  );
}

type RouteSet = { provider: string | null; model: string | null; effort: string | null; permission: string | null; ultracode: boolean | null };

/** One task's AI, model and effort, picked in place; the agent's permissions and ultracode under it. The effort menu lists what the model takes. */
function RouteRow({ cat, task, usable, set }: { cat: AiCatalog; task: string; usable: AiCatalog["providers"]; set: (r: RouteSet) => void }) {
  const names = taskTexts(task);
  const r = cat.routing[task] ?? {};
  // Every change sends the whole route: one left out would be cleared.
  const put = (x: Partial<RouteSet>) => set({ provider: r.provider ?? null, model: r.model ?? null, effort: r.effort ?? null, permission: r.permission ?? null, ultracode: r.ultracode ?? null, ...x });
  const prov = cat.providers.find((p) => p.info.id === (r.provider ?? cat.defaultProvider));
  const listed = useAiModels(prov?.info.id);
  const models = listed.data ?? prov?.info.models ?? [];
  // No model of its own: the provider's default model runs, with its efforts.
  const usual = defaultModel(prov, models);
  const fits = (m: string) => effortsFor(prov?.info, models, m || usual);
  const efforts = fits(r.model ?? "");
  const usualEffort = defaultEffort(prov, models, r.model || usual);
  const follows = !r.provider && !r.model && !r.effort;
  // What Default AI runs this task with. A row on it with a model or effort of its own shows those beside it instead.
  const defProv = cat.providers.find((p) => p.info.id === cat.defaultProvider);
  const defModels = useAiModels(defProv?.info.id).data ?? defProv?.info.models ?? [];
  const defModel = defaultModel(defProv, defModels);
  const defEffort = fitEffort(effortsFor(defProv?.info, defModels, defModel), r.effort ?? "") || defaultEffort(defProv, defModels, defModel);
  const defaultAi = [defProv?.info.name, ...(r.provider || follows ? [shortModel(defProv?.info, defModels, defModel), defEffort && effortTexts(defEffort).lower] : [])].filter(Boolean).join(" · ");
  return (
    <>
      <SheetRow label={names.label} className="sheet-wrap ais-route">
        <span className="ais-route-v">
          <MenuChoice
            className={`sheet-val${r.provider ? "" : " ais-unset"}`}
            alignRight
            label={names.label}
            value={r.provider ?? ""}
            options={[{ value: "", label: defaultAi ? t("Default AI ({provider})", { provider: defaultAi }) : t("Default AI") }, ...usable.map((p) => ({ value: p.info.id, label: p.info.name }))]}
            onChange={(v) => put({ provider: v || null, model: null })}
          />
          {/* A task on Default AI with nothing of its own reads just that; picking an AI brings its model and effort. */}
          {!follows && (models.length > 0 || listed.isLoading ? (
            <MenuChoice
              className="sheet-val ais-sub"
              alignRight
              label={names.model}
              value={r.model ?? ""}
              options={[{ value: "", label: usual ? t("default model ({model})", { model: shortModel(prov?.info, models, usual) }) : t("default model") }, ...models.map((m) => ({ value: m.id, label: shortModel(prov?.info, models, m.id) }))]}
              onChange={(v) => put({ model: v || null, effort: fitEffort(fits(v), r.effort ?? "") || null })}
            />
          ) : (
            <input aria-label={names.model} className="input mono ais-input" placeholder={t("model id")} defaultValue={r.model ?? ""} onBlur={(e) => put({ model: e.target.value || null })} />
          ))}
          {!follows && efforts.length > 0 && (
            <MenuChoice
              className="sheet-val ais-sub"
              alignRight
              label={names.effort}
              value={r.effort ?? ""}
              options={[{ value: "", label: usualEffort ? t("default effort ({effort})", { effort: effortTexts(usualEffort).lower }) : t("default effort") }, ...efforts.map((e) => ({ value: e, label: effortTexts(e).lower }))]}
              onChange={(v) => put({ effort: v || null })}
            />
          )}
        </span>
      </SheetRow>
      {task === "agent" && takesPermissions(prov?.info.id) && <SheetChoice sub label={t("Permissions")} value={r.permission ?? ""} options={permissions()} onChange={(v) => put({ permission: v || null })} />}
      {task === "agent" && takesUltracode(prov?.info.id, models, r.model || usual) && (
        <label className="sheet-row sub">
          <SheetKey label="Ultracode" />
          <input type="checkbox" role="switch" className="switch" aria-label={t("Free-form agent ultracode")} checked={!!r.ultracode} onChange={() => put({ ultracode: !r.ultracode || null })} />
        </label>
      )}
    </>
  );
}
