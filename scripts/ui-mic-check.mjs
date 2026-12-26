// UI checks of the dictation mic: under every large text box at all times, on a computer and on a phone, and beside no one-line box.
// Opens the app on a throwaway repo with a headless browser and a fake microphone. Exits 1 when a check fails.
//
//   bun scripts/ui-mic-check.mjs [--out <dir>] [--keep]     (see ui-app.mjs)
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { check, commit, errors, git, open, out, rpc, run, sleep, startBrowser, startServer, tmp } from "./ui-app.mjs";

const repo = join(tmp, "repo");
git(tmp, "init", "-q", "-b", "main", "repo");
commit(repo, "readme", "chore: init");
git(repo, "switch", "-qc", "feat/login");
commit(repo, "login", "feat: login form");
// Uncommitted work, for the box of the commit message.
writeFileSync(join(repo, "login.txt"), "edited\n");

/** The large text boxes seen on `page`, by name, each with what is wrong with its mic, and the mics that have no such box. */
const look = (page) =>
  page.evaluate(() => {
    const frames = ".text-box, .tk-compose, .term-input";
    const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
    const on = (el, x, y) => el.contains(document.elementFromPoint(x, y));
    const boxes = {};
    for (const text of document.querySelectorAll("textarea:not(.xterm-helper-textarea)")) {
      const r = text.getBoundingClientRect();
      // Under a dialog, or out of what scrolls it: not seen.
      if (!seen(text) || !on(text, r.x + r.width / 2, r.y + 12)) continue;
      const mic = text.closest(frames)?.querySelector(".field-mic");
      const m = mic?.getBoundingClientRect();
      const name = text.id || text.getAttribute("aria-label");
      // Filled while it listens, it would look stuck to an edge closer than 8px.
      const b = mic?.closest(".text-bar, .tk-compose-tools, .term-input").getBoundingClientRect();
      const room = mic && Math.min(m.left - b.left, b.right - m.right, m.top - b.top, b.bottom - m.bottom);
      boxes[name] = !mic ? "no mic" : !seen(mic) ? "hidden mic" : ![m.left + 2, m.right - 2].every((x) => [m.top + 2, m.bottom - 2].every((y) => on(mic, x, y))) ? "mic cut or covered" : room < 7.9 ? `mic ${room}px from an edge` : "";
    }
    const stray = [...document.querySelectorAll(".field-mic")].filter((m) => !m.closest(frames)?.querySelector("textarea")).length;
    return { boxes, stray };
  });
/** Every box named in `names` is on screen, and every box on screen has its mic in sight. */
const mics = async (id, page, names, where) => {
  const { boxes, stray } = await look(page);
  const bad = Object.entries(boxes).filter(([, wrong]) => wrong);
  check(id, names.every((n) => n in boxes) && !bad.length && !stray, `${where}: ${JSON.stringify(boxes)}${stray ? `, ${stray} beside no large text box` : ""}`);
};
/** Where the line being typed in `sel` ends, and where its bar starts and ends. */
const typing = (page, sel) =>
  page.locator(sel).evaluate((a) => {
    const s = getComputedStyle(a);
    const line = a.getBoundingClientRect().top + parseFloat(s.paddingTop) + a.value.slice(0, a.selectionStart).split("\n").length * parseFloat(s.lineHeight) - a.scrollTop;
    const bar = a.closest(".text-box").querySelector(".text-bar").getBoundingClientRect();
    return { line, top: bar.top, bottom: bar.bottom };
  });
/** Types `n` lines at the end of `sel`: how many ended under its bar. The browser shows the letters, not the whole line: 4px of it may go under. */
const typeLines = async (page, sel, n) => {
  let under = 0;
  for (let i = 0; i < n; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.type("x");
    await sleep(30);
    const at = await typing(page, sel);
    if (at.line - 4 > at.top) under++;
  }
  return under;
};

const sent = [];
const answers = {
  "dictation.transcribe": () => ({ text: "add a test" }),
  "dictation.polish": () => ({ text: "and add a test." }),
  "items.suggestName": () => ({ name: "login", ai: false }),
  // No agent of this machine starts from here.
  "agents.start": (p) => (sent.push(p), {}),
  "agents.message": (p) => (sent.push(p), {}),
};
const newBranch = async (page) => {
  await page.keyboard.press("ControlOrMeta+n");
  await page.locator(".modal").waitFor();
  if (!(await page.locator("#ag-req").count())) await page.getByText("Start one right away").click();
  await page.locator("#ag-req").waitFor();
};

