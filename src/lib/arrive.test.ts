// A window follows the engine to another profile before it reads anything with the old profile's project ids.
// Run: bun test src/lib/arrive.test.ts
import { beforeEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

// transport.ts reads the page's address when it loads.
Object.assign(globalThis, { location: new URL("http://localhost/") });
const { rpc, saveRemote } = await import("../api/transport");
const { arrival, arriveAt, followEngine } = await import("./arrive");

const PROFILES = [
  { id: "work", name: "Work", avatar: "" },
  { id: "other", name: "Other", avatar: "" },
];
const PROJECTS: Record<string, { id: string }[]> = { work: [{ id: "app" }], other: [{ id: "app" }, { id: "back" }] };

let engine = "work";
let calls: string[] = [];
saveRemote({ url: "http://engine", token: "t" });
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const { method } = JSON.parse(init.body as string);
  calls.push(method);
  const body = method === "config.get" ? { activeProfile: engine, userProfiles: PROFILES } : method === "projects.list" ? PROJECTS[engine] : null;
  return new Response(JSON.stringify(body));
}) as typeof fetch;

/** A window showing profile `on`, with its projects' pull requests read. */
function windowOn(on: string) {
  const qc = new QueryClient();
  // As useConfig reads it.
  qc.setQueryDefaults(["config"], { queryFn: () => rpc("config.get") });
  qc.setQueryData(["config"], { activeProfile: on, userProfiles: PROFILES });
  qc.setQueryData(["projects"], PROJECTS[on]);
  for (const p of PROJECTS[on]) qc.setQueryData(["prs", p.id], { items: [] });
  return qc;
}

beforeEach(() => {
  calls = [];
  arrival.next = null;
});

test("same profile: the config read is kept, nothing else moves", async () => {
  engine = "other";
  const qc = windowOn("other");
  expect(await followEngine(qc)).toBe(false);
  expect(calls).toEqual(["config.get"]);
  expect(qc.getQueryData(["prs", "back"])).toBeDefined();
});

test("the engine moved (another window, or while this one slept): the old profile's queries go", async () => {
  engine = "work";
  const qc = windowOn("other");
  expect(await followEngine(qc)).toBe(true);
  expect(qc.getQueryData(["prs", "back"])).toBeUndefined();
  expect(qc.getQueryData(["projects"])).toEqual(PROJECTS.work);
  expect(qc.getQueryData<{ activeProfile: string }>(["config"])?.activeProfile).toBe("work");
  expect(arrival.next?.profile.id).toBe("work");
});

test("the switch's reply and the engine's event both arrive: it moves once, the settings still reopen", async () => {
  engine = "work";
  const qc = windowOn("other");
  await Promise.all([followEngine(qc), arriveAt(qc, PROFILES[0], true)]);
  expect(calls.filter((m) => m === "projects.list")).toHaveLength(1);
  expect(arrival.next?.menu).toBe(true);
});
