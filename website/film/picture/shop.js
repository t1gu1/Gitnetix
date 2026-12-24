"use strict";
// The sample shop's new page, as the agent shows it: a picture, a GIF and a video, each drawn at second t on 640 × 360. `X`: its texts.
function shop(X) {
  const INK = "#221c16",
    SOFT = "#8f8577",
    LINE = "#e7dece",
    CLAY = "#cf5c3f",
    LEAF = "#2f7d5b",
    SUN = "#f4c35a";
  const words = (x, y, size, s, { w = 500, fill = INK, a = "start", o = 1 } = {}) =>
      `<text x="${x}" y="${y}" font-size="${size}" font-weight="${w}" fill="${fill}" text-anchor="${a}" opacity="${o}">${esc(s)}</text>`,
    box = (x, y, w, h, r, fill = "#fff", line = LINE, lw = 1) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${line}" stroke-width="${lw}"/>`,
    draw = (s) =>
      `<svg viewBox="0 0 640 360" style="display:block;width:100%;height:100%;font-family:var(--sans)">${box(0, 0, 640, 360, 0, "#f7f1e8", "none")}${s}</svg>`,
    tick = (x, y, k, color, w, q = 1) =>
      `<path d="M${x - 9 * k} ${y}l${6 * k} ${7 * k}l${12 * k} ${-14 * k}" pathLength="1" stroke-dasharray="${q} 1" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const things = [
    `<rect width="38" height="38" rx="7" fill="#fbe6bd"/><path d="M11 18l16 0l4 12l-24 0z" fill="${SUN}" opacity=".55"/><path d="M9 18a10 10 0 0 1 20 0z" fill="${CLAY}"/><path d="M19 18v12M13 31h12" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
    `<rect width="38" height="38" rx="7" fill="#d9e7e0"/><path d="M19 18V6M19 12l5-4M19 15l-5-4" stroke="${INK}" stroke-width="1.4" stroke-linecap="round"/><circle cx="25" cy="7" r="2.6" fill="${CLAY}"/><circle cx="13" cy="10" r="2.6" fill="${SUN}"/><circle cx="19" cy="5" r="2.6" fill="${CLAY}"/><path d="M15 18h8v2c4 3 4 9 0 12h-8c-4-3-4-9 0-12z" fill="${LEAF}"/>`,
  ];
  const field = (x, y, w, [label, value]) =>
    box(x, y, w, 40, 7, "#fbf8f2") + words(x + 11, y + 15, 9, label, { fill: SOFT }) + words(x + 11, y + 31, 13, value, { w: 600 });
  const page = (pay = 0) =>
    words(28, 30, 19, X.name, { w: 700 }) +
    words(612, 29, 11, X.safe, { fill: SOFT, a: "end" }) +
    box(28, 46, 286, 132, 11) +
    words(44, 70, 13.5, X.cart, { w: 650 }) +
    X.items
      .map(
        ([item, price], i) =>
          `<g transform="translate(44 ${81 + i * 46})">${things[i]}</g>` +
          words(94, 105 + i * 46, 13, item, { w: 600 }) +
          words(298, 105 + i * 46, 13, price, { a: "end" }),
      )
      .join("") +
    box(28, 190, 286, 146, 11) +
    words(44, 214, 13.5, X.address, { w: 650 }) +
    field(44, 225, 254, X.who) +
    field(44, 275, 92, X.postcode) +
    field(144, 275, 154, X.city) +
    box(326, 46, 286, 290, 11) +
    words(342, 70, 13.5, X.pay, { w: 650 }) +
    `<linearGradient id="clay" x2="1" y2="1"><stop stop-color="#e58a63"/><stop offset="1" stop-color="${CLAY}"/></linearGradient>` +
    box(342, 82, 254, 108, 12, "url(#clay)", "none") +
    box(358, 100, 28, 20, 4, SUN, "none") +
    words(358, 156, 16, "•••• •••• •••• 4242", { fill: "#fff", w: 600 }) +
    words(358, 177, 10, X.who[1].toUpperCase(), { fill: "#fff", o: 0.85 }) +
    words(342, 224, 13.5, X.total[0], { fill: SOFT }) +
    words(596, 226, 25, X.total[1], { w: 700, a: "end" }) +
    `<g transform="translate(469 271) scale(${1 - 0.05 * pay}) translate(-469 -271)">${box(342, 246, 254, 50, 10, pay ? CLAY : INK, "none")}${words(469, 277, 16.5, X.button, { fill: "#fff", w: 650, a: "middle" })}</g>` +
    words(469, 320, 11, X.sent, { fill: SOFT, a: "middle" });
  /** The page, still. */
  const picture = () => draw(page());
  /** A postcode typed, and its city that fills in by itself. It starts over every 1.6 s, at the pace of a GIF. */
  const gif = (t) => {
    const u = Math.floor((t % 1.6) * 20) / 20,
      typed = X.postcode[1].slice(0, Math.floor((u / 0.3) * X.postcode[1].length)),
      far = out(p(u, 0.34, 0.15)),
      done = p(u, 0.45, 0.2),
      ask = (x, w, [label, value], on, color, size = 46) =>
        box(x, 128, w, 124, 16, "#fbf8f2", on ? color : LINE, on ? 4 : 1.5) +
        words(x + 24, 164, 19, label, { fill: SOFT }) +
        words(x + 24, 220, size, value, { w: 650 });
    return draw(
      box(36, 40, 568, 280, 20) +
        words(66, 96, 27, X.address, { w: 700 }) +
        ask(66, 218, [X.postcode[0], typed + (u < 0.34 ? "|" : "")], u < 0.34, CLAY, Math.min(46, 290 / X.postcode[1].length)) +
        ask(304, 270, [X.city[0], done ? X.city[1] : ""], done, LEAF) +
        (far && far < 1 ? `<circle cx="${mix(284, 330, far)}" cy="190" r="9" fill="${CLAY}"/>` : "") +
        (done ? `<circle cx="538" cy="190" r="${19 * out(done)}" fill="${LEAF}"/>${tick(538, 190, 1, "#fff", 4, done)}` : ""),
    );
  };
  /** The order paid, from the click to the thanks, under the player's controls. `t`: seconds played, below 0 before. */
  const video = (t) => {
    const go = io(p(t, 0, 0.5)),
      thanks = io(p(t, 0.78, 0.45)),
      x = mix(250, 520, go),
      y = mix(338, 276, go),
      LONG = 8,
      s = clamp(t, 0, LONG);
    const paper = Array.from({ length: 44 }, (_, i) => {
      const fall = (Math.max(0, t - 0.95) * (0.42 + 0.3 * noise(i)) + noise(i + 90) * 0.35) % 1.3;
      return `<rect x="${640 * noise(i + 50)}" y="${fall * 400 - 60}" width="9" height="14" rx="2" fill="${[SUN, "#e58a63", "#9fd0b8"][i % 3]}" transform="rotate(${(t * 150 + i * 60) % 360} ${640 * noise(i + 50) + 4} ${fall * 400 - 53})"/>`;
    }).join("");
    return draw(
      (t > 0 ? page(during(t, 0.5, 0.78, 0.06)) : box(0, 0, 640, 360, 0, "#000", "none")) +
        (thanks
          ? `<circle cx="469" cy="271" r="${thanks * 640}" fill="${LEAF}"/>` +
            (thanks === 1 ? paper : "") +
            `<circle cx="320" cy="112" r="${46 * out(p(t, 1, 0.4))}" fill="#fff"/>${p(t, 1.15, 0.3) ? tick(320, 112, 2.1, LEAF, 8, p(t, 1.15, 0.3)) : ""}` +
            `<g stroke="${LEAF}" stroke-width="9" stroke-linejoin="round" paint-order="stroke">` + // an edge, for the paper falling behind the words
            words(320, 222, 50, X.thanks, { fill: "#fff", w: 700, a: "middle", o: p(t, 1.05, 0.25) }) +
            words(320, 256, 19, X.sent, { fill: "#fff", a: "middle", o: 0.85 * p(t, 1.2, 0.25) }) +
            "</g>"
          : "") +
        (t > 0 && t < 0.95
          ? `<path transform="translate(${x} ${y}) scale(${t > 0.5 && t < 0.62 ? 1.25 : 1.4})" d="M0 0v15.6l3.8-3.5 2.4 5.7 2.8-1.2-2.4-5.6h5z" fill="${INK}" stroke="#fff" stroke-width="1.1"/>`
          : "") +
        `<linearGradient id="dusk" x2="0" y2="1"><stop stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".72"/></linearGradient>` +
        box(0, 262, 640, 98, 0, "url(#dusk)", "none") +
        (t > 0 ? `<path d="M25 312v18M33 312v18" stroke="#fff" stroke-width="4"/>` : `<path d="M23 311v20l16-10z" fill="#fff"/>`) +
        words(56, 327, 16, `0:0${Math.floor(s)} / 0:0${LONG}`, { fill: "#fff" }) +
        `<path d="M590 319v-7h7M609 312h7v7M616 323v7h-7M597 330h-7v-7" fill="none" stroke="#fff" stroke-width="2.6"/>` +
        box(20, 342, 600, 4.5, 2, "rgba(255,255,255,.35)", "none") +
        box(20, 342, Math.max(4.5, (600 * s) / LONG), 4.5, 2, "#fff", "none"),
    );
  };
  return { picture, gif, video };
}
