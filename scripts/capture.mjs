#!/usr/bin/env node
// Capture real geometry of every node/state in a ui-map YAML (REQUIREMENTS.md P-6, P-7, R-1, R-3, R-6).
// Usage: node scripts/capture.mjs <ui-map.yaml> [-o out.capture.cache.json] [--base-url URL]
// Launches the locally installed Google Chrome through playwright-core. No screenshots are taken (P-8).
// Selectors are resolved inside the first parent's scope, walking down from the page (D-7, D-14).
// With a dev build that exposes source locations (Svelte 5: element.__svelte_meta), nodes are also bound by
// `source` when they have no selector, and every match is checked against `source` (D-19).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import opentype from "opentype.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { src: null, out: null, baseUrl: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o" || a === "--out") args.out = argv[++i];
    else if (a === "--base-url") args.baseUrl = argv[++i];
    else if (!args.src) args.src = a;
  }
  if (!args.src) {
    console.error("usage: node scripts/capture.mjs <ui-map.yaml> [-o out.capture.cache.json] [--base-url URL]");
    process.exit(2);
  }
  args.out ||= args.src.replace(/\.(ya?ml|json)$/i, "") + ".capture.cache.json";
  return args;
}

// Same flattening as build/validate (single source: scripts/normalize.py).
function loadNormalized(src) {
  const out = execFileSync("python3", [path.join(HERE, "normalize.py"), src], { encoding: "utf8" });
  return JSON.parse(out);
}

async function runAction(page, action) {
  const [kind, arg] = Object.entries(action)[0];
  if (kind === "click") await page.click(arg);
  else if (kind === "hover") await page.hover(arg);
  else if (kind === "focus") await page.focus(arg);
  else if (kind === "fill") await page.fill(arg.selector, arg.value);
  else if (kind === "select") await page.selectOption(arg.selector, arg.value);
  else if (kind === "press") await page.keyboard.press(arg);
  else if (kind === "wait") await page.waitForTimeout(arg);
  else if (kind === "viewport") { await page.setViewportSize({ width: arg.w, height: arg.h || 800 }); await page.reload({ waitUntil: "load" }); } // D-22
  await page.waitForTimeout(120);
}

