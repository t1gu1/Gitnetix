// Checks which Markdown files the Docs view lists, in what order, and the "On this page" headings it shows.
// Run: bun test src/lib/docs.test.ts
import { expect, test } from "bun:test";

import { docGroups, outline } from "./docs";

test("READMEs first (root on top), then the root's other docs, then each folder's; hidden folders and other files left out", () => {
  const groups = docGroups([
    "src/App.tsx",
    "website_idea/why.md",
    "CHANGELOG.md",
    "website/README.md",
    ".claude/skills/x/SKILL.md",
    ".github/CONTRIBUTING.md",
    "README.md",
    "docs/guide.mdx",
    "docs/a/Readme.markdown",
    "CHANGELOG.md",
    "AGENTS.md",
  ]);
  expect(groups).toEqual([
    { name: "READMEs", paths: ["README.md", "website/README.md", "docs/a/Readme.markdown"] },
    { name: "Project", paths: ["AGENTS.md", "CHANGELOG.md"] },
    { name: "docs/", paths: ["docs/guide.mdx"] },
    { name: "website_idea/", paths: ["website_idea/why.md"] },
  ]);
});

test("no Markdown file: no group", () => {
  expect(docGroups(["src/main.rs", ".github/README.md"])).toEqual([]);
});

test("## and ### headings in order, as plain words, none from a code block", () => {
  const md = [
    "# Gitnetix",
    "## Workflow",
    "```sh",
    "## not a heading",
    "```",
    "### macOS: `first` launch ##",
    "#### Too deep",
    "~~~~",
    "## still code",
    "```",
    "## still code too",
    "~~~~",
    "## [MCP](docs/mcp.md) and **more**",
  ].join("\n");
  expect(outline(md)).toEqual([
    { depth: 2, text: "Workflow" },
    { depth: 3, text: "macOS: first launch" },
    { depth: 2, text: "MCP and more" },
  ]);
});
