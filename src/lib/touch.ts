import type { KeyboardEvent } from "react";

/** Touch screens, with no keyboard for the shortcuts. */
export const coarse = matchMedia("(pointer: coarse)").matches;

/** Whether this key sends a chat box's text. On a touch screen Enter is the box's own new line, as its keyboard has no Shift+Enter:
 *  the Send button sends, or Ctrl/⌘+Enter on a tablet's keyboard. */
export const enterSends = (e: KeyboardEvent) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!coarse || e.ctrlKey || e.metaKey);
