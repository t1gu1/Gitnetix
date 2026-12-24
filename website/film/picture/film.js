"use strict";
// The film: every frame depends on the time alone. window.seek(t) draws second t; the narration's cues set when things happen.
const W = 1920,
  H = 1080;
const $ = (s, e = document) => e.querySelector(s),
  $$ = (s, e = document) => [...e.querySelectorAll(s)];
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
  mix = (a, b, x) => a + (b - a) * x;
const p = (t, from, dur = 0.5) => clamp((t - from) / dur);
const out = (x) => 1 - (1 - x) ** 4,
  inn = (x) => x ** 3,
  io = (x) => (x < 0.5 ? 8 * x ** 4 : 1 - (2 - 2 * x) ** 4 / 2);
/** In at `a`, out at `b`, `d` seconds each way. */
const during = (t, a, b, d = 0.3) => Math.min(p(t, a, d), 1 - p(t, b - d, d));
const RGB = [
  [247, 196, 138],
  [196, 167, 255],
  [95, 208, 224],
  [98, 214, 174],
];
/** The colours of agents at work, at phase x of their loop. */
const glow = (x, a = 1) => {
  x = (((x % 1) + 1) % 1) * 4;
  const i = Math.floor(x),
    c = RGB[i % 4],
    d = RGB[(i + 1) % 4];
  return `rgba(${c.map((v, j) => Math.round(mix(v, d[j], x - i)))},${a})`;
};
const noise = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const add = (parent, tag, cls = "", html = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  parent.append(e);
  return e;
};
const at = (e, x, y, w, h) => {
  e.style.left = `${x}px`;
  e.style.top = `${y}px`;
  if (w != null) e.style.width = `${w}px`;
  if (h != null) e.style.height = `${h}px`;
  return e;
};
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const code = (s) =>
  esc(s).replace(/(\/\*\*.*\*\/)|("[^"]*")|\b(import|type|from|export|function|let|for|const|of|return|await|new)\b/g, (m, c, q) =>
    c ? `<i class=c>${m}</i>` : q ? `<i class=q>${m}</i>` : `<b>${m}</b>`,
  );

/** Sounds the score plays, by time. */
const sounds = [];
const sound = (t, kind, gain = 1, pan = 0) => sounds.push({ t: +t.toFixed(3), kind, gain, pan });

