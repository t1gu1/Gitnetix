"use strict";
// What happens once the network answers to you: your say, conflicts, writing, tickets, the phone, the end.
function scenes6to10() {
  const T = D.titles,
    S = D.sample,
    name = T.crew;
  const TOP = "linear-gradient(180deg,#0a0d12 32%,rgba(10,13,18,0) 35%)",
    left = (a) => `linear-gradient(90deg,#0a0d12 ${a}%,rgba(10,13,18,0) ${a + 3.5}%)`;
  const hot = (e, on) => {
      e.style.outline = on ? "2px solid #f2f5f8" : "";
      e.style.outlineOffset = "2px";
    },
    press = (e, on) => {
      e.style.background = on ? "#f2f5f8" : "";
      e.style.color = on ? "#0a0d12" : "";
    };
  const mid = (v, e, cam, fx = 0.6, fy = 0.62) => {
    const r = v.rect(e);
    return onStage(cam, r.x + r.w * fx, r.y + r.h * fy);
  };

  // ---- 6a. an agent asks and you choose; it wants to run a command and you allow it
  scene(C.s6a.ask - 0.12, C.s6b.read + 0.1, (root) => {
    const c = C.s6a,
      yes = L.s6a.end + 0.1,
      one = add(root, "div", "sheet"),
      two = add(root, "div", "sheet"),
      w1 = add(one, "div", "world"),
      w2 = add(two, "div", "world");
    const q2 = new View(w1, "question-done"),
      q = new View(w1, "question"),
      dim = veil(one, left(39)),
      t1 = title(one, T.ask, 96, 400, 150),
      a2 = new View(w2, "allow-done"),
      a = new View(w2, "allow");
    veil(two, left(39));
    const t2 = title(two, T.allow, 96, 400, 150),
      mouse = pointer(root);
    for (const x of [t1, t2]) x.box.classList.add("duo");
    sound(c.ask - 0.1, "whoosh", 0.5, 0.4);
    sound(c.offer - 0.4, "tick", 0.7, 0.4);
    sound(c.click, "click", 1, 0.3);
    sound(c.cmd - 0.3, "whoosh", 0.6);
    sound(c.allow, "tick", 0.7, 0.3);
    sound(c.refuse, "tick", 0.7, 0.4);
    sound(yes, "click", 1, 0.3);
    sound(yes + 0.12, "good", 0.7, 0.3);
    return () => {
      fit(t1, 690);
      fit(t2, 690);
      const from = aim(q.rect('[data-branch="fix/tax-rounding"]'), 3.4),
        c1 = [1200, 377, 2.4],
        c2 = [1200, 430, 2.4],
        [o1] = $$(".ag-choices button", q.doc),
        [ok, no] = $$(".ag-ask-actions button", a.doc),
        card = q.$(".ag-q");
      const pick = mid(q, o1, c1),
        yep = mid(a, ok, c2),
        nope = mid(a, no, c2);
      return (t) => {
        setCam(w1, track(t, from, [[c.ask - 0.12, 0.8, c1]]));
        setCam(w2, c2);
        dim.style.opacity = p(t, c.ask - 0.05, 0.5);
        cover(two, t, c.cmd - 0.32);
        q.el.style.opacity = 1 - p(t, c.click + 0.14, 0.12);
        a.el.style.opacity = 1 - p(t, yes + 0.14, 0.12);
        t1(t, c.ask - 0.05, c.cmd - 0.4);
        t2(t, c.cmd - 0.05);
        card.style.boxShadow = `0 0 0 ${1.5 * p(t, c.offer - 0.4, 0.2)}px #e8b85a`;
        press(o1, t > c.click);
        hot(o1, t > c.click - 0.25 && t <= c.click);
        hot(ok, (t > c.allow && t < c.refuse - 0.25) || t > yes - 0.18);
        hot(no, t > c.refuse - 0.05 && t < yes - 0.3);
        mouse(
          t,
          c.offer - 0.7,
          L.s6b.start,
          [
            [0, 1010, 1010],
            [c.click - 0.03, ...pick, 0.8],
            [c.allow + 0.03, ...yep, 0.7],
            [c.refuse, ...nope, 0.4],
            [yes - 0.02, ...yep, 0.35],
          ],
          [c.click, yes],
        );
      };
    };
  });

  // ---- 6b. you read every line before it merges
  scene(C.s6b.read - 0.42, L.s6c.start + 0.1, (root) => {
    const c = C.s6b,
      merge = c.merge + 0.34,
      [one, two] = [0, 1].map(() => add(root, "div", "sheet")),
      [w1, w2] = [one, two].map((e) => add(e, "div", "world"));
    const d = new View(w1, "diff"),
      pr = new View(w2, "pr");
    for (const e of [one, two]) veil(e, TOP);
    const t1 = title(root, T.read, 96, 84, 170),
      mouse = pointer(root);
    sound(c.read - 0.42, "whoosh", 0.6);
    for (let i = 0; i < 14; i++) sound(c.read + i * 0.08, "key", 0.35, -0.3);
    sound(c.merge - 0.3, "whoosh", 0.5);
    sound(merge, "click", 1, -0.4);
    sound(merge + 0.1, "good", 0.7);
    return () => {
      fit(t1, 1728);
      const rows = $$(".diff-row", d.doc).slice(1),
        cam2 = [976, 247, 1.5],
        btn = $$(".pr-line button", pr.doc).at(-1),
        segs = $$(".pr-seg", pr.doc),
        base = $(".pr-stn[data-main]", pr.doc);
      setCam(w1, [377, 293, 2.4]);
      setCam(w2, cam2);
      const go = mid(pr, btn, cam2, 0.5);
      return (t) => {
        cover(one, t, c.read - 0.42);
        cover(two, t, c.merge - 0.3);
        t1(t, c.read - 0.3);
        const at = p(t, c.read - 0.05, 1.12) * rows.length;
        rows.forEach((r, i) => {
          r.style.opacity = mix(0.22, 1, clamp(at - i));
          r.style.boxShadow = at < rows.length && Math.floor(at) === i ? "inset 0 0 0 40px rgba(242,245,248,.14)" : "";
        });
        hot(btn, t > merge - 0.2);
        segs.forEach((s, i) => {
          const k = p(t, merge + 0.08 + i * 0.09, 0.12);
          if (k) {
            s.style.background = "#f2f5f8";
            s.style.boxShadow = `0 0 0 ${k * 1.2}px #f2f5f8`;
          } else {
            s.style.background = "";
            s.style.boxShadow = "";
          }
        });
        base.style.background = t > merge + 0.42 ? "#f2f5f8" : "";
        mouse(
          t,
          c.merge - 0.2,
          L.s6c.start - 0.3,
          [
            [0, go[0] + 420, go[1] + 330],
            [merge - 0.03, ...go, 0.5],
          ],
          [merge],
        );
      };
    };
  });

  // ---- 6c. the agent shows what it made, in its answer: a picture, a GIF, a video, a sound
  scene(L.s6c.start - 0.42, L.s7.start + 0.1, (root) => {
    const c = { ...C.s6c, ...C.s6d },
      play = c.video + 0.25,
      hear = L.s6c.end + 0.05, // once the voice has stopped
      LONG = 2, // the length of bells(), in app/sample.mjs
      when = [c.image, c.gif, c.video, c.audio],
      open = [c.image - 0.3, c.gif - 0.05],
      sheet = add(root, "div", "sheet"),
      world = add(sheet, "div", "world"),
      idle = new View(world, "media"),
      live = new View(world, "media-play"),
      dim = veil(sheet, left(43)),
      ask = title(sheet, T.show, 96, 370, 170),
      heads = T.media.map((x) => title(sheet, x, 96, 0, 290)),
      every = title(sheet, T.preview, 96, 370, 170),
      mouse = pointer(sheet),
      page = shop(S.media.page);
    for (const x of [ask, every]) x.box.classList.add("duo");
    const come = (i) => L.s6c.start + 0.1 + i * 0.13;
    sound(L.s6c.start - 0.42, "whoosh", 0.6);
    for (let i = 0; i < 5; i++) sound(come(i), "pop", 0.5, 0.3);
    sound(open[0] - 0.4, "whoosh", 0.5, 0.4);
    for (const x of open) sound(x, "node", 1, 0.4);
    sound(c.video - 0.35, "whoosh", 0.4, 0.4);
    sound(play, "click", 1, 0.2);
    sound(c.audio - 0.45, "whoosh", 0.4, 0.4);
    sound(hear, "click", 1, 0.2);
    sound(hear + 0.05, "shared", 1);
    sound(c.all - 0.35, "whoosh", 0.5);
    sound(c.app - 0.55, "whoosh", 0.6);
    return () => {
      const size = Math.min(...heads.map((h) => parseFloat(fit(h, 690).box.style.fontSize)));
      for (const { box } of heads) box.style.cssText += `;font-size:${size}px;top:${H / 2 - size / 2}px`;
      for (const x of [ask, every]) fit(x, 690);
      const swap = (v, e, css) => {
        const x = add(v.doc.body, "div");
        x.style.cssText = `border-radius:3px;overflow:hidden;${css}`;
        e.replaceWith(x);
        return x;
      };
      const films = [idle, live].map((v) => swap(v, v.$(".ag-video video"), "aspect-ratio:16/9")),
        logs = [idle, live].map((v) => v.$(".ag-log"));
      for (const e of logs) e.scrollTop = 1e4;
      const low = logs[0].scrollTop;
      // The preview under the first file, and the same one under the second.
      const files = [0, 1].map((i) => idle.rect(".ag-files > .ag-file", i)),
        first = idle.$(".ag-preview");
      swap(idle, $("img", first), "width:360px;height:202px");
      const pops = [first, first.cloneNode(true)].map((e, i) => {
        idle.doc.body.append(e);
        e.style.left = `${files[i].x}px`;
        e.style.top = `${files[i].y + files[i].h + 6}px`;
        e.style.transformOrigin = "0 0";
        return e;
      });
      const parts = [...$$(".ag-ai > .md, .ag-files > *", idle.doc)],
        rest = [idle, live].flatMap((v) => $$(".ws-body > :not(.term)", v.doc)),
        [wave, time] = [live.$(".ag-audio-wave"), live.$(".ag-audio-time")],
        point = time.textContent.match(/[.,]/)[0],
        video = idle.rect(".ag-video"),
        player = idle.rect(".ag-audio");
      const RIGHT = 1392,
        shown = files.map((f) => aim({ x: f.x, y: f.y, w: 370, h: 250 }, 2.7, RIGHT)),
        pane = [1600 - W / 3.25, 466, 1.625],
        cams = [...shown, aim(video, 1.8, RIGHT), aim(player, 2.4, RIGHT), pane, [W / 2.4, H / 2.4, 1.2]],
        film = idle.rect(films[0]),
        spots = [
          mid(idle, idle.$(".ag-files > .ag-file"), cams[0], 0.5),
          mid(idle, idle.$(".ag-files > .ag-file", 1), cams[1], 0.5),
          onStage(cams[2], film.x + (film.w * 31) / 640, film.y + (film.h * 321) / 360),
          mid(idle, idle.$(".ag-audio-play"), cams[3], 0.5, 0.5),
        ];
      return (t) => {
        cover(sheet, t, L.s6c.start - 0.42);
        setCam(
          world,
          track(t, pane, [
            [open[0] - 0.45, 0.6, cams[0]],
            [c.gif - 0.35, 0.45, cams[1]],
            [c.video - 0.35, 0.55, cams[2]],
            [c.audio - 0.45, 0.5, cams[3]],
            [c.all - 0.35, 0.6, cams[4]],
            [c.app - 0.55, 0.8, cams[5]],
          ]),
        );
        const whole = p(t, c.app - 0.5, 0.45);
        dim.style.opacity = 1 - whole;
        for (const e of rest) e.style.opacity = whole;
        ask(t, L.s6c.start - 0.2, c.image - 0.4);
        logs[0].scrollTop = low * io(p(t, come(1), 0.7));
        heads.forEach((h, i) => h(t, when[i] - 0.14, (when[i + 1] ?? c.all) - 0.36));
        every(t, c.all - 0.14, c.app - 0.8);
        parts.forEach((e, i) => {
          const k = out(p(t, come(i), 0.4));
          e.style.opacity = k;
          e.style.transform = k < 1 ? `translateY(${(1 - k) * 16}px)` : "";
        });
        pops.forEach((e, i) => {
          const a = open[i],
            k = out(p(t, a, 0.25));
          e.style.visibility = t >= a && t < when[i + 1] - 0.18 ? "" : "hidden";
          e.style.opacity = k;
          e.style.transform = `scale(${mix(0.94, 1, k)})`;
          if (t >= a && t < when[i + 1]) e.firstChild.innerHTML = i ? page.gif(t - a) : page.picture();
        });
        const sounds = t >= hear && t < hear + LONG;
        live.el.style.visibility = sounds ? "" : "hidden";
        films[+sounds].innerHTML = page.video(t - play);
        if (sounds) {
          wave.style.setProperty("--p", (t - hear) / LONG);
          time.textContent = time.textContent.replace(/^[\d.,]+/, (t - hear).toFixed(1).replace(".", point));
        }
        mouse(
          t,
          open[0] - 0.6,
          c.all - 0.1,
          [
            [0, RIGHT, 1010],
            [open[0], ...spots[0], 0.5],
            [open[1], ...spots[1], 0.35],
            [play - 0.03, ...spots[2], 0.45],
            [hear - 0.03, ...spots[3], 0.5],
          ],
          [play, hear],
        );
      };
    };
  });

  // ---- 7a. two agents change the same line; the rebase settles it
  scene(L.s7.start - 0.42, C.s7.write + 0.15, (root) => {
    const c = C.s7,
      hit = c.same,
      fixAt = c.solve + 0.1,
      sheet = add(root, "div", "sheet"),
      t1 = title(sheet, T.same, 96, 84, 170),
      t2 = title(sheet, T.solve, 96, /ja|zh/.test(D.lang) ? 70 : 84, 170), // the app's window comes right under it, and their characters reach lower than capitals
      CH = 15.02;
    const mine = [
        ["claude", "feat/checkout", "    sum += round(line.price * line.quantity, 2);"],
        ["codex", "fix/tax-rounding", "    sum += cents(line.price) * line.quantity;"],
      ],
      LOOP = "  for (const line of lines) {",
      END = "  }";
    const cards = mine.map(([k, b, line]) => {
      const e = add(
        sheet,
        "div",
        "card",
        `<header><span class=glow>${name[k]}</span><span class=mono>${b}</span></header><div class="code"><div><u>6</u><span>${code(LOOP)}</span></div><div class=hit><u>7</u><span>${code(line)}</span></div><div><u>8</u><span>${END}</span></div></div>`,
      );
      e.style.width = "850px";
      return { e, hit: $(".hit", e), text: $(".hit span", e), n: line.length };
    });
    const big = add(sheet, "div", "card", '<div class="code"></div>'),
      body = big.firstChild;
    big.style.cssText = "width:1300px;transform-origin:0 0";
    body.style.cssText = "font-size:36px;line-height:68px";
    const scan = add(big, "div", "scan");
    const rows = [
      [6, LOOP],
      [0, `<<<<<<< ${mine[0][1]}`, "mark"],
      [7, mine[0][2], "del"],
      [0, "=======", "mark"],
      [7, mine[1][2], "del", true],
      [0, `>>>>>>> ${mine[1][1]}`, "mark"],
      [8, END],
    ].map(([n, txt, tone = "", keep = !tone]) => {
      const e = add(body, "div", "", `<u style="width:66px">${n || ""}</u><span>${code(txt)}</span>`);
      e.style.paddingLeft = "96px";
      return { e, tone, keep };
    });
    const dlg = add(sheet, "div", "abs"),
      runs = [1, 2, 3, 4].map((i) => new View(dlg, `rebase-${i}`)),
      steps = [-0.4, 0.05, 0.5, 0.95].map((d) => c.rebase + d);
    dlg.style.transformOrigin = "0 0";
    sound(L.s7.start - 0.42, "whoosh", 0.6);
    for (let i = 0; i < 26; i++) sound(hit - 1.5 + i * 0.045, "key", 0.5, i % 2 ? 0.6 : -0.6);
    sound(hit, "err", 1.4);
    sound(hit, "impact", 0.45);
    sound(fixAt, "scan", 1);
    sound(fixAt + 0.55, "good", 1);
    steps.forEach((s, i) => sound(s + 0.1, "node", 0.8, 0.4 + i * 0.1));
    return () => {
      fit(t1, 1728);
      fit(t2, 1728);
      runs.forEach((v) => {
        const r = v.rect("[role=dialog]");
        only(v, r);
        v.el.style.left = `${-r.x}px`;
        v.el.style.top = `${-r.y}px`;
      });
      return (t) => {
        cover(sheet, t, L.s7.start - 0.42);
        t1(t, L.s7.start - 0.25, c.solve - 0.3);
        t2(t, c.solve - 0.12);
        const crash = inn(p(t, hit - 0.3, 0.3)),
          gone = t >= hit;
        cards.forEach(({ e, hit: row, text, n }, i) => {
          e.style.visibility = gone ? "hidden" : "";
          at(e, mix(i ? 974 : 96, 535, crash), 530);
          text.style.width = `${Math.round(p(t, hit - 1.55 + i * 0.18, 0.95) * n) * CH + 1}px`;
          row.dataset.tone = t > hit - 1.55 + i * 0.18 ? "add" : "";
        });
        big.style.visibility = gone ? "" : "hidden";
        let h = 28;
        rows.forEach((r, i) => {
          const when = fixAt + 0.04 + i * 0.06,
            k = r.keep ? 1 : 1 - out(p(t, when, 0.24));
          r.e.style.height = `${68 * k}px`;
          h += 68 * k;
          r.e.dataset.tone = r.keep && r.tone && t > when ? "add" : r.tone;
        });
        const aside = io(p(t, c.rebase - 0.82, 0.5)),
          z = mix(1, 0.62, aside),
          jolt = Math.max(0, 1 - p(t, hit, 0.4)),
          x = mix(310, 96, aside) + (gone ? jolt * (noise(Math.floor(t * 50)) - 0.5) * 26 : 0);
        big.style.transform = `translate(${x}px,${mix(660, 640, aside) - (h * z) / 2}px) scale(${z * (1 + jolt * 0.05)})`;
        const s = p(t, fixAt, 0.5);
        scan.style.display = s > 0 && s < 1 ? "" : "none";
        scan.style.top = `${s * h}px`;
        const come = out(p(t, steps[0] - 0.15, 0.6));
        dlg.style.transform = `translate(${mix(W + 40, 956, come)}px,292px) scale(1.55)`;
        runs.forEach((v, i) => {
          v.el.style.opacity = i ? p(t, steps[i], 0.14) : 1;
          v.el.style.visibility = steps[i + 1] && t > steps[i + 1] + 0.14 ? "hidden" : "";
        });
      };
    };
  });

  // ---- 7b. it writes the commit, the pull request and the notes, all from the same diff
  scene(C.s7.write - 0.42, L.s8.start + 0.1, (root) => {
    const c = C.s7,
      STEP = 1290,
      when = [c.commits, c.prs, c.notes].map((x) => x - 0.12),
      sheet = add(root, "div", "sheet"),
      g = board(sheet),
      world = add(sheet, "div", "world");
    const docs = [["commit-0", "commit"], ["pr"], ["notes"]].map((s) => crop(world, s)),
      diff = crop(world, ["diff"]),
      soft = veil(diff.box, "linear-gradient(90deg,rgba(10,13,18,0) 46%,#0a0d12 60%)"),
      scans = docs.map((x) => add(x.box, "div", "scan")),
      heads = T.writes.slice(1).map((x, i) => title(world, x, i * STEP, -232, 176)),
      real = title(world, T.writes[0], 2170, 1230, 330),
      mouse = pointer(sheet);
    sound(c.write - 0.42, "whoosh", 0.6);
    sound(c.write + 0.45, "click", 0.9);
    when.forEach((w, i) => {
      sound(w, "scan", 0.8, i * 0.4 - 0.4);
      if (i) sound(w - 0.35, "whoosh", 0.4);
    });
    sound(c.diff - 0.55, "whoosh", 0.8);
    [0, 1, 2].forEach((i) => sound(c.diff + 0.15 + i * 0.1, "node", 0.9, i * 0.6 - 0.6));
    return () => {
      const desc = docs[1].views[0].rect(".pr-desc").y, // lower where the lines above it wrap
        parts = [
          [{ x: 1190, y: 672, w: 355, h: 198.6 }, 716, 834],
          [{ x: 384, y: desc + 3, w: 600, h: 335.6 }, desc + 53, desc + 299],
          [{ x: 744, y: 200, w: 540, h: 302 }, 204, 452],
        ];
      docs.forEach((x, i) => x.put(parts[i][0], i * STEP, 0, 1180));
      diff.put({ x: 17, y: 186, w: 1125, h: 308 }, 0, 1000, 3760);
      heads.forEach((w, i) => fit(w, i < 2 ? 1000 : 1180)); // the end of the first two must not show in the next one's view
      fit(real, 1480);
      docs.forEach((x) => (x.box.style.borderColor = "#5d6b7d"));
      const cams = [0, 1, 2].map((i) => [i * STEP + 590, 222, 1.12]),
        wide = [1880, 906, 0.455],
        wires = [0, 1, 2].map((i) => {
          const a = 1880 + (i - 1) * 520,
            b = i * STEP + 590;
          return curve(a, 1000, a, 800, b, 860, b, 662);
        });
      const wand = onStage(cams[0], (1492 - parts[0][0].x) * docs[0].z, (700 - parts[0][0].y) * docs[0].z);
      return (t) => {
        cover(sheet, t, c.write - 0.42);
        const cam = track(t, cams[0], [
          [c.prs - 0.5, 0.55, cams[1]],
          [c.notes - 0.5, 0.55, cams[2]],
          [c.diff - 0.55, 0.85, wide],
        ]);
        setCam(world, cam);
        docs.forEach((x, i) => {
          const [r, a, b] = parts[i],
            k = io(p(t, when[i], 0.62)),
            y = mix(a, b, k);
          x.views.at(-1).el.style.clipPath = k < 1 ? `inset(0 0 ${900 - y}px 0)` : "";
          scans[i].style.display = k > 0 && k < 1 ? "" : "none";
          scans[i].style.top = `${(y - r.y) * x.z}px`;
          heads[i](t, i ? when[i] - 0.25 : c.write - 0.2);
        });
        real(t, c.diff - 0.1);
        mouse(
          t,
          c.write - 0.15,
          c.commits + 0.1,
          [
            [0, wand[0] - 380, wand[1] + 420],
            [c.write + 0.42, ...wand, 0.5],
          ],
          [c.write + 0.45],
        );
        wipe(g, cam);
        wires.forEach((l, i) => {
          const k = out(p(t, c.diff + 0.02 + i * 0.1, 0.4));
          stroke(g, l, 0, k, "#5d6b7d", 5);
          if (k === 1)
            for (let j = 0; j < 2; j++) {
              const s = (t * 0.9 + i * 0.3 + j * 0.65) % 1.3;
              stroke(g, l, Math.max(0, s - 0.28), Math.min(1, s), glow(t / 4 + i / 3), 11);
            }
        });
      };
    };
  });

  // ---- 8a. a ticket followed all the way to its release
  scene(L.s8.start - 0.42, C.s8.reviews + 0.1, (root) => {
    const c = C.s8,
      sheet = add(root, "div", "sheet"),
      world = add(sheet, "div", "world"),
      v = new View(world, "ticket", { css: ".tk-side > h2,.tk-open,.tk-body > .section:last-child{visibility:hidden}" }), // no tracker's name
      dim = veil(sheet, left(54.5)),
      g = board(sheet),
      t1 = title(sheet, T.ship, 96, 360, 200);
    const turn = c.agent - 0.1,
      stops = [turn + 0.55, turn + 0.95, c.follow + 0.45, c.release + 0.12, c.release + 0.62];
    sound(L.s8.start - 0.42, "whoosh", 0.6);
    sound(turn, "whoosh", 0.5, 0.5);
    stops.forEach((s, i) => sound(s, i === 3 ? "good" : "node", 0.9, 0.4));
    sound(c.ticket - 0.1, "scan", 0.7, -0.2);
    return () => {
      fit(t1, 940);
      const pts = $$(".tk-stop", v.doc).map((e) => {
          const r = v.rect(e);
          return [r.x + r.w / 2, r.y + r.h / 2, r.w / 2];
        }),
        far = [745, 330, 1.9],
        near = [1115, 438, 1.92],
        bodies = $$(".tk-stn-body", v.doc),
        h1 = v.rect(v.has(S.tickets[0].title, "h1, h2")),
        box = [h1.x - 20, h1.y - 18, 776, 104];
      return (t) => {
        cover(sheet, t, L.s8.start - 0.42);
        const cam = track(t, drift(t, L.s8.start - 0.4, far, 0.012), [[turn, 0.75, near]]);
        setCam(world, cam);
        dim.style.opacity = p(t, turn + 0.05, 0.4);
        t1(t, turn + 0.35);
        let y = pts[0][1];
        stops.forEach((s, i) => {
          if (i) y = mix(y, pts[i][1], io(p(t, s - Math.min(0.55, s - stops[i - 1]), Math.min(0.55, s - stops[i - 1]))));
        });
        const on = p(t, stops[0], 0.15);
        bodies.forEach((e, i) => {
          e.style.opacity = t < turn ? 1 : mix(1, mix(0.3, 1, p(t, stops[i] - 0.05, 0.2)), p(t, turn, 0.4));
        });
        wipe(g, cam);
        const take = io(p(t, c.ticket - 0.15, 0.7)),
          gone = p(t, turn + 0.05, 0.3);
        if (take && gone < 1) {
          const [a, b, w, h] = box,
            l = [
              [a, b],
              [a + w, b],
              [a + w, b + h],
              [a, b + h],
              [a, b],
            ],
            long = [0, w, w + h, 2 * w + h, 2 * (w + h)],
            to = take * long[4];
          g.beginPath();
          g.moveTo(a, b);
          l.slice(1).forEach(([x1, y1], i) => {
            const [x0, y0] = l[i],
              q = clamp((to - long[i]) / (long[i + 1] - long[i]));
            if (q) g.lineTo(mix(x0, x1, q), mix(y0, y1, q));
          });
          g.strokeStyle = glow(t / 3, 1 - gone);
          g.lineWidth = 2.4;
          g.stroke();
        }
        if (!on) return;
        const x = pts[0][0];
        stroke(
          g,
          [
            [x, pts[0][1]],
            [x, y],
          ],
          0,
          1,
          "#f2f5f8",
          2.2,
        );
        const tail = Math.max(pts[0][1], y - 34);
        if (t < stops[4] + 0.2) {
          stroke(
            g,
            [
              [x, tail],
              [x, y],
            ],
            0,
            1,
            glow(t / 3),
            4.4,
          );
          dot(g, x, y, 5.5, glow(t / 3));
        }
        pts.forEach(([a, b, r], i) => {
          if (t < stops[i]) return;
          const k = p(t, stops[i], 0.5);
          dot(g, a, b, r, "#f2f5f8");
          if (k < 1) dot(g, a, b, r + out(k) * 22, null, `rgba(242,245,248,${1 - k})`, 1.5);
        });
      };
    };
  });

  // ---- 8b. reviews, statistics, dictation
  scene(C.s8.reviews - 0.4, C.s8.step - 0.4, (root) => {
    const c = C.s8,
      starts = [c.reviews - 0.36, c.stats - 0.2, c.dictation - 0.36],
      sheets = starts.map(() => add(root, "div", "sheet")),
      worlds = sheets.map((e) => add(e, "div", "world")),
      ALONE = { css: ".app-main,.modal-head .muted{visibility:hidden}.modal-scrim{background:none!important}" }, // nor here
      views = [["pr", "pr-reply"], ["stats-ask"], ["dictation-2", "dictation-1"]].map((l, i) =>
        l.map((s) => new View(worlds[i], s, i ? ALONE : { css: ".pr-desc{visibility:hidden}" })),
      );
    sheets.forEach((e) => veil(e, TOP));
    const heads = T.help.map((x, i) => title(sheets[i], x, 96, 84, 190)),
      said = c.dictation + 0.42;
    starts.forEach((s) => sound(s, "whoosh", 0.7, 0.5));
    sound(c.reviews, "scan", 0.6);
    sound(c.stats + 0.1, "scan", 0.6);
    sound(c.dictation - 0.05, "tick", 1);
    sound(said, "good", 0.8);
    return () => {
      const [, reply] = views[0],
        desc = reply.rect(".pr-desc").y, // lower where the lines above it wrap
        cams = [
          [1306.5, desc + 143, 1.9],
          [800, 366, 1.92],
          [800, 564.5, 1.62],
        ],
        [ask] = views[1],
        [, mic] = views[2],
        answer = ask.$(".spr-a"),
        wave = $$(".dictation-wave span", mic.doc);
      worlds.forEach((w, i) => setCam(w, cams[i]));
      return (t) => {
        sheets.forEach((e, i) => {
          cover(e, t, starts[i], 0.42, "X");
          heads[i](t, starts[i] + 0.12);
        });
        const k = io(p(t, c.reviews - 0.05, 0.4));
        reply.el.style.clipPath = `inset(0 0 ${900 - mix(desc + 286, 900, k)}px 0)`;
        const a = io(p(t, c.stats + 0.05, 0.4));
        answer.style.clipPath = `inset(0 0 ${(1 - a) * 100}% 0)`;
        const n = wave.length;
        wave.forEach((e, i) => {
          const d = Math.abs(i - n / 2) / (n / 2),
            s = Math.floor(t * 18);
          e.style.height = `${12 + 88 * clamp((0.25 + 0.75 * noise(s + Math.round(d * n) * 3)) * (1 - d * 0.7) * during(t, c.dictation - 0.1, said - 0.02, 0.12))}%`;
          e.style.opacity = 1;
        });
        mic.el.style.opacity = t < said ? 1 : 0;
      };
    };
  });

  // ---- 8c. everything it helps with, on one line
  scene(C.s8.step - 0.8, L.s9.start + 0.1, (root) => {
    const c = C.s8,
      from = c.step - 0.78,
      sheet = add(root, "div", "sheet"),
      g = board(sheet),
      X = [150, 580, 1010, 1440],
      Y = [150, 370, 590],
      big = title(sheet, T.step, 96, 0, 236, "top:auto;bottom:62px"),
      pos = T.wall.map((_, i) => {
        const r = Math.floor(i / 4),
          k = i % 4;
        return [X[r % 2 ? 3 - k : k], Y[r]];
      });
    const tags = T.wall.map((x, i) => {
      const e = at(add(sheet, "div", "abs", esc(x)), pos[i][0] - 9, pos[i][1] + 28);
      e.style.cssText += ";font:600 31px/1.25 'Inter Variable',var(--cjk);width:390px";
      return e;
    });
    const path = [],
      add2 = (l) => path.push(...l);
    add2([
      [0, Y[0]],
      [X[3] + 170, Y[0]],
    ]);
    add2(curve(X[3] + 170, Y[0], X[3] + 340, Y[0], X[3] + 340, Y[1], X[3] + 170, Y[1]));
    add2([[X[0] - 30, Y[1]]]);
    add2(curve(X[0] - 30, Y[1], X[0] - 190, Y[1], X[0] - 190, Y[2], X[0] - 30, Y[2]));
    add2([[W + 40, Y[2]]]);
    const len = [0];
    for (let i = 1; i < path.length; i++) len.push(len[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    const total = len.at(-1);
    // How far along the line each stop is, then when the light gets there.
    const reach = pos.map(([x, y]) => {
        let best = 0;
        for (let i = 1; i < path.length; i++)
          if (Math.abs(path[i][1] - y) < 1 && Math.abs(path[i - 1][1] - y) < 1 && (path[i][0] - x) * (path[i - 1][0] - x) <= 0)
            best = len[i - 1] + Math.abs(x - path[i - 1][0]);
        return best / total;
      }),
      RUN = 0.95,
      hitAt = reach.map((r) => from + 0.1 + r * RUN);
    const upto = (k) => {
      const d = k * total,
        l = [path[0]];
      for (let i = 1; i < path.length; i++) {
        if (len[i] < d) {
          l.push(path[i]);
          continue;
        }
        const q = (d - len[i - 1]) / (len[i] - len[i - 1]);
        l.push([mix(path[i - 1][0], path[i][0], q), mix(path[i - 1][1], path[i][1], q)]);
        break;
      }
      return l;
    };
    const line = (l, color, w) => {
      g.beginPath();
      l.forEach((q, i) => (i ? g.lineTo(...q) : g.moveTo(...q)));
      g.strokeStyle = color;
      g.lineWidth = w;
      g.lineJoin = "round";
      g.lineCap = "round";
      g.stroke();
    };
    sound(from, "whoosh", 0.8);
    hitAt.forEach((h, i) => sound(h, "node", 0.6 + i * 0.03, noise(i) - 0.5));
    return () => {
      fit(big, 1728);
      return (t) => {
        cover(sheet, t, from, 0.36);
        wipe(g, [W / 2, H / 2, 1]);
        const k = p(t, from + 0.1, RUN);
        if (k) line(upto(k), "#5d6b7d", 3);
        const s = ((t - from) * 0.24) % 1.25;
        if (k === 1) {
          const l = upto(Math.min(1, s)),
            b = upto(Math.max(0, s - 0.06)).length;
          line([...upto(Math.max(0, s - 0.06)).slice(-1), ...l.slice(b - 1)], glow(t / 4), 6);
        } else if (k) dot(g, ...upto(k).at(-1), 10, glow(t / 2));
        pos.forEach(([x, y], i) => {
          const q = p(t, hitAt[i], 0.3);
          if (q) dot(g, x, y, 9 * out(q), "#f2f5f8", "#0a0d12", 4);
          if (q && q < 1) dot(g, x, y, 9 + 26 * out(q), null, glow(i / 12, 1 - q), 3);
          tags[i].style.opacity = q;
          tags[i].style.transform = `translateY(${(1 - out(q)) * 18}px)`;
        });
        big(t, c.step - 0.42);
      };
    };
  });

  // ---- 9. away from the desk: the phone calls, you answer
  scene(L.s9.start - 0.42, L.s9b.start + 0.1, (root) => {
    const c = C.s9,
      open = c.phone + 0.86,
      tap = c.answer + 0.05,
      back = tap + 0.42,
      sheet = add(root, "div", "sheet"),
      g = board(sheet),
      desk = crop(sheet, ["map-run", "map-wait"]),
      t1 = title(sheet, T.pocket, 96, 96, 170),
      Z = 1.5,
      PX = 1236,
      PY = 92;
    const phone = add(sheet, "div", "phone"),
      lock = add(phone, "div", "scr lock", `<time>${T.clock}</time><p>${T.day}</p>`),
      note = add(lock, "div", "note", `${mark(40)}<b>Gitnetix</b><small>${T.now}</small><span>${T.push}</span>`),
      scr = add(phone, "div", "scr"),
      done = new View(scr, "phone-answered", { w: 390, h: 844 }),
      ask = new View(scr, "phone-question", { w: 390, h: 844 }),
      pro = at(add(sheet, "div", "tag", T.pro), 96, 946),
      touch = add(sheet, "div", "tap");
    sound(L.s9.start - 0.42, "whoosh", 0.6);
    sound(c.phone - 0.62, "whoosh", 0.6, 0.6);
    sound(c.phone, "buzz", 1, 0.5);
    sound(open, "tap", 1, 0.5);
    sound(tap, "tap", 1, 0.5);
    sound(tap + 0.12, "sent", 1, 0.3);
    sound(back, "good", 1, -0.5);
    return () => {
      fit(t1, 1030);
      const [run, wait] = desk.views,
        r = wait.rect('[data-branch="fix/tax-rounding"]'),
        q = run.rect('[data-branch="fix/tax-rounding"]');
      desk.put({ x: r.x - 22, y: r.y - 26, w: r.w + 62, h: 118 }, 96, 580, 1000);
      desk.box.style.transformOrigin = "0 0";
      const z = desk.z,
        dx = (r.x - q.x) * z,
        dy = (r.y - q.y) * z;
      run.el.style.marginLeft = `${dx}px`;
      run.el.style.marginTop = `${dy}px`;
      const tile = wait.$('[data-branch="fix/tax-rounding"]'),
        dim = [tile.nextElementSibling, $(".map-edges", wait.doc), $(".map-row", tile)];
      const midY = 580 + (118 * z) / 2,
        wire = curve(1096, midY, 1160, midY, 1150, 640, PX - 24, 640),
        o1 = $$(".ag-choices button", ask.doc)[0],
        b = ask.rect(o1),
        spot = (x, y) => [PX + x * Z, PY + y * Z];
      return (t) => {
        cover(sheet, t, L.s9.start - 0.42);
        t1(t, c.phone - 0.12);
        const up = out(p(t, c.phone - 0.62, 0.55)),
          buzz = t > c.phone && t < c.phone + 0.42 ? Math.sin(t * 190) * 5 : 0;
        phone.style.transform = `translate(${PX + buzz}px,${PY + (1 - up) * 1100}px) scale(${Z})`;
        const n = out(p(t, c.phone - 0.02, 0.4));
        note.style.opacity = p(t, c.phone - 0.02, 0.12);
        note.style.transform = `translateY(${(1 - n) * -70}px) scale(${1 - 0.04 * during(t, open - 0.1, open + 0.1, 0.09)})`;
        scr.style.clipPath = `inset(${(1 - out(p(t, open + 0.05, 0.42))) * 100}% 0 0 0)`;
        scr.style.visibility = t < open + 0.05 ? "hidden" : "";
        press(o1, t > tap);
        ask.el.style.opacity = 1 - p(t, tap + 0.14, 0.12);
        wait.el.style.opacity = 1 - p(t, back, 0.12);
        const blink = t < back ? 0.5 + 0.5 * Math.cos((t - L.s9.start) * 5) : 0;
        tile.style.boxShadow = `0 0 0 1.5px rgba(232,184,90,${0.35 + 0.65 * blink})`;
        pro.style.opacity = p(t, c.phone + 0.3, 0.3);
        const home = io(p(t, c.phone - 0.85, 0.65)),
          big = 1.56,
          dark = 0.45 * during(t, c.desk + 0.1, c.phone - 0.35, 0.3);
        desk.box.style.transform = `translate(${(1 - home) * ((W - 1000 * big) / 2 - 96)}px,${(1 - home) * ((H - 118 * z * big) / 2 - 580)}px) scale(${mix(big, 1, home)})`;
        for (const e of dim) e.style.opacity = 1 - dark * 1.6;
        wipe(g, [W / 2, H / 2, 1]);
        const k = io(p(t, c.phone - 0.3, 0.3));
        stroke(g, wire, 0, k, "#5d6b7d", 3);
        if (k && k < 1) dot(g, ...along(wire, k), 8, "#e8b85a");
        const ret = p(t, tap + 0.1, 0.32);
        if (ret && ret < 1) {
          stroke(g, wire, Math.max(0, 1 - ret), Math.min(1, 1.3 - ret), glow(t), 7);
        }
        if (t > back) {
          const s = (t * 0.9) % 1.3;
          stroke(g, wire, Math.max(0, s - 0.2), Math.min(1, s), glow(t / 3), 5);
        }
        const [when, [x, y]] = t < open + 0.4 ? [open, spot(195, 366)] : [tap, spot(b.x + b.w / 2, b.y + b.h / 2)],
          a = during(t, when - 0.22, when + 0.3, 0.14),
          h = Math.max(0, 1 - Math.abs(t - when) / 0.12);
        touch.style.opacity = a;
        touch.style.transform = `translate(${x}px,${y}px) scale(${1.25 - 0.4 * h})`;
      };
    };
  });

  // ---- 9b. all of it is free, and two branches leave from there
  scene(L.s9b.start - 0.42, L.s10.start + 0.05, (root) => {
    const c = C.s9b,
      MID = H / 2,
      ASIDE = 590, // the word's width once it makes room
      X = [900, 1230, 1560],
      Y = [276, 870],
      grow = [c.pro, c.team].map((x) => x - 0.1),
      come = T.wall.map((_, i) => L.s9b.start - 0.2 + i * 0.045),
      dots = T.plans.map((_, i) => X.map((_, j) => c.extra - 0.15 + i * 0.12 + j * 0.09)),
      sheet = add(root, "div", "sheet"),
      all = T.wall.map((x, i) => {
        const e = at(add(sheet, "div", "abs", esc(x)), 96 + (i % 4) * 470, [130, 520, 930][Math.floor(i / 4)]);
        e.style.cssText += ";font:600 34px/1.25 'Inter Variable',var(--cjk);width:400px;text-wrap:balance";
        return e;
      }),
      g = board(sheet),
      gift = title(sheet, T.gift, 96, 0, 700),
      names = T.plans.map(([x], i) => title(sheet, x, X[0] - 12, Y[i] - 210, 150)),
      fair = title(sheet, T.fair, X[0] - 12, MID - 96, 132);
    const points = T.plans.map(([, ...l], i) =>
      l.map((x, j) => {
        const e = at(add(sheet, "div", "abs", esc(x)), X[j] - 9, Y[i] + 28);
        e.style.cssText += ";font:600 31px/1.25 'Inter Variable',var(--cjk);width:300px;text-wrap:balance";
        return e;
      }),
    );
    const lines = Y.map((y) => [...curve(ASIDE + 122, MID, 810, MID, 770, y, 870, y), ...curve(870, y, 1240, y, 1600, y, W + 40, y)]);
    sound(L.s9b.start - 0.42, "whoosh", 0.6);
    come.forEach((x, i) => sound(x, "tick", 0.35, (i % 4) * 0.4 - 0.6));
    sound(c.free, "impact", 0.9);
    sound(c.free + 0.05, "good", 0.8);
    sound(c.paid - 0.55, "whoosh", 0.6);
    grow.forEach((x, i) => sound(x, "scan", 0.8, i ? 0.4 : 0.1));
    dots.flat().forEach((x, i) => sound(x, "node", 0.7, (i % 3) * 0.3));
    sound(c.price - 0.1, "good", 0.7, 0.3);
    return () => {
      fit(gift, W - 192);
      fit(fair, W - 96 - X[0]);
      gift.box.style.transformOrigin = "0 0";
      const w0 = gift.box.offsetWidth,
        h0 = gift.box.offsetHeight,
        small = ASIDE / w0,
        under = MID + h0 * 0.43;
      return (t) => {
        cover(sheet, t, L.s9b.start - 0.42);
        const aside = io(p(t, c.paid - 0.55, 0.6)),
          z = mix(1 + 0.012 * Math.max(0, t - c.free), small, aside);
        all.forEach((e, i) => {
          const k = out(p(t, come[i], 0.35));
          e.style.opacity = k * mix(1, 0.2, p(t, c.free - 0.1, 0.25)) * (1 - aside);
          e.style.transform = `translateY(${(1 - k) * 20}px)`;
        });
        gift(t, c.free - 0.12);
        gift.box.style.transform = `translate(0,${MID - h0 * z * 0.61}px) scale(${z})`;
        wipe(g, [W / 2, MID, 1]);
        const run = (l, s, a = 1) => stroke(g, l, Math.max(0, s - 0.22), Math.min(1, s), glow(t / 3, a), 7);
        if (aside < 1) {
          const trunk = curve(0, under, W / 3, under, (W * 2) / 3, under, W, under);
          stroke(g, trunk, 0, out(p(t, c.free - 0.05, 0.6)), `rgba(93,107,125,${1 - aside})`, 4);
          run(trunk, (t - c.free - 0.1) * 1.1, 1 - aside);
        }
        lines.forEach((l, i) => {
          const q = out(p(t, grow[i], 0.8));
          stroke(g, l, 0, q, "#5d6b7d", 4);
          if (q && q < 1) dot(g, ...along(l, q), 10, glow(t / 2));
          if (q === 1) run(l, ((t - grow[i]) * 0.7) % 1.3);
          names[i](t, grow[i] + 0.1);
          points[i].forEach((e, j) => {
            const n = p(t, dots[i][j], 0.3);
            if (n) dot(g, X[j], Y[i], 10 * out(n), "#f2f5f8", "#0a0d12", 4);
            if (n && n < 1) dot(g, X[j], Y[i], 10 + 26 * out(n), null, glow(j / 3, 1 - n), 3);
            e.style.opacity = n;
            e.style.transform = `translateY(${(1 - out(n)) * 18}px)`;
          });
        });
        fair(t, c.price - 0.25);
      };
    };
  });

  // ---- 10. the name, the promise, where to get it
  scene(L.s10.start - 0.5, 1e9, (root) => {
    const c = C.s10,
      sheet = add(root, "div", "sheet"),
      g = board(sheet),
      shade = veil(sheet, "radial-gradient(ellipse at 50% 50%,rgba(10,13,18,.95) 22%,rgba(10,13,18,.62) 60%,rgba(10,13,18,.3))"),
      side = veil(sheet, "linear-gradient(90deg,rgba(10,13,18,.96) 30%,rgba(10,13,18,.5) 100%)"),
      lock = lockup(sheet, 236),
      h1 = title(sheet, T.end[0], 96, 330, 200),
      h2 = title(sheet, T.end[1], 96, 0, 200);
    const url = add(sheet, "div", "abs", "gitnetix.app"),
      free = add(sheet, "div", "abs", esc(T.free));
    url.style.cssText = "left:0;right:0;top:664px;text-align:center;font:600 104px/1.15 'Inter Variable';letter-spacing:-.035em";
    free.style.cssText = "left:0;right:0;top:812px;text-align:center;font:500 36px/1.3 'Inter Variable',var(--cjk);color:var(--muted)";
    sound(L.s10.start - 0.5, "whoosh", 0.7);
    sound(c.name, "impact", 0.9);
    sound(c.title - 0.45, "whoosh", 0.5);
    sound(c.control - 0.1, "hush", 1);
    sound(c.get - 0.5, "whoosh", 0.6);
    sound(c.url, "good", 1);
    sound(c.url, "impact", 0.8);
    return () => {
      fit(h1, 1728);
      h2.box.style.fontSize = h1.box.style.fontSize;
      fit(h2, 1728);
      h2.box.style.top = `${330 + h1.box.offsetHeight + 34}px`;
      // The map of the sample shop, then the branches grown around it.
      const at0 = (x, y) => ({ rect: { x, y: y - 19, w: 320, h: 60 } }),
        real = {
          "feat/search": at0(796, 85.5),
          "worktree-agent-c59d6a": at0(1188, 223.5),
          "worktree-agent-b82f03": at0(1188, 339.5),
          "worktree-agent-a4c1e7": at0(1188, 455.5),
          "feat/dark-mode": at0(796, 478),
        },
        shop = network({ x: 0, y: 0 }, real),
        base = [
          [404, 282, 46, 176, 280],
          [404, 449, 46, 176, 280],
          [796, 85.5, 404, 282],
          [796, 223.5, 404, 282],
          [796, 340, 404, 282],
          [796, 478, 404, 282],
          [1188, 223.5, 796, 340],
          [1188, 339.5, 796, 340],
          [1188, 455.5, 796, 340],
        ].map(([x, y, a, b, w = 320], i) => ({ x, y, id: 1000 + i, r: noise(i + 300), line: link(a + w, b, x, y) })),
        all = [...base, ...shop];
      const w0 = lock.box.offsetWidth,
        h0 = lock.box.offsetHeight,
        mid0 = [(W - w0) / 2, H / 2 - h0 / 2, 1],
        small = [96, 92, 0.42],
        last = [(W - w0) / 2, 316, 1],
        go = (a, b, k) => a.map((x, i) => mix(x, b[i], k));
      return (t) => {
        cover(sheet, t, L.s10.start - 0.5);
        const s = t - L.s10.start,
          cam = [1700 + s * 26, 330, 0.42 + s * 0.0035],
          wave = Math.max(0, t - c.control + 0.1) * 2600;
        wipe(g, cam);
        for (const n of all) drawNode(g, n, t, 1, 1 / cam[2], c.control, [26, 176], wave, 0.8);
        if (wave && wave < 7000) {
          g.beginPath();
          g.arc(26, 176, wave, 0, 7);
          g.strokeStyle = `rgba(242,245,248,${0.6 * (1 - wave / 7000)})`;
          g.lineWidth = 7;
          g.stroke();
        }
        const words = during(t, c.title - 0.4, c.get - 0.3, 0.4);
        side.style.opacity = words;
        shade.style.opacity = 1 - words;
        lock(t, c.name - 0.12);
        const [x, y, z] = go(go(mid0, small, io(p(t, c.title - 0.5, 0.6))), last, io(p(t, c.get - 0.45, 0.65)));
        lock.box.style.transform = `translate(${x}px,${y}px) scale(${z})`;
        h1(t, c.title - 0.1, c.get - 0.5);
        h2(t, c.control - 0.75, c.get - 0.46);
        h1.box.style.color = `rgb(${[233, 238, 244].map((v, i) => Math.round(mix(v, [128, 139, 154][i], p(t, c.control - 0.7, 0.4)))).join(",")})`;
        const u = p(t, c.url - 0.12, 0.5);
        url.style.opacity = p(t, c.url - 0.12, 0.2);
        url.style.transform = `translateY(${(1 - out(u)) * 40}px)`;
        free.style.opacity = p(t, c.get + 0.15, 0.4);
        free.style.transform = `translateY(${(1 - out(p(t, c.get + 0.15, 0.5))) * 20 - (1 - io(p(t, c.url - 0.3, 0.45))) * 120}px)`;
      };
    };
  });
}
