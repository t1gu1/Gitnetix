// "Default model" and "Default effort" name what the engine runs: the agent template's model, else AI setup's, else the CLI's own.
// Run: bun test src/components/AgentPicker.test.ts
import { expect, test } from "bun:test";

import type { ConnectMethod, ModelInfo, ProviderInfo } from "../api/types";

// The picker brings in modules that read the page and its window when they load; gone after, for the other tests.
const page = { matchMedia: () => ({ matches: false }), window: globalThis, location: new URL("http://localhost/") };
const had = Object.fromEntries(Object.keys(page).map((k) => [k, (globalThis as Record<string, unknown>)[k]]));
Object.assign(globalThis, page);
const { defaultEffort, defaultModel, shortModel } = await import("./AgentPicker");
Object.assign(globalThis, had);

const info = { id: "claude", name: "Claude", effort: true } as ProviderInfo;
const model = (id: string, label: string, efforts: string[], own?: string): ModelInfo => ({ id, label, efforts, isDefault: own !== undefined, defaultEffort: own ?? "" });
const models = [model("opus-5-6", "Claude Opus 5.6", ["medium", "xhigh"], "medium"), model("sonnet-5-5", "Claude Sonnet 5.5", ["low", "xhigh"]), model("haiku-4-5", "Claude Haiku 4.5", [])];
const prov = (m: string, effort: string) => ({ info, conf: { method: "cli" as ConnectMethod, model: m, effort, connected: true } });

test("the default model is the template's, else AI setup's, else the CLI's", () => {
  expect(defaultModel(prov("sonnet-5-5", ""), models, "haiku-4.5")).toBe("haiku-4-5");
  // A template's model the provider lacks is skipped.
  expect(defaultModel(prov("sonnet-5-5", ""), models, "gpt-9")).toBe("sonnet-5-5");
  expect(defaultModel(prov("", ""), models)).toBe("opus-5-6");
  // Found on this computer, never set up.
  expect(defaultModel({ info, conf: null }, models)).toBe("opus-5-6");
  expect(defaultModel(prov("", ""), [model("a", "A", [])])).toBe("");
});

test("the default effort is AI setup's when the model takes it, else the CLI's", () => {
  expect(defaultEffort(prov("", "xhigh"), models, "opus-5-6")).toBe("xhigh");
  expect(defaultEffort(prov("", "low"), models, "opus-5-6")).toBe("medium");
  expect(defaultEffort(prov("", "medium"), models, "sonnet-5-5")).toBe("");
  // A model that isn't listed takes any effort.
  expect(defaultEffort(prov("", "high"), models, "")).toBe("high");
});

test("a model reads without its provider's name", () => {
  expect(shortModel(info, models, "sonnet-5-5")).toBe("Sonnet 5.5");
  expect(shortModel(info, models, "unlisted")).toBe("unlisted");
});
