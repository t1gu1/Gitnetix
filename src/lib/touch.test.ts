import { afterAll, expect, test } from "bun:test";
import type { KeyboardEvent } from "react";

const real = globalThis.matchMedia;
afterAll(() => {
  globalThis.matchMedia = real;
});

const press = (more: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean } = {}) =>
  ({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, ...more, nativeEvent: { isComposing: !!more.isComposing } }) as unknown as KeyboardEvent;

/** touch.ts loaded on a touch screen or a computer: it looks once, as it loads. */
async function on(touch: boolean): Promise<typeof import("./touch")> {
  globalThis.matchMedia = (() => ({ matches: touch })) as unknown as typeof matchMedia;
  return import(`./touch.ts?touch=${touch}`);
}

test("Enter sends on a computer, Shift+Enter starts a new line", async () => {
  const { enterSends } = await on(false);
  expect(enterSends(press())).toBe(true);
  expect(enterSends(press({ shiftKey: true }))).toBe(false);
  expect(enterSends(press({ isComposing: true }))).toBe(false);
});

test("Enter starts a new line on a touch screen, Ctrl/⌘+Enter sends", async () => {
  const { enterSends } = await on(true);
  expect(enterSends(press())).toBe(false);
  expect(enterSends(press({ shiftKey: true }))).toBe(false);
  expect(enterSends(press({ ctrlKey: true }))).toBe(true);
  expect(enterSends(press({ metaKey: true }))).toBe(true);
});
