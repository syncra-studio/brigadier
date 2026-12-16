/**
 * In-page DOM layout audit script executed at each viewport after settle.
 * Zero false positives on clean pages: excludes scrollable containers for overflow,
 * inline prose links for tap targets, sr-only nodes, and unscaled/SVG images.
 */
export const INSPECT_SCRIPT = `((mobile, maxDefects) => {
  const defects = [];
  const push = (d) => { if (defects.length < maxDefects) defects.push(d); };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const selOf = (el) => {
    if (!el || el === document.documentElement) return "html";
    if (el.id) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === "string"
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".")
      : "";
    return cls ? tag + "." + cls : tag;
  };
  const rectOf = (r) => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
  const textOf = (el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const hidden = (el, st, r) => {
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return true;
    if (r.width <= 0 || r.height <= 0) return true;
    if ((r.width <= 2 && r.height <= 2) && (st.overflow === "hidden" || st.overflow === "clip")) return true;
    if (st.clip === "rect(0px, 0px, 0px, 0px)") return true;
    return false;
  };
  const inScrollableX = (el) => {
    let p = el.parentElement;
    while (p && p !== document.documentElement) {
      const s = getComputedStyle(p);
      if ((s.overflowX === "auto" || s.overflowX === "scroll") && p.getBoundingClientRect().right <= vw + 1) return true;
      p = p.parentElement;
    }
    return false;
  };

  // 1. Blank screen check
  const bodyText = (document.body?.innerText || "").trim();
  const hasMedia = Array.from(document.querySelectorAll("img,svg,canvas,video")).some((m) => {
    const r = m.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    if (m.tagName === "IMG") return m.complete && m.naturalWidth > 0;
    return true;
  });
  const blank = bodyText.length === 0 && !hasMedia;
  if (blank) {
    push({ kind: "blank_screen", severity: "broken", selector: "body", tag: "body", text: "", rect: { x: 0, y: 0, w: vw, h: vh }, detail: "Page has no visible text or rendered media" });
  }

  // 2. Horizontal overflow
  const docOverflow = document.documentElement.scrollWidth - vw;
  if (docOverflow > 1) {
    let found = 0;
    const all = document.body ? document.body.querySelectorAll("*") : [];
    const cap = Math.min(all.length, 3000);
    for (let i = 0; i < cap && found < 6; i++) {
      const el = all[i];
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.right <= vw + 1) continue;
      const st = getComputedStyle(el);
      if (hidden(el, st, r) || inScrollableX(el)) continue;
      const childOver = Array.from(el.children).some((c) => c.getBoundingClientRect().right > vw + 1);
      if (childOver) continue;
      found++;
      push({
        kind: "horizontal_overflow",
        severity: "broken",
        selector: selOf(el),
        tag: el.tagName.toLowerCase(),
        text: textOf(el),
        rect: rectOf(r),
        detail: "extends " + Math.round(r.right - vw) + "px past " + vw + "px viewport",
      });
    }
    if (found === 0) {
      push({
        kind: "horizontal_overflow",
        severity: "broken",
        selector: "html",
        tag: "html",
        text: "",
        rect: { x: 0, y: 0, w: document.documentElement.scrollWidth, h: vh },
        detail: "document scrollWidth " + document.documentElement.scrollWidth + "px exceeds viewport " + vw + "px",
      });
    }
  }

  // 3. Clipped text, tiny tap targets, blurry images & canvases
  const nodes = document.body ? document.body.querySelectorAll("*") : [];
  const limit = Math.min(nodes.length, 3500);
  const INTERACTIVE = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
  const ROLES = new Set(["button", "link", "tab", "menuitem", "checkbox", "switch", "radio"]);
  const PROSE = new Set(["P", "LI", "DD", "BLOCKQUOTE", "TD", "ARTICLE"]);
  let clipCount = 0, tapCount = 0, mediaCount = 0;

  for (let i = 0; i < limit; i++) {
    const el = nodes[i];
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const st = getComputedStyle(el);
    if (hidden(el, st, r)) continue;
    const tag = el.tagName;

    // Clipped text
    if (clipCount < 8 && (st.overflowX === "hidden" || st.overflowX === "clip" || st.overflowY === "hidden" || st.overflowY === "clip")) {
      const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
      if (hasDirectText) {
        const hClip = (st.overflowX === "hidden" || st.overflowX === "clip") && el.scrollWidth > el.clientWidth + 3;
        const vClip = (st.overflowY === "hidden" || st.overflowY === "clip") && el.scrollHeight > el.clientHeight + 3;
        const ellipsis = st.textOverflow === "ellipsis" && (st.whiteSpace === "nowrap" || st.whiteSpace === "pre");
        const clamped = st.webkitLineClamp && st.webkitLineClamp !== "none";
        if (hClip && !ellipsis) {
          clipCount++;
          push({ kind: "clipped_text", severity: "broken", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: "horizontal clip: scrollWidth " + el.scrollWidth + " > clientWidth " + el.clientWidth });
        } else if (vClip && !clamped) {
          clipCount++;
          push({ kind: "clipped_text", severity: "broken", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: "vertical clip: scrollHeight " + el.scrollHeight + " > clientHeight " + el.clientHeight });
        } else if (hClip && ellipsis && (/^H[1-6]$/.test(tag) || tag === "BUTTON" || el.clientWidth < 24)) {
          clipCount++;
          push({ kind: "clipped_text", severity: "weak", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: "truncated with ellipsis (" + el.scrollWidth + " > " + el.clientWidth + ")" });
        }
      }
    }

    // Tiny tap targets
    const role = el.getAttribute("role") || "";
    const isInteractive = (INTERACTIVE.has(tag) && !(tag === "A" && !el.hasAttribute("href")) && !(tag === "INPUT" && el.type === "hidden")) || ROLES.has(role);
    if (tapCount < 8 && isInteractive && !el.disabled && el.getAttribute("aria-disabled") !== "true") {
      const inlineProseLink = tag === "A" && st.display === "inline" && el.parentElement && PROSE.has(el.parentElement.tagName);
      if (!inlineProseLink) {
        const minSide = Math.min(r.width, r.height);
        const touch = mobile || vw <= 768;
        if (touch && minSide < 24) {
          tapCount++;
          push({ kind: "tiny_tap_target", severity: "broken", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: Math.round(r.width) + "x" + Math.round(r.height) + "px (< 24px minimum)" });
        } else if (touch && minSide < 44) {
          tapCount++;
          push({ kind: "tiny_tap_target", severity: "weak", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: Math.round(r.width) + "x" + Math.round(r.height) + "px (< 44px touch target)" });
        } else if (!touch && minSide < 16) {
          tapCount++;
          push({ kind: "tiny_tap_target", severity: "broken", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: Math.round(r.width) + "x" + Math.round(r.height) + "px (< 16px)" });
        } else if (!touch && minSide < 24) {
          tapCount++;
          push({ kind: "tiny_tap_target", severity: "weak", selector: selOf(el), tag: tag.toLowerCase(), text: textOf(el), rect: rectOf(r), detail: Math.round(r.width) + "x" + Math.round(r.height) + "px (< 24px)" });
        }
      }
    }

    // Blurry / broken images & canvases
    if (mediaCount < 8 && tag === "IMG") {
      const src = el.currentSrc || el.src || "";
      const isSvg = /\\.svg(\\?|$)/i.test(src) || src.startsWith("data:image/svg");
      if (el.complete && (el.naturalWidth === 0 || el.naturalHeight === 0)) {
        mediaCount++;
        push({ kind: "broken_image", severity: "broken", selector: selOf(el), tag: "img", text: el.alt || src.slice(0, 60), rect: rectOf(r), detail: "image failed to load (0x0 natural size)" });
      } else if (!isSvg && el.complete && r.width >= 32 && r.height >= 32 && el.naturalWidth > 0 && el.naturalHeight > 0) {
        const scale = Math.max(r.width / el.naturalWidth, r.height / el.naturalHeight);
        if (scale > 2.5) {
          mediaCount++;
          push({ kind: "blurry_image", severity: "broken", selector: selOf(el), tag: "img", text: el.alt || "", rect: rectOf(r), detail: "upscaled " + scale.toFixed(1) + "x (" + el.naturalWidth + "x" + el.naturalHeight + " drawn at " + Math.round(r.width) + "x" + Math.round(r.height) + ")" });
        } else if (scale > 1.5) {
          mediaCount++;
          push({ kind: "blurry_image", severity: "weak", selector: selOf(el), tag: "img", text: el.alt || "", rect: rectOf(r), detail: "upscaled " + scale.toFixed(1) + "x (" + el.naturalWidth + "x" + el.naturalHeight + " drawn at " + Math.round(r.width) + "x" + Math.round(r.height) + ")" });
        }
      }
    } else if (mediaCount < 8 && tag === "CANVAS" && r.width >= 32 && r.height >= 32) {
      if (el.width === 0 || el.height === 0) {
        mediaCount++;
        push({ kind: "blurry_canvas", severity: "broken", selector: selOf(el), tag: "canvas", text: "", rect: rectOf(r), detail: "canvas backing store is 0x0" });
      } else if (el.width < r.width * 0.75 || el.height < r.height * 0.75) {
        mediaCount++;
        push({ kind: "blurry_canvas", severity: "weak", selector: selOf(el), tag: "canvas", text: "", rect: rectOf(r), detail: "canvas backing " + el.width + "x" + el.height + " < display " + Math.round(r.width) + "x" + Math.round(r.height) });
      }
    }
  }
  return { blank, defects };
})`;
