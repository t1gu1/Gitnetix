// Files dragged across the desktop window to another app leave nothing hovering behind them.
// Run: bun test src/api/pathDrop.test.ts
import { expect, mock, test } from "bun:test";

type Payload = { type: "enter" | "over" | "drop"; paths?: string[]; position: { x: number; y: number } } | { type: "leave" };
let send!: (e: { payload: Payload }) => void;
mock.module("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async (f: typeof send) => ((send = f), () => {}) }) }));

// transport.ts reads whether it runs in the desktop window when it loads: a copy of its own, apart from the other tests'.
const desktop = "./transport?desktop";
const page = { window: { __TAURI_INTERNALS__: {} }, devicePixelRatio: 1 };
const had = Object.fromEntries(Object.keys(page).map((k) => [k, (globalThis as Record<string, unknown>)[k]]));
Object.assign(globalThis, page);
const { onPathDrop } = (await import(desktop)) as typeof import("./transport");
Object.assign(globalThis, { window: had.window });

const position = { x: 10, y: 20 };
const paths = ["/tmp/clip.mp4"];

test("hovering ends with the drag, even when the files' names come after they left", async () => {
  let over = false;
  const dropped: string[][] = [];
  onPathDrop((p) => dropped.push(p), (on) => (over = on));
  while (!send) await Bun.sleep(1);
  const after = (...events: Payload[]) => (events.forEach((payload) => send({ payload })), over);

  expect(after({ type: "enter", paths, position }, { type: "over", position })).toBe(true);
  expect(after({ type: "leave" })).toBe(false);
  // Crossed quickly on Linux: no "leave" follows.
  expect(after({ type: "enter", paths, position })).toBe(false);
  // The next drag, its names late too.
  expect(after({ type: "over", position })).toBe(true);
  expect(after({ type: "enter", paths, position })).toBe(false);
  expect(dropped).toEqual([]);

  expect(after({ type: "over", position }, { type: "drop", paths, position })).toBe(false);
  expect(dropped).toEqual([paths]);
});
