import { useState } from "react";

import { useAction, useAiOn, useOverview, usePendingBranches, usePendingMerges, useProjectPrefs, useSuggestedVersion, useTagV, withV } from "../api/hooks";
import type { BranchView, PublishResult, ReleaseView } from "../api/types";
import { Modal, Seg } from "../components/ui";
import { TextArea } from "../components/WriteBox";
import { t, tx } from "../i18n";

type Bump = "major" | "minor" | "patch" | "custom";

/** A version git can tag (the leading "v" already stripped): a digit first, then letters, digits, dots and dashes, no "..", not ending in "." or ".lock". The backend checks the same. */
const publishable = (version: string) => /^[0-9][0-9A-Za-z.-]*$/.test(version) && !version.includes("..") && !version.endsWith(".") && !version.endsWith(".lock");

/** A tag name typed in full (Custom): the backend's rule, a branch name's characters, not starting with a dash or a dot, no "..", not ending in ".", "/" or ".lock". */
const tagName = (t: string) => /^[A-Za-z0-9_][A-Za-z0-9/_.-]*$/.test(t) && !t.includes("..") && !/(\.|\/|\.lock)$/.test(t);

/** What the action reads as: it updates the changelog only when the project has one. */
export const publishName = (hasChangelog: boolean) => (hasChangelog ? t("Create tag & Update changelog") : t("Create tag"));

