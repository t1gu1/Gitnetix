// Checks which MCP servers an agent's reply asks you to sign in to.
// Run: bun test src/lib/agentLog.test.ts
import { expect, test } from "bun:test";

import { signInsNamed } from "./agentLog";

const signIns = ["claude.ai Google Drive", "plugin:stripe:stripe"];

test("a server named on a line that asks you to sign in shows its card", () => {
  expect(signInsNamed("Google Drive needs authentication. Authorize it in your claude.ai connector settings.", signIns)).toEqual(["claude.ai Google Drive"]);
  expect(signInsNamed("I can't reach Stripe.\nSign in to Stripe, then I'll create the plan.", signIns)).toEqual(["plugin:stripe:stripe"]);
  expect(signInsNamed("Stripe isn't connected yet.", signIns)).toEqual(["plugin:stripe:stripe"]);
});

test("a server the reply only mentions asks nothing", () => {
  const reply = "**How each sign-in is kept**\n- **claude.ai connectors (Google Drive).** These stay on your claude.ai account.\n- Sign-ins are saved in `~/.claude/.credentials.json`.";
  expect(signInsNamed(reply, signIns)).toEqual([]);
  expect(signInsNamed("Done. The Stripe plan is live.", signIns)).toEqual([]);
  expect(signInsNamed("", signIns)).toEqual([]);
});
