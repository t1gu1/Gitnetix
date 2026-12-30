import { useEffect, useState } from "react";

import { useAction, useAiCatalog, useAiModels, useConfig, useTemplates } from "../api/hooks";
import type { GenLangs, Template } from "../api/types";
import { defaultModel, MenuChoice } from "../components/AgentPicker";
import { Icon } from "../components/Icon";
import { PageTools, SheetBox, SheetKey, SheetRow, SheetSwitch } from "../components/Sheet";
import { Busy, Confirm, LANGS, Loading, RELEASE_LANGS, Seg } from "../components/ui";
import { TextArea } from "../components/WriteBox";
import { list as listOf, locale, t, tn, tx } from "../i18n";
import { useNav } from "../lib/nav";

const inv = [["templates"], ["config"]];

/**
 * Templates in the settings panel: a box per job, its templates as rows. The radio picks the one a job uses by default,
 * a global skill switches on and off, and a name opens the template's editor page. `sub`: that template's id, when its page is open.
 */
export function TemplatesPanes({ sub, open, back }: { sub?: string; open: (id: string, title?: string) => void; back: () => void }) {
  const q = useTemplates();
  const cfg = useConfig().data;
  const save = useAction<Template>("templates.save", { invalidate: inv, success: t("Template saved") });
  const setDef = useAction("templates.setDefault", { invalidate: inv });
  if (!q.data) return <Loading />;
  if (sub) return <TemplateEditor key={sub} id={sub} open={open} back={back} />;
  const { templates: list, kinds, team = [] } = q.data;
  const unaffected = listOf(kinds.filter((k) => k.id !== "global" && !k.globals).map((k) => k.label));
  const scope = (tpl: Template) => (tpl.scope === "all" ? t("All projects") : (cfg?.projects.find((p) => p.id === tpl.scope)?.name ?? t("One project")));
  const edit = (t: Template) => open(`templates:${t.id}`, t.name);
  const create = (kind: string) => {
    // The body is the prompt the AI gets until the user rewrites it: it stays English.
    const body = kind === "global" ? "Describe how the AI should write, whatever the template." : "Describe what the AI should write.\n\nWrite the result in {language}.";
    save.mutate({ template: { id: "", kind, name: t("New template"), scope: "all", isDefault: kind === "global", body, rules: [], model: null } }, { onSuccess: edit });
  };
  const box = (k: (typeof kinds)[number]) => {
    const global = k.id === "global";
    const mine = list.filter((t) => t.kind === k.id);
    return (
      <SheetBox
        key={k.id}
        title={k.label}
        sub={
          global && (
            <span className="ais-tipped" data-tip={t("While on, these instructions go in front of every other template. Not sent with {kinds}.", { kinds: unaffected })} tabIndex={0}>
              {t("in front of every template")}
            </span>
          )
        }
        aside={
          <button className="btn btn-ghost btn-sm btn-icon" aria-label={t("New {kind} template", { kind: k.label })} data-tip={t("New template")} disabled={save.isPending} onClick={() => create(k.id)}>
            <Icon name="plus" size={12} />
          </button>
        }
      >
        <div className="sheet-col" role={global ? undefined : "radiogroup"} aria-label={global ? undefined : t("{kind} used by default", { kind: k.label })}>
          {mine.map((tpl) => (
            <div key={tpl.id} className="sheet-row tpl-row">
              {!global && (
                <label className="check tpl-pick" data-tip={tpl.isDefault ? t("Used by default") : t("Use it by default")}>
                  <input type="radio" name={`tpl-${k.id}`} aria-label={t("Use {name} by default", { name: tpl.name })} checked={tpl.isDefault} onChange={() => setDef.mutate({ id: tpl.id })} />
                </label>
              )}
              <button type="button" className="tpl-open" onClick={() => edit(tpl)}>
                <span className="sheet-k">{tpl.name}</span>
                {tpl.isDefault && !global && <span className="tpl-def">{t("template|default")}</span>}
                <span className="tpl-scope">{scope(tpl)}</span>
                <Icon name="chevronRight" size={12} />
              </button>
              {/* A global skill is on or off, like every switch at the end of its row. */}
              {global && <input type="checkbox" role="switch" className="switch" aria-label={t("{name} on", { name: tpl.name })} checked={tpl.isDefault} disabled={save.isPending} onChange={() => save.mutate({ template: { ...tpl, isDefault: !tpl.isDefault } })} />}
            </div>
          ))}
          {!mine.length && <p className="hint tpl-none">{t("No template yet: the job uses its built-in prompt.")}</p>}
        </div>
      </SheetBox>
    );
  };
  const half = Math.ceil(kinds.length / 2);
  // An enterprise's templates are its admins' to change: shown, not edited.
  const shared = team.map((s) => (
    <SheetBox key={s.by} title={t("From {enterprise}", { enterprise: s.by })} sub={<span className="ais-tipped" data-tip={s.projects.length ? t("Used before yours on {projects}", { projects: listOf(s.projects) }) : t("Used before yours on its projects, none on this computer")} tabIndex={0}>{t("used first on its projects")}</span>}>
      <div className="sheet-col">
        {s.templates.map((t) => (
          <SheetRow key={t.id} label={t.name}>
            <span className="sheet-v">{kinds.find((k) => k.id === t.kind)?.label ?? t.kind}</span>
          </SheetRow>
        ))}
      </div>
    </SheetBox>
  ));
  return (
    <div className="tpl-grid">
      <PageTools>
        <span className="hint">{tn(list.length, "{n} template", "{n} templates")}</span>
      </PageTools>
      <div className="tpl-stack">
        {shared}
        {kinds.slice(0, half).map(box)}
      </div>
      <div className="tpl-stack">
        {kinds.slice(half).map(box)}
        <p className="hint">
          {tx("A template for one project shows that project's name instead of All projects. {language} is filled in when you generate.", { language: <span className="mono">{"{language}"}</span> })}
        </p>
      </div>
    </div>
  );
}

