"use strict";
// What happens, scene by scene. Loaded before film.js's ready runs.
function scenes1to5() {
  const T = D.titles,
    S = D.sample,
    name = T.crew;

  // ---- 1. one agent in a file, then five
  scene(0, L.s2.start - 0.15, (root) => {
    const go = L.s1.start,
      five = C.s1.five,
      mess = C.s1.mess,
      stop = L.s1.end + 0.05;
    const shell = add(root, "div", "abs");
    shell.style.cssText = "inset:0;transform-origin:420px 540px";
    const ed = add(shell, "div", "ed");
    add(
      ed,
      "div",
      "ed-bar",
      `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#a3aebb" stroke-width="1.7"><path d="M3 6.5h6l2 2.5h10v10.5H3z"/></svg><span>~/code/<b>shop</b></span><span style="color:#4a5667">/</span><span>src/cart/<b>total.ts</b></span>`,
    );
    const body = add(ed, "div", "rows code");
    const who = Object.keys(name),
      KEY = { c: "claude", x: "codex", g: "gemini", p: "copilot", o: "ollama" };
    const old = "    sum += line.price * line.quantity;",
      fix = "    sum += cents(line.price) * line.quantity;";
    // [text, line number, in, out, tone, typed by, typed from, typed for]
    const f = (d) => five + d,
      rows = [
        ['import type { Line } from "./line";', 1],
        ["<<<<<<< copilot", 0, f(1.5)],
        ['import Big from "big.js";', 0, f(1.35), 0, "", "p", f(1.35), 0.4],
        ["=======", 0, f(1.6)],
        ['import { round } from "lodash";', 0, f(1.65), 0, "", "o", f(1.65), 0.4],
        [">>>>>>> ollama", 0, f(1.7)],
        ["", 2],
        [`/** ${S.code.doc} */`, 3],
        ["export function total(lines: Line[], taxRate: number) {", 4],
        ["<<<<<<< gemini", 0, f(0.95)],
        ["  const rate = await tax.load();", 0, f(0.3), 0, "", "g", f(0.3), 0.6],
        ["=======", 0, f(1.0)],
        ["  const rate = Number(taxRate);", 0, f(0.95), 0, "", "x", f(0.95), 0.45],
        [">>>>>>> codex", 0, f(1.05)],
        ["  let sum = 0;", 5, 0, f(0.55), "", "", 0, 0, f(0.2)],
        ["  let sum = new Big(0);", 5, f(0.2), 0, "", "x", f(0.2), 0.5],
        ["  for (const line of lines) {", 6],
        ["<<<<<<< claude", 0, f(0.75)],
        [old, 7, 0, go + 2.9, "", "", 0, 0, go + 0.8],
        [fix, 7, go + 0.95, 0, "add", "c", go + 0.95, 1.5, 0, go + 2.9],
        ["=======", 0, f(0.8)],
        ["    sum += round(line.price * line.quantity, 2);", 0, f(0.45), 0, "", "p", f(0.45), 0.6],
        [">>>>>>> copilot", 0, f(0.85)],
        ["  }", 8],
        ["<<<<<<< codex", 0, f(1.2)],
        ["  return sum + sum * taxRate;", 9],
        ["=======", 0, f(1.25)],
        ["  return sum.times(rate).toFixed(2);", 0, f(1.0), 0, "", "g", f(1.0), 0.5],
        ["=======", 0, f(1.35)],
        ["  return Math.round(sum * (1 + taxRate));", 0, f(0.55), 0, "", "o", f(0.55), 0.7],
        [">>>>>>> ollama", 0, f(1.4)],
        ["}", 10],
      ].map(([txt, n, a = 0, b = 0, tone = "", by = "", from = 0, dur = 0, cut = 0, calm = 0]) => ({ txt, n, a, b, tone, by: KEY[by], from, dur, cut, calm }));
    // The flood: conflicts pile up until the word ends.
    const lots = [
      "  let sum = lines.reduce(add, 0);",
      "    sum += line.total ?? 0;",
      "  return toCents(sum);",
      "    sum = sum.plus(line.price);",
      "  const rate = 1 + taxRate;",
    ];
    const m0 = mess - 0.75;
    for (let i = 0; i < 34; i++) {
      const when = m0 + (stop - m0) * Math.sqrt(i / 34);
      const kind = i % 4;
      rows.splice(12 + Math.floor(noise(i) * (rows.length - 14)), 0, {
        txt: kind === 0 ? `<<<<<<< ${who[i % 5]}` : kind === 1 ? lots[i % 5] : kind === 2 ? "=======" : `>>>>>>> ${who[(i + 2) % 5]}`,
        n: 0,
        a: when,
        b: 0,
        tone: "",
        by: "",
        from: 0,
        dur: 0,
      });
    }
    for (const r of rows) {
      if (/^(<<<|===|>>>)/.test(r.txt)) r.tone = "mark";
      r.el = add(body, "div", "row", `<u>${r.n || ""}</u><span>${code(r.txt)}</span>`);
      r.span = r.el.lastChild;
    }
    const seven = rows.find((r) => r.txt === old),
      flags = who.map((k, i) => {
        const e = add(body, "div", "caret");
        e.innerHTML = `<div class=flag><span>${name[k]}</span></div>`;
        return {
          k,
          i,
          e,
          flag: e.firstChild,
          tx: $("span", e),
          rows: rows.filter((r) => r.by === k),
          from: i ? five + [0, 0.02, 0.12, 0.26, 0.38][i] : go + 0.15,
        };
      });
    const nums = at(add(shell, "div", "abs"), 160, 872);
    nums.style.cssText += ";display:flex;gap:84px";
    const cell = () => {
        const n = add(nums, "span", "num");
        return [n, add(n, "span"), add(n, "small")];
      },
      [, cA, wA] = cell(),
      [, cF, wF] = cell(),
      [nX, cX, wX] = cell();
    const starts = rows
        .filter((r) => r.txt.startsWith("<<<"))
        .map((r) => r.a)
        .sort((a, b) => a - b),
      HT = 60,
      CH = 21.02;
    for (let i = 0; i < 22; i++) sound(go + 0.95 + i * 0.068, "key", 0.5 + noise(i) * 0.4, -0.1);
    for (let i = 0; i < 70; i++) sound(five + 0.2 + i * 0.041, "key", 0.4 + noise(i + 50) * 0.6 + i / 140, noise(i) * 1.4 - 0.7);
    flags.slice(1).forEach((x) => sound(x.from, "pop", 0.8, noise(x.i) - 0.5));
    starts.slice(0, 7).forEach((s, i) => sound(s, "err", 0.5 + i * 0.05, noise(i) - 0.5));
    sound(stop, "choke");
    return () => (t) => {
      const open = out(p(t, 0.15, 0.7));
      ed.style.clipPath = `inset(0 ${(1 - open) * 100}% 0 0)`;
      let y = 14;
      const ys = new Map();
      rows.forEach((r, i) => {
        const k = (r.a ? out(p(t, r.a, 0.16)) : out(p(t, 0.45 + i * 0.022, 0.4))) * (r.b ? 1 - out(p(t, r.b, 0.22)) : 1);
        r.y = y;
        r.k = k;
        ys.set(r, y);
        y += (r.a || r.b ? k : 1) * HT;
      });
      const jam = p(t, five + 0.6, 2.2),
        scroll = Math.max(0, ys.get(seven) - mix(380, 300, jam)) * io(jam),
        shake = t > m0 && t < stop ? p(t, m0, 0.8) : 0;
      rows.forEach((r) => {
        const s = r.el.style;
        s.display = r.k < 0.01 ? "none" : "";
        if (r.k < 0.01) return;
        s.top = `${r.y - scroll}px`;
        s.height = `${HT * r.k}px`;
        s.opacity = r.a || r.b ? 1 : r.k;
        r.el.dataset.tone = r.tone === "mark" ? "mark" : r.cut && t > r.cut ? "del" : r.tone && (!r.calm || t < r.calm) ? r.tone : "";
        r.cols = r.dur ? Math.round(p(t, r.from, r.dur) * r.txt.length) : r.txt.length;
        r.span.style.width = r.dur ? `${r.cols * CH + 1}px` : "";
      });
      flags.forEach((x) => {
        const on = p(t, x.from, 0.18);
        x.e.style.opacity = on;
        if (!on) return;
        const now = x.rows.filter((r) => t >= r.from - 0.12).at(-1) ?? x.rows[0],
          prev = x.rows[x.rows.indexOf(now) - 1],
          c = glow(x.i / 5 + t / 8);
        const col = (r) => 134 + (r.dur ? (r.cols ?? 0) : 4) * CH,
          k = prev ? out(p(t, now.from - 0.12, 0.2)) : 1,
          wob = t > m0 && t < stop ? Math.floor(t * 14 + x.i * 3) : 0;
        let cx = prev ? mix(col(prev), col(now), k) : col(now),
          cy = (prev ? mix(prev.y, now.y, k) : now.y) - scroll + 7;
        if (wob) {
          cx = 180 + noise(wob) * 1050;
          cy = 40 + noise(wob + 9) * 560;
        }
        const fly = 1 - out(p(t, x.from, 0.4));
        x.e.style.transform = `translate(${cx + fly * (x.i % 2 ? 500 : -400)}px,${cy + fly * (x.i > 2 ? 260 : -200)}px)`;
        x.e.style.background = c;
        x.flag.style.borderColor = c;
        x.tx.style.color = c;
      });
      const n = 1 + flags.slice(1).filter((x) => t > x.from).length,
        bad = starts.filter((s) => t > s).length + (t > m0 ? Math.floor(p(t, m0, stop - m0) * 9) : 0),
        show = out(p(t, go + 0.2, 0.5));
      nums.style.opacity = show;
      cA.textContent = n;
      wA.textContent = T.agent[n > 1 ? 1 : 0];
      cF.textContent = 1;
      wF.textContent = T.folder[0];
      cX.textContent = bad;
      wX.textContent = T.conflict[new Intl.PluralRules(D.lang).select(bad) === "one" ? 0 : 1]; // 0 is plural in English, not in French
      nX.style.color = bad ? "var(--del)" : "";
      wX.style.color = bad ? "var(--del)" : "";
      nX.style.opacity = p(t, f(0.5), 0.2);
      // It all stops, flattens to a line, and the line to one commit.
      const flat = inn(p(t, stop + 0.22, 0.3)),
        dotk = inn(p(t, stop + 0.52, 0.26));
      shell.style.transform = `translate(${shake * (noise(Math.floor(t * 40)) - 0.5) * 16}px,${shake * (noise(Math.floor(t * 40) + 7) - 0.5) * 10}px) scale(${1 - dotk * 0.992},${1 - flat * 0.991})`;
      shell.style.filter = flat ? `brightness(${1 + flat * 3}) saturate(${1 - flat})` : "";
    };
  });

  // ---- 2. twenty years of teams on one trunk, then the name
  scene(L.s1.end + 0.7, L.s3.start + 0.12, (root) => {
    const g0 = C.s2.git,
      years = C.s2.years,
      drop = C.s2.gnx,
      ag = C.s2.agents,
      END = 4200,
      g = board(root);
    const lanes = [
      [250, 1180, -1],
      [420, 960, 1],
      [760, 1980, -2.05],
      [980, 1900, 2.05],
      [1130, 1700, 1],
      [1290, 2150, -1],
      [1520, 2560, 3.1],
      [1660, 2700, -3.1],
      [1900, 2700, 1],
      [2050, 3300, 2.05],
      [2230, 3180, -2.05],
      [2360, 3050, -1],
      [2620, 3700, -3.1],
      [2780, 3700, 1],
      [2860, 3860, 3.1],
      [3120, 3960, -1],
      [3260, 4000, -2.05],
      [3380, 4040, 2.05],
    ];
    const teams = lanes.map(([a, b, l], i) => {
      const y = l * 205,
        up = curve(a, 0, a + 110, 0, a + 70, y, a + 200, y, 16),
        down = curve(b - 200, y, b - 70, y, b - 110, 0, b, 0, 16);
      return { a, b, y, who: T.people[i % T.people.length], l: [...up, ...down], n: up.length };
    });
    const tags = [
      ["2005", 0],
      ["2010", 1000],
      ["2015", 2000],
      ["2020", 3000],
      ["2026", END],
    ];
    const lock = lockup(root, 250),
      chips = Object.keys(name).map((k, i) => {
        const c = add(root, "div", "chip", `<span class="glow">${name[k]}</span>`);
        return at(c, 1310, 208 + i * 150);
      }),
      wires = board(root);
    root.append(lock.box, ...chips);
    sound(g0, "whoosh", 0.5, -0.4);
    teams.forEach((m, i) => sound(g0 + 0.5 + i * 0.22, "node", 0.35, noise(i) - 0.5));
    sound(drop - 2, "riser", 1);
    sound(drop, "impact", 1);
    chips.forEach((_, i) => sound(ag - 0.75 + i * 0.09, "node", 0.6, 0.5));
    sound(L.s3.start - 0.5, "whoosh", 0.7, 0.4);
    return () => {
      const box = lock.box.getBoundingClientRect(),
        w = box.width,
        h = box.height;
      return (t) => {
        const X = END * p(t, g0, years + 0.35 - g0) ** 1.35,
          fold = io(p(t, drop - 1.55, 0.95)),
          shut = io(p(t, drop - 0.95, 0.85));
        const cam = track(t, [380, 0, 1.35], [[g0 + 0.1, years + 0.35 - g0, [END / 2, 0, 0.41], (x) => x * x * (3 - 2 * x)]]);
        wipe(g, cam);
        g.globalAlpha = t < drop ? 1 : 0;
        const u = 1 / cam[2],
          half = (END / 2) * (1 - shut),
          x0 = END / 2 - half,
          x1 = Math.min(END / 2 + half, shut ? 1e9 : X),
          sq = (x) => END / 2 + (x - END / 2) * (1 - shut);
        teams.forEach((m) => {
          if (X < m.a) return;
          const ys = 1 - fold,
            l = m.l.map(([x, y]) => [sq(x), y * ys]);
          const head = Math.min(X, m.b),
            kk =
              X >= m.b
                ? 1
                : (() => {
                    let j = 0;
                    while (j < m.l.length - 1 && m.l[j + 1][0] < head) j++;
                    const [a0] = m.l[j],
                      b0 = m.l[Math.min(j + 1, m.l.length - 1)][0];
                    return (j + (b0 > a0 ? (head - a0) / (b0 - a0) : 0)) / (m.l.length - 1);
                  })();
          stroke(g, l, 0, kk, X >= m.b ? "#46566b" : "#93a1b3", 3.6 * u);
          const [hx, hy] = along(l, kk),
            gone = p(X, m.b - 40, 60);
          if (gone < 1 && !fold) {
            const r = Math.max(27 * u, 27);
            dot(g, hx, hy, r * (1 - gone), "#2c3644", "#93a1b3", 2 * u);
            if (!gone) {
              g.fillStyle = "#e9eef4";
              g.font = `600 ${r * 0.8}px "Inter Variable"`;
              g.textAlign = "center";
              g.textBaseline = "middle";
              g.fillText(m.who, hx, hy + r * 0.05);
            }
          }
        });
        if (x1 > x0)
          stroke(
            g,
            [
              [x0, 0],
              [x1, 0],
            ],
            0,
            1,
            "#f2f5f8",
            5 * u,
          );
        for (let x = 0; x <= END; x += 105)
          if (X >= x && shut < 1) dot(g, sq(x), 0, 9 * u * out(p(X, x, 90)) * (1 - fold * 0.6), "#0a0d12", "#f2f5f8", 3.5 * u);
        tags.forEach(([s, x]) => {
          const k = (x === END ? out(p(t, years + 0.1, 0.4)) : x ? out(p(X, x - 4, 260)) : out(p(t, g0, 0.5))) * (1 - p(t, drop - 1.9, 0.3));
          if (!k) return;
          g.globalAlpha = k;
          g.fillStyle = s === "2005" || s === "2026" ? "#e9eef4" : "#5d6b7d";
          g.font = `600 ${(s === "2005" || s === "2026" ? 92 : 44) * Math.max(u, 0.74)}px Antonio`;
          g.textAlign = s === "2005" ? "left" : s === "2026" ? "right" : "center";
          g.textBaseline = "alphabetic";
          g.fillText(s, x + (s === "2005" ? -8 * u : s === "2026" ? 8 * u : 0), 860 * Math.min(1, u / 2.44) + (1 - k) * 40 * u);
          g.globalAlpha = 1;
        });
        const born = out(p(t, L.s1.end + 0.72, 0.25));
        dot(g, sq(0), 0, 12 * u * born * (shut > 0.98 ? 1 + inn(p(t, drop - 0.12, 0.12)) * 2 : 1), "#f2f5f8");
        // The name, on the beat.
        lock(t, drop - 0.02);
        const aside = io(p(t, ag - 1.35, 0.8)),
          z = mix(1, 0.6, aside),
          x = mix(mix(W / 2 - 125, (W - w) / 2, io(p(t, drop + 0.12, 0.75))), 120, aside),
          y = mix((H - h) / 2, (H - h * 0.6) / 2, aside),
          kick = 1 + 0.05 * (1 - out(p(t, drop, 0.7)));
        const away = -inn(p(t, L.s3.start - 0.42, 0.5)) * 1500;
        lock.box.style.transform = `translate(${x + away}px,${y}px) scale(${z * kick})`;
        wipe(wires, [W / 2 - away, H / 2, 1]);
        const sx = 120 + w * 0.6 + 30,
          sy = H / 2;
        chips.forEach((c, i) => {
          const from = ag - 0.85 + i * 0.07,
            y1 = 241 + i * 150,
            l = link(sx, sy, 1310, y1),
            k = io(p(t, from, 0.6));
          if (k) {
            stroke(wires, l, 0, k, "#46566b", 2.5);
            stroke(wires, l, Math.max(0, k - 0.22) + (k === 1 ? p(t, from + 0.6, 0.6) * 0.22 : 0), k, glow(i / 5 + t / 4), 4);
            dot(wires, sx, sy, 7, "#f2f5f8");
          }
          const b = out(p(t, from + 0.45, 0.35));
          c.style.opacity = b;
          c.style.transform = `translate(${away + (1 - b) * -26}px,0)`;
          c.firstChild.style.backgroundPosition = `${(t / 5 + i * 0.24) * 300}% 0`;
          if (k === 1)
            stroke(
              wires,
              [
                [1310 + c.offsetWidth, y1],
                [W + 60, y1],
              ],
              0,
              io(p(t, from + 0.75, 0.5)),
              "#46566b",
              2.5,
            );
        });
      };
    };
  });

  // ---- 3. a branch, a worktree, an agent; then all of them on the map
  scene(L.s3.start - 0.42, L.s4.start - 0.62, (root) => {
    const c = C.s3,
      world = add(root, "div", "world"),
      v = new View(world, "map-subs"),
      three = T.three.map((x) => title(root, x, 0, 96, 126)),
      one = title(root, T.map, 0, 0, 132, "right:90px;bottom:62px;left:auto;top:auto");
    sound(c.branch, "tick", 1);
    sound(c.worktree, "tick", 1);
    sound(c.agent, "tick", 1.2);
    sound(c.all, "whoosh", 0.8);
    [0, 1, 2, 3].forEach((i) => sound(c.all + 0.45 + i * 0.26, "node", 0.7, i / 3 - 0.5));
    sound(c.map - 0.5, "whoosh", 0.5);
    return () => {
      const m = mapParts(v),
        main = "feat/checkout",
        b = m[main],
        rest = ["feat/search", "fix/tax-rounding", "feat/dark-mode", "perf/images"],
        layer = v.$(".map-layer");
      abreast(three, 120, 1680, 60);
      const paths = [main, ...rest].map((n) => {
        const e = v.doc.createElement("span"),
          q = m[n].tile.style;
        e.className = "mono";
        e.textContent = `~/code/shop.${n.replace("/", "-")}`;
        const under = parseFloat(q.left) < 700;
        e.style.cssText = `position:absolute;left:${parseFloat(q.left) + (under ? 18 : 338)}px;top:${parseFloat(q.top) + (under ? 92 : 20)}px;font-size:14.5px;line-height:20px;color:#e9eef4;white-space:nowrap`;
        layer.append(e);
        return e;
      });
      for (const n of Object.keys(m)) if (n.startsWith("worktree-")) grow(m[n], 0, 0, 0, 0);
      $$(".map-col", v.doc).at(-1).style.visibility = "hidden";
      const card = v.$(".map-card"),
        side = v.$(".term-closed");
      const near = aim(b.rect, 3.05, 1190, 610),
        far = aim({ x: b.rect.x - 392, y: 128, w: 1112, h: 620 }, 1.5, W / 2 + 40, H / 2 + 20),
        whole = [800, 450, 1.2];
      return (t) => {
        root.style.transform = `translateX(${(1 - out(p(t, L.s3.start - 0.42, 0.62))) * W}px)`;
        setCam(
          world,
          track(t, drift(Math.min(t, c.all), L.s3.start, near, 0.012), [
            [c.all - 0.1, 1.5, far],
            [c.map - 0.75, 1.15, whole],
          ]),
        );
        grow(b, io(p(t, c.branch - 0.05, 0.6)), io(p(t, c.worktree - 0.05, 0.5)), out(p(t, c.agent - 0.05, 0.35)), out(p(t, c.all + 0.7, 0.4)));
        rest.forEach((n, i) => {
          const a = c.all + 0.3 + i * 0.26;
          grow(m[n], io(p(t, a, 0.5)), io(p(t, a + 0.35, 0.4)), out(p(t, a + 0.7, 0.3)), out(p(t, a + 0.9, 0.4)));
        });
        paths.forEach((e, i) => {
          const k = during(t, c.folder - 0.35 + i * 0.07, c.map - 0.45, 0.3);
          e.style.opacity = k;
          e.style.transform = `translateX(${(1 - out(k)) * -16}px)`;
        });
        three.forEach((w, i) => w(t, [c.branch, c.worktree, c.agent][i] - 0.08, c.all - 0.1));
        one(t, c.map - 0.25);
        const on = p(t, c.map - 0.5, 0.4);
        card.style.opacity = on;
        side.style.opacity = on;
      };
    };
  });

  // ---- 4. which agent, which model, how hard
  scene(L.s4.start - 0.62, L.s5.start - 0.1, (root) => {
    const c = C.s4,
      ids = Object.keys(name),
      world = add(root, "div", "world"),
      base = new View(world, "new"),
      menus = Object.fromEntries(ids.map((k) => [k, new View(world, `new-${k}`)])),
      names = ids.map((k) => title(root, name[k], 340, 82, 168)),
      each = T.each.map((x) => title(root, x, 0, 160, 120)),
      mouse = pointer(root);
    ids.forEach((k) => sound(c[k], "click", 0.7));
    ["agent", "model", "effort"].forEach((k) => sound(c[k], "tick", 0.9));
    sound(L.s4.end + 0.42, "click", 1);
    sound(L.s4.end + 0.5, "whoosh", 0.8);
    return () => {
      const Z = 1.7,
        X0 = 340,
        Y0 = 322,
        full = [800, 450, 1.2],
        cams = {},
        cols = {};
      for (const k of ids) {
        const r = menus[k].rect("[role=menu]");
        only(menus[k], r, 1);
        cams[k] = [r.x - (X0 - W / 2) / Z, r.y - (Y0 - H / 2) / Z, Z];
        cols[k] = $$(".ctx-col", menus[k].doc);
      }
      const spot = (k) => {
        const e = menus.claude.has({ gemini: "Antigravity", copilot: "GitHub Copilot" }[k] ?? name[k].split(" ")[0], ".ctx-col:first-child *"),
          r = menus.claude.rect(e.closest("button") ?? e);
        return onStage(cams.claude, r.x + r.w * 0.62, r.y + r.h * 0.6);
      };
      const go = base.rect(base.has(D.start, "[role=dialog] button")),
        fire = L.s4.end + 0.42,
        launch = onStage(full, go.x + go.w / 2, go.y + go.h / 2),
        cs = cols.claude.map((e) => menus.claude.rect(e));
      abreast(each, X0, menus.claude.rect("[role=menu]").w * Z, 56);
      const time = [...ids.map((k) => [c[k], k]), [c.task - 0.05, "claude"]];
      return (t) => {
        const now = time.filter(([a]) => t >= a - 0.02).at(-1)?.[1] ?? "claude",
          closed = t > L.s4.end + 0.12 || t < L.s4.start - 0.5;
        for (const k of ids) menus[k].el.style.visibility = !closed && k === now ? "" : "hidden";
        base.el.style.opacity = 1 - during(t, L.s4.start - 0.35, L.s4.end + 0.45, 0.35);
        setCam(
          world,
          track(t, full, [
            [L.s4.start - 0.45, 0.75, cams[now]],
            [L.s4.end + 0.1, 0.55, full],
          ]),
        );
        root.style.opacity = p(t, L.s4.start - 0.62, 0.18);
        names.forEach((w, i) => w(t, c[ids[i]] - 0.1, (i < 4 ? c[ids[i + 1]] : c.task) - 0.2));
        each.forEach((w, i) => w(t, c[["agent", "model", "effort"][i]] - 0.1, L.s4.end + 0.02));
        cols.claude.forEach((e, i) => {
          const lit = [c.agent, c.model, c.effort][i];
          e.style.opacity = t < c.task ? 1 : mix(mix(1, 0.22, p(t, c.task, 0.25)), 1, lit ? p(t, lit - 0.1, 0.2) : 0);
        });
        const start = spot("claude");
        mouse(
          t,
          L.s4.start - 0.3,
          L.s5.start - 0.12,
          [
            [0, start[0] + 260, start[1] + 330],
            ...ids.map((k) => [c[k] - 0.02, ...spot(k), k === "claude" ? 0.55 : 0.38]),
            [c.task + 0.1, start[0], start[1], 0.4],
            [c.agent + 0.1, start[0] + 60, start[1] + 8, 0.3],
            [c.model, onStage(cams.claude, cs[1].x + 90, 0)[0], onStage(cams.claude, 0, cs[1].y + 46)[1], 0.35],
            [c.effort - 0.05, onStage(cams.claude, cs[2].x + 90, 0)[0], onStage(cams.claude, 0, cs[2].y + 114)[1], 0.4],
            [fire - 0.04, ...launch, 0.42],
          ],
          [...ids.map((k) => c[k]), fire],
        );
      };
    };
  });

  // ---- 5. agents start agents: the repository becomes a network, and it answers to you
  scene(L.s5.start - 0.1, C.s6a.ask - 0.12, (root) => {
    const c = C.s5,
      hand = C.s6a.hand,
      flood = veil(root, "#f2f5f8"),
      g = board(root),
      world = add(root, "div", "world"),
      css = "html,body{background:none!important}.map-card,.term-closed{visibility:hidden}",
      v = new View(world, "map-subs", { css }),
      w = new View(world, "map-wait", { css }),
      shade = add(root, "div", "abs"),
      net = title(root, T.net, 96, 0, 236, "top:auto;bottom:70px;line-height:1.02"),
      you = title(root, T.hand, 96, 0, 236, "top:auto;bottom:70px;line-height:1.02"),
      lit = add(root, "div", "scene"),
      mist = veil(lit, "linear-gradient(75deg,rgba(242,245,248,.98) 12%,rgba(242,245,248,.9) 40%,rgba(242,245,248,0) 62%)"),
      you2 = title(lit, T.hand, 96, 0, 236, "top:auto;bottom:70px;line-height:1.02;color:#0a0d12"),
      mouse = pointer(root);
    shade.style.cssText = "inset:0;background:linear-gradient(75deg,rgba(10,13,18,.96) 8%,rgba(10,13,18,.72) 34%,rgba(10,13,18,0) 62%)";
    [0, 1, 2].forEach((i) => sound(c.more + 0.1 + i * 0.24, "node", 0.9, i / 2 - 0.3));
    sound(c.repo - 0.1, "riser", 0.7);
    for (let i = 0; i < 26; i++) sound(c.repo + 0.5 + i * 0.06, "node", 0.3 + noise(i) * 0.25, noise(i + 5) * 1.6 - 0.8);
    sound(c.net, "impact", 0.7);
    sound(hand, "click", 1.2);
    sound(hand, "hush", 1);
    sound(hand + 0.04, "impact", 0.6);
    sound(C.s6a.ask - 0.65, "whoosh", 0.7);
    return () => {
      for (const x of [net, you, you2]) fit(x, 1180);
      for (const x of [v, w])
        for (const e of $$("body *", x.doc)) {
          const r = e.getBoundingClientRect();
          if (r.width > 500 && r.height > 300) e.style.setProperty("background", "none", "important");
        }
      const m = mapParts(v),
        q = mapParts(w),
        o = v.rect(".map-layer"),
        subs = Object.keys(m)
          .filter((n) => n.startsWith("worktree-"))
          .sort((a, b) => m[b].rect.y - m[a].rect.y),
        b = m["feat/checkout"],
        shop = network(o, m),
        wires = subs.map((n) => link(b.rect.x + 320, b.rect.y + 19, m[n].rect.x, m[n].rect.y + 19)),
        chrome = [v, w].flatMap((x) =>
          $$("header, .tabs, .map-bar, .map-col, .map-legend, nav", x.doc).concat(
            $$(".map-history-head, .map-stn:not(.map-tile .map-stn), .map-ship-row", x.doc),
          ),
        );
      const near = aim(b.rect, 2.7, 620, 540),
        pair = aim({ x: b.rect.x, y: m[subs[2]].rect.y, w: 712, h: 292 }, 1.95, W / 2, H / 2),
        wide = [o.x + 1900, o.y + 330, 0.43],
        wider = [o.x + 1960, o.y + 330, 0.4],
        home = [o.x + 26, o.y + 176],
        late = aim(q["fix/tax-rounding"].rect, 3.4, W / 2, H / 2);
      return (t) => {
        const cam = track(t, drift(Math.min(t, c.more), L.s5.start, near, 0.01), [
          [c.more - 0.25, 1.1, pair],
          [c.more + 0.9, 3.6, [pair[0] + 18, pair[1], pair[2] * 1.05], (x) => x],
          [c.repo - 0.05, 1.75, wide],
          [c.net + 0.6, 2.4, wider],
          [C.s6a.ask - 0.8, 0.72, late, (x) => x ** 3],
        ]);
        setCam(world, cam);
        const gone = p(t, c.repo, 0.5);
        for (const e of chrome) e.style.opacity = 1 - gone;
        subs.forEach((n, i) => {
          const a = c.more + i * 0.24;
          grow(m[n], io(p(t, a, 0.45)), io(p(t, a + 0.3, 0.35)), out(p(t, a + 0.55, 0.3)), out(p(t, a + 0.75, 0.4)));
        });
        const wave = Math.max(0, t - hand) * 9500,
          held = t > hand + 0.45;
        v.el.style.visibility = held ? "hidden" : "";
        w.el.style.visibility = held ? "" : "hidden";
        for (const n of Object.keys(q)) q[n].tile.style.opacity = n === "fix/tax-rounding" ? 1 : mix(1, 0.35, p(t, hand + 0.9, 0.5));
        q["fix/tax-rounding"].tile.style.boxShadow = `0 0 0 ${2 * p(t, hand + 0.9, 0.3)}px #e8b85a`;
        wipe(g, cam);
        const u = 1 / cam[2],
          busy = during(t, c.more + 0.9, c.repo + 1, 0.4);
        if (busy) {
          g.globalAlpha = busy;
          wires.forEach((l, i) => {
            const s = (t * 0.85 + i * 0.37) % 1.5;
            if (s < 1.3) stroke(g, l, Math.max(0, s - 0.3), Math.min(1, s), glow(t / 6 + i / 3), 3);
          });
          g.globalAlpha = 1;
        }
        for (const n of shop) {
          const k = p(t, c.repo + 0.15 + n.far / 2700, 0.45);
          if (!k) continue;
          drawNode(g, n, t, k, u, hand, home, wave, 1 - 0.55 * p(t, hand + 0.9, 0.5));
        }
        const [hx, hy] = onStage(cam, ...home),
          kk = during(t, c.repo + 1.2, C.s6a.ask - 0.75, 0.3);
        if (kk) dot(g, home[0], home[1], (13 + 7 * out(p(t, hand, 0.3))) * u, wave ? `rgba(10,13,18,${kk})` : `rgba(242,245,248,${kk})`);
        const calm = io(p(t, C.s6a.ask - 0.62, 0.34)),
          ring = `circle(${wave * cam[2]}px at ${hx}px ${hy}px)`;
        flood.style.clipPath = ring;
        lit.style.clipPath = ring;
        flood.style.opacity = wave ? 1 - calm : 0;
        mist.style.opacity = 1 - p(t, C.s6a.ask - 0.85, 0.3);
        you2(t, C.s6a.hand - 0.62, C.s6a.ask - 0.85);
        shade.style.opacity = during(t, c.net - 0.4, C.s6a.ask - 0.75, 0.4) * (1 - p(t, hand + 0.05, 0.3));
        net(t, c.net - 0.15, L.s6a.start - 0.1);
        you(t, C.s6a.hand - 0.62, C.s6a.ask - 0.85);
        mouse(
          t,
          L.s6a.start - 0.1,
          C.s6a.ask - 0.8,
          [
            [0, hx + 420, hy - 330],
            [hand - 0.02, hx, hy, 0.75],
          ],
          [hand],
        );
      };
    };
  });
}

