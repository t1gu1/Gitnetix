// The order of a new ticket's kinds and templates, and how each follows the other.
// Run: bun test src/lib/newTicket.test.ts
import { expect, test } from "bun:test";

import type { TicketPlace } from "../api/types";
import { kindFor, sortKinds, sortTemplates, templateFor } from "./newTicket";

const names = (xs: { name: string }[]) => xs.map((x) => x.name);
// A French Jira project, its issue types in Jira's order.
const jira: TicketPlace = {
  source: "jira",
  conn: "c",
  id: "MNC",
  name: "Jira · MNC",
  kindRequired: true,
  kinds: sortKinds(["Épique", "Récit", "Tâche", "Bogue", "Gestion de temps"].map((name, i) => ({ id: `${i}`, name }))),
};
const templates = sortTemplates([{ name: "Feature" }, { name: "Task" }, { name: "Bug / Issue" }, { name: "Spike" }]);

test("kinds go story, bug, task, epic, then the tracker's order", () => {
  expect(names(jira.kinds)).toEqual(["Récit", "Bogue", "Tâche", "Épique", "Gestion de temps"]);
  expect(names(sortKinds(["Epic", "Task", "Bug", "Story"].map((name) => ({ name }))))).toEqual(["Story", "Bug", "Task", "Epic"]);
});

test("templates go feature, bug, task, then the others", () => {
  expect(names(templates)).toEqual(["Feature", "Bug / Issue", "Task", "Spike"]);
});

test("the kind follows the template", () => {
  const kindName = (template: string) => jira.kinds.find((k) => k.id === kindFor(template, jira))?.name;
  expect(kindName("Feature")).toBe("Récit");
  expect(kindName("Bug / Issue")).toBe("Bogue");
  expect(kindName("Task")).toBe("Tâche");
  expect(kindName("Spike")).toBe("Récit");
});

test("the template follows the kind, none for a kind no template fits", () => {
  const template = (kind: string) => templateFor(jira.kinds.find((k) => k.name === kind)!.id, jira, templates)?.name;
  expect(template("Récit")).toBe("Feature");
  expect(template("Bogue")).toBe("Bug / Issue");
  expect(template("Tâche")).toBe("Task");
  expect(template("Épique")).toBeUndefined();
  expect(templateFor("", jira, templates)).toBeUndefined();
});