// ---- the app's frozen screens
const views = [];
class View {
  constructor(parent, state, { w = 1600, h = 900, css = "" } = {}) {
    Object.assign(this, { state, w, h, css });
    this.el = add(parent, "iframe", "view");
    this.el.width = w;
    this.el.height = h;
    views.push(this);
  }
  async load() {
    const s = await (await fetch(`states/${this.state}.json`)).json();
    await new Promise((ok) => {
      this.el.onload = ok;
      this.el.srcdoc = `<!doctype html><html ${s.attrs}><head><meta charset="utf-8"><link rel="stylesheet" href="states/app.css"><style>*,*::before,*::after{transition:none!important;caret-color:transparent!important}::-webkit-scrollbar{display:none}${this.css}</style></head><body ${s.bodyAttrs}>${s.body}</body></html>`;
    });
    this.doc = this.el.contentDocument;
    await this.doc.fonts.ready;
    for (const e of $$("[data-top]", this.doc)) e.scrollTop = +e.dataset.top;
    for (const e of $$("[data-left]", this.doc)) e.scrollLeft = +e.dataset.left;
    this.tick(0); // menus and cards grow as they open: the scenes measure them once that is over
  }
  $(sel, i = 0) {
    return $$(sel, this.doc)[i];
  }
  /** The smallest element holding `text`. */
  has(text, sel = "*") {
    return $$(sel, this.doc)
      .filter((e) => (e.textContent || "").includes(text))
      .at(-1);
  }
  rect(e, i = 0) {
    const r = (typeof e === "string" ? this.$(e, i) : e).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  /** Its CSS animations at second t; the ones that end are over. */
  tick(t) {
    for (const a of this.doc.getAnimations()) {
      a.pause();
      const e = a.effect.getComputedTiming().endTime;
      a.currentTime = e === Infinity ? t * 1000 : e;
    }
  }
}

// ---- camera: [x, y, zoom], the world point at the middle of the frame
const setCam = (e, [x, y, z]) => (e.style.transform = `translate(${W / 2 - x * z}px,${H / 2 - y * z}px) scale(${z})`);
/** Between two cameras: a zoom keeps one point still, a pan goes straight. */
const between = (a, b, k) => {
  const z = a[2] * (b[2] / a[2]) ** k,
    q = Math.abs(b[2] / a[2] - 1) < 1e-3 ? k : (1 / z - 1 / a[2]) / (1 / b[2] - 1 / a[2]);
  return [mix(a[0], b[0], q), mix(a[1], b[1], q), z];
};
/** Moves are [start, seconds, camera, ease]. */
const track = (t, cam, moves) => {
  for (const [from, dur, to, ease = io] of moves) if (t > from) cam = between(cam, to, ease(p(t, from, dur)));
  return cam;
};
/** The camera that shows rect r at zoom z with its point (fx, fy) at (sx, sy) of the frame. */
const aim = (r, z, sx = W / 2, sy = H / 2, fx = 0.5, fy = 0.5) => [r.x + r.w * fx - (sx - W / 2) / z, r.y + r.h * fy - (sy - H / 2) / z, z];
const onStage = (cam, x, y) => [(x - cam[0]) * cam[2] + W / 2, (y - cam[1]) * cam[2] + H / 2];
const drift = (t, from, cam, rate = 0.006) => [cam[0], cam[1], cam[2] * (1 + rate * Math.max(0, t - from))];

// ---- words, pointer, logo
/** The words of Japanese or Chinese, which no space separates, each with the punctuation after it. Any other word stays whole. */
const bits = (w) =>
  /[\u3040-\u30ff\u4e00-\u9fff]/.test(w)
    ? [...new Intl.Segmenter(D.lang, { granularity: "word" }).segment(w)].reduce(
        (l, { segment, isWordLike }) => (isWordLike || !l.length ? [...l, segment] : [...l.slice(0, -1), l.at(-1) + segment]),
        [],
      )
    : [w];
/** A title that rises word by word at `from` and leaves at `bye`. */
function title(parent, text, x, y, size, css = "") {
  const box = at(add(parent, "div", "ttl"), x, y);
  box.style.cssText += `;font-size:${size}px;${css}`;
  box.innerHTML = text
    .split("\n")
    .map(
      (l) =>
        `<span class=ln>${l
          .split(" ")
          .map((w) =>
            bits(w)
              .map((b) => `<span class=w><span>${esc(b)}</span></span>`)
              .join(""),
          )
          .join(" ")}</span>`,
    )
    .join("");
  const ws = $$(".w > span", box);
  const draw = (t, from, bye = 1e9, gap = 0.045) => {
    box.style.visibility = t < from || t > bye + 0.6 ? "hidden" : "";
    if (box.style.visibility) return;
    ws.forEach((w, i) => {
      w.style.transform = `translateY(${(1 - out(p(t, from + i * gap, 0.6))) * 140 - inn(p(t, bye + i * 0.015, 0.28)) * 160}%)`;
    });
  };
  draw.box = box;
  draw.ws = ws;
  return draw;
}
/** The pointer along `path`: [arrival, x, y, seconds]; `clicks`: when it presses. */
function pointer(parent) {
  const c = add(
      parent,
      "div",
      "ptr",
      '<svg width="44" height="60" viewBox="0 0 22 30"><path d="M2 2v20.2l4.9-4.6 3.2 7.6 3.7-1.6-3.2-7.4h6.8z" fill="#fff" stroke="#0a0d12" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    ),
    ring = add(parent, "div", "ring");
  return (t, from, to, path, clicks = []) => {
    const k = during(t, from, to, 0.22);
    c.style.opacity = k;
    let [, x, y] = path[0];
    for (const [when, a, b, dur = 0.6] of path.slice(1)) {
      const q = io(p(t, when - dur, dur));
      x = mix(x, a, q);
      y = mix(y, b, q);
    }
    const press = Math.max(0, ...clicks.map((q) => (t > q - 0.09 && t < q + 0.16 ? 1 - Math.abs(t - q) / 0.16 : 0)));
    c.style.transform = `translate(${x - 4}px,${y - 4}px) scale(${1 - press * 0.14})`;
    const last = clicks.filter((q) => t >= q).at(-1),
      r = last == null ? 1 : p(t, last, 0.45);
    ring.style.opacity = r < 1 ? (1 - r) * k : 0;
    ring.style.transform = `translate(${x}px,${y}px) scale(${0.3 + out(r) * 0.9})`;
    return [x, y];
  };
}
const FACETS = [
  ["42,8 52,18 45,25.1", 0.15],
  ["42,8 45,25.1 37.9,18", -0.25],
  ["22,8 42,8 37.9,18", 0.35],
  ["22,8 37.9,18 26.1,18", 0.05],
  ["8,22 22,8 26.1,18", 0.45],
  ["8,22 26.1,18 18,26.1", 0.15],
  ["8,42 8,22 18,26.1", 0.2],
  ["8,42 18,26.1 18,37.9", -0.1],
  ["22,56 8,42 18,37.9", -0.05],
  ["22,56 18,37.9 26.1,46", -0.3],
  ["42,56 22,56 26.1,46", -0.2],
  ["42,56 26.1,46 37.9,46", -0.4],
  ["56,42 42,56 37.9,46", -0.35],
  ["56,42 37.9,46 44.9,39", -0.15],
  ["33,31 56,31 46,35", 0.3],
  ["56,31 56,42 46,35", -0.1],
  ["56,42 44.9,39 46,35", -0.3],
  ["44.9,39 33,39 46,35", -0.45],
  ["33,39 33,31 46,35", 0.1],
];
const mark = (size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 64 64" style="overflow:visible;flex:none"><rect width="64" height="64" rx="14" fill="#f2f5f8" fill-opacity=".14"/>${FACETS.map(([q, s]) => `<g><polygon points="${q}" fill="#f2f5f8"/><polygon points="${q}" fill="${s > 0 ? "#fff" : "#000"}" fill-opacity="${Math.abs(s)}"/></g>`).join("")}</svg>`;
/** The mark and its name; facets fly in at `from`, then the name slides out from behind them. */
function lockup(parent, size) {
  const box = add(parent, "div", "abs");
  box.style.cssText = `display:flex;align-items:center;gap:${size * 0.26}px;white-space:nowrap;transform-origin:0 0`;
  box.innerHTML = `${mark(size)}<span style="overflow:hidden;padding:.12em 0 .16em;margin:-.12em 0 -.16em"><span class=nm style="display:inline-block;font:600 ${size * 0.72}px/1.1 'Inter Variable';letter-spacing:-.035em">Gitnetix</span></span>`;
  const gs = $$("g", box),
    tile = $("rect", box),
    nm = $(".nm", box);
  const mid = FACETS.map(([q]) => {
    const v = q.split(/[ ,]/).map(Number);
    return [(v[0] + v[2] + v[4]) / 3 - 32, (v[1] + v[3] + v[5]) / 3 - 32];
  });
  const draw = (t, from) => {
    box.style.visibility = t < from ? "hidden" : "";
    gs.forEach((g, i) => {
      const k = 1 - out(p(t, from + i * 0.011, 0.5));
      g.setAttribute(
        "transform",
        `translate(${mid[i][0] * k * 3.2} ${mid[i][1] * k * 3.2}) rotate(${k * 70 * (i % 2 ? 1 : -1)} ${mid[i][0] + 32} ${mid[i][1] + 32})`,
      );
      g.style.opacity = 1 - k * 0.9;
    });
    tile.style.opacity = p(t, from + 0.35, 0.4);
    nm.style.transform = `translateX(${-(1 - out(p(t, from + 0.18, 0.6))) * 104}%)`;
  };
  draw.box = box;
  return draw;
}

/** The biggest size, up to its own, at which a title is no wider than `room`. */
const fit = (w, room) => {
  const k = Math.min(1, room / w.box.offsetWidth);
  w.box.style.fontSize = `${parseFloat(w.box.style.fontSize) * k}px`;
  return w;
};
const veil = (parent, css) => {
  const e = add(parent, "div", "abs");
  e.style.cssText = `inset:0;background:${css}`;
  return e;
};
/** A sheet that slides over what was there, from below or from the right. */
const cover = (e, t, from, dur = 0.5, axis = "Y") => {
  e.style.transform = `translate${axis}(${(1 - out(p(t, from, dur))) * (axis === "Y" ? H : W)}px)`;
  e.style.visibility = t < from ? "hidden" : "";
};
/** Frozen screens in a frame, to show one part of them: put(rect r of the screen, x, y, width of the frame). */
function crop(parent, states, opts) {
  const box = add(parent, "div", "frame"),
    views = states.map((s) => new View(box, s, opts));
  return {
    box,
    views,
    put(r, x, y, w) {
      const z = w / r.w;
      at(box, x, y, w, r.h * z);
      for (const v of views) v.el.style.transform = `translate(${-r.x * z}px,${-r.y * z}px) scale(${z})`;
      this.r = r;
      this.z = z;
      return z;
    },
  };
}
/** Shows only rect r of a screen. */
const only = (v, r, pad = 0) => (v.el.style.clipPath = `inset(${r.y - pad}px ${v.w - r.x - r.w - pad}px ${v.h - r.y - r.h - pad}px ${r.x - pad}px)`);

// ---- drawing on a canvas, in the camera's world
const SCALE = Math.min(2, window.devicePixelRatio || 1);
function board(parent) {
  const c = add(parent, "canvas");
  c.width = W * SCALE;
  c.height = H * SCALE;
  c.style.width = `${W}px`;
  c.style.height = `${H}px`;
  return c.getContext("2d");
}
const wipe = (g, [x, y, z]) => {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W * SCALE, H * SCALE);
  g.setTransform(SCALE * z, 0, 0, SCALE * z, SCALE * (W / 2 - x * z), SCALE * (H / 2 - y * z));
};
/** A curve as points, to draw any part of it. */
function curve(x0, y0, cx0, cy0, cx1, cy1, x1, y1, n = 28) {
  const l = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      u = 1 - t;
    l.push([u ** 3 * x0 + 3 * u * u * t * cx0 + 3 * u * t * t * cx1 + t ** 3 * x1, u ** 3 * y0 + 3 * u * u * t * cy0 + 3 * u * t * t * cy1 + t ** 3 * y1]);
  }
  return l;
}
const link = (x0, y0, x1, y1) => {
  const m = (x0 + x1) / 2;
  return curve(x0, y0, m, y0, m, y1, x1, y1);
};
const along = (l, k) => {
  const i = clamp(k) * (l.length - 1),
    a = Math.floor(i),
    b = Math.min(a + 1, l.length - 1);
  return [mix(l[a][0], l[b][0], i - a), mix(l[a][1], l[b][1], i - a)];
};
function stroke(g, l, a, b, color, width) {
  if (b <= a) return;
  g.beginPath();
  g.moveTo(...along(l, a));
  for (let i = Math.ceil(a * (l.length - 1)); i <= b * (l.length - 1); i++) g.lineTo(...l[i]);
  g.lineTo(...along(l, b));
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineCap = "round";
  g.stroke();
}
const dot = (g, x, y, r, fill, line, width) => {
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (line) {
    g.strokeStyle = line;
    g.lineWidth = width;
    g.stroke();
  }
};

// ---- scenes: built once, then drawn at any time
const film = $("#film"),
  scenes = [];
const scene = (from, to, build) => scenes.push({ from, to, build });
let D, C, L; // the texts and samples, the cues of each line, the lines

window.seek = (t) => {
  window.now = t;
  for (const s of scenes) {
    const on = t >= s.from && t < s.to;
    if (s.on !== on) {
      s.root.style.display = on ? "" : "none";
      s.on = on;
    }
    if (on) {
      s.draw(t);
      for (const v of s.views) v.tick(t);
    }
  }
};
window.ready = (async () => {
  D = await (await fetch("data.json")).json();
  L = Object.fromEntries(D.timing.lines.map((l) => [l.id, l]));
  C = Object.fromEntries(D.timing.lines.map((l) => [l.id, l.cues]));
  document.documentElement.lang = D.lang;
  // Japanese and Chinese fonts come in small files, by character: all those the film needs.
  await document.fonts.load(`40px ${getComputedStyle(document.body).getPropertyValue("--cjk")}`, JSON.stringify([D.titles, D.sample]));
  await document.fonts.load("600 40px Antonio");
  await document.fonts.load("600 40px 'Inter Variable'");
  await document.fonts.load("500 40px 'JetBrains Mono'");
  await document.fonts.load("600 40px 'JetBrains Mono'");
  scenes1to5();
  scenes6to10();
  for (const s of scenes) {
    s.root = add(film, "div", "scene");
    const n = views.length;
    s.make = s.build(s.root);
    s.views = views.slice(n);
  }
  await Promise.all(views.map((v) => v.load()));
  for (const s of scenes) s.draw = s.make();
  sounds.sort((a, b) => a.t - b.t);
  seek(0);
  return { duration: D.timing.duration, sounds };
})();
