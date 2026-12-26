import { useLayoutEffect, useRef, type ClipboardEvent, type ComponentProps, type ReactNode, type RefObject } from "react";

import { t } from "../i18n";
import { Mic } from "../lib/dictation";
import { composing, MAC } from "../lib/keys";
import { Busy } from "./ui";

/** A large text box of a form: its text, then a bar with the mic and `children`. For explanations; a title, a name or a branch is a plain
 *  `<input>`, with no mic (dictation.test.ts checks both). */
export function TextArea({ className = "", children, ...text }: ComponentProps<"textarea">) {
  const area = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="text-box">
      <textarea ref={area} className={`textarea ${className}`} {...text} />
      <div className="text-bar">
        <Mic field={area} disabled={text.disabled} label />
        {children}
      </div>
    </div>
  );
}

/** Where a comment is written: a text growing with what is typed, up to a screenful, then a row with the mic, its `tools` and the
 * button that sends it. Ctrl or ⌘ with Enter sends it too; Escape closes one with nothing in it. */
export function WriteBox({ id, label, placeholder, rows = 3, text, onText, field, autoFocus, over, onPaste, files, tools, hint, send, ready, busy, onSend, onCancel, children }: {
  id: string;
  /** What it is for, said to screen readers. */
  label: string;
  placeholder: string;
  rows?: number;
  text: string;
  onText: (text: string) => void;
  /** Its text field, for tools that write at the caret. */
  field?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  /** Files are dragged over it. */
  over?: boolean;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  /** The files going with the text. */
  files?: ReactNode;
  tools?: ReactNode;
  hint?: ReactNode;
  /** What the button that sends it says. */
  send: string;
  ready: boolean;
  busy: boolean;
  onSend: () => void;
  onCancel?: () => void;
  children?: ReactNode;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const area = field ?? own;
  // Opened on a text already there, writing goes on at its end.
  useLayoutEffect(() => {
    if (autoFocus) area.current?.setSelectionRange(text.length, text.length);
  }, []);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 360)}px`;
  }, [text, area]);
  return (
    <div className="tk-compose" data-over={over || undefined}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <textarea
        id={id}
        ref={area}
        rows={rows}
        placeholder={placeholder}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => onText(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !composing(e)) {
            e.preventDefault();
            if (ready && !busy) onSend();
          } else if (e.key === "Escape" && onCancel && !text.trim() && !files) {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {files}
      <div className="tk-compose-tools">
        <Mic field={area} />
        {tools}
        {hint && <span className="hint hide-narrow">{hint}</span>}
        <span className="write-end">
          <span className="hint hide-narrow">{MAC ? "⌘" : t("key|Ctrl")} ↵</span>
          {onCancel && <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>{t("Cancel")}</button>}
          <button type="button" className="btn btn-sm btn-primary" disabled={!ready || busy} onClick={onSend}>
            <Busy on={busy}>{null}</Busy>
            {send}
          </button>
        </span>
      </div>
      {children}
    </div>
  );
}
