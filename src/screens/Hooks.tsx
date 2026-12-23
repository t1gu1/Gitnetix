import { useRef, useState } from "react";

import { useHookRuns, useProjectPrefs } from "../api/hooks";
import type { Hook, HookRun, Project } from "../api/types";
import { Icon } from "../components/Icon";
import { Seg } from "../components/ui";
import { t, tn } from "../i18n";
import { ago } from "../lib/format";
import { composing } from "../lib/keys";

/* Settings › Hooks: terminal commands the open project runs at moments Gitnetix makes happen. The moments on the left,
   with how their last run went; the picked one on the right, a field per command. */

/** `run`: the name of the moment's on/off switch. */
type Moment = { id: string; group: "branch" | "worktree" | "release"; label: string; title: string; run: string; where: string; when: string; vars: string[] };

/**
 * Keep in step with `label` in crates/core/src/hooks.rs and the variables each call site in app.rs sets. A function, not
 * a constant: its texts are translated while the page renders.
 */
const moments = (): Moment[] => [
  { id: "branchCreated", group: "branch", label: t("branch|Created"), title: t("When a branch is created"), run: t("Run the commands when a branch is created"), where: t("Its worktree when it gets one, else the main checkout"), when: t("Once the branch exists and its worktree files are copied. An agent started with it waits for it, up to 30 seconds"), vars: ["BRANCH", "PARENT", "WORKTREE", "MAIN"] },
  { id: "branchSwitched", group: "branch", label: t("branch|Switched"), title: t("When the main checkout switches branch"), run: t("Run the commands when the main checkout switches branch"), where: t("The main checkout"), when: t("Once the switch is done"), vars: ["BRANCH", "FROM", "MAIN"] },
  { id: "branchMerged", group: "branch", label: t("branch|Merged"), title: t("When a branch is merged"), run: t("Run the commands when a branch is merged"), where: t("The main checkout"), when: t("Once the merge is done, and pushed when asked"), vars: ["BRANCH", "INTO", "MAIN"] },
  { id: "branchDeleted", group: "branch", label: t("branch|Deleted"), title: t("When a branch is deleted"), run: t("Run the commands when a branch is deleted"), where: t("The main checkout"), when: t("Once the branch is deleted, after its worktree is removed"), vars: ["BRANCH", "MAIN"] },
  { id: "worktreeCreated", group: "worktree", label: t("worktree|Created"), title: t("When a worktree is created"), run: t("Run the commands when a worktree is created"), where: t("The new worktree"), when: t("Once its worktree files are copied. An agent started in it waits for it, up to 30 seconds"), vars: ["BRANCH", "WORKTREE", "MAIN"] },
  { id: "worktreeRemoved", group: "worktree", label: t("worktree|Removed"), title: t("When a worktree is removed"), run: t("Run the commands when a worktree is removed"), where: t("The worktree, while its files are still there"), when: t("Before Gitnetix removes it: the removal waits for the commands"), vars: ["BRANCH", "WORKTREE", "MAIN"] },
  { id: "releaseCreated", group: "release", label: t("release|Created"), title: t("When a release is created"), run: t("Run the commands when a release is created"), where: t("The main checkout"), when: t("Once its release branch exists"), vars: ["BRANCH", "VERSION", "MAIN"] },
  { id: "releasePublished", group: "release", label: t("release|Published"), title: t("When a version is tagged"), run: t("Run the commands when a version is tagged"), where: t("The main checkout"), when: t("Once the tag is created, and pushed when asked"), vars: ["BRANCH", "VERSION", "TAG", "MAIN"] },
];

const varTips = (): Record<string, string> => ({
  BRANCH: t("The branch: feat/login, release/2.4.0"),
  PARENT: t("The branch it started from and merges into"),
  FROM: t("The branch the main checkout was on"),
  INTO: t("The branch it was merged into"),
  WORKTREE: t("The worktree's folder"),
  MAIN: t("The main checkout's folder"),
  VERSION: t("The version: 2.4.0"),
  TAG: t("The tag: v2.4.0"),
});

