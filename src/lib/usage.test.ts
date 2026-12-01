// What usage statistics keep of a button's label or a dialog's title: the app's words, never the user's data.
// Run: bun test src/lib/usage.test.ts
import { describe, expect, test } from "bun:test";

// usage.ts reaches the engine through transport.ts, which reads the page's address when it loads.
Object.assign(globalThis, { location: new URL("http://localhost/") });
const { scrub } = await import("./usage");

describe("scrub", () => {
  test("keeps the app's own labels", () => {
    expect(scrub("Create tag")).toBe("Create tag");
    expect(scrub("Sign in to GitHub again")).toBe("Sign in to GitHub again");
    expect(scrub("Clean up stashes")).toBe("Clean up stashes");
    expect(scrub("  Update   changelog…\n")).toBe("Update changelog…");
  });

  test("hides branches, paths, repositories, numbers, logins and names", () => {
    expect(scrub("Reset feat/billing-v2")).toBe("Reset …");
    expect(scrub("Fork acme/web?")).toBe("Fork …");
    expect(scrub("Close #128?")).toBe("Close …");
    expect(scrub("Give @ann.lee the key?")).toBe("Give … the key?");
    expect(scrub("Remove src/vendor/lib.rs")).toBe("Remove …");
    expect(scrub("Restore the backup from Ann's MacBook Pro?")).toBe("Restore the backup from … Pro?");
    expect(scrub("Discard 3 unstaged lines")).toBe("Discard … unstaged lines");
    expect(scrub("guillaume@example.com")).toBe("…");
  });

  test("stays short", () => {
    expect(scrub("word ".repeat(40)).length).toBe(60);
  });
});
