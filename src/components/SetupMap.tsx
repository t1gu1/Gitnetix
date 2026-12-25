import type { ReactNode } from "react";

import { t, tn } from "../i18n";
import { Avatar, useGitIdentity } from "./Avatar";
import { Icon } from "./Icon";

/** Where the drawing puts its parts, as BranchMap lays out one branch out of the default one. */
const TRUNK_X = 26;
const MAIN = { left: 46, top: 44, width: 190, height: 74 };
const OWN = { left: 318, top: 114, width: 300, height: 60 };
const FROM = { x: MAIN.left + MAIN.width, y: MAIN.top + 26 };
const TO = { x: OWN.left, y: OWN.top + 18 };
const BEND = (TO.x - FROM.x) / 2;

/**
 * The first-run setup drawn as a branch on the map, in the map's own classes: each choice is a commit, newest first, and the
 * end merges it into main. It teaches how to read the real map, which takes its place. Decoration for a screen reader:
 * the caption under it (`children`) says the same.
 */
export function SetupMap({ commits, working, merged, opening, children }: { commits: { id: string; subject: string }[]; working?: string; merged?: boolean; opening?: string; children: ReactNode }) {
  const who = useGitIdentity();
  return (
    <div className="ob-draw">
      <div className="ob-map" data-merged={merged || undefined} aria-hidden="true">
        <span className="map-col" style={{ left: TRUNK_X - 6 }}>{t("Trunk")}</span>
        <span className="map-col" style={{ left: OWN.left }}>{t("Branches")}</span>
        <svg className="map-edges" width="620" height="280">
          <path className="map-trunk-line ob-trunk" pathLength={1} d={`M${TRUNK_X} ${FROM.y}V208`} />
          <path className="map-trunk-line ob-tick" d={`M${TRUNK_X - 10} 198l20 20`} />
          <path d={`M${TRUNK_X} ${FROM.y}H${MAIN.left}`} data-line="head" />
          <path className="ob-line" pathLength={1} d={`M${FROM.x} ${FROM.y}C${FROM.x + BEND} ${FROM.y} ${TO.x - BEND} ${TO.y} ${TO.x} ${TO.y}`} data-line="head" />
        </svg>
        <span className="map-stn" data-main="" style={{ left: TRUNK_X, top: FROM.y }} />
        <div className="map-tile ob-main" data-role="trunk" data-trunk="" data-head={merged || undefined} style={MAIN}>
          <div className="map-tile-in">
            <span className="map-row"><span className="map-ver">main</span></span>
            <span className="map-info">{opening ? t("Opening {project}…", { project: opening }) : t("Where finished work goes")}</span>
          </div>
        </div>
        <div className="ob-own">
          <div className="map-tile" data-role="branch" data-head="" style={OWN}>
            <span className="map-stn" data-on="" />
            <div className="map-tile-in">
              <span className="map-row">
                <span className="map-kind">feat</span>
                <span className="map-name mono ellipsis">my-setup</span>
              </span>
              <span className="map-info">
                {working ? (
                  <>
                    <span className="pulse glow-dot" />
                    <span className="glow-working"><span>{t("{agent} working", { agent: working })}</span></span>
                  </>
                ) : (
                  tn(commits.length, "{n} commit", "{n} commits")
                )}
              </span>
            </div>
          </div>
          <div className="map-float" style={{ left: OWN.left + 18, top: OWN.top + OWN.height + 6, width: OWN.width - 18 }}>
            {commits.map((c, i) => (
              <span key={c.id} className="map-crow ob-commit" data-on={!i || undefined}>
                {who?.name && <Avatar name={who.name} email={who.email} size={12} decorative />}
                <span className="ellipsis">{c.subject}</span>
                <i>{t("just now")}</i>
              </span>
            ))}
          </div>
        </div>
        <span className="map-stn ob-merged" data-small="" style={{ left: TRUNK_X, top: 148 }} />
        <span className="map-merged-fold ob-merged" style={{ left: MAIN.left, top: 136 }}>
          <Icon name="check" size={12} />
          {tn(1, "{n} merged branch", "{n} merged branches")}
        </span>
      </div>
      {children}
    </div>
  );
}