// shortcut: the browser this page runs in names the shell's syntax; a phone driving a Windows desktop gets $NAME, upgrade if the companion needs it.
const WIN = /Windows/.test(navigator.userAgent);
const ref = (v: string) => (WIN ? `%GITNETIX_${v}%` : `$GITNETIX_${v}`);

const EMPTY: Hook = { commands: [], keepGoing: false, off: false };

/** How a moment's row on the left reads: its commands, and how its last run went. */
function status(hook: Hook, run?: HookRun) {
  const n = hook.commands.length;
  if (!n) return { text: t("No commands") };
  if (hook.off) return { text: tn(n, "Off, {n} command", "Off, {n} commands") };
  if (!run) return { text: tn(n, "{n} command", "{n} commands"), dot: "" };
  return run.ok ? { text: tn(n, "{n} command, ran {when}", "{n} commands, ran {when}", { when: ago(run.at) }), dot: "ok" } : { text: tn(n, "{n} command, failed {when}", "{n} commands, failed {when}", { when: ago(run.at) }), dot: "err" };
}

export function HooksPage({ project: p, open }: { project: Project; open: (id: string) => void }) {
  const prefs = useProjectPrefs(p.id);
  const runs = useHookRuns(p.id).data ?? {};
  const all = moments();
  const [picked, setPicked] = useState(all[0].id);
  const m = all.find((x) => x.id === picked)!;
  const hook: Hook = { ...EMPTY, ...prefs.hooks[m.id] };
  const save = (next: Partial<Hook>) => prefs.setHooks({ ...prefs.hooks, [m.id]: { ...hook, ...next } });
  const groups = [...new Set(all.map((x) => x.group))];
  const heads = { branch: t("Branches"), worktree: t("Worktrees"), release: t("Releases") };
  return (
    <section className="sheet-box hk" aria-label={t("Hooks")}>
      <nav className="hk-rail" aria-label={t("Moments")}>
        {groups.map((g) => (
          <div key={g} className="hk-group">
            <h3 className="label hk-lab">{heads[g]}</h3>
            {all.filter((x) => x.group === g).map((x) => {
              const s = status({ ...EMPTY, ...prefs.hooks[x.id] }, runs[x.id]);
              return (
                <button key={x.id} className="hk-moment" aria-current={x.id === picked || undefined} onClick={() => setPicked(x.id)}>
                  <span className={s.dot == null ? "hk-name none" : "hk-name"}>{x.label}</span>
                  <span className="hint hk-sub">
                    {s.dot != null && <span className={`hk-dot ${s.dot}`} aria-hidden />}
                    {s.text}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
        <p className="hint hk-foot">{t("Each line runs on its own in your login shell, in the folder each moment names. Their output goes to the Logs.")}</p>
      </nav>
      <Detail key={m.id} m={m} hook={hook} run={runs[m.id]} save={save} open={open} />
    </section>
  );
}

/** The picked moment: where and when it runs, its commands, the variables they read, its last run. */
function Detail({ m, hook, run, save, open }: { m: Moment; hook: Hook; run?: HookRun; save: (next: Partial<Hook>) => void; open: (id: string) => void }) {
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const tips = varTips();
  const add = (lines: string[]) => {
    const more = lines.map((l) => l.trim()).filter(Boolean);
    if (more.length) save({ commands: [...hook.commands, ...more] });
    setTyped("");
  };
  const set = (i: number, line: string) => {
    const t = line.trim();
    if (t === hook.commands[i]) return;
    save({ commands: t ? hook.commands.map((c, j) => (j === i ? t : c)) : hook.commands.filter((_, j) => j !== i) });
  };
  const insert = (v: string) => {
    setTyped((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}${ref(v)}`);
    field.current?.focus();
  };
  return (
    <div className="hk-det">
      <header className="hk-h">
        <h3>{m.title}</h3>
        {hook.commands.length > 0 && (
          <label className="hk-on">
            <span className="hint">{hook.off ? t("hook|Off") : t("hook|On")}</span>
            <input type="checkbox" role="switch" className="switch" aria-label={m.run} checked={!hook.off} onChange={() => save({ off: !hook.off })} />
          </label>
        )}
      </header>
      <dl className="hk-kv">
        <dt>{t("Runs in")}</dt>
        <dd>{m.where}</dd>
        <dt>{t("hook|Runs")}</dt>
        <dd>{m.when}</dd>
        <dt>{t("If one fails")}</dt>
        <dd>
          <Seg label={t("If a command fails")} value={hook.keepGoing ? "go" : "stop"} onChange={(v) => save({ keepGoing: v === "go" })} options={[{ value: "stop", label: t("hook|Stop") }, { value: "go", label: t("Keep going") }]} />
          <span className="hint">{m.id === "worktreeRemoved" ? (hook.keepGoing ? t("The worktree is removed anyway") : t("The worktree stays")) : hook.keepGoing ? t("The next commands still run") : t("The next commands don't run")}</span>
        </dd>
      </dl>
      <h4 className="label hk-lab">{t("Commands")}</h4>
      <ol className="hk-cmds">
        {hook.commands.map((c, i) => (
          <li key={`${i}:${c}`} className="hk-cmd">
            <span className="hk-n mono">{i + 1}</span>
            <input
              className="input mono grow"
              aria-label={t("Command {n}", { n: i + 1 })}
              defaultValue={c}
              spellCheck={false}
              onBlur={(e) => set(i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !composing(e)) e.currentTarget.blur();
                if (e.key === "Escape") {
                  // Back to the saved line, without closing the settings.
                  e.stopPropagation();
                  e.currentTarget.value = c;
                  e.currentTarget.blur();
                }
              }}
            />
            <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Remove command {n}", { n: i + 1 })} data-tip={t("Remove")} onClick={() => save({ commands: hook.commands.filter((_, j) => j !== i) })}>
              <Icon name="close" size={12} />
            </button>
          </li>
        ))}
      </ol>
      <form
        className="hk-add"
        onSubmit={(e) => {
          e.preventDefault();
          add([typed]);
        }}
      >
        <input
          ref={field}
          className="input mono grow"
          aria-label={t("Add a command")}
          placeholder={hook.commands.length ? t("Another command") : t("A command, as in a terminal")}
          value={typed}
          spellCheck={false}
          onChange={(e) => setTyped(e.target.value)}
          onPaste={(e) => {
            // A text field drops the line breaks of a pasted script: each line is a command.
            const text = e.clipboardData.getData("text");
            if (!text.includes("\n")) return;
            e.preventDefault();
            add(text.split(/\r?\n/));
          }}
        />
        <button className="btn btn-sm" disabled={!typed.trim()}>
          <Icon name="plus" size={12} />
          {t("Add")}
        </button>
      </form>
      <div className="hk-sec">
        <h4 className="label hk-lab">{t("Variables")}</h4>
        <span className="hint">{t("Click to add to the command")}</span>
      </div>
      <div className="hk-vars">
        {m.vars.map((v) => (
          <button key={v} type="button" className="hk-var mono" data-tip={tips[v]} onClick={() => insert(v)}>
            {ref(v)}
          </button>
        ))}
      </div>
      <div className="hk-sec">
        <h4 className="label hk-lab">{t("Last run")}</h4>
        {run && <span className="hint">{[run.branch, ago(run.at)].filter(Boolean).join(", ")}</span>}
        <button className="sheet-val hk-logs" onClick={() => open("logs")}>
          {t("All in Logs")}
          <Icon name="chevronRight" size={12} />
        </button>
      </div>
      {run ? (
        <pre className="hk-out">
          {run.steps.map((s, i) => (
            <span key={i}>
              <span className="hk-prompt">$ </span>
              <span className="hk-line">{s.command}</span>
              {"\n"}
              {s.output.trimEnd() && `${s.output.trimEnd()}\n`}
              {s.code !== 0 && <span className="hk-fail">{s.code == null ? t("Did not run") : t("Exited with {code}", { code: s.code })}{"\n"}</span>}
            </span>
          ))}
          {!run.ok && run.steps.length < hook.commands.length && !hook.keepGoing && <span className="hint">{t("The next commands did not run.")}</span>}
        </pre>
      ) : (
        <p className="hint">{hook.commands.length ? t("Not run since Gitnetix started.") : t("Add a command, and its output shows here after its first run.")}</p>
      )}
    </div>
  );
}
