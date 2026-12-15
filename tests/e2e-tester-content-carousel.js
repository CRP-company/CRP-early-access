/**
 * Questions & Updates carousel: the image must FILL its slide and the text
 * must sit INSIDE the image at the bottom over a white fade.
 *
 * The failure modes this guards against are all invisible to a DOM-only test:
 *   - `object-fit: contain` (the old style) letterboxes the image, leaving
 *     white bars around it — the thing the owner asked to remove.
 *   - Text placed after the image instead of over it.
 *   - The fade missing or too weak, leaving black text over a busy photo.
 * So this loads the genuine tester page + stylesheet + renderContent() in a
 * real browser and measures layout and computed style, the way
 * e2e-tester-feedback-cards.js does for the monthly cards.
 *
 *   node tests/e2e-tester-content-carousel.js
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "tester/js/tester.js"), "utf8");

let failed = 0;
function check(name, ok, detail = "") {
  const line = `${ok ? "  PASS" : "  FAIL"}  ${name}`;
  console.log(ok ? line : `${line}${detail ? `\n          ${detail}` : ""}`);
  if (!ok) failed++;
}

// A real HTTPS image is required: safeImageUrl() in tester.js rightly refuses
// anything else (data: URIs included), and the page is loaded over file://, so
// the harness serves the site over https://127.0.0.1 with a self-signed cert
// and tells Chromium to accept it. The PNG is generated in a temp file —
// mismatched aspect, so `contain` would letterbox it and `cover` must crop.
const { execFileSync } = require("child_process");
const os = require("os");
const PNG_PATH = path.join(os.tmpdir(), "crp-carousel-test.png");
execFileSync("/usr/bin/sips", ["-z", "24", "40", path.join(ROOT, "assets/CRPlogo.png"), "--out", PNG_PATH], { stdio: "pipe" });
const TINY_PNG = "https://127.0.0.1:8911/__carousel-test-image.png";

const ITEMS = [
  { id: "c_q1", kind: "question", text: "Which area should we improve first?", imageUrl: TINY_PNG, status: "published", answered: false, publishedAt: "2026-12-10T12:00:00.000Z", createdAt: "2026-12-10T12:00:00.000Z" },
  { id: "c_u1", kind: "update", text: "A new build is available — this slide has no image at all.", imageUrl: null, status: "published", publishedAt: "2026-12-11T12:00:00.000Z", createdAt: "2026-12-11T12:00:00.000Z" },
  { id: "c_q2", kind: "question", text: "Already answered, with an image.", imageUrl: TINY_PNG, status: "published", answered: true, publishedAt: "2026-12-12T12:00:00.000Z", createdAt: "2026-12-12T12:00:00.000Z" },
];

/** Extract a shipped function verbatim, brace-balanced, so we test real code. */
function grab(name) {
  const start = SOURCE.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`could not find ${name} in tester.js`);
  let depth = 0;
  for (let i = SOURCE.indexOf("{", start); i < SOURCE.length; i++) {
    if (SOURCE[i] === "{") depth++;
    else if (SOURCE[i] === "}" && --depth === 0) return SOURCE.slice(start, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}
const CODE = ["escapeHtml", "formatDate", "safeImageUrl", "renderContent"].map(grab).join("\n");

async function measure(browser, { width, height }, items) {
  const context = await browser.newContext({ viewport: { width, height }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto("https://127.0.0.1:8911/tester/index.html", { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ url: "https://127.0.0.1:8911/tester/css/tester.css" });
  await page.evaluate(() => {
    document.getElementById("app-view").hidden = false;
    document.getElementById("login-view").hidden = true;
  });

  const out = await page.evaluate(
    ({ code, items }) => {
      const els = {
        contentCount: document.getElementById("content-count"),
        contentFeed: document.getElementById("content-feed"),
      };
      const auth = null;
      const setBusy = (b) => { b.disabled = false; };
      const postToWorker = async () => ({});
      const loadDashboard = async () => {};
      eval(code);
      renderContent(items);

      const carousel = document.querySelector(".content-carousel");
      const slides = [...document.querySelectorAll(".content-slide")];
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom };
      };
      const first = slides[0] || null;
      const media = first ? first.querySelector(".content-slide__media") : null;
      const img = first ? first.querySelector(".content-slide__image") : null;
      const scrim = first ? first.querySelector(".content-slide__scrim") : null;
      const text = first ? first.querySelector(".content-item__text") : null;
      const imgCs = img ? getComputedStyle(img) : null;
      const scrimCs = scrim ? getComputedStyle(scrim) : null;
      const textCs = text ? getComputedStyle(text) : null;

      return {
        slideCount: slides.length,
        slideRects: slides.map(rect),
        mediaRect: media ? rect(media) : null,
        clientWidth: carousel ? carousel.clientWidth : 0,
        imgRect: img ? rect(img) : null,
        imgFit: imgCs ? imgCs.objectFit : null,
        imgNatural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
        scrimRect: scrim ? rect(scrim) : null,
        scrimBg: scrimCs ? scrimCs.backgroundImage : null,
        textRect: text ? rect(text) : null,
        textColor: textCs ? textCs.color : null,
        arrows: [...document.querySelectorAll(".content-carousel__arrow")].map((a) => ({
          label: a.getAttribute("aria-label"),
          disabled: a.disabled,
        })),
        dots: document.querySelectorAll(".content-carousel__dot").length,
        activeDot: document.querySelector(".content-carousel__dot.is-active") ? 1 : 0,
        forms: document.querySelectorAll(".content-response-form").length,
        doneNotes: document.querySelectorAll(".content-slide__done").length,
        countText: els.contentCount.textContent.trim(),
      };
    },
    { code: CODE, items },
  );

  // Images are lazy-loaded and outside the initial viewport, so poll until
  // the network has actually delivered one (natural size > 0).
  await page.waitForFunction(
    () => {
      const img = document.querySelector(".content-slide__image");
      return !img || (img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 8000 },
  ).catch(() => {});
  // Scrolling one slide left also brings the next lazy image into range.
  await page.evaluate(() => {
    const c = document.querySelector(".content-carousel");
    if (c) c.scrollLeft = Math.min(c.clientWidth, c.scrollWidth);
  });
  await page.waitForTimeout(600);
  // `out` was captured before the lazy image had loaded; re-read its real size.
  const nat = await page.evaluate(() => {
    const img = document.querySelector(".content-slide__image");
    return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
  });
  if (nat) out.imgNatural = nat;

  // Drive the arrows for real: next must move exactly one slide, then disable.
  const nav = await page.evaluate(async () => {
    const next = document.querySelector('[aria-label="Next question or update"]');
    const prev = document.querySelector('[aria-label="Previous question or update"]');
    const carousel = document.querySelector(".content-carousel");
    if (!next || !prev || !carousel) return [];
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const snap = (label) => ({
      label,
      left: Math.round(carousel.scrollLeft),
      prevDisabled: prev.disabled,
      nextDisabled: next.disabled,
      activeDot: [...document.querySelectorAll(".content-carousel__dot")].findIndex((d) => d.classList.contains("is-active")),
    });
    const states = [snap("initial")];
    // scrollLeft is not yet usable mid-smooth-scroll (especially right after
    // the harness scrolled one slide to lazy-load): settle before each click.
    carousel.scrollLeft = 0; await wait(900);
    states[0] = snap("initial");
    next.click(); await wait(1200); states.push(snap("after-next-1"));
    next.click(); await wait(1200); states.push(snap("after-next-2"));
    prev.click(); await wait(1200); states.push(snap("after-prev"));
    return states;
  });

  await page.close();
  await context.close();
  return { ...out, nav };
}


(async () => {
  console.log("Tester dashboard — Questions & Updates carousel\n");

  // Serve the genuine site over https on loopback (see TINY_PNG above). The
  // cert is throwaway and only ever bound to 127.0.0.1 for this run.
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "crp-carousel-cert-"));
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", path.join(certDir, "key.pem"), "-out", path.join(certDir, "cert.pem"),
    "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1",
  ], { stdio: "pipe" });
  const https = require("https");
  const server = https.createServer(
    { key: fs.readFileSync(path.join(certDir, "key.pem")), cert: fs.readFileSync(path.join(certDir, "cert.pem")) },
    (req, res) => {
      const url = new URL(req.url, "https://127.0.0.1:8911");
      if (url.pathname === "/__carousel-test-image.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fs.readFileSync(PNG_PATH));
        return;
      }
      const file = path.join(ROOT, decodeURIComponent(url.pathname.replace(/^\//, "")));
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end("not found"); return;
      }
      const type = file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".png") ? "image/png" : "text/html";
      res.writeHead(200, { "Content-Type": type });
      res.end(fs.readFileSync(file));
    },
  );
  await new Promise((resolve) => server.listen(8911, "127.0.0.1", resolve));

  const browser = await chromium.launch();
  try {
    const d = await measure(browser, { width: 1280, height: 900 }, ITEMS);

    check("three slides render", d.slideCount === 3, `got ${d.slideCount}`);
    check('the count pill reads "3"', d.countText === "3", `got "${d.countText}"`);
    check("the first slide fills the track viewport width",
      Math.abs(d.slideRects[0].w - d.clientWidth) <= 1,
      `slide ${d.slideRects[0].w} vs viewport ${d.clientWidth}`);
    check("slides line up edge-to-edge (no gaps, no white space between them)",
      d.slideRects.every((s, i) => i === 0 || Math.abs(s.x - d.slideRects[i - 1].x - d.clientWidth) <= 2),
      JSON.stringify(d.slideRects.map((s) => Math.round(s.x))));
    check("every slide has real height", d.slideRects.every((s) => s.h >= 200),
      `heights: ${JSON.stringify(d.slideRects.map((s) => Math.round(s.h)))}`);
    check("all slides share one height (the track stretches them)",
      d.slideRects.every((s) => Math.abs(s.h - d.slideRects[0].h) <= 1),
      `heights: ${JSON.stringify(d.slideRects.map((s) => Math.round(s.h)))}`);

    // The image fills its slide's media area exactly: no white bars around it.
    const s0 = d.slideRects[0];
    const m0 = d.mediaRect || s0;
    check("the image box is exactly the media box (fills it, no white bars)",
      d.imgRect && Math.abs(d.imgRect.w - m0.w) <= 1 && Math.abs(d.imgRect.h - m0.h) <= 1 &&
        Math.abs(d.imgRect.x - m0.x) <= 1 && Math.abs(d.imgRect.y - m0.y) <= 1,
      `img ${JSON.stringify(d.imgRect)} media ${JSON.stringify(m0)}`);
    check("the image uses object-fit: cover", d.imgFit === "cover", `got ${d.imgFit}`);
    check("the source image really loaded (natural size > 0)", d.imgNatural && d.imgNatural.w > 0,
      JSON.stringify(d.imgNatural));

    // Text inside the image, at the bottom, over a white fade.
    check("the text sits in the lower part of the image area, not the top",
      d.textRect && d.textRect.y > m0.y + m0.h * 0.4,
      `text y ${Math.round((d.textRect || {}).y || 0)} media y ${Math.round(m0.y)} h ${Math.round(m0.h)}`);
    check("the bottom block carries a white gradient fade",
      d.scrimBg && d.scrimBg.includes("linear-gradient") && /255, 255, 255/.test(d.scrimBg),
      `got ${d.scrimBg}`);
    check("the text is black", d.textColor === "rgb(26, 26, 26)", `got ${d.textColor}`);
    check("the fade block ends at the image area's bottom edge (text inside the image)",
      d.scrimRect && Math.abs(d.scrimRect.bottom - m0.bottom) <= 2,
      `scrim bottom ${(d.scrimRect || {}).bottom} media bottom ${m0.bottom}`);

    // Controls.
    check("prev/next arrows exist with labels", d.arrows.length === 2 &&
      d.arrows.some((a) => a.label === "Previous question or update") &&
      d.arrows.some((a) => a.label === "Next question or update"), JSON.stringify(d.arrows));
    check("prev starts disabled, next starts enabled",
      d.arrows.find((a) => a.label.startsWith("Previous"))?.disabled === true &&
      d.arrows.find((a) => a.label.startsWith("Next"))?.disabled === false, JSON.stringify(d.arrows));
    check("one dot per slide, first one active", d.dots === 3 && d.activeDot === 1, `dots ${d.dots}`);

    const [s1, s2, s3] = [d.nav[1] || {}, d.nav[2] || {}, d.nav[3] || {}];
    check("NEXT moves exactly one slide width", Math.abs(s1.left - d.clientWidth) <= 3,
      `left ${s1.left} vs width ${d.clientWidth}`);
    check("the active dot follows NEXT", s1.activeDot === 1, `index ${s1.activeDot}`);
    check("NEXT again reaches the last slide and disables itself",
      Math.abs(s2.left - 2 * d.clientWidth) <= 3 && s2.nextDisabled === true && s2.prevDisabled === false,
      JSON.stringify(s2));
    check("PREV steps back one slide and re-enables NEXT",
      Math.abs(s3.left - d.clientWidth) <= 3 && s3.nextDisabled === false, JSON.stringify(s3));

    // Forms: unanswered question gets one, answered gets the note, update gets neither.
    check("exactly one response form (the unanswered question)", d.forms === 1, `got ${d.forms}`);
    check("exactly one answered note (the answered question)", d.doneNotes === 1, `got ${d.doneNotes}`);

    // Mobile width: still one full-width slide, still filled.
    const m = await measure(browser, { width: 390, height: 844 }, ITEMS);
    check("on mobile the slide still fills the viewport width",
      Math.abs(m.slideRects[0].w - m.clientWidth) <= 1 && m.slideRects.every((s) => s.h >= 180),
      `slide ${JSON.stringify(m.slideRects[0])} viewport ${m.clientWidth}`);
    check("on mobile the image still fills the media area",
      m.imgRect && m.mediaRect && Math.abs(m.imgRect.h - m.mediaRect.h) <= 1 && m.imgFit === "cover",
      `img ${JSON.stringify(m.imgRect)} media ${JSON.stringify(m.mediaRect)} fit ${m.imgFit}`);

    // Empty state and single item.
    const e = await measure(browser, { width: 1280, height: 900 }, []);

    // ---- screenshot (desktop + mobile) for a visual check ----
    const shot = async (name, w, h) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, ignoreHTTPSErrors: true });
      const p = await ctx.newPage();
      await p.goto("https://127.0.0.1:8911/tester/index.html", { waitUntil: "domcontentloaded" });
      await p.addStyleTag({ url: "https://127.0.0.1:8911/tester/css/tester.css" });
      await p.evaluate((code) => {
        document.getElementById("app-view").hidden = false;
        document.getElementById("login-view").hidden = true;
        const els = { contentCount: document.getElementById("content-count"), contentFeed: document.getElementById("content-feed") };
        const auth = null;
        const setBusy = (b) => { b.disabled = false; };
        const postToWorker = async () => ({});
        const loadDashboard = async () => {};
        eval(code);
        const photo = "https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=70";
        renderContent([
          { id: "c_q1", kind: "question", text: "Which feature should we build first — dark mode, offline sync, or something else entirely?", imageUrl: photo, status: "published", answered: false, publishedAt: "2026-12-10T12:00:00.000Z", createdAt: "2026-12-10T12:00:00.000Z" },
          { id: "c_u1", kind: "update", text: "New build v2.4 is live — this one has no image, so the slide is plain ground with the same white fade.", imageUrl: null, status: "published", publishedAt: "2026-12-11T12:00:00.000Z", createdAt: "2026-12-11T12:00:00.000Z" },
          { id: "c_q2", kind: "question", text: "We answered this one already.", imageUrl: photo, status: "published", answered: true, publishedAt: "2026-12-12T12:00:00.000Z", createdAt: "2026-12-12T12:00:00.000Z" },
          { id: "c_u2", kind: "update", text: "Short update with a tall photo.", imageUrl: photo, status: "published", publishedAt: "2026-12-13T12:00:00.000Z", createdAt: "2026-12-13T12:00:00.000Z" },
        ]);
      }, CODE);
      await p.waitForTimeout(3500);
      const feed = await p.$("#content-feed");
      await feed.screenshot({ path: `/tmp/${name}.png` });
      await p.evaluate(() => {
        const c = document.querySelector(".content-carousel");
        if (c) { c.scrollLeft = c.clientWidth; }
      });
      await p.waitForTimeout(1200);
      await feed.screenshot({ path: `/tmp/${name}-slide2.png` });
      await p.close();
      await ctx.close();
    };
    await shot("carousel-desktop", 1280, 900);
    await shot("carousel-mobile", 390, 844);
    console.log("  screenshots: /tmp/carousel-desktop.png, /tmp/carousel-desktop-slide2.png, /tmp/carousel-mobile.png, /tmp/carousel-mobile-slide2.png");

    check("no items: no slides, no arrows, count 0",
      e.slideCount === 0 && e.arrows.length === 0 && e.countText === "0",
      `slides ${e.slideCount} arrows ${e.arrows.length} count "${e.countText}"`);

    const one = await measure(browser, { width: 1280, height: 900 }, ITEMS.slice(0, 1));
    check("one item: a single slide and no arrows/dots",
      one.slideCount === 1 && one.arrows.length === 0 && one.dots === 0,
      `slides ${one.slideCount} arrows ${one.arrows.length} dots ${one.dots}`);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("");
  console.log(failed === 0 ? "TESTER CONTENT CAROUSEL E2E PASS" : `TESTER CONTENT CAROUSEL E2E FAIL (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error("harness error:", e.stack || e.message); process.exit(1); });

