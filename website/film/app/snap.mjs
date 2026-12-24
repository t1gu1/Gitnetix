// Freezes a page of the app into plain HTML (its DOM, its field values, its scroll positions) and its CSS, fonts inside.
export async function snap(page) {
  return page.evaluate(() => {
    const src = document.documentElement,
      dst = src.cloneNode(true);
    const a = [...src.querySelectorAll("*")],
      b = [...dst.querySelectorAll("*")];
    a.forEach((el, i) => {
      const c = b[i];
      if (el.scrollTop > 0) c.setAttribute("data-top", el.scrollTop);
      if (el.scrollLeft > 0) c.setAttribute("data-left", el.scrollLeft);
      if (/^blob:/.test(c.getAttribute("src"))) c.removeAttribute("src"); // it goes away with the page
      if (el.tagName === "TEXTAREA") c.textContent = el.value;
      if (el.tagName === "INPUT") {
        c.setAttribute("value", el.value);
        if (el.checked) c.setAttribute("checked", "");
      }
    });
    dst.querySelectorAll("script,link,style,noscript,meta,title,vite-error-overlay").forEach((e) => e.remove());
    const attrs = [...dst.attributes].map((x) => `${x.name}="${x.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join(" ");
    return {
      attrs,
      body: dst.querySelector("body").innerHTML,
      bodyAttrs: [...dst.querySelector("body").attributes].map((x) => `${x.name}="${x.value.replace(/"/g, "&quot;")}"`).join(" "),
    };
  });
}
export async function css(page) {
  // The sheets' own text: cssText loses shorthands that hold a var().
  const text = await page.evaluate(() =>
    [...document.styleSheets]
      .map((s) => {
        try {
          return s.ownerNode?.tagName === "STYLE" ? s.ownerNode.textContent : [...s.cssRules].map((r) => r.cssText).join("\n");
        } catch {
          return "";
        }
      })
      .join("\n"),
  );
  // Latin faces only, inlined.
  const urls = [...new Set([...text.matchAll(/url\(["']?([^"')]+\.woff2?)[^)]*\)/g)].map((m) => m[1]))];
  let out = text;
  for (const u of urls) {
    const keep = /latin-(wght|400|500|600)|latin-ext-(wght)/.test(u) && /woff2$/.test(u);
    const bytes = keep ? Buffer.from(await (await page.request.get(new URL(u, page.url()).href)).body()) : null;
    out = out.replaceAll(
      new RegExp(`url\\(["']?${u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^)]*\\)`, "g"),
      bytes ? `url("data:font/woff2;base64,${bytes.toString("base64")}")` : "local(none)",
    );
  }
  return out.replace(/url\(["']?\/[^)]*\.ttf[^)]*\)/g, "local(none)");
}