async function computer(page) {
  await page.getByText("Commit message").first().click();
  await page.locator(".map-files .text-box").waitFor();
  await page.locator(".term-closed").click();
  await page.locator("#ag-ask").waitFor();
  await mics("MIC-01", page, ["Description", "ag-ask"], "commit message and agent chat, before a click in them");

  await page.locator("#ag-ask").fill("half a message");
  await page.locator(".term-input .field-mic").click();
  await page.locator(".dictation").waitFor();
  await sleep(300);
  check("MIC-02", !sent.length && (await page.locator("#ag-ask").inputValue()) === "half a message", `the chat's mic sends nothing of a message being written: ${JSON.stringify(sent)}`);
  await page.locator(".dictation").getByRole("button", { name: "Cancel" }).click();

  await newBranch(page);
  await mics("MIC-01", page, ["ag-req"], "New branch, its one-line boxes without a mic");
  await page.screenshot({ path: join(out, "mic-new-branch.png") });

  // Its mic clicked and never the box, whose caret is still at the start: the words land after its text.
  const box = page.locator("#ag-req");
  const mic = page.locator(".modal .field-mic");
  await box.fill("Fix the login");
  await box.evaluate((a) => (a.setSelectionRange(0, 0), a.blur()));
  await mic.click();
  await page.locator(".dictation").waitFor();
  await sleep(600);
  const lit = (await mic.getAttribute("data-on")) !== null && (await mic.innerText()).trim() === "Stop dictating";
  await mics("MIC-03", page, ["ag-req"], "while it listens, the panel leaves the box and its mic in sight");
  await page.screenshot({ path: join(out, "mic-listening.png") });
  await mic.click();
  await page.locator(".dictation").waitFor({ state: "detached" });
  const got = await box.inputValue();
  check("MIC-03", lit && got === "Fix the login and add a test.", `a click listens (${lit}), a second one writes after the text: ${JSON.stringify(got)}`);

  // The box cut by a short window: its first lines in view, then more.
  await page.setViewportSize({ width: 1440, height: 640 });
  const cuts = [];
  for (const px of [90, 140, 200]) {
    const edge = await page.locator(".modal-body").evaluate((b, px) => {
      const { bottom } = b.getBoundingClientRect();
      b.scrollTop += b.querySelector(".text-box").getBoundingClientRect().top + px - bottom;
      return bottom;
    }, px);
    await sleep(80);
    cuts.push({ px, wrong: (await look(page)).boxes["ag-req"], off: Math.round(edge - (await typing(page, "#ag-req")).bottom) });
  }
  check("MIC-04", cuts.every((c) => c.wrong === "" && !c.off), `cut by the dialog, the bar sits on its edge: ${JSON.stringify(cuts)}`);
  await box.evaluate((a) => (a.focus({ preventScroll: true }), a.setSelectionRange(a.value.length, a.value.length)));
  const under = await typeLines(page, "#ag-req", 14);
  check("MIC-04", !under, `lines typed under the bar of a cut box: ${under} of 14`);
  await page.screenshot({ path: join(out, "mic-short-window.png") });
}

async function phone(page) {
  await newBranch(page);
  await page.locator("#ag-req").scrollIntoViewIfNeeded();
  await mics("MIC-05", page, ["ag-req"], "New branch on a phone, keyboard down");
  await page.screenshot({ path: join(out, "mic-phone.png") });
  await page.locator("#ag-req").evaluate((a) => a.focus({ preventScroll: true }));
  await page.evaluate(() => window.keyboard(336));
  const under = await typeLines(page, "#ag-req", 14);
  const off = Math.round(844 - 336 - (await typing(page, "#ag-req")).bottom);
  check("MIC-05", !under && !off, `keyboard up: the bar sits on it (${off}px off), lines typed under the bar: ${under} of 14`);
  await mics("MIC-05", page, ["ag-req"], "New branch on a phone, keyboard up");
  await page.screenshot({ path: join(out, "mic-phone-keyboard.png") });
}

await run(async () => {
  await startServer();
  await rpc("projects.add", { paths: [repo] });
  const browser = await startBrowser(["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]);
  const big = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const small = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  // A phone's keyboard covers the page without resizing it: only visualViewport tells.
  await small.addInitScript(() => {
    const v = Object.assign(new EventTarget(), { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, "visualViewport", { value: v });
    window.keyboard = (px) => {
      v.height = innerHeight - px;
      v.dispatchEvent(new Event("resize"));
    };
  });
  for (const page of [big, small]) page.setDefaultTimeout(15000);
  // Both open before the first click: the agent panel one opens would cover the other's map.
  await Promise.all([open(big, answers), open(small, answers)]);
  await Promise.all([computer(big), phone(small)]);
  check("MIC", !errors.length, `no page errors ${errors.length ? JSON.stringify(errors) : ""}`);
  console.log(`\nScreenshots in ${out}`);
});
