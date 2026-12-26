import { useEffect, useState } from "react";

/** As the `ref` of the button drawn again once the form it opened closes: the focus the form had goes to it, unless
 * something else took it. */
export const takeFocus = (el: HTMLElement | null) => {
  if (document.activeElement === document.body) el?.focus({ preventScroll: true });
};

/** When a menu, a dialog or a form that has the focus goes away, the focus goes back to what had it before, unless
 * something else took it. Gives that element. */
export function useFocusBack() {
  // Read while rendering: by the time effects run, the focus has moved inside.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(
    () => () => {
      // Once the key that closed it is done with: an Enter would press the button it comes back to, and open it again.
      setTimeout(() => {
        if (document.activeElement === document.body) before?.focus({ preventScroll: true });
      });
    },
    [before],
  );
  return before;
}
