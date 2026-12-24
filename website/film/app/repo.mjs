// The film's sample project: a shop, its releases, one worktree per agent and three subagents. It empties <FILM_OUT>/box first.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { OUT, text } from "../env.mjs";
const { commits: M, code: K } = text("sample");
const D = `${OUT}/box`;
const R = `${D}/shop`;
rmSync(D, { recursive: true, force: true });
mkdirSync(R, { recursive: true });
writeFileSync(
  `${D}/gitconfig`,
  "[user]\n\tname = Camille Roy\n\temail = camille@example.com\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n",
);
const PEOPLE = { camille: ["Camille Roy", "camille@example.com"], malik: ["Malik Diallo", "malik@example.com"], ines: ["Inès Laurent", "ines@example.com"] };
let cwd = R;
const git = (args, env = {}) =>
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: `${D}/gitconfig`, GIT_CONFIG_NOSYSTEM: "1", ...env } });
const put = (path, text) => {
  mkdirSync(dirname(`${cwd}/${path}`), { recursive: true });
  writeFileSync(`${cwd}/${path}`, text);
};
const commit = (who, minutesAgo, message) => {
  const [n, e] = PEOPLE[who],
    d = new Date(Date.now() - minutesAgo * 60000).toISOString();
  git(["add", "-A"]);
  git(["commit", "-qm", message], {
    GIT_AUTHOR_NAME: n,
    GIT_AUTHOR_EMAIL: e,
    GIT_COMMITTER_NAME: n,
    GIT_COMMITTER_EMAIL: e,
    GIT_AUTHOR_DATE: d,
    GIT_COMMITTER_DATE: d,
  });
};
const worktree = (branch, from) => {
  cwd = R;
  const at = `${D}/shop.${branch.replace(/\//g, "-")}`;
  git(["worktree", "add", "-q", "-b", branch, at, from]);
  cwd = at;
};
const H = 60,
  DAY = 1440;
execFileSync("git", ["init", "-q", "--bare", `${D}/origin.git`]);
git(["init", "-q", "-b", "main"]);
git(["remote", "add", "origin", `${D}/origin.git`]);
const TOTAL = `import type { Line } from "./line";

/** ${K.doc} */
export function total(lines: Line[], taxRate: number) {
  let sum = 0;
  for (const line of lines) {
    sum += line.price * line.quantity;
  }
  return sum + sum * taxRate;
}
`;
put("src/cart/total.ts", TOTAL);
put("src/cart/line.ts", "export type Line = {\n  sku: string;\n  price: number;\n  quantity: number;\n};\n");
put("src/checkout/Checkout.tsx", 'export function Checkout() {\n  return <Steps steps={["cart", "address", "payment"]} />;\n}\n');
put("src/checkout/Address.tsx", "export function Address() {\n  return <form />;\n}\n");
put("src/search/index.ts", "export const search = (q: string) => [];\n");
put("src/theme.css", ":root {\n  --bg: #ffffff;\n  --fg: #0b0f14;\n}\n");
put("package.json", '{ "name": "shop", "version": "2.3.0" }\n');
put(".gitignore", ".claude/\n");
commit("camille", 21 * DAY, M.wishlists);
git(["tag", "v2.3.0"]);
put("src/cart/retry.ts", "export const retry = 3;\n");
commit("malik", 15 * DAY, M.retry);
put("package.json", '{ "name": "shop", "version": "2.3.1" }\n');
commit("camille", 13 * DAY, M.patch);
git(["tag", "v2.3.1"]);
git(["checkout", "-q", "-b", "release/2.4.0"]);
put("package.json", '{ "name": "shop", "version": "2.4.0" }\n');
commit("camille", 6 * DAY, M.start);
put("src/cart/currency.ts", 'export const currency = "EUR";\n');
commit("ines", 4 * DAY, M.currency);
put("src/cart/stock.ts", "export const stock = true;\n");
commit("malik", 2 * DAY, M.stock);
worktree("feat/checkout", "release/2.4.0");
put(
  "src/checkout/Checkout.tsx",
  "export function Checkout() {\n  return (\n    <Page>\n      <Cart />\n      <Address />\n      <Payment />\n    </Page>\n  );\n}\n",
);
commit("camille", 5 * H, M.checkout1);
put("src/checkout/Address.tsx", "export function Address() {\n  const fill = usePostcode();\n  return <form onChange={fill} />;\n}\n");
commit("camille", 2 * H, M.checkout2);
const SUBS = ["a4c1e7", "b82f03", "c59d6a"];
[
  [M.sub1, "src/checkout/city.ts"],
  [M.sub2, "src/checkout/card.ts"],
  [M.sub3, "test/postcodes.test.ts"],
].forEach(([m, f], i) => {
  cwd = R;
  const at = `${R}/.claude/worktrees/agent-${SUBS[i]}`;
  git(["worktree", "add", "-q", "-b", `worktree-agent-${SUBS[i]}`, at, "feat/checkout"]);
  cwd = at;
  put(f, "export {};\n");
  commit("camille", 9 - 3 * i, m);
});
worktree("fix/tax-rounding", "release/2.4.0");
put("src/cart/money.ts", "export const cents = (n: number) => Math.round(n * 100);\n");
commit("camille", 40, M.cents);
put(
  "src/cart/total.ts",
  TOTAL.replace('"./line";', '"./line";\nimport { cents } from "./money";')
    .replace(K.doc, K.docNew)
    .replace("line.price * line.quantity", "cents(line.price) * line.quantity")
    .replace("sum + sum * taxRate", "sum + Math.round(sum * taxRate)"),
);
put(
  "test/total.test.ts",
  `import { total } from "../src/cart/total";\n\ntest("${K.test}", () => {\n  expect(total([{ sku: "a", price: 0.1, quantity: 3 }], 0)).toBe(30);\n});\n`,
);
worktree("feat/dark-mode", "release/2.4.0");
put("tokens/dark.json", '{ "bg": "#0a0d12", "fg": "#e9eef4" }\n');
commit("camille", 3 * H, M.dark);
put("src/theme.css", ':root {\n  --bg: #ffffff;\n  --fg: #0b0f14;\n}\n[data-theme="dark"] {\n  --bg: #0a0d12;\n  --fg: #e9eef4;\n}\n');
worktree("feat/search", "release/2.4.0");
put("src/search/index.ts", "export const search = (q: string) => rank(q);\n");
commit("camille", 90, M.search1);
put("src/search/rank.ts", "export const rank = (q: string) => [];\n");
commit("camille", 30, M.search2);
worktree("perf/images", "main");
put("src/images.ts", "export const sizes = [320, 640, 1280];\n");
commit("camille", 20, M.images);
cwd = R;
git(["checkout", "-q", "release/2.4.0"]);
git(["push", "-q", "origin", "main", "release/2.4.0", "--tags"]);
for (const b of ["feat/checkout", "fix/tax-rounding", "feat/dark-mode", "feat/search", "perf/images"]) git(["push", "-q", "-u", "origin", b]);
