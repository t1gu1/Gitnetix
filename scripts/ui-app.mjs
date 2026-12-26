// The app a UI check drives (ui-branch-check.mjs, ui-mic-check.mjs): gitnetix-server, built here, and Vite on free ports with a random
// token, in a temp folder (GITNETIX_HOME), so your projects and settings are not touched, then a headless Chromium.
//
//   --out <dir>: where the screenshots go. --keep: keep the temp folder.
//
// Needs Playwright with Chromium: `bun add -g playwright && bunx playwright install chromium` once, or PLAYWRIGHT_DIR=<playwright package>.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => process.argv.includes(name) && process.argv[process.argv.indexOf(name) + 1];
export const out = arg("--out") || join(tmpdir(), "gitnetix-ui-check-shots");
mkdirSync(out, { recursive: true });
/** The check's own folder, removed by `finish`. */
export const tmp = mkdtempSync(join(tmpdir(), "gitnetix-ui-check-"));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Repo

export const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
export const commit = (cwd, file, message) => {
  writeFileSync(join(cwd, `${file}.txt`), `${file}\n`);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", message);
};

// ---------------------------------------------------------------- Server and Vite

const freePort = () =>
  new Promise((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const children = [];
const start = (name, cmd, args, env) => {
  const log = join(tmp, `${name}.log`);
  const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", openSync(log, "w"), openSync(log, "a")] });
  children.push(child);
  return { child, log };
};
// Up once it answers, and still ours: a server that lost its port to another exits.
const waitFor = async (url, { child, log }, name) => {
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(`${name} exited:\n${readFileSync(log, "utf8")}`);
    try {
      await fetch(url);
      await sleep(300);
      if (child.exitCode === null) return;
    } catch {}
    await sleep(500);
  }
  throw new Error(`${name} did not start, see ${log}`);
};

const port = await freePort();
const token = randomUUID();
export const SERVER = `http://127.0.0.1:${port}`;
export const rpc = async (method, params) => {
  const r = await fetch(`${SERVER}/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
  const json = await r.json();
  if (!r.ok || json?.code) throw new Error(`${method}: ${JSON.stringify(json)}`);
  return json;
};
export async function startServer() {
  const cargo = spawnSync("cargo", ["build", "-q", "-p", "gitnetix-server"], { cwd: root, stdio: "inherit" });
  if (cargo.status !== 0) throw new Error("cargo build -p gitnetix-server failed");
  const home = join(tmp, "home");
  mkdirSync(home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ server: { enabled: true, port, token }, ui: { onboarding: false } }));
  await waitFor(`${SERVER}/`, start("server", join(root, "target", "debug", "gitnetix-server"), [], { GITNETIX_HOME: home }), "gitnetix-server");
}

// ---------------------------------------------------------------- Browser

const vitePort = await freePort();
let browser;
/** Vite, then the browser, started with `args`. */
export async function startBrowser(args = []) {
  const vite = start("vite", process.execPath, [join("node_modules", "vite", "bin", "vite.js"), "--port", String(vitePort), "--strictPort"], {});
  await waitFor(`http://localhost:${vitePort}/`, vite, "Vite");
  const require = createRequire(join(root, "package.json"));
  const npx = join(homedir(), ".npm", "_npx");
  // Bun's global install first, then an older `npx playwright` download.
  const dirs = [process.env.PLAYWRIGHT_DIR, "playwright", join(homedir(), ".bun", "install", "global", "node_modules", "playwright"), ...(existsSync(npx) ? readdirSync(npx).map((d) => join(npx, d, "node_modules", "playwright")) : [])].filter(Boolean);
  const pw = dirs.map((d) => { try { return require(d); } catch { return null; } }).find(Boolean);
  if (!pw) throw new Error("Playwright not found: run `bun add -g playwright && bunx playwright install chromium` once, or set PLAYWRIGHT_DIR");
  // shortcut: the fallback only knows the macOS arm64 cache layout; set CHROME elsewhere when the default launch fails.
  const cache = join(homedir(), "Library", "Caches", "ms-playwright");
  const cached = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().map((d) => join(cache, d, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing")) : [];
  for (const executablePath of [process.env.CHROME, undefined, ...cached]) {
    try {
      browser = await pw.chromium.launch(executablePath ? { executablePath, args } : { args });
      return browser;
    } catch {}
  }
  throw new Error("No Chromium Playwright can launch: run `bunx playwright install chromium`, or set CHROME");
}

/** What the pages opened here threw. */
export const errors = [];
/** Opens the app on the branch map in `page`. `answers`: per method, what to answer from its params instead of asking the engine. */
export const open = async (page, answers = {}) => {
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript((r) => localStorage.setItem("gitnetix.remote", JSON.stringify(r)), { url: SERVER, token });
  // "Mine" goes by this machine's Git identity, not the scenario's author: every branch, merged ones hidden (the default).
  await page.addInitScript(() => localStorage.getItem("gnx.map") || localStorage.setItem("gnx.map", JSON.stringify({ who: "all" })));
  // The sandbox has no AI set up: without this the app opens on the AI setup instead of the map.
  await page.route(`${SERVER}/rpc`, async (route) => {
    const { method, params } = JSON.parse(route.request().postData() || "{}");
    if (answers[method]) return route.fulfill({ json: answers[method](params), headers: { "access-control-allow-origin": "*" } });
    if (method !== "config.get") return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    json.ai = { ...json.ai, providers: { ...json.ai?.providers, claude: { connected: true, method: "cli" } } };
    json.ui = { ...json.ui, onboarding: false, theme: "light" };
    return route.fulfill({ response: res, json, headers: { ...res.headers(), "access-control-allow-origin": "*" } });
  });
  await page.goto(`http://localhost:${vitePort}`);
  await page.waitForSelector(".map-crow[data-on]", { timeout: 60000 });
};

// ---------------------------------------------------------------- Results

let failed = 0;
export const check = (id, ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${id.padEnd(6)} ${what}`);
};
/** Runs the check, stops what was started here and exits: 1 when a check failed. */
export async function run(f) {
  try {
    await f();
  } finally {
    await browser?.close();
    // Only the processes started here.
    for (const c of children) c.kill();
    if (process.argv.includes("--keep")) console.log(`Kept ${tmp}`);
    else rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
}
