// A ticket changed here shows its new values at once, and no answer from before a change takes them back. A list read in part
// keeps what it had of the rest.
// Run: bun test src/api/hooks.test.ts
import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import type { Ticket } from "./types";

// hooks.ts brings in modules that read the page and its window when they load; gone after, for the other tests.
const page = { matchMedia: () => ({ matches: false }), window: globalThis };
const had = Object.fromEntries(Object.keys(page).map((k) => [k, (globalThis as Record<string, unknown>)[k]]));
Object.assign(globalThis, page, { location: new URL("http://localhost/") });
const { saveRemote } = await import("./transport");
const { editedTicket, patchTicket, ticketsQuery } = await import("./hooks");
Object.assign(globalThis, had);

test("a release picked while a status change is being read back stays", async () => {
  const answers: ((x: Partial<Ticket>) => void)[] = [];
  saveRemote({ url: "http://engine", token: "t" });
  globalThis.fetch = (() => new Promise<Response>((ok) => answers.push((x) => ok(new Response(JSON.stringify(x)))))) as unknown as typeof fetch;
  const asked = async (n: number) => {
    while (answers.length < n) await Bun.sleep(1);
    return answers[n - 1];
  };

  const ticket = { key: "A-1", conn: "c", title: "Login", status: "todo", release: "" } as Ticket;
  const qc = new QueryClient();
  const list = ["tickets", "app", true, true];
  qc.setQueryData(list, { tickets: [ticket] });
  const now = () => qc.getQueryData<{ tickets: Ticket[] }>(list)!.tickets[0];

  editedTicket(qc, "app", ticket, (x) => ({ ...x, status: "progress" }));
  expect(now().status).toBe("progress");
  const first = await asked(1);
  patchTicket(qc, "app", { key: "A-1" }, (x) => ({ ...x, release: "1.4.0" }));
  // Read before the release was picked.
  first({ ...ticket, status: "progress" });
  const second = await asked(2);
  expect(now()).toMatchObject({ status: "progress", release: "1.4.0" });
  second({ ...ticket, status: "progress", release: "1.4.0", title: "Log in" });
  while (now().title === "Login") await Bun.sleep(1);
  expect(now()).toMatchObject({ status: "progress", release: "1.4.0" });
  expect(answers).toHaveLength(2);
});

test("a tracker that can't be read keeps its tickets in the list, where they were", () => {
  const read = ticketsQuery("app").structuralSharing as (was: unknown, now: unknown) => { tickets: Ticket[] };
  const tk = (conn: string, key: string, title = key) => ({ conn, key, title }) as Ticket;
  const keys = (l: { tickets: Ticket[] }) => l.tickets.map((x) => x.key);
  const jira = [tk("jira", "A-1"), tk("jira", "A-2")];
  const was = { sources: ["jira", "linear"], tickets: [...jira, tk("linear", "E-1")] };
  const errors = [{ conn: "jira", message: "503" }];
  // Linear's come back changed.
  const down = read(was, { ...was, tickets: [tk("linear", "E-1", "Tokens"), tk("linear", "E-2")], errors });
  expect(keys(down)).toEqual(["A-1", "A-2", "E-1", "E-2"]);
  expect(down.tickets[2].title).toBe("Tokens");
  // Changed here while it is down: the same tickets, not twice.
  const patched = read(down, { ...down, tickets: down.tickets.map((x) => (x.key === "A-1" ? { ...x, title: "Log in" } : x)) });
  expect(keys(patched)).toEqual(["A-1", "A-2", "E-1", "E-2"]);
  expect(patched.tickets[0].title).toBe("Log in");
  // Back, with one ticket less.
  expect(keys(read(patched, { ...was, tickets: [jira[1], tk("linear", "E-1")] }))).toEqual(["A-2", "E-1"]);
  // Its first read: nothing to keep.
  expect(keys(read(undefined, { ...was, tickets: [tk("linear", "E-1")], errors }))).toEqual(["E-1"]);
});