/** Titles side by side from x, `gap` apart, no wider than `room`. */
function abreast(titles, x, room, gap) {
  const wide = titles.reduce((n, w) => n + w.box.offsetWidth, 0),
    k = Math.min(1, (room - gap * (titles.length - 1)) / wide);
  for (const w of titles) {
    w.box.style.fontSize = `${parseFloat(w.box.style.fontSize) * k}px`;
    w.box.style.left = `${x}px`;
    x += w.box.offsetWidth + gap;
  }
}
/** The branch map's parts by branch, so each can grow on its own. */
function mapParts(v) {
  const paths = $$(".map-edges path", v.doc),
    parts = {};
  for (const tile of $$(".map-tile[data-branch]", v.doc)) {
    const x = parseFloat(tile.style.left),
      y = parseFloat(tile.style.top),
      h = parseFloat(tile.style.height),
      next = tile.nextElementSibling;
    const edge = paths.find((e) => {
      const n = e
        .getAttribute("d")
        .match(/-?[\d.]+/g)
        .map(Number);
      return Math.abs(n.at(-2) - x) < 2 && n.at(-1) > y && n.at(-1) < y + h;
    });
    if (edge) {
      edge.setAttribute("pathLength", "1");
      edge.style.strokeDasharray = "1 1";
    }
    parts[tile.dataset.branch] = {
      tile,
      edge,
      ring: $(".map-stn", tile),
      foot: $(".map-foot", tile),
      more: $(".map-out", tile),
      float: next?.classList.contains("map-float") ? next : null,
      rect: v.rect(tile),
    };
  }
  return parts;
}
function grow(b, line, tile, foot, float) {
  if (b.edge) b.edge.style.strokeDashoffset = 1 - line;
  const ring = out(clamp((line - 0.85) / 0.15));
  if (b.ring) {
    b.ring.style.scale = ring;
    b.ring.style.opacity = ring;
  }
  b.tile.style.clipPath = tile < 1 ? `inset(-14px ${(1 - tile) * 100}% -14px -14px)` : "";
  b.tile.style.borderColor = tile ? "" : "transparent";
  b.tile.style.visibility = line > 0.8 ? "" : "hidden";
  if (b.foot) b.foot.style.opacity = foot;
  if (b.more) b.more.style.opacity = foot;
  if (b.float) b.float.style.opacity = float;
}
/** Branches grown around the real map, column by column: what a repository full of agents looks like from afar. */
function network(o, real) {
  const COL = 392,
    ROW = 116,
    all = [],
    rand = (() => {
      let i = 0;
      return () => noise(++i * 3.7);
    })(),
    node = (x, y, up) => {
      const n = { x: o.x + x, y: o.y + y, up, id: all.length, r: rand() };
      n.far = Math.hypot(n.x - o.x - 900, n.y - o.y - 300);
      n.line = up && link(up.x + (up.w ?? 320), up.y, n.x, n.y);
      all.push(n);
      return n;
    };
  // Children of `parents` in the next column, spread so none overlap, within [lo, hi].
  const next = (parents, x, lo, hi, many) => {
    const want = parents.flatMap((q) => {
      const n = many(q);
      return Array.from({ length: n }, (_, i) => ({ q, y: q.y - o.y + (i - (n - 1) / 2) * ROW }));
    });
    let last = lo - ROW;
    for (const w of want) {
      w.y = Math.max(w.y, last + ROW);
      last = w.y;
    }
    const over = Math.max(0, last - hi);
    for (const w of want) w.y -= over;
    let end = Infinity;
    for (const w of [...want].reverse()) {
      w.y = Math.min(w.y, end);
      end = w.y - ROW;
    }
    return want.filter((w) => w.y >= lo - 1).map((w) => node(x, w.y, w.q));
  };
  const at0 = (n) => ({ x: real[n].rect.x, y: real[n].rect.y + 19, w: 320 }),
    trunk = { x: o.x + 26, w: 0 };
  let col = ["feat/search", "worktree-agent-c59d6a", "worktree-agent-b82f03", "worktree-agent-a4c1e7", "feat/dark-mode"].map(at0);
  col = [...next([col[0]], 1188, -150, 100, () => 2), ...col.slice(1, 4), ...next([col[4]], 1188, 560, 800, () => 2)];
  for (let i = 4; i < 11; i++) col = next(col, 12 + i * COL, -270, 900, () => (i < 6 ? 1 + (rand() < 0.6) : rand() < 0.14 ? 0 : rand() < 0.4 ? 2 : 1));
  for (const [lo, hi] of [
    [-1500, -330],
    [960, 2300],
  ]) {
    let ys = [];
    for (let y = lo + 160; y <= hi - 100; y += 420) ys.push(y);
    let c = ys.map((y) => node(404, y, { ...trunk, y: o.y + y + (lo < 0 ? 140 : -140) }));
    for (let i = 2; i < 11; i++) c = next(c, 12 + i * COL, lo, hi, () => (i < 4 ? 2 + (rand() < 0.35) : rand() < 0.16 ? 0 : rand() < 0.42 ? 2 : 1));
  }
  return all;
}
/** One branch of the network: its line, its tile, and the agent's light running along it until your wave reaches it. */
function drawNode(g, n, t, k, u, hand, home, wave, dim) {
  const met = wave && Math.hypot(n.x - home[0], n.y - home[1]) < wave,
    a = io(clamp(k * 1.6)),
    b = out(clamp(k * 1.6 - 0.6)),
    c = glow(n.r + t / 8);
  g.globalAlpha = dim;
  if (n.line) {
    stroke(g, n.line, 0, a, met ? "#5d6b7d" : "#344050", 2 * u);
    if (a === 1 && !met) {
      const s = (t * 0.55 + n.r * 5) % 1.7;
      if (s < 1.25) stroke(g, n.line, Math.max(0, s - 0.25), Math.min(1, s), c, 4 * u);
    }
  }
  if (b) {
    g.globalAlpha = b * dim;
    g.fillStyle = "#0f141b";
    g.strokeStyle = met ? "#a3aebb" : "#46566b";
    g.lineWidth = 1.6 * u;
    g.beginPath();
    g.rect(n.x, n.y - 19, 320 * b, 60);
    g.fill();
    g.stroke();
    g.fillStyle = "#93a1b3";
    g.fillRect(n.x + 20, n.y - 4, (70 + n.r * 110) * b, 9);
    g.fillStyle = met ? "#e9eef4" : c;
    g.fillRect(n.x + 20, n.y + 18, (90 + ((n.r * 7) % 1) * 90) * b, 9);
  }
  g.globalAlpha = 1;
}
