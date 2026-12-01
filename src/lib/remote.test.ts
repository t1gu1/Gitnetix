import { expect, test } from "bun:test";

import { remoteKey } from "./remote";

// The cases of vault.rs's one_repository_one_key_whatever_the_remote_form: both sides must give the same key.
test("every form of one remote gives the engine's key", () => {
  for (const url of ["git@github.com:Acme/API.git", "https://github.com/acme/api", "https://github.com/acme/api.git/", "ssh://git@github.com:22/acme/api.git", "https://x-access-token:ghp_secret@github.com/acme/api.git"]) {
    expect(remoteKey(url)).toBe("github.com/acme/api");
  }
  expect(remoteKey("http://localhost:8080/repo")).toBe("localhost/repo");
});
