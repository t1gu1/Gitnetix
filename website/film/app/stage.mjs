// The real app on the sample shop, with scripted agents: the real engine answers for Git, this proxy for the rest.
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LANG, OUT, REPO, TOOLS } from "../env.mjs";
const { chromium } = createRequire(`${TOOLS}/`)("playwright");
/** The whole Chromium, not its smaller headless build. */
export const launch = (args = []) => chromium.launch({ channel: "chromium", args });
const free = () => 20000 + Math.floor(Math.random() * 30000);
const until = async (f, ms = 30000) => {
  const t = Date.now();
  for (;;) {
    try {
      const v = await f();
      if (v) return v;
    } catch {}
    if (Date.now() - t > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 150));
  }
};

/** Starts the engine, Vite and the proxy, on the sample repository in <FILM_OUT>/box. The stage's `mocks`: RPC method → value or (params, real) => value; `real()` asks the engine. */
export async function openStage() {
  const home = `${OUT}/home-${randomUUID().slice(0, 6)}`;
  mkdirSync(home, { recursive: true });
  const port = free(),
    pport = free(),
    vport = free(),
    token = randomUUID();
  writeFileSync(
    `${home}/config.json`,
    JSON.stringify({ server: { enabled: true, port, token }, ui: { onboarding: false, usageStats: false, language: LANG } }),
  );
  const env = { ...process.env, GITNETIX_HOME: home, GIT_CONFIG_GLOBAL: `${OUT}/box/gitconfig`, GIT_CONFIG_NOSYSTEM: "1" };
  const kids = [];
  const stop = () => {
    for (const k of kids)
      try {
        k.kill();
      } catch {}
    px?.close();
    rmSync(home, { recursive: true, force: true });
  };
  const eng = spawn(`${REPO}target/debug/gitnetix-server`, [], { env, stdio: "ignore" });
  kids.push(eng);
  const vite = spawn(`${REPO}node_modules/.bin/vite`, ["--port", String(vport), "--strictPort"], {
    cwd: REPO,
    stdio: "ignore",
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` },
  });
  kids.push(vite);
  const real = (method, params = {}) =>
    fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ method, params }),
    }).then(async (r) => {
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.message), { body: j, status: r.status });
      return j;
    });
  const streams = new Set();
  const stage = {
    mocks: {},
    real,
    stop,
    vite: `http://localhost:${vport}`,
    url: `http://127.0.0.1:${pport}`,
    token,
    push: (e) => {
      for (const s of streams) s.write(`data: ${JSON.stringify(e)}\n\n`);
    },
  };
  const px = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    if (req.method === "OPTIONS") return res.end();
    if (req.url.startsWith("/health")) return res.end("ok");
    if (req.url.startsWith("/events")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(":ok\n\n");
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return;
    }
    let body = "";
    for await (const c of req) body += c;
    const { method, params = {} } = JSON.parse(body || "{}");
    try {
      const m = stage.mocks[method];
      const v = m === undefined ? await real(method, params) : typeof m === "function" ? await m(params, () => real(method, params)) : m;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(v ?? null));
    } catch (e) {
      res.statusCode = e.status ?? 400;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(e.body ?? { code: "other", message: String(e.message) }));
    }
  });
  await new Promise((r) => px.listen(pport, "127.0.0.1", r));
  try {
    await until(() => real("config.get"));
    if (eng.exitCode !== null) throw new Error("engine died");
    await until(() => fetch(stage.vite).then((r) => r.ok));
  } catch (e) {
    stop();
    throw e;
  }
  return stage;
}

/** A browser on this stage's app. Nothing leaves the computer: every other host is refused. */
export async function openApp(stage, { width = 1600, height = 900, scale = 2, phone = false, args = [] }) {
  const browser = await launch(args);
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    ...(phone && { isMobile: true, hasTouch: true }),
    locale: LANG,
    reducedMotion: "no-preference",
  });
  await ctx.route(
    (u) => !/^(localhost|127\.0\.0\.1)$/.test(u.hostname),
    (r) => r.abort(),
  );
  ctx.setDefaultTimeout(30000);
  ctx.on("weberror", (e) => console.log("pageerror", e.error().message.slice(0, 200)));
  await ctx.addInitScript(
    ([url, token]) => location.protocol === "http:" && localStorage.setItem("gitnetix.remote", JSON.stringify({ url, token })),
    [stage.url, stage.token],
  );
  return { browser, ctx };
}
