import type { ReactNode } from "react";

import type { BranchView } from "../api/types";
import { t } from "../i18n";

/** A stop of a {@link WorkLine}. `at`: passed (`on`), or holding the rest back (`fail`, `warn`); none while it waits.
 * `big`: where the line leads. */
export interface LineStop {
  key: string;
  name: string;
  at?: "on" | "fail" | "warn";
  big?: boolean;
  body?: ReactNode;
}

/** What a ticket or a pull request goes through, as stations down a line: solid up to the first one not passed, which is
 * outlined, dashed after it. Each holds what can be done there. */
export function WorkLine({ stops }: { stops: LineStop[] }) {
  const left = stops.findIndex((s) => s.at !== "on");
  const next = left < 0 ? stops.length : left;
  return (
    <ol className="tk-work">
      {stops.map((s, i) => (
        <li key={s.key} className="tk-stn" data-link={i + 1 < next ? "on" : i + 1 > next ? "later" : undefined}>
          <span className="tk-stop" {...{ [`data-${s.at ?? (i === next ? "next" : "later")}`]: true }} data-big={s.big || undefined} />
          <div className="tk-stn-body">
            <span className="label" data-on={s.at === "on" || undefined}>{s.name}</span>
            {s.body}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The agent on branch `b`, at work or waiting for the user; nothing without one. */
export const AgentState = ({ b }: { b?: BranchView }) =>
  b?.running ? (
    <span className="tk-stn-meta">
      <span className="pulse glow-dot" />
      <span className="glow-working"><span>{t("An agent is working on it")}</span></span>
    </span>
  ) : b?.waiting ? (
    <span className="tk-stn-meta c-warn"><span className="pulse map-wait" />{t("An agent waits for you")}</span>
  ) : null;
