// What usage statistics keep of a button's label, a dialog's title or an error: the app's words, never the user's data.
// Run: bun test src/lib/usage.test.ts
import { describe, expect, test } from "bun:test";

// usage.ts reaches the engine through transport.ts, which reads the page's address when it loads.
Object.assign(globalThis, { location: new URL("http://localhost/") });
const { scrub, scrubError } = await import("./usage");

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

describe("scrubError", () => {
  test("keeps what went wrong and where in the app", () => {
    expect(scrubError("unread.includes is not a function. (In 'unread.includes(t.route.name)', 'unread.includes' is undefined)")).toBe(
      "unread.includes is not a function. (In …, … is undefined)",
    );
    expect(scrubError("prs.list failed after 532ms: GitHub answered 401 Unauthorized")).toBe("prs.list failed after 532ms: GitHub answered 401 Unauthorized");
  });

  test("hides quoted names, paths, URLs, emails, logins, numbers and hashes", () => {
    expect(scrubError("branches.checkout failed after 80ms: error: pathspec 'feat/billing-v2' did not match any file(s) known to git")).toBe(
      "branches.checkout failed after 80ms: error: pathspec … did not match any file(s) known to git",
    );
    expect(scrubError("fatal: couldn't find remote ref \"Ann's fix\"")).toBe("fatal: couldn't find remote ref …");
    expect(scrubError("could not read /Users/ann/Projets/web/.git/HEAD: No such file")).toBe("could not read … No such file");
    expect(scrubError("could not open C:\\Users\\ann\\web")).toBe("could not open …");
    expect(scrubError("fetch failed: https://x-access-token:abc@github.com/acme/web.git")).toBe("fetch failed: …");
    expect(scrubError("Give @ann.lee #128 at 8ebe74b76791 for ann@example.com")).toBe("Give … at … for …");
  });

  test("stays on one line, and short", () => {
    expect(scrubError("first\n\tsecond")).toBe("first second");
    expect(scrubError("word ".repeat(100)).length).toBe(300);
  });
});
