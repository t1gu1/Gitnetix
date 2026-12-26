// Freezes the app screens the film shows into <FILM_OUT>/states, with a picture of each in png/. usage: capture.mjs <group>
// One group a run: the app remembers its open panels and unsent drafts. `commit` goes last, it stages files the others show unstaged.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LANG, OUT, ui as t } from "../env.mjs";
import { openStage, openApp } from "./stage.mjs";
import { sample } from "./sample.mjs";
import { snap, css } from "./snap.mjs";
const group = process.argv[2],
  box = `${OUT}/box`,
  out = `${OUT}/states`;
mkdirSync(`${out}/png`, { recursive: true });
const t0 = Date.now(),
  s = await openStage();
try {
  await s.real("projects.add", { paths: [`${box}/shop`] });
  const pid = (await s.real("config.get")).projects[0].id,
    S = sample(pid, box),
    { T, at, L, SUBS } = S;
  const FIRST = T.says.checkout.split(/(?<=[.。])\s*/)[0];
  Object.assign(s.mocks, S.mocks);
  S.crew();
  const { browser, ctx } = await openApp(s, {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${fileURLToPath(new URL(`../${LANG}/voice.wav`, import.meta.url))}`,
    ],
    phone: group === "phone",
    ...(group === "phone" && { width: 390, height: 844, scale: 3 }),
  });
  /** Waits until nothing has been loading for half a second: a busy computer needs much longer than a free one. */
  const loaded = (p) =>
    p.waitForFunction(
      (from) => {
        const w = window;
        if (w.from !== from || document.querySelector(".spinner,.ana-sk-chart,.map-crow[disabled]")) Object.assign(w, { from, calm: Date.now() });
        return Date.now() - w.calm > 500;
      },
      Math.random(),
      { polling: 50 },
    );
  const save = async (p, name) => {
    if (!name.startsWith("rebase")) await loaded(p); // the rebase window keeps its spinner while AI works
    writeFileSync(`${out}/${name}.json`, JSON.stringify(await snap(p)));
    await p.screenshot({ path: `${out}/png/${name}.png` });
  };
  const page = async (f) => {
    const p = await ctx.newPage();
    await p.goto(s.vite);
    await p.locator(".map-card, .map-tile, nav").first().waitFor();
    await p.waitForTimeout(900);
    try {
      await loaded(p);
      await f(p);
    } catch (e) {
      process.exitCode = 1;
      console.log("FAILED", String(e).split("\n").slice(0, 3).join(" "));
      await p.screenshot({ path: `${out}/png/failed-${Date.now() % 1000}.png` }).catch(() => {});
    }
    await p.close();
  };
  const again = async (p, ms = 500) => {
    s.push({ type: "projectChanged", projectId: pid });
    s.push({ type: "agentStatus", sessionId: at.sessions[0]?.id, status: "running" });
    await p.waitForTimeout(ms);
  };
  /** Puts a branch in the middle of the map, clear of its card: the app stops there or not, from one run to the next. */
  const middle = async (p, branch) => {
    await p
      .locator(`[data-branch="${branch}"]`)
      .first()
      .evaluate((e) => e.scrollIntoView({ block: "center", inline: "center" }));
    await p.waitForTimeout(300);
  };
  const groups = {
    map: async () =>
      page(async (p) => {
        {
          const all = await css(p);
          writeFileSync(`${out}/app.css`, all);
          writeFileSync(
            `${out}/fonts.css`,
            all
              .match(/@font-face\s*\{[^}]*\}/g)
              .filter((f) => f.includes("base64"))
              .join("\n"),
          );
        }
        await save(p, "map-run");
      }),
    wait: async () => {
      S.crew({ "fix/tax-rounding": { status: "waiting", lines: [L.cmd(`$ codex · ${T.asks.tax}`), L.ai(T.says.question), L.wait] } });
      await page(async (p) => {
        await save(p, "map-wait");
      });
    },
    subs: async () => {
      S.crew({
        "feat/checkout": {
          lines: [
            L.cmd(`$ claude · ${T.asks.checkout}`),
            L.ai(T.says.checkout),
            ...SUBS.map((id, i) => ({
              kind: "agent",
              agent: id,
              at: Date.now(),
              text: JSON.stringify({ description: T.subs[i], type: "general-purpose", prompt: T.subPrompts[i], background: true, worktree: true }),
            })),
            ...SUBS.map((id) => L.dim("Read package.json", id)),
          ],
          tasks: SUBS.map((id, i) => ({ id, kind: "agent", description: T.subs[i], startedAt: S.iso(3) })),
        },
      });
      await page(async (p) => {
        await save(p, "map-subs");
      });
    },
    ask: async () => {
      S.crew({
        "feat/checkout": {
          lines: [
            L.cmd(`$ claude · ${T.asks.checkout}`),
            L.dim("Read src/checkout/Checkout.tsx"),
            L.dim("Edit src/checkout/Checkout.tsx"),
            L.ai(FIRST),
            L.dim("Bash pnpm test checkout"),
          ],
          asks: [{ id: "a1", tool: "Bash", detail: "pnpm db:migrate --env staging", description: T.permission }],
        },
        "fix/tax-rounding": {
          status: "waiting",
          lines: [
            L.cmd(`$ codex · ${T.asks.tax}`),
            L.dim("Grep total src/cart"),
            L.dim("Read src/cart/total.ts"),
            L.dim("Bash pnpm test cart"),
            L.ai(T.says.question),
            L.wait,
          ],
        },
      });
      await Promise.all([
        page(async (p) => {
          await p.locator('[data-branch="feat/checkout"]').first().click();
          await p.waitForTimeout(300);
          await p.locator(".term-closed").first().click();
          await p.waitForTimeout(900);
          await save(p, "allow");
        }),
        page(async (p) => {
          await p.locator('[data-branch="fix/tax-rounding"]').first().click();
          await p.waitForTimeout(300);
          await p.locator(".term-closed").first().click();
          await p.waitForTimeout(900);
          await middle(p, "fix/tax-rounding"); // where the scene starts
          await save(p, "question");
        }),
      ]);
    },
    media: async () => {
      const { ask, says } = T.media,
        sound = S.bells();
      writeFileSync(`${out}/shared.wav`, sound);
      await s.real("ui.setView", { key: "gnx.pane.termW", value: "640" });
      S.crew({
        "feat/checkout": {
          status: "waiting",
          lines: [L.cmd(`$ claude · ${ask}`), L.dim("Bash pnpm demo checkout"), L.ai(says), L.wait],
        },
      });
      // This browser has no MP4 decoder: without this the app would say so in place of its player.
      await ctx.addInitScript(() => {
        HTMLMediaElement.prototype.canPlayType = () => "maybe";
        addEventListener("error", (e) => e.target.tagName === "VIDEO" && e.stopImmediatePropagation(), true);
      });
      await page(async (p) => {
        // The film draws the pictures and the video itself (picture/shop.js): here they only need a size.
        const blank = await (await ctx.newPage()).screenshot({ clip: { x: 0, y: 0, width: 640, height: 360 } });
        s.mocks["agents.file"] = ({ path }) => (path.endsWith(".wav") ? sound : blank).toString("base64");
        await p.locator('[data-branch="feat/checkout"]').first().click();
        await p.waitForTimeout(300);
        await p.locator(".term-closed").first().click();
        await p.locator(".ag-audio svg path").first().waitFor();
        await p.waitForTimeout(900);
        await middle(p, "feat/checkout");
        await p.locator(".ag-files > .ag-file").first().hover();
        await p.locator(".ag-preview img").waitFor();
        await save(p, "media");
        await p.locator(".ag-audio-play").click();
        await p.waitForFunction(() => document.querySelector("audio").currentTime > 0.1);
        await save(p, "media-play");
      });
    },
    diff: async () =>
      page(async (p) => {
        await p.locator('[data-branch="fix/tax-rounding"]').first().click();
        await p.waitForTimeout(400);
        await p.getByText("total.ts").first().click();
        await p.locator(".diff, .hunk, [class*=diff]").first().waitFor();
        await p.waitForTimeout(2500);
        await save(p, "diff");
      }),
    make: async () =>
      page(async (p) => {
        await p.locator("header button").first().click();
        await p.waitForTimeout(500);
        await p
          .getByRole("button", { name: t("New agent session") })
          .last()
          .click();
        await p.waitForTimeout(700);
        await p.locator("[role=dialog] textarea").first().fill(T.asks.checkout);
        await save(p, "new");
        await p.locator("[role=dialog] .agent-chip").first().click();
        await p.waitForTimeout(500);
        await save(p, "new-claude");
        for (const [name, id] of [
          ["Codex", "codex"],
          ["GitHub Copilot", "copilot"],
          ["Antigravity / Gemini", "gemini"],
          ["Ollama", "ollama"],
        ]) {
          await p.getByRole("menuitem", { name }).or(p.getByRole("menuitemradio", { name })).first().click();
          await p.waitForTimeout(500);
          if (!(await p.locator(".agent-menu, [role=menu]").count())) await p.locator("[role=dialog] .agent-chip").first().click();
          await p.waitForTimeout(300);
          await save(p, `new-${id}`);
        }
      }),
    pages: async () => {
      at.sha = { base: (await s.real("workspace.overview", { projectId: pid })).branches.find((b) => b.name === "release/2.4.0")?.sha, head: "" };
      await Promise.all([
        page(async (p) => {
          await p.getByText(t("Pull requests"), { exact: true }).first().click();
          await p.waitForTimeout(1800);
          await save(p, "pr-ready"); // the first one is ready to merge
          await p.locator(".pr-row", { hasText: "#48" }).click();
          await p.waitForTimeout(900);
          await save(p, "pr");
        }),
        page(async (p) => {
          await p.getByText(t("Tickets"), { exact: true }).first().click();
          await p.waitForTimeout(1500);
          await p.waitForFunction((x) => !document.body.innerText.includes(x), t("Loading comments…"), { timeout: 8000 });
          await save(p, "ticket");
        }),
        page(async (p) => {
          await p.getByText(t("Release notes"), { exact: true }).first().click();
          await p.waitForTimeout(900);
          await save(p, "notes-0");
          await p.getByRole("button", { name: t("Write notes") }).click();
          await p.waitForTimeout(700);
          await save(p, "notes");
        }),
        page(async (p) => {
          await p.getByText(t("Analytics"), { exact: true }).first().click();
          await p.waitForTimeout(1500);
          await save(p, "stats");
        }),
      ]);
    },
  };
  Object.assign(groups, {
    after: async () => {
      const Q = [
        L.cmd(`$ codex · ${T.asks.tax}`),
        L.dim("Grep total src/cart"),
        L.dim("Read src/cart/total.ts"),
        L.dim("Bash pnpm test cart"),
        L.ai(T.says.question),
      ];
      S.crew({
        "feat/checkout": {
          lines: [
            L.cmd(`$ claude · ${T.asks.checkout}`),
            L.dim("Read src/checkout/Checkout.tsx"),
            L.dim("Edit src/checkout/Checkout.tsx"),
            L.ai(FIRST),
            L.dim("Bash pnpm test checkout"),
            L.dim("Bash pnpm db:migrate --env staging"),
            L.ai(T.says.checkoutAllowed),
          ],
        },
        "fix/tax-rounding": { lines: [...Q, L.cmd(`$ codex · ${T.says.answer}`), L.dim("Edit src/cart/total.ts"), L.dim("Bash pnpm test cart")] },
      });
      await Promise.all(
        [
          ["feat/checkout", "allow-done"],
          ["fix/tax-rounding", "question-done"],
        ].map(([b, name]) =>
          page(async (p) => {
            await p.locator(`[data-branch="${b}"]`).first().click();
            await p.waitForTimeout(300);
            await p.locator(".term-closed").first().click();
            await p.waitForTimeout(900);
            await save(p, name);
          }),
        ),
      );
    },
    rebase: async () =>
      page(async (p) => {
        const run = (step, resolved, o = {}) => ({
          projectId: pid,
          branch: "feat/checkout",
          onto: "release/2.4.0",
          step,
          steps: 3,
          subject: [T.commits.checkout1, T.commits.checkout2, T.commits.sub3][step - 1],
          files: step === 1 ? [] : step === 2 ? ["src/cart/total.ts", "src/checkout/Checkout.tsx"] : ["test/total.test.ts"],
          resolved,
          resolvedTotal: step > 2 ? 2 + resolved : resolved,
          secondPass: [],
          startedAt: new Date(Date.now() - 9000 * step).toISOString(),
          state: "running",
          ...o,
        });
        for (const [n, r] of [run(1, 0), run(2, 0), run(2, 1), run(3, 0)].entries()) {
          at.rebase = r;
          s.push({ type: "rebaseRun", run: r });
          await p.waitForTimeout(500);
          if (await p.locator(".run-chip").count()) {
            await p.locator(".run-chip").first().click();
            await p.waitForTimeout(600);
          }
          await save(p, `rebase-${n + 1}`);
        }
      }),
    commit: async () =>
      page(async (p) => {
        await p.locator('[data-branch="fix/tax-rounding"]').first().click();
        await p.waitForTimeout(600);
        await s
          .real("workspace.stage", { projectId: pid, branch: "fix/tax-rounding", paths: ["src/cart/total.ts", "test/total.test.ts"], staged: true })
          .catch((e) => console.log("stage", e.message));
        await again(p, 900);
        await p.getByText(t("Commit message")).first().click();
        await p.waitForTimeout(400);
        await save(p, "commit-0");
        await p
          .getByRole("button", { name: t("Draft"), exact: true })
          .first()
          .click();
        await p.waitForTimeout(700);
        await save(p, "commit");
      }),
    review: async () => {
      await Promise.all([
        page(async (p) => {
          await p.getByText(t("Pull requests"), { exact: true }).first().click();
          await p.waitForTimeout(1500);
          await p.locator(".pr-row", { hasText: "#48" }).click();
          await p.locator(".tk-reply-open").click();
          await p.locator(".tk-thread").evaluate((e) => e.scrollIntoView({ block: "center" }));
          await p.waitForTimeout(400);
          await save(p, "pr-reply-0");
          await p.getByRole("button", { name: t("Draft reply") }).click();
          await p.waitForTimeout(800);
          await save(p, "pr-reply");
        }),
        page(async (p) => {
          await p.getByText(t("Analytics"), { exact: true }).first().click();
          await p.waitForTimeout(900);
          await p.getByText("Jira · GitHub").first().click();
          await p.waitForTimeout(500);
          await p.getByText(t("Weekly"), { exact: true }).first().click();
          await p.waitForTimeout(900);
          await save(p, "weekly");
          await p
            .getByRole("button", { name: t("Ask AI") })
            .first()
            .click();
          await p.waitForTimeout(500);
          await p.locator("[role=dialog] textarea").fill(T.askStats.q);
          await p.keyboard.press("Enter");
          await p.waitForTimeout(900);
          await save(p, "stats-ask");
        }),
        page(async (p) => {
          await p.getByText(t("Tickets"), { exact: true }).first().click();
          await p.waitForTimeout(1300);
          await p.getByRole("button", { name: t("Check criteria") }).click();
          await p.waitForTimeout(900);
          await save(p, "criteria");
        }),
      ]);
    },
    dictation: async () =>
      page(async (p) => {
        await p.locator("header button").first().click();
        await p.waitForTimeout(500);
        await p
          .getByRole("button", { name: t("New agent session") })
          .last()
          .click();
        await p.waitForTimeout(700);
        await p.locator("[role=dialog] textarea").first().click();
        await p.waitForTimeout(300);
        await save(p, "dictation-0");
        await p
          .getByRole("button", { name: t("Dictate") })
          .last()
          .click();
        await p.waitForTimeout(1200);
        await save(p, "dictation-1");
        await p
          .getByRole("button", { name: t("Stop dictating") })
          .last()
          .click();
        await p.waitForTimeout(700);
        await p.locator("[role=dialog] textarea").first().fill(T.dictation);
        await p.waitForTimeout(300);
        await save(p, "dictation-2");
      }),
    phone: async () => {
      S.crew({
        "fix/tax-rounding": {
          status: "waiting",
          lines: [
            L.cmd(`$ codex · ${T.asks.tax}`),
            L.dim("Grep total src/cart"),
            L.dim("Read src/cart/total.ts"),
            L.dim("Bash pnpm test cart"),
            L.ai(T.says.question),
            L.wait,
          ],
        },
      });
      await page(async (p) => {
        await save(p, "phone-map");
        await p.getByText(t("Agents"), { exact: true }).last().click();
        await p.waitForTimeout(2200);
        await save(p, "phone-agents");
        await p.getByText(T.asks.tax.slice(0, 12)).first().tap();
        await p.waitForTimeout(1500);
        await save(p, "phone-question");
        at.sessions = at.sessions.map((x) =>
          x.branch !== "fix/tax-rounding"
            ? x
            : {
                ...x,
                status: "running",
                lines: [...x.lines.slice(0, -1), L.cmd(`$ codex · ${T.says.answer}`), L.dim("Edit src/cart/total.ts"), L.dim("Bash pnpm test cart")],
              },
        );
        await again(p, 1200);
        await save(p, "phone-answered");
      });
    },
  });
  // The subagents' branches show on two maps only.
  at.subs = group === "wait" || group === "subs";
  await groups[group]();
  await browser.close();
} finally {
  s.stop();
  console.log(group, `${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