/** Releases a branch where it stands: CHANGELOG.md dated, its tip tagged, both pushed to origin. No other branch moves. */
export function PublishModal({ pid, view, onClose }: { pid: string; view: BranchView; onClose: () => void }) {
  const ov = useOverview(pid).data;
  const prefs = useProjectPrefs(pid).dialogs;
  const tagV = useTagV(pid);
  const b = view.name;
  // A release branch goes out as its own version; any other picks the next one.
  const fixed = view.role === "release" && view.release ? view.release : null;
  const [bump, setBump] = useState<Bump>("minor");
  // Custom: the tag's full name, as typed; the other tabs fill it from the next version.
  const [custom, setCustom] = useState("");
  const isCustom = !fixed && bump === "custom";
  // A merge into this branch still running (a release merged into main): until it ends, the release branch still
  // counts as taken (0.39.0 instead of 0.38.0) and the tip to tag has not moved, so both wait for it.
  const merging = usePendingMerges(pid, b)[0];
  const suggested = useSuggestedVersion(pid, bump === "custom" ? "minor" : bump, !fixed && !isCustom && !merging);
  // A custom tag dates the changelog under its name, without a "v" before a digit (the backend does the same).
  const version = isCustom ? custom.replace(/^v(?=\d)/, "") : (fixed ?? suggested.data?.version ?? "").replace(/^v/, "");
  const valid = isCustom ? tagName(custom) : publishable(version);
  const tag = isCustom ? custom : tagV.label(version || "x.y.z");
  const hasChangelog = !!ov?.hasChangelog;
  // Same gate as "Update changelog" in the branch menu.
  const canChangelog = useAiOn("release") && hasChangelog;
  const [updateLog, setUpdateLog] = useState(prefs.shipChangelog);
  // What the user asks of that AI step; empty lets it write the entries its own way.
  const [aiRequest, setAiRequest] = useState("");
  // Planned on another release branch: its tag is that branch's to create.
  // Looks merged into this branch (nothing of its own left over it, and the branch moved past it): publishing
  // here releases it. The backend makes sure its commits really came in through a merge.
  const mergedHere = (r: ReleaseView) => {
    const v = ov?.branches.find((x) => x.name === r.branch);
    return v?.parent === b && v.ahead === 0 && v.behind > 0;
  };
  const planned = version ? ov?.releases.find((r) => r.open && r.branch !== b && r.version.replace(/^v/i, "") === version && !mergedHere(r)) : undefined;
  // The AI changelog step runs inside the publish, after its checks: a refused publish leaves no changelog commit behind.
  const publish = useAction<PublishResult, { projectId: string; branch: string; version: string; v: boolean; tag?: string; aiChangelog: boolean; aiRequest?: string }>("branches.publish", {
    invalidate: [["overview", pid], ["commits", pid], ["projects"]],
    success: (r) =>
      r.pushed
        ? r.changelog
          ? t("Updated the changelog, created {tag} and pushed it with {branch}", { tag: r.tag, branch: b })
          : t("Created {tag} and pushed it with {branch}", { tag: r.tag, branch: b })
        : r.changelog
          ? t("Updated the changelog and created {tag}. It stays local: this project has no origin", { tag: r.tag })
          : t("Created {tag}. It stays local: this project has no origin", { tag: r.tag }),
  });
  // One started from another dialog on this branch, still running.
  const running = usePendingBranches("branches.publish", pid).includes(b) && !publish.isPending;
  // A release branch's base gets the release only by merging it.
  const base = view.role === "release" ? view.parent || ov?.defaultBranch : undefined;
  // Planned for this release, not in it yet: publishing now goes without them. Gone ones have nothing left to merge.
  const rel = view.role === "release" ? ov?.releases.find((r) => r.open && r.branch === b) : undefined;
  const unmerged = rel ? (ov?.branches.filter((x) => x.release === rel.version && x.name !== b && x.exists && !x.merged) ?? []) : [];
  const badVersion =
    version &&
    !valid && (
      <span className="hint c-del">
        {isCustom ? t("Not a tag name git takes: letters, digits, dots, dashes, underscores or slashes, not starting with a dash.") : t("Not a version git can tag: a digit first, then letters, digits, dots or dashes, like 1.3.0.")}
      </span>
    );
  // The "v" choice, saved for the project: shown above the tag it shapes; a custom tag is taken as written.
  const prefix = !isCustom && (
    <div className="field">
      <span className="flabel">{t("Prefix")}</span>
      <Seg
        grid
        label={t("Prefix")}
        value={tagV.v ? "v" : "plain"}
        onChange={(k) => tagV.setV(k === "v")}
        options={[
          { value: "v", label: <span className="mono">{withV(true, version || "x.y.z")}</span> },
          { value: "plain", label: <span className="mono">{withV(false, version || "x.y.z")}</span> },
        ]}
      />
    </div>
  );
  return (
    <Modal
      title={publishName(hasChangelog)}
      sub={<span className="mono">{b}</span>}
      // Stays open while publishing, so its outcome shows here and it can't be started twice.
      onClose={() => !publish.isPending && onClose()}
      footer={
        <button
          className="btn btn-primary btn-md"
          disabled={!valid || !!planned || publish.isPending || running || !!merging}
          onClick={() => publish.mutate({ projectId: pid, branch: b, version, v: tagV.v, tag: isCustom ? custom : undefined, aiChangelog: canChangelog && updateLog, aiRequest: canChangelog && updateLog ? aiRequest.trim() : undefined }, { onSuccess: onClose })}
        >
          {publish.isPending && <span className="spinner" />}
          {publish.isPending ? (hasChangelog ? t("Updating changelog & creating tag…") : t("Creating tag…")) : version ? t("Create tag {tag}", { tag }) : t("Create tag")}
        </button>
      }
    >
      {fixed ? (
        <>
          <div className="field">
            <span className="flabel">{t("Version")}</span>
            <span className="mono">{fixed}</span>
            {badVersion}
          </div>
          {prefix}
        </>
      ) : (
        <>
          <Seg
            grid
            label={t("Version")}
            value={bump}
            onChange={(k) => {
              // Custom starts from the tag shown, ready to edit.
              if (k === "custom" && !isCustom) setCustom(version ? tag : "");
              setBump(k);
            }}
            options={[{ value: "major", label: t("Major") }, { value: "minor", label: t("Minor") }, { value: "patch", label: t("Patch") }, { value: "custom", label: t("Custom") }]}
          />
          {prefix}
          <div className="field">
            <label htmlFor="pub-tag">{t("Tag")}</label>
            <input
              id="pub-tag"
              className="input mono"
              placeholder={tagV.label("1.3.0")}
              value={isCustom ? custom : version ? tag : ""}
              // Typing goes to Custom: the tag is then exactly what is written.
              onChange={(e) => {
                setCustom(e.target.value.trim());
                setBump("custom");
              }}
              autoFocus
            />
            {badVersion}
          </div>
        </>
      )}
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {hasChangelog && (
          <>
            {version
              ? tx("The Unreleased section of CHANGELOG.md becomes {version}, dated today, committed on {branch}.", { version, branch: <span className="mono">{b}</span> })
              : tx("The Unreleased section of CHANGELOG.md becomes the version, dated today, committed on {branch}.", { branch: <span className="mono">{b}</span> })}{" "}
          </>
        )}
        {ov?.remote
          ? tx("The tag {tag} is created on the tip of {branch}, then {branch} and the tag are pushed to origin together.", { tag: <span className="mono">{tag}</span>, branch: <span className="mono">{b}</span> })
          : tx("The tag {tag} is created on the tip of {branch}. With no origin, both stay local.", { tag: <span className="mono">{tag}</span>, branch: <span className="mono">{b}</span> })}
        {base && <> {tx("{base} stays where it is: merge {branch} into it to bring the release there.", { base: <span className="mono">{base}</span>, branch: b })}</>}
      </p>
      {merging && (
        <div className="note-box">
          {tx("Merging {branch} into {into}.", { branch: <span className="mono">{merging}</span>, into: <span className="mono">{b}</span> })} {fixed ? t("The tag can be created once it is done.") : t("The version shows once it is done.")}
        </div>
      )}
      {unmerged.length > 0 && (
        <div className="note-box">
          {tx("Make sure these are merged into {branch}: {branches}.", { branch: <span className="mono">{b}</span>, branches: unmerged.map((x) => x.name).join(", ") })}
        </div>
      )}
      {planned && (
        <div className="note-box">
          {tx("{version} is planned for {release}: create its tag from there, merge it into {branch} first, or pick another version.", { version: tagV.label(planned.version), release: <span className="mono">{planned.branch}</span>, branch: <span className="mono">{b}</span> })}
        </div>
      )}
      {canChangelog && (
        <label className="check">
          <input type="checkbox" checked={updateLog} onChange={() => setUpdateLog(!updateLog)} />
          <span>{t("First let AI add what {branch} changes to the changelog", { branch: b })}</span>
        </label>
      )}
      {canChangelog && updateLog && (
        <div className="field">
          <label htmlFor="pub-ai">
            <span>{t("Notes for AI")}</span>
            <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span>
          </label>
          <TextArea
            id="pub-ai"
            rows={2}
            placeholder={t("Leave it empty and we will manage it. Or ask, like \"Keep each entry short\" or \"Mention the new CSV export\"")}
            value={aiRequest}
            onChange={(e) => setAiRequest(e.target.value)}
            disabled={publish.isPending}
          />
        </div>
      )}
    </Modal>
  );
}