/** One template's page: its instructions beside its name, scope, rules and model, then a preview run on the open project. */
function TemplateEditor({ id, open, back }: { id: string; open: (id: string, title?: string) => void; back: () => void }) {
  const nav = useNav();
  const q = useTemplates();
  const cfg = useConfig().data;
  const project = cfg?.projects.find((p) => p.id === nav.projectId);
  const save = useAction<Template>("templates.save", { invalidate: inv, success: t("Template saved") });
  const del = useAction("templates.delete", { invalidate: inv, success: t("Template deleted") });
  const setDef = useAction("templates.setDefault", { invalidate: inv });
  const run = useAction<{ output: string; source: string }>("templates.preview");
  const tpl = q.data?.templates.find((t) => t.id === id);
  const claudeModels = useAiModels("claude").data;
  const [draft, setDraft] = useState<Template | null>(tpl ? structuredClone(tpl) : null);
  // The model AI setup gives the template's task: the changelog ones run as release notes.
  const ai = useAiCatalog().data;
  const route = ai?.routing[draft?.kind.startsWith("changelog") ? "release" : draft?.kind ?? ""];
  const prov = ai?.providers.find((p) => p.info.id === (route?.provider ?? ai.defaultProvider));
  const provModels = useAiModels(prov?.info.id).data ?? prov?.info.models ?? [];
  const usual = route?.model || defaultModel(prov, provModels);
  const [picked, setPicked] = useState("");
  const [preview, setPreview] = useState<{ output: string; source: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // The list arrives after the page opens on a fresh load.
  useEffect(() => {
    if (tpl && !draft) setDraft(structuredClone(tpl));
  }, [tpl]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!q.data) return <Loading />;
  if (!tpl || !draft) return <p className="hint">{t("This template was deleted. Go back to the templates.")}</p>;
  const kinds = q.data.kinds;
  const kind = kinds.find((k) => k.id === draft.kind);
  // The preview's language: the project's for this kind of text, else the interface's.
  const langs = draft.kind === "release" ? RELEASE_LANGS : LANGS;
  const saved = project?.genLang[draft.kind as keyof GenLangs];
  const lang = picked || (saved && langs.some((l) => l.value === saved) ? saved : locale());
  const isGlobal = draft.kind === "global";
  const unaffected = listOf(kinds.filter((k) => k.id !== "global" && !k.globals).map((k) => k.label));
  const dirty = JSON.stringify(draft) !== JSON.stringify(tpl);
  const setRule = (i: number, value: boolean | number) => {
    const rules = [...draft.rules];
    rules[i] = { ...rules[i], value };
    setDraft({ ...draft, rules });
  };
  return (
    <div className="tpl-edit">
      <SheetBox title={t("Instructions")}>
        <div className="tpl-body">
          {isGlobal && <p className="hint">{t("While on, these instructions go in front of every other template. Not sent with {kinds}.", { kinds: unaffected })}</p>}
          {kind && !isGlobal && !kind.globals && <p className="hint">{t("Global skills are not sent with this template.")}</p>}
          <TextArea aria-label={t("Instructions")} className="mono tpl-text" rows={18} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          <div className="tpl-insert">
            <span className="hint">{t("Insert")}</span>
            {kind?.variables.map((v) => (
              <button key={v.name} className="btn btn-sm mono" data-tip={v.hint} onClick={() => setDraft({ ...draft, body: draft.body + v.name })}>
                {v.name}
              </button>
            ))}
            <span className="hint tpl-fill">{t("{language} is filled in when you generate", { language: "{language}" })}</span>
          </div>
        </div>
      </SheetBox>
      <div className="tpl-stack">
        <SheetBox
          title={kind?.label ?? t("Template")}
          aside={
            <>
              <button className="btn btn-sm btn-ghost" onClick={() => save.mutate({ template: { ...draft, id: "", name: t("{name} (copy)", { name: draft.name }), isDefault: false } }, { onSuccess: (t) => open(`templates:${t.id}`, t.name) })}>
                <Icon name="copy" size={12} />
                {t("Duplicate")}
              </button>
              <button className="btn btn-sm btn-ghost btn-danger" onClick={() => setDeleting(true)}>
                <Icon name="trash" size={12} />
                {t("Delete")}
              </button>
              <button className="btn btn-sm btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate({ template: draft }, { onSuccess: (t) => open(`templates:${t.id}`, t.name) })}>
                {t("Save")}
              </button>
            </>
          }
        >
          <div className="sheet-col">
            <SheetRow label={t("Name")}>
              <input aria-label={t("Name")} className="input tpl-field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </SheetRow>
            <SheetRow label={t("Applies to")}>
              <Seg
                label={t("Applies to")}
                value={draft.scope === "all" ? "all" : "project"}
                onChange={(v) => setDraft({ ...draft, scope: v === "all" ? "all" : (nav.projectId ?? "all") })}
                options={[{ value: "all", label: t("All projects") }, { value: "project", label: project ? t("{project} only", { project: project.name }) : t("This project only") }]}
              />
            </SheetRow>
            {isGlobal ? (
              <SheetSwitch
                label={t("skill|On")}
                tip={t("In front of every other template while on")}
                on={!!tpl.isDefault}
                disabled={save.isPending}
                flip={() => {
                  const on = !tpl.isDefault;
                  save.mutate({ template: { ...tpl, isDefault: on } });
                  setDraft({ ...draft, isDefault: on });
                }}
              />
            ) : (
              <SheetRow label={t("Default")} tip={t("The template its job uses unless another is picked")}>
                {tpl.isDefault ? <span className="sheet-v">{t("Used by default")}</span> : <button className="btn btn-sm" onClick={() => setDef.mutate({ id: draft.id })}>{t("Set as default")}</button>}
              </SheetRow>
            )}
            {!isGlobal && (
              <SheetRow label={t("Model")} tip={t("Overrides the model from task routing in AI setup")} className="sheet-wrap">
                <MenuChoice
                  className="sheet-val"
                  alignRight
                  label={t("Model")}
                  value={draft.model ?? ""}
                  options={[{ value: "", label: usual ? t("Use AI setup default ({model})", { model: provModels.find((m) => m.id === usual)?.label ?? usual }) : t("Use AI setup default") }, ...(claudeModels ?? []).map((m) => ({ value: m.id, label: m.label }))]}
                  onChange={(v) => setDraft({ ...draft, model: v || null })}
                />
              </SheetRow>
            )}
            {dirty && <p className="hint tpl-dirty">{t("Unsaved changes")}</p>}
          </div>
        </SheetBox>
        {draft.rules.length > 0 && (
          <SheetBox title={t("Rules")}>
            <div className="sheet-col">
              {draft.rules.map((r, i) =>
                r.kind === "check" ? (
                  <SheetSwitch key={r.key} label={r.label} on={!!r.value} flip={() => setRule(i, !r.value)} />
                ) : (
                  <div key={r.key} className="sheet-row">
                    <SheetKey label={r.label} />
                    <span className="mono faint tpl-var">{`{${r.key}}`}</span>
                    <input aria-label={r.label} type="number" className="input tpl-num" value={Number(r.value)} onChange={(e) => setRule(i, Number(e.target.value))} />
                  </div>
                ),
              )}
            </div>
          </SheetBox>
        )}
        <SheetBox
          title={t("Preview")}
          aside={
            !isGlobal && (
              <button
                className="btn btn-sm"
                disabled={!nav.projectId || run.isPending || dirty}
                data-tip={dirty ? t("Save first") : undefined}
                onClick={() => run.mutate({ projectId: nav.projectId!, id: draft.id, language: lang }, { onSuccess: setPreview })}
              >
                <Busy on={run.isPending}>
                  <Icon name="sparkle" size={12} />
                </Busy>
                {preview ? t("Run again") : t("Run preview")}
              </button>
            )
          }
        >
          <div className="tpl-body">
            {isGlobal ? (
              <p className="hint">{t("A global skill has no preview of its own. Preview another template to see its output with the global skills that are on.")}</p>
            ) : (
              <>
                <div className="tpl-lang">
                  <span className="muted">{t("Generate in")}</span>
                  <Seg label={t("Generate in")} value={lang} onChange={setPicked} options={langs} />
                </div>
                <p className="hint">
                  {preview
                    ? tx("Ran on {source}. Nothing is committed or posted.", { source: <span className="mono">{preview.source}</span> })
                    : nav.projectId
                      ? t("Runs this template on real data from the open project. Nothing is committed or posted.")
                      : t("Open a project to preview.")}
                </p>
                {preview ? <pre className="pre">{preview.output}</pre> : <div className="empty card">{t("No preview yet.")}</div>}
              </>
            )}
          </div>
        </SheetBox>
      </div>
      {deleting && (
        <Confirm title={t("Delete template")} sub={draft.name} action={t("Delete template")} busy={del.isPending} onBack={() => setDeleting(false)} onConfirm={() => del.mutate({ id: draft.id }, { onSuccess: back })}>
          {t("Its prompt and rules are deleted.")}
        </Confirm>
      )}
    </div>
  );
}
