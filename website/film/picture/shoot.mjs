// Opens the film, and photographs it to look at. usage: shoot.mjs <out dir> <second>…
import { createServer } from "node:http";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LANG, OUT, TOOLS, text, ui } from "../env.mjs";
import { launch } from "../app/stage.mjs";
const DIR = fileURLToPath(new URL(".", import.meta.url));
const serve = () =>
  new Promise((ok) => {
    const s = createServer((q, r) => {
      const u = q.url.split("?")[0].slice(1) || "film.html";
      if (u === "data.json") {
        r.setHeader("content-type", "application/json");
        return r.end(
          JSON.stringify({
            lang: LANG,
            timing: JSON.parse(readFileSync(`${OUT}/timing.json`, "utf8")),
            titles: text("titles"),
            sample: text("sample"),
            start: ui("verb|Start"),
          }),
        );
      }
      const f = u.startsWith("states/") ? `${OUT}/${u}` : u.startsWith("fonts/") ? `${TOOLS}/node_modules/@fontsource-variable/${u.slice(6)}` : DIR + u;
      if (!existsSync(f)) {
        r.statusCode = 404;
        return r.end();
      }
      r.setHeader(
        "content-type",
        { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", json: "application/json" }[f.split(".").pop()] ?? "text/plain",
      );
      r.setHeader("cache-control", "max-age=3600");
      r.end(readFileSync(f));
    });
    s.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${s.address().port}/film.html`, close: () => s.close() }));
  });
export async function openFilm(scale = 1) {
  const srv = await serve(),
    browser = await launch(["--disable-gpu-rasterization"]), // the graphics card sometimes shows a part of the page before it is drawn, with what was there before
    page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: scale });
  page.on("pageerror", (e) => console.log("ERROR", e.message, (e.stack || "").split("\n")[1]));
  page.on("console", (m) => m.type() === "error" && !/favicon|404/.test(m.text()) && console.log("console", m.text().slice(0, 300)));
  await page.goto(srv.url);
  const info = await page.evaluate(() => Promise.race([window.ready, new Promise((_, no) => setTimeout(() => no(new Error("not ready")), 40000))]));
  return {
    page,
    info,
    close: async () => {
      await browser.close();
      srv.close();
    },
  };
}
if (process.argv[1].endsWith("shoot.mjs")) {
  const [dir, ...ts] = process.argv.slice(2),
    { page, close } = await openFilm();
  mkdirSync(dir, { recursive: true });
  for (const t of ts) {
    await page.evaluate((t) => {
      seek(t);
      return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    }, +t);
    await page.screenshot({ path: `${dir}/${t}.png` });
  }
  await close();
}