// Runs inside the page, once per load: average color of every background image (R-21). Only colors are kept.
async function bgImageColors() {
  if (window.__uiMapBg) return;
  const urls = new Set();
  for (const el of document.querySelectorAll("*")) {
    for (const m of getComputedStyle(el).backgroundImage.matchAll(/url\((?:"([^"]*)"|'([^']*)'|([^)]*))\)/g)) urls.add(m[1] ?? m[2] ?? m[3]);
  }
  const out = {};
  await Promise.all([...urls].slice(0, 60).map((u) => new Promise((done) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 16;
        const x = c.getContext("2d"); x.drawImage(img, 0, 0, 16, 16);
        const d = x.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 10) continue; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
        if (n) out[u] = `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
      } catch { /* tainted by cross-origin: no color */ }
      done();
    };
    img.onerror = () => done();
    setTimeout(done, 4000);
    img.src = u;
  })));
  window.__uiMapBg = out;
}

// Runs inside the page. `chain` = selectors from below the page down to the node (null = no DOM).
function measure({ chain, isPage, children }) {
  const MAX_BOXES = isPage ? 4000 : 1500;
  // R-16: the page is never modified. Elements keep their real size; content hidden by a scroll area
  // is still measured (its boxes simply lie outside the area) and the area is recorded as a "viewport".
  function visible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  const inScope = (scope, el) => !scope.members || scope.members.some((m) => m === el || m.contains(el));
  function matches(scope, sel) {
    let list;
    try { list = [...scope.container.querySelectorAll(sel)]; } catch (e) { throw new Error(`bad selector ${sel}`); }
    return list.filter((el) => inScope(scope, el) && visible(el));
  }
  function commonParent(els) {
    let p = els[0].parentElement;
    while (p && !els.every((e) => p.contains(e))) p = p.parentElement;
    return p || document.documentElement;
  }
  // runtime source location of an element (dev builds only)
  function locOf(el) {
    const m = el && el.__svelte_meta; // Svelte 5 dev
    if (m && m.loc) return { file: m.loc.file, line: m.loc.line };
    // Vue dev with vite-plugin-vue-tracer (shipped with Nuxt devtools): vnode props -> [file, line, column]
    const T = globalThis.__vue_tracer__, props = el && el.__vnode && el.__vnode.props;
    const pos = T && props && T.vnodeToPos.get(props);
    return pos ? { file: String(pos[0]), line: pos[1] } : null;
  }
  const sameFile = (a, b) => { const x = a.split("/"), y = b.split("/"); const n = Math.min(x.length, y.length); return x.slice(-n).join("/") === y.slice(-n).join("/"); };
  function byLoc(scope, file, line) {
    return [...scope.container.querySelectorAll("*")].filter((el) => {
      const l = locOf(el);
      return l && l.line === line && sameFile(l.file, file) && inScope(scope, el) && visible(el);
    });
  }
  // one step down: returns the new scope, or null when nothing visible matches
  function step(scope, b) {
    if (b.dom === false) return scope; // node without DOM of its own (D-18)
    if (b.sel == null && b.file && b.line) { // D-19: bind by source location
      const el = byLoc(scope, b.file, b.line)[0];
      return el ? { container: el, members: null } : null;
    }
    const sel = b.sel;
    if (sel == null) return scope;
    if (Array.isArray(sel)) {
      const els = sel.map((s) => matches(scope, s)[0]).filter(Boolean);
      return els.length ? { container: commonParent(els), members: els } : null;
    }
    const el = matches(scope, sel)[0];
    return el ? { container: el, members: null } : null;
  }

  let scope = { container: document.documentElement, members: null };
  if (!isPage) {
    for (let i = 0; i < chain.length; i++) {
      const next = step(scope, chain[i]);
      if (!next) {
        const what = i === chain.length - 1 ? "node" : "ancestor";
        return { w: 0, h: 0, boxes: [], error: `${what} not visible: ${JSON.stringify(chain[i].sel ?? (chain[i].file + ":" + chain[i].line))}` };
      }
      scope = next;
    }
    const last = chain[chain.length - 1];
    if (last.dom === false || (last.sel == null && !(last.file && last.line))) return { w: 0, h: 0, boxes: [], error: "no DOM of its own" };
  }
  const roots = isPage ? [document.documentElement] : scope.members || [scope.container];
  const rects = roots.map((r) => r.getBoundingClientRect());
  const R = {
    left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)), bottom: Math.max(...rects.map((r) => r.bottom)),
  };
  let W = isPage ? Math.max(document.documentElement.scrollWidth, R.right - R.left) : R.right - R.left;
  let H = isPage ? Math.max(document.documentElement.scrollHeight, R.bottom - R.top) : R.bottom - R.top;

  // R-21: background images count as backgrounds. Their average color (computed once per page load in
  // bgImageColors, no pixels kept) stands in for the picture; a gradient uses its first color stop.
  const BG = window.__uiMapBg || {};
  // first url(...) of a CSS value; a quoted URL may contain the other quote (data:image/svg+xml,...'...')
  function cssUrl(v) { const m = /url\((?:"([^"]*)"|'([^']*)'|([^)]*))\)/.exec(v || ""); return m ? (m[1] ?? m[2] ?? m[3]) : null; }
  function imgColor(cs) {
    const bi = cs.backgroundImage;
    if (!bi || bi === "none") return null;
    const u = cssUrl(bi);
    if (u) return BG[u] || "rgb(96, 96, 96)"; // unreadable image (cross-origin): a neutral dark stand-in
    const c = /(rgba?\([^)]*\)|#[0-9a-f]{3,8}\b)/i.exec(bi);
    return c ? c[1] : null;
  }
  // a fixed, full-screen layer behind everything (a wallpaper) is what shows through transparent pages
  const backdrop = (() => {
    for (const e of document.querySelectorAll("*")) {
      const cs = getComputedStyle(e);
      if (cs.position !== "fixed" || (parseInt(cs.zIndex, 10) || 0) >= 0) continue;
      const r = e.getBoundingClientRect();
      if (r.width < innerWidth * 0.9 || r.height < innerHeight * 0.9) continue;
      const c = (cs.backgroundColor && cs.backgroundColor !== "transparent" && !/rgba\(.*,\s*0\)$/.test(cs.backgroundColor)) ? cs.backgroundColor : imgColor(cs);
      if (c) return c;
    }
    return null;
  })();
  function bgOf(el) {
    for (let e = el; e; e = e.parentElement) {
      if (backdrop && (e === document.body || e === document.documentElement)) return backdrop;
      const cs = getComputedStyle(e), c = cs.backgroundColor;
      // a mask icon paints its own background-color through the mask: that is the icon's color, not a backdrop
      if ([cs.webkitMaskImage, cs.maskImage].some((m) => m && m !== "none")) continue;
      if (c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c)) return c;
      const ic = imgColor(cs);
      if (ic) return ic;
    }
    return backdrop || "rgb(255, 255, 255)";
  }
  function rel(r) { // not clipped to the root (R-16); the geometry grows to cover everything afterwards
    const w = r.right - r.left, h = r.bottom - r.top;
    if (w < 1 || h < 1) return null;
    return { x: Math.round(r.left - R.left), y: Math.round(r.top - R.top), w: Math.round(w), h: Math.round(h) };
  }
  const clip = (s) => s.replace(/\s+/g, " ").trim().slice(0, 500);
  const solid = (c) => c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c);
  // R-6: real look without pixels: colors, border, radius, type
  function styleOf(el, forText) {
    const cs = getComputedStyle(el), o = {};
    if (forText) { o.fg = cs.color; o.fs = parseFloat(cs.fontSize); o.fw = Number(cs.fontWeight) || 400; return o; }
    o.lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
    if (solid(cs.backgroundColor)) o.bg = cs.backgroundColor;
    else { const ic = imgColor(cs); if (ic) { o.bg = ic; o.bgimg = true; } }
    const bw = parseFloat(cs.borderTopWidth);
    if (bw > 0 && cs.borderTopStyle !== "none" && solid(cs.borderTopColor)) { o.bw = bw; o.bc = cs.borderTopColor; }
    const r = parseFloat(cs.borderTopLeftRadius);
    if (r > 0) o.r = Math.min(r, 999);
    o.fg = cs.color; o.fs = parseFloat(cs.fontSize); o.fw = Number(cs.fontWeight) || 400;
    return o;
  }
  const unionRect = (els) => {
    const rs = els.map((e) => e.getBoundingClientRect());
    return { left: Math.min(...rs.map((r) => r.left)), top: Math.min(...rs.map((r) => r.top)), right: Math.max(...rs.map((r) => r.right)), bottom: Math.max(...rs.map((r) => r.bottom)) };
  };

  // child instances, in source order (D-14). A string selector may match many instances ({#each}).
  const boxes = [];
  const childEls = new Map(); // element -> ref
  for (const c of children) {
    if (c.dom === false) continue;
    if (c.selector == null && c.file && c.line) { // D-19
      for (const el of byLoc(scope, c.file, c.line)) {
        if (roots.includes(el) || [...childEls.keys()].some((p) => p.contains(el))) continue;
        childEls.set(el, c.id);
        const b = rel(el.getBoundingClientRect());
        if (b) boxes.push({ _el: el, ...b, role: "child", ref: c.id, depth: 0 });
      }
      continue;
    }
    if (c.selector == null) continue;
    if (Array.isArray(c.selector)) {
      const els = c.selector.map((s) => matches(scope, s)[0]).filter(Boolean);
      if (!els.length) continue;
      els.forEach((el) => childEls.set(el, c.id));
      const b = rel(unionRect(els));
      if (b) boxes.push({ _el: els[0], ...b, role: "child", ref: c.id, depth: 0 });
      continue;
    }
    const found = [];
    for (const el of matches(scope, c.selector)) {
      if (roots.includes(el)) continue;
      if (found.some((p) => p.contains(el))) continue; // nested instance of the same child
      found.push(el);
    }
    for (const el of found) {
      childEls.set(el, c.id);
      const b = rel(el.getBoundingClientRect());
      if (b) boxes.push({ _el: el, ...b, role: "child", ref: c.id, depth: 0 });
    }
  }
  const runtime = isPage ? null : locOf(roots[0]);
  const runtimeInfo = runtime ? { runtime_source: runtime.file.replace(/^.*?\/?(src\/)/, "$1") + ":" + runtime.line } : {};
  // pages also record their full look (used by the transition view, R-14); the structure view still draws only child boxes (R-1)

  // R-3: everything else inside the root becomes skeleton
  const ATOMIC = { BUTTON: "button", INPUT: "input", TEXTAREA: "input", SELECT: "input", IMG: "image", SVG: "image", CANVAS: "image", VIDEO: "image" };
  // depth: 0 = the node's own level, 1 = inside a direct child, 2 = inside a grandchild or deeper (R-3)
  const grandEls = [];
  for (const [el, ref] of childEls) {
    const spec = children.find((c) => c.id === ref);
    for (const gc of (spec && spec.children) || []) {
      if (gc.dom === false) continue;
      const sc = { container: el, members: null };
      let found = [];
      if (Array.isArray(gc.selector)) found = gc.selector.map((s) => matches(sc, s)[0]).filter(Boolean);
      else if (gc.selector) found = matches(sc, gc.selector);
      else if (gc.file && gc.line) found = byLoc(sc, gc.file, gc.line);
      found.forEach((f) => { if (f !== el) grandEls.push(f); });
    }
  }
  const depthOf = (el) => (grandEls.some((p) => p.contains(el)) ? 2 : [...childEls.keys()].some((p) => p.contains(el)) ? 1 : 0);
  // R-15: icon-font glyphs (::before content in the Private Use Area or an icon font family)
  function iconOf(el) {
    if (el.children.length || el.textContent.trim()) return null;
    const cs0 = getComputedStyle(el), mask = [cs0.webkitMaskImage, cs0.maskImage].find((m) => m && m !== "none");
    const mu = mask && mask !== "none" ? cssUrl(mask) : null;
    if (mu && (/^data:image\/svg\+xml/.test(mu) || /\.svg(\?|#|$)/.test(mu))) {
      return { mask: mu, fg: cs0.backgroundColor, fs: parseFloat(cs0.fontSize) };
    }
    const ps = getComputedStyle(el, "::before"), c = ps.content;
    if (!c || c === "none" || c === "normal") return null;
    const ch = c.replace(/^["']|["']$/g, "");
    const cp = ch.codePointAt(0);
    if (cp == null) return null;
    const pua = cp >= 0xe000 && cp <= 0xf8ff;
    if (!pua && !/awesome|icon|material|symbol/i.test(ps.fontFamily)) return null;
    return { cp, family: ps.fontFamily.split(",")[0].replace(/["']/g, "").trim(), weight: Number(ps.fontWeight) || 400, fg: ps.color, fs: parseFloat(ps.fontSize) };
  }
  // icons inside atomic elements (a button's <i>), which are not walked otherwise
  const iconsIn = (el) => {
    for (const d of el.querySelectorAll("*")) {
      if (!visible(d)) continue;
      const ic = iconOf(d);
      if (!ic) continue;
      const bi = rel(d.getBoundingClientRect());
      if (bi) boxes.push({ _el: d, ...bi, role: "icon", depth: depthOf(d), icon: ic });
    }
  };
  function viewportOf(el, cs) {
    if (!/(auto|scroll|hidden|clip)/.test(cs.overflowX + " " + cs.overflowY)) return;
    const sh = el.scrollHeight, ch = el.clientHeight, sw = el.scrollWidth, cw = el.clientWidth;
    if (sh <= ch + 1 && sw <= cw + 1) return;
    const r = el.getBoundingClientRect(), bl = el.clientLeft, bt = el.clientTop;
    const b = rel({ left: r.left + bl, top: r.top + bt, right: r.left + bl + cw, bottom: r.top + bt + ch });
    if (b) boxes.push({ _el: el, ...b, role: "viewport", depth: depthOf(el), sw: Math.round(sw), sh: Math.round(sh) });
  }
  const walk = (el) => {
    if (boxes.length >= MAX_BOXES) return;
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const st = styleOf(el, true), dep = depthOf(el);
        if (range.getClientRects().length <= 1) {
          const b = rel(range.getBoundingClientRect());
          if (b) boxes.push({ _el: el, _text: true, ...b, role: "text", depth: dep, text: clip(node.textContent), ...st });
          continue;
        }
        // wrapped text: one box per rendered line with that line's characters (R-16)
        const txt = node.textContent, lines = new Map(), r2 = document.createRange();
        for (let i = 0; i < txt.length && i < 6000; i++) {
          r2.setStart(node, i); r2.setEnd(node, i + 1);
          const rr = r2.getBoundingClientRect();
          if (!rr.width && !rr.height) continue;
          const key = Math.round(rr.top);
          let L = lines.get(key);
          if (!L) { L = { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom, s: "" }; lines.set(key, L); }
          L.s += txt[i]; L.left = Math.min(L.left, rr.left); L.right = Math.max(L.right, rr.right); L.bottom = Math.max(L.bottom, rr.bottom);
        }
        for (const L of lines.values()) {
          const b = rel(L);
          if (b && L.s.trim()) boxes.push({ _el: el, _text: true, ...b, role: "text", depth: dep, text: clip(L.s), ...st });
        }
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || !visible(node)) continue;
      const ic = iconOf(node);
      if (ic) { const bi = rel(node.getBoundingClientRect()); if (bi) boxes.push({ _el: node, ...bi, role: "icon", depth: depthOf(node), icon: ic }); continue; }
      const tag = node.tagName.toUpperCase();
      let role = ATOMIC[tag];
      if (tag === "INPUT" && /^(button|submit|reset)$/i.test(node.type)) role = "button";
      if (!role && node.getAttribute("role") === "img") role = "image";
      if (!role && node.getAttribute("role") === "button") role = "button";
      const b = rel(node.getBoundingClientRect());
      if (role) {
        const shown = tag === "SELECT" ? (node.selectedOptions[0] || {}).text || "" : tag === "TEXTAREA" || tag === "INPUT" ? node.value || node.placeholder || "" : node.innerText || node.getAttribute("aria-label") || "";
        const text = tag === "TEXTAREA" ? shown.slice(0, 4000) : clip(shown);
        if (b) boxes.push({ _el: node, ...b, role, depth: depthOf(node), text: text || undefined, multiline: tag === "TEXTAREA" || undefined, ...styleOf(node) });
        iconsIn(node);
        continue;
      }
      const cs = getComputedStyle(node);
      viewportOf(node, cs);
      const ownBg = (cs.backgroundColor && cs.backgroundColor !== "transparent" && !/rgba\(.*,\s*0\)$/.test(cs.backgroundColor)) || !!imgColor(cs);
      const border = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none";
      // a child region's own background and border are part of the real look too
      if (b && (ownBg || border)) boxes.push({ _el: node, ...b, role: "container", depth: depthOf(node), ...styleOf(node) });
      walk(node);
    }
  };
  for (const r of (isPage ? [document.body] : roots)) {
    if (!isPage) viewportOf(r, getComputedStyle(r));
    const ric = iconOf(r);
    if (ric) { const bi = rel(r.getBoundingClientRect()); if (bi) boxes.push({ _el: r, ...bi, role: "icon", depth: 0, icon: ric }); continue; }
    const rootRole = ATOMIC[r.tagName.toUpperCase()];
    if (rootRole) { const b = rel(r.getBoundingClientRect()); if (b) boxes.push({ _el: r, ...b, role: rootRole, depth: 0, text: clip(r.innerText || r.value || r.placeholder || "") || undefined, ...styleOf(r) }); iconsIn(r); }
    else walk(r);
  }
  // R-20: paint in the browser's stacking order and drop what is hidden behind an opaque-ish layer
  const domIndex = new Map();
  { let i = 0; for (const e of document.querySelectorAll("*")) domIndex.set(e, i++); }
  function layerOf(el) { // [z-index of the nearest positioned ancestor with one, positioned?]
    let z = 0, pos = 0;
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.position !== "static") { pos = 1; if (cs.zIndex !== "auto") { z = parseInt(cs.zIndex, 10) || 0; break; } }
    }
    return [z, pos];
  }
  const keyCache = new Map();
  const keyOf = (b) => {
    if (!keyCache.has(b._el)) keyCache.set(b._el, [...layerOf(b._el), domIndex.get(b._el) || 0]);
    const k = keyCache.get(b._el);
    return [k[0], k[1], k[2], b._text || b.role === "icon" ? 1 : 0];
  };
  const cmp = (a, b) => { const x = keyOf(a), y = keyOf(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  const vw = innerWidth, vh = innerHeight;
  const covers = boxes.filter((b) => b._el && b.role !== "child" && b.role !== "viewport" && b.bg && !/rgba\(.*,\s*0(\.0+)?\)$/.test(b.bg)).map((c) => {
    const cs = getComputedStyle(c._el), r = c._el.getBoundingClientRect();
    const full = cs.position === "fixed" && r.width >= vw * 0.9 && r.height >= vh * 0.9; // a full-screen layer covers the whole document
    return { box: c, full };
  });
  const inside = (o, b) => b.x >= o.x - 1 && b.y >= o.y - 1 && b.x + b.w <= o.x + o.w + 1 && b.y + b.h <= o.y + o.h + 1;
  const occluded = (b) => covers.some(({ box: c, full }) => c !== b && c._el !== b._el && !c._el.contains(b._el) && !b._el.contains(c._el) && cmp(c, b) > 0 && (full || inside(c, b)));
  const visibleBoxes = boxes.filter((b) => !b._el || !occluded(b));
  visibleBoxes.sort((a, b) => (a.role === "child") - (b.role === "child") || (a.role === "viewport") - (b.role === "viewport") || (a._el && b._el ? cmp(a, b) : 0));
  boxes.length = 0;
  visibleBoxes.forEach((b) => { delete b._el; delete b._text; boxes.push(b); });

  // R-16: w/h stay the real size of the element; ext covers everything drawn, including scrolled-away content
  let minX = 0, minY = 0, maxX = W, maxY = H;
  for (const b of boxes) {
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + Math.max(b.w, b.sw || 0)); maxY = Math.max(maxY, b.y + Math.max(b.h, b.sh || 0));
  }
  const ext = { x: Math.floor(minX), y: Math.floor(minY), w: Math.ceil(maxX - minX), h: Math.ceil(maxY - minY) };
  const rs = isPage ? styleOf(document.body) : styleOf(roots[0]);
  return { w: Math.round(W), h: Math.round(H), ext, bg: isPage ? bgOf(document.body) : bgOf(roots[0]), bc: rs.bc, bw: rs.bw, r: rs.r, boxes: boxes.slice(0, MAX_BOXES), ...runtimeInfo };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const map = loadNormalized(args.src);
  const base = args.baseUrl || map.base_url || "";
  const viewport = { width: map.viewport?.w || 1280, height: map.viewport?.h || 800 };
  const byId = new Map(map.nodes.map((n) => [n.id, n]));
  const contains = map.edges.filter((e) => e.type === "contains");
  const firstParent = new Map();
  for (const e of contains) if (!firstParent.has(e.to)) firstParent.set(e.to, e.from);
  const childrenOf = (id) => contains.filter((e) => e.from === id).map((e) => byId.get(e.to)).filter(Boolean);

  function parseSource(src) {
    const m = /^(.*?):(\d+)(?::\d+)?$/.exec(src || "");
    return m ? { file: m[1], line: Number(m[2]) } : { file: null, line: null };
  }
  const spec = (c) => ({ id: c.id, selector: c.selector ?? null, dom: c.dom !== false, ...parseSource(c.source) });
  const binding = (n) => ({ sel: n.selector ?? null, dom: n.dom !== false, ...parseSource(n.source) });
  // chain of selectors from below the page down to the node, plus the page it lives on (D-11)
  function locate(node) {
    if (node.kind === "page") return { pageId: node.id, chain: [], inherited: [] };
    const chain = [];
    const inherited = []; // actions of ancestors' initial states, outermost first
    let cur = node;
    const guard = new Set();
    while (cur && cur.kind !== "page" && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(binding(cur));
      // P-9: only ancestors that do not exist initially (when / each) pass their first state's actions down
      if (cur !== node && cur.states?.length && (cur.when || cur.each)) inherited.unshift(...(cur.states[0].actions || []));
      cur = byId.get(firstParent.get(cur.id));
    }
    const pageId = node.capture_on || cur?.id || null;
    // capture_on on a page outside the tree path: resolve the node's own selector from the document
    if (node.capture_on && cur?.id !== node.capture_on) return { pageId, chain: [binding(node)], inherited: [] };
    return { pageId, chain, inherited };
  }

  // R-19: the states a card can switch between
  //   1. "初期表示" (no extra actions) — added in front when the first declared state needs actions,
  //      so a card always has a "before" to compare with (e.g. a row that only exists after "+ Stage")
  //   2. the node's own declared states
  //   3. states declared on descendants (first-parent subtree): the ancestors' look changes too
  const kidsOf = new Map();
  for (const [child, parent] of firstParent) (kidsOf.get(parent) || kidsOf.set(parent, []).get(parent)).push(child);
  const nameOf = (n) => (n.kind === "page" ? n.url || n.id : "<" + (n.name || n.id) + ">");
  function statesFor(node, inherited) {
    const declared = node.states || [];
    const list = [];
    if (!declared.length || (declared[0].actions || []).length) list.push({ id: "default", label: "初期状態", actions: [], set: {} });
    declared.forEach((s) => list.push(s));
    const walk = (id) => (kidsOf.get(id) || []).forEach((cid) => {
      const d = byId.get(cid);
      (d.states || []).forEach((s) => {
        if (!(s.actions || []).length) return;
        list.push({ id: d.id + "#" + s.id, label: s.label || s.id, set: s.set || {}, full: [...locate(d).inherited, ...s.actions] });
      });
      walk(cid);
    });
    walk(node.id);
    return list;
  }

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  // Actions can persist app state (localStorage etc.), so a dirty context is replaced before the next load.
  let context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  let page = await context.newPage();
  let dirty = false;
  const out = { version: 2, captured_at: new Date().toISOString(), viewport: { w: viewport.width, h: viewport.height }, nodes: {} };
  let ok = 0, failed = 0;
  const fontFaces = new Map(); // css url -> parsed @font-face list
  const mismatches = [];
  let loaded = null; // reuse the loaded page while no actions changed it

  for (const node of map.nodes) {
    const { pageId, chain, inherited } = locate(node);
    const pageNode = byId.get(pageId);
    const states = statesFor(node, inherited);
    out.nodes[node.id] = {};
    for (const st of states) {
      let geo;
      try {
        if (!pageNode?.url) throw new Error(`no page with url to capture on (capture page: ${pageId})`);
        const url = new URL(pageNode.url, base).href;
        const actions = st.full ? st.full : [...inherited, ...(st.actions || [])];
        if (dirty) {
          await context.close();
          context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
          page = await context.newPage();
          dirty = false;
          loaded = null;
        }
        if (loaded !== url || actions.length) {
          await page.goto(url, { waitUntil: "load" });
          loaded = url;
        }
        for (const a of actions) await runAction(page, a);
        if (actions.length) { loaded = null; dirty = true; }
        await collectFontFaces(page, fontFaces);
        await page.evaluate(bgImageColors);
        geo = await page.evaluate(measure, {
          chain,
          isPage: node.kind === "page",
          children: childrenOf(node.id).map((c) => ({ ...spec(c), children: childrenOf(c.id).map(spec) })),
        });
      } catch (err) {
        geo = { w: 0, h: 0, boxes: [], error: String(err.message || err).split("\n")[0] };
      }
      geo.page = pageId || undefined;
      geo.label = st.label;
      geo.set = st.set || {};
      geo.actions = (st.full || st.actions || []).length ? (st.full || [...inherited, ...(st.actions || [])]) : undefined;
      if (geo.runtime_source && node.source && /:\d+/.test(node.source)) {
        const want = parseSource(node.source), got = parseSource(geo.runtime_source);
        const fileOk = want.file.split("/").slice(-2).join("/") === got.file.split("/").slice(-2).join("/");
        geo.source_match = fileOk && want.line === got.line;
        if (!geo.source_match) mismatches.push(`${node.id}: yaml ${node.source} / runtime ${geo.runtime_source}`);
      }
      if (geo.error) failed++; else ok++;
      out.nodes[node.id][st.id] = geo;
      console.log(`${geo.error ? "✗" : "✓"} ${node.id}#${st.id}  ${geo.error || `${geo.w}×${geo.h}, ${geo.boxes.length} boxes`}`);
    }
  }
  // R-15: turn the icon glyphs into SVG path data (vectors, not images: P-8)
  out.glyphs = await vectorizeGlyphs(out, fontFaces);
  await browser.close();
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(out, null, 1) + "\n");
  const checked = Object.values(out.nodes).flatMap((s) => Object.values(s)).filter((g) => "source_match" in g).length;
  console.log(`captured: ${args.out} (${ok} ok, ${failed} failed)`);
  if (checked) {
    console.log(`source check (D-19): ${checked - mismatches.length}/${checked} match`);
    for (const m of mismatches) console.log(`  ≠ ${m}`);
  } else console.log("source check (D-19): no runtime source info (production build or unsupported framework)");
  if (isUnignoredInGit(args.out)) {
    console.log(`git (P-7): ${args.out} is a cache and is not ignored; add "*.cache.json" to .gitignore unless you want to commit it`);
  }
}

// P-7: whether git manages the file and nothing ignores it. Leaves .gitignore alone; outside git, false.
function isUnignoredInGit(file) {
  const run = (args) => execFileSync("git", ["-C", path.dirname(path.resolve(file)), ...args], { stdio: "ignore" });
  try {
    run(["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return false;
  }
  try {
    run(["check-ignore", "-q", path.resolve(file)]);
    return false;
  } catch (e) {
    return e.status === 1;
  }
}

// @font-face rules of every stylesheet the page uses (fetched directly, cross-origin sheets cannot be read in-page)
async function collectFontFaces(page, store) {
  const info = await page.evaluate(() => ({
    hrefs: [...document.styleSheets].map((s) => s.href).filter(Boolean),
    inline: [...document.querySelectorAll("style")].map((s) => s.textContent),
    base: location.href,
  }));
  const parse = (css, base) => {
    const faces = [];
    for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
      const body = m[1];
      const fam = /font-family\s*:\s*([^;]+)/.exec(body);
      const wt = /font-weight\s*:\s*([^;]+)/.exec(body);
      const urls = [...body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((u) => new URL(u[1], base).href);
      if (fam && urls.length) faces.push({ family: fam[1].replace(/["']/g, "").trim(), weight: wt ? parseInt(wt[1], 10) || 400 : 400, urls });
    }
    return faces;
  };
  for (const href of info.hrefs) {
    if (store.has(href)) continue;
    try { store.set(href, parse(await (await fetch(href)).text(), href)); } catch { store.set(href, []); }
  }
  info.inline.forEach((css, i) => { const key = info.base + "#style" + i; if (!store.has(key)) store.set(key, parse(css, info.base)); });
}

// keep only drawing elements of an SVG (no scripts, handlers or external references)
function sanitizeSvg(src) {
  const vb = /viewBox=["']([^"']+)["']/i.exec(src);
  let inner = (/<svg[^>]*>([\s\S]*)<\/svg>/i.exec(src) || [, ""])[1];
  inner = inner.replace(/<(script|foreignObject|style)[\s\S]*?<\/\1>/gi, "").replace(/\son\w+=("[^"]*"|'[^']*')/gi, "").replace(/\s(xlink:)?href=("(?!#)[^"]*"|'(?!#)[^']*')/gi, "");
  return { svg: inner, viewBox: vb ? vb[1] : "0 0 24 24" };
}

async function vectorizeGlyphs(out, fontFaces) {
  const wanted = new Map(), masks = new Map();
  for (const states of Object.values(out.nodes))
    for (const g of Object.values(states))
      for (const b of g.boxes || []) {
        if (b.role !== "icon") continue;
        if (b.icon.mask) { b.glyph = "mask|" + b.icon.mask; masks.set(b.glyph, b.icon.mask); continue; }
        const key = `${b.icon.family}|${b.icon.weight}|${b.icon.cp.toString(16)}`;
        b.glyph = key;
        wanted.set(key, b.icon);
      }
  const faces = [...fontFaces.values()].flat();
  const fontCache = new Map(), glyphs = {};
  for (const [key, ic] of wanted) {
    const cands = faces.filter((f) => f.family.toLowerCase() === ic.family.toLowerCase());
    cands.sort((a, b) => Math.abs(a.weight - ic.weight) - Math.abs(b.weight - ic.weight));
    const url = cands.flatMap((f) => f.urls).find((u) => /\.(ttf|otf|woff)(\?|#|$)/i.test(u)); // opentype.js cannot read woff2
    if (!url) { glyphs[key] = { error: "no ttf/otf/woff source for " + ic.family }; continue; }
    try {
      if (!fontCache.has(url)) fontCache.set(url, opentype.parse(await (await fetch(url)).arrayBuffer()));
      const font = fontCache.get(url);
      const glyph = font.charToGlyph(String.fromCodePoint(ic.cp));
      if (!glyph || glyph.index === 0) { glyphs[key] = { error: "glyph not in font" }; continue; }
      const path = glyph.getPath(0, 0, 1000); // em = 1000, baseline at y = 0
      const bb = path.getBoundingBox();
      glyphs[key] = { d: path.toPathData(1), bbox: [bb.x1, bb.y1, bb.x2, bb.y2].map((v) => Math.round(v * 10) / 10) };
    } catch (e) { glyphs[key] = { error: String(e.message || e) }; }
  }
  for (const [key, url] of masks) { // R-22
    try {
      const src = url.startsWith("data:") ? decodeURIComponent(url.replace(/^data:image\/svg\+xml(;charset=[^,;]*)?(;utf8)?,/, "")) : await (await fetch(url)).text();
      glyphs[key] = sanitizeSvg(src);
    } catch (e) { glyphs[key] = { error: String(e.message || e) }; }
  }
  const n = Object.values(glyphs).filter((g) => g.d || g.svg).length;
  console.log(`icons (R-15, R-22): ${n}/${wanted.size + masks.size} vectorized (${masks.size} from CSS masks)`);
  return glyphs;
}

main().catch((e) => { console.error(e); process.exit(1); });
