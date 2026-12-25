/** The first-run setup's steps, in their order. */
export const SETUP = ["language", "theme", "agent", "identity", "project"] as const;
export type SetupStep = (typeof SETUP)[number];

/** The steps a setup shows. An added profile got its name and identity in the New profile dialog, and the app has its
 *  language. `named`: Git already knows who commits on this computer, so nothing asks. */
export const setupSteps = (added: boolean, named: boolean) => SETUP.filter((s) => !(added && s === "language") && !(s === "identity" && (added || named)));

/** The step a setup opens on: where it was left (`saved`), but never past an agent step nobody answered.
 *  Up to 0.51 `saved` was a number, in a longer setup: what came after the agent is now "project". */
export function resumeAt(saved: string | number, added: boolean, answered: boolean): SetupStep {
  const steps = setupSteps(added, true);
  const at = typeof saved === "number" ? (steps[saved] ?? "project") : (SETUP.find((s) => s === saved) ?? steps[0]);
  return !answered && SETUP.indexOf(at) > SETUP.indexOf("agent") ? "agent" : at;
}
