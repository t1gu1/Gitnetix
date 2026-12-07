// Checks which releases the update prompt lists between the installed version and the new one.
// Run: bun test src/lib/releaseNotes.test.ts
import { expect, test } from "bun:test";

import { releasesBetween, updateRequired } from "./releaseNotes";

const r = (tag_name: string, more: object = {}) => ({ tag_name, published_at: "2026-11-29T13:25:19Z", body: `Notes of ${tag_name}`, draft: false, prerelease: false, ...more });

test("lists the published releases after the installed one up to the new one, newest first", () => {
  const list = [r("0.37.0"), r("0.36.10"), r("0.36.9"), r("v0.36.7"), r("v0.36.6"), r("v0.4.0"), r("0.38.0-beta", { prerelease: true }), r("0.36.8", { draft: true })];
  expect(releasesBetween(list, "0.36.6", "0.37.0").map((x) => x.version)).toEqual(["0.37.0", "0.36.10", "0.36.9", "0.36.7"]);
  expect(releasesBetween(list, "0.36.10", "0.37.0").map((x) => x.version)).toEqual(["0.37.0"]);
  expect(releasesBetween(list, "0.37.0", "0.37.0")).toEqual([]);
});

test("drops the compare link GitHub adds to every body", () => {
  const [x] = releasesBetween([r("0.37.0", { body: "### Added (App)\n- A thing.\n\n\n\n**Full Changelog**: https://github.com/t1gu1/Gitnetix/compare/0.36.10...0.37.0" })], "0.36.10", "0.37.0");
  expect(x.body).toBe("### Added (App)\n- A thing.");
});

test("requires the update only below the kill switch's minimum version", () => {
  expect(updateRequired({ minimum_version: "0.42.0" }, "0.41.9")).toBe(true);
  expect(updateRequired({ minimum_version: "v0.42.0" }, "0.9.0")).toBe(true);
  expect(updateRequired({ minimum_version: "0.42.0" }, "0.42.0")).toBe(false);
  expect(updateRequired({ minimum_version: "0.42.0" }, "0.42.1")).toBe(false);
  expect(updateRequired({ minimum_version: "" }, "0.1.0")).toBe(false);
  expect(updateRequired({}, "0.1.0")).toBe(false);
});
