// Renders the film. usage: render.mjs sounds <out.json> | render.mjs pictures <out.mp4> [fps] [browsers] [from] [to]
// Pictures are drawn at twice the size and scaled down, so slow moves stay smooth. Each browser draws its own stretch of the film.
import { writeFileSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { openFilm } from "./shoot.mjs";
const { FFMPEG } = process.env;
/** A JPEG's width and height. */
const size = (b) => {
  let i = 2;
  while (b[i + 1] < 0xc0 || b[i + 1] > 0xc3) i += 2 + b.readUInt16BE(i + 2);
  return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
};
const [what, out, fps = "60", browsers = "6", from = "0", to] = process.argv.slice(2);
if (what === "sounds") {
  const f = await openFilm(1);
  writeFileSync(out, JSON.stringify(f.info));
  await f.close();
  console.log(`${f.info.sounds.length} sounds over ${f.info.duration} s`);
}
if (what === "pictures") {
  const t0 = Date.now(),
    n = +browsers,
    films = await Promise.all(Array.from({ length: n }, () => openFilm(2))),
    first = Math.round(+from * fps),
    last = Math.round((to ? +to : films[0].info.duration) * fps),
    share = Math.ceil((last - first) / n);
  let done = 0,
    redrawn = 0;
  const parts = await Promise.all(
    films.map(async ({ page, close }, i) => {
      const part = `${out}.${i}.mp4`,
        ff = spawn(
          FFMPEG,
          [
            "-y",
            "-loglevel",
            "error",
            "-f",
            "image2pipe",
            "-c:v",
            "mjpeg",
            "-framerate",
            fps,
            "-i",
            "-",
            "-vf",
            "scale=1920:1080:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "10",
            part,
          ],
          { stdio: ["pipe", "inherit", "inherit"] },
        ),
        over = new Promise((ok, no) => ff.on("close", (c) => (c ? no(new Error(`ffmpeg ${c}`)) : ok())));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false }); // this session's own: without it the pictures come out at half the size
      const shot = async () => Buffer.from((await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 96, optimizeForSpeed: true })).data, "base64");
      let weight = 0;
      for (let k = first + i * share; k < Math.min(last, first + (i + 1) * share); k++) {
        await page.evaluate((t) => {
          seek(t);
          return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
        }, k / fps);
        // Chrome sometimes takes the picture before every layer is drawn: one that weighs unlike the picture before counts once a second one weighs the same.
        let picture = await shot(),
          tries = 0;
        for (let before = weight; Math.abs(picture.length - before) > before / 300; picture = await shot()) {
          before = picture.length;
          if (tries++ > 20) throw new Error(`second ${k / fps} never holds still`);
        }
        weight = picture.length;
        if (tries > 1) redrawn++;
        if (`${size(picture)}` !== "3840,2160") throw new Error(`the browser drew ${size(picture)}, not 3840,2160`);
        if (!ff.stdin.write(picture)) await new Promise((ok) => ff.stdin.once("drain", ok));
        if (++done % 600 === 0) console.log(`${done}/${last - first} pictures, ${Math.round((Date.now() - t0) / 1000)} s`);
      }
      ff.stdin.end();
      await over;
      await close();
      return part;
    }),
  );
  writeFileSync(`${out}.txt`, parts.map((p) => `file '${p}'`).join("\n"));
  execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", `${out}.txt`, "-c", "copy", out]);
  console.log(`${last - first} pictures in ${Math.round((Date.now() - t0) / 1000)} s, ${redrawn} taken again`);
}
