// The film's poster: the network of agents with its title. usage: poster.mjs <out.webp>
import { writeFileSync } from "node:fs";
import { openFilm } from "./shoot.mjs";
const [, , out] = process.argv,
  { page, close } = await openFilm(1),
  cdp = await page.context().newCDPSession(page);
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await page.evaluate(() => {
  seek(Math.min(C.s5.net + 1.9, L.s6a.start - 0.1)); // then the title leaves and the pointer comes
  return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
});
writeFileSync(out, Buffer.from((await cdp.send("Page.captureScreenshot", { format: "webp", quality: 82 })).data, "base64"));
await close();
