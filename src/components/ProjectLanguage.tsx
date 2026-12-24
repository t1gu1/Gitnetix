import { useState } from "react";

import { useConfig, useProjectPrefs } from "../api/hooks";
import type { Project } from "../api/types";
import { locale, NAMES, t } from "../i18n";
import { useLanguageAsk, type TextKind } from "../lib/projectLanguage";
import { LangCards, LANGS, Modal } from "./ui";

const KINDS: TextKind[] = ["commit", "pr", "ticket", "release"];

/** Asks once per project, before AI writes its first text there, which language that project is written in: often not the
 *  one the app shows. */
export function ProjectLanguage() {
  const ask = useLanguageAsk();
  const project = useConfig().data?.projects.find((p) => p.id === ask?.projectId);
  return ask && project ? <Question key={project.id} project={project} suggested={ask.suggested} end={ask.end} /> : null;
}

function Question({ project, suggested, end }: { project: Project; suggested: string | null; end: (ok: boolean) => void }) {
  const { genLang, setGenLang } = useProjectPrefs(project.id);
  // A language already picked for another kind of text here says more than the interface's.
  const [lang, setLang] = useState(suggested ?? Object.values(genLang).find((l) => l && l in NAMES) ?? locale());
  const save = () => setGenLang(Object.fromEntries(KINDS.filter((k) => !genLang[k]).map((k) => [k, lang])), () => end(true));
  return (
    <Modal
      title={t("Which language should AI write in?")}
      sub={t("Asked once for {project}", { project: project.name })}
      onClose={() => end(false)}
      width={520}
      footer={
        <button className="btn btn-md btn-primary" autoFocus onClick={save}>
          {t("Continue")}
        </button>
      }
    >
      <LangCards value={lang} options={LANGS} onChange={setLang} hint={suggested && { on: suggested, text: t("like its commits") }} />
      <p className="hint" style={{ margin: 0 }}>
        {t("Commit messages, pull requests, tickets and release notes start in this language. Change it for any of them in the menu beside its AI button, or in the project's settings.")}
      </p>
    </Modal>
  );
}
