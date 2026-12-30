// Runs in the page's own JS world (manifest "world": "MAIN").
//
// Maps picks satellite tile detail from the map's size in CSS pixels and
// ignores devicePixelRatio. So we render the map N times larger and shrink
// it back with CSS `zoom`, then fix everything that breaks because of that:
// mouse coordinates, drags, and popups Maps places at the cursor.
(() => {
  "use strict";

  // Firefox injects content scripts again into open tabs when the add-on is
  // reloaded. A second copy would scale the coordinates twice, so keep the
  // first one; it still follows the setting through the attribute.
  const KEY = Symbol.for("lupa");
  if (window[KEY]) return;
  window[KEY] = true;

  let scale = 1; // 1 = off
  let box = null; // the zoomed map container
  let popupFixPausedUntil = 0;

  // ---- Zoom the map ------------------------------------------------------

  // The map container is the grandparent of the largest canvas. Class names
  // are obfuscated and change between releases, so go by structure.
  function findMapBox() {
    let best = null, bestArea = 0;
    for (const c of document.querySelectorAll("canvas")) {
      const r = c.getBoundingClientRect();
      if (r.width * r.height > bestArea) { best = c; bestArea = r.width * r.height; }
    }
    if (!best) return null;
    const r = best.getBoundingClientRect();
    if (r.width < innerWidth * 0.5 || r.height < innerHeight * 0.5) return null;
    return best.parentElement && best.parentElement.parentElement;
  }

  function apply() {
    const current = findMapBox() || box;
    if (box && box !== current) box.style.zoom = "";
    box = current;
    if (!box) return;
    const zoom = scale > 1 ? String(1 / scale) : "";
    if (box.style.zoom !== zoom) {
      box.style.zoom = zoom;
      // Maps only re-measures its container on resize. The relayout that
      // follows is in screen pixels, so keep the popup fix out of it.
      popupFixPausedUntil = Date.now() + 500;
      window.dispatchEvent(new Event("resize"));
    }
  }

  // ---- Mouse coordinates -------------------------------------------------

  const proto = MouseEvent.prototype;
  const orig = {};
  for (const p of ["clientX", "clientY", "pageX", "pageY", "x", "y", "offsetX", "offsetY",
    "layerX", "layerY", "screenX", "screenY", "movementX", "movementY"]) {
    const d = Object.getOwnPropertyDescriptor(proto, p);
    if (d && d.get) orig[p] = d.get;
  }
  const rectOf = Element.prototype.getBoundingClientRect;

  // Drag modes, set on mousedown:
  //  "map"     started on the map: scale everything until release, even over
  //            elements outside it (the route-drag handle follows the cursor).
  //  "popup"   started on a map marker popup (see below): same as "map".
  //  "outside" started on normal UI, e.g. the pegman, which is positioned in
  //            screen pixels: don't scale, except the release over the map,
  //            which Maps uses as the drop point.
  let dragMode = "none";
  const RELEASE = new Set(["mouseup", "pointerup"]);
  const popups = new WeakSet();

  function onMapMarker(n) {
    for (; n; n = n.parentNode) {
      if (popups.has(n)) {
        const r = rectOf.call(n);
        return r.width <= 1 && r.height <= 1; // zero-size anchor, not a menu or card
      }
    }
    return false;
  }

  for (const t of ["pointerdown", "mousedown"]) {
    window.addEventListener(t, (ev) => {
      const target = ev.target;
      if (!box || !(target instanceof Node)) dragMode = "none";
      else if (box.contains(target)) dragMode = "map";
      else dragMode = onMapMarker(target) ? "popup" : "outside";
    }, true);
  }
  for (const t of ["pointerup", "mouseup", "pointercancel"]) {
    // Reset after Maps has handled the release.
    window.addEventListener(t, () => setTimeout(() => { dragMode = "none"; }, 0), true);
  }
  // A button released outside the window sends no mouseup.
  window.addEventListener("mousemove", (ev) => {
    if (dragMode !== "none" && ev.buttons === 0) dragMode = "none";
  }, true);

  function factorFor(ev) {
    if (!box || scale <= 1) return 0;
    if (dragMode === "map" || dragMode === "popup") return scale;
    if (dragMode === "outside") {
      if (!RELEASE.has(ev.type)) return 0;
      // The release target is the dragged pegman image, so test the position.
      const r = rectOf.call(box);
      const x = orig.clientX.call(ev), y = orig.clientY.call(ev);
      return x >= r.left && x < r.right && y >= r.top && y < r.bottom ? scale : 0;
    }
    const t = ev.target;
    return t instanceof Node && box.contains(t) ? scale : 0;
  }

  function define(name, fn) {
    if (!orig[name]) return;
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: true,
      get() {
        const v = orig[name].call(this);
        const f = factorFor(this);
        if (!f) return v;
        lastScaledRead = Date.now();
        return fn(v, f, this);
      },
    });
  }

  const client = (axis) => (v, f) => {
    const r = rectOf.call(box);
    const origin = axis === "x" ? r.left : r.top;
    return origin + (v - origin) * f;
  };
  define("clientX", client("x"));
  define("clientY", client("y"));
  define("x", client("x"));
  define("y", client("y"));
  define("pageX", (v, f, ev) => client("x")(orig.clientX.call(ev), f) + (v - orig.clientX.call(ev)));
  define("pageY", (v, f, ev) => client("y")(orig.clientY.call(ev), f) + (v - orig.clientY.call(ev)));
  for (const p of ["offsetX", "offsetY", "layerX", "layerY", "screenX", "screenY", "movementX", "movementY"]) {
    define(p, (v, f) => v * f);
  }

  // ---- Popups placed at the cursor ---------------------------------------
  // The right-click menu, hover cards, tooltips and the route-drag handle
  // live outside the zoomed map in screen pixels, but Maps positions them in
  // map pixels. Shift them back by (scale - 1) * cursor distance from each
  // edge; a plain division would also shrink Maps' own offsets.

  let lastScaledRead = 0;
  let cursorOnMap = false;
  let cursorX = 0, cursorY = 0; // real cursor position on the map
  const SIDES = ["left", "top", "right", "bottom"];
  const px = (v) => { const m = /^(-?[\d.]+)px$/.exec(v); return m ? parseFloat(m[1]) : null; };
  const written = new WeakMap(); // element -> position we last wrote
  const posOf = (el) => SIDES.map((s) => el.style[s]).join(",");

  for (const t of ["mousemove", "mouseover", "mouseout", "mousedown", "contextmenu"]) {
    window.addEventListener(t, (ev) => {
      cursorOnMap = t !== "mouseout" && factorFor(ev) > 0;
      if (cursorOnMap) {
        cursorX = orig.clientX.call(ev);
        cursorY = orig.clientY.call(ev);
      }
    }, true);
  }

  // Absolutely positioned, in a zero-height layer (menus, tooltips) or one
  // exactly covering the map (hover cards).
  function isPopup(el) {
    const parent = el.parentElement;
    if (!parent) return false;
    const pos = getComputedStyle(el).position;
    if (pos !== "absolute" && pos !== "fixed") return false;
    const pr = rectOf.call(parent);
    if (pr.height === 0) return true;
    const br = rectOf.call(box);
    return Math.abs(pr.left - br.left) < 1 && Math.abs(pr.top - br.top) < 1 &&
      Math.abs(pr.width - br.width) < 1 && Math.abs(pr.height - br.height) < 1;
  }

  function fixPopup(el) {
    if (!(el instanceof HTMLElement) || !box) return;
    if (box.contains(el) || el.contains(box)) return;
    if (!el.style.cssText || written.get(el) === posOf(el)) return;
    if (!isPopup(el) || getComputedStyle(el).display === "none") return;

    const br = rectOf.call(box);
    const dist = {
      left: cursorX - br.left,
      top: cursorY - br.top,
      right: br.right - cursorX,
      bottom: br.bottom - cursorY,
    };
    // Only touch it if it was placed from the scaled cursor, not the real one.
    let scaledErr = 0, realErr = 0, sides = 0;
    for (const side of SIDES) {
      const v = px(el.style[side]);
      if (v === null) continue;
      scaledErr += Math.abs(v - scale * dist[side]);
      realErr += Math.abs(v - dist[side]);
      sides++;
    }
    if (!sides || scaledErr >= realErr) return;

    for (const side of SIDES) {
      const v = px(el.style[side]);
      if (v !== null) el.style[side] = v - (scale - 1) * dist[side] + "px";
    }
    popups.add(el);

    // Maps kept it on screen using the enlarged size; redo that for real.
    const r = rectOf.call(el);
    const left = px(el.style.left), top = px(el.style.top);
    if (left !== null) {
      if (r.right > innerWidth) el.style.left = Math.max(0, left - (r.right - innerWidth)) + "px";
      else if (r.left < 0) el.style.left = left - r.left + "px";
    }
    if (top !== null) {
      if (r.bottom > innerHeight) el.style.top = Math.max(0, top - (r.bottom - innerHeight)) + "px";
      else if (r.top < 0) el.style.top = top - r.top + "px";
    }
    written.set(el, posOf(el));
  }

  new MutationObserver((records) => {
    if (scale <= 1 || Date.now() < popupFixPausedUntil) return;
    // The right-click menu appears ~260 ms after the click.
    if (!cursorOnMap && Date.now() - lastScaledRead > 1000) return;
    for (const r of records) {
      if (r.type === "attributes") fixPopup(r.target);
      else for (const n of r.addedNodes) fixPopup(n);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });

  // ---- Settings ------------------------------------------------------------

  // Off on touch-only devices: touch input isn't remapped.
  const touchOnly = matchMedia("(pointer: coarse) and (not (any-pointer: fine))");
  const ATTR = "data-lupa-scale"; // set by bridge.js

  function onScaleChange() {
    const v = parseFloat(document.documentElement.getAttribute(ATTR));
    scale = !touchOnly.matches && v >= 1 && v <= 4 ? v : 1;
    apply();
  }

  new MutationObserver(onScaleChange).observe(document.documentElement, {
    attributes: true,
    attributeFilter: [ATTR],
  });
  touchOnly.addEventListener("change", onScaleChange);
  // Maps rebuilds its DOM now and then (e.g. after Street View).
  setInterval(() => { if (scale > 1) apply(); }, 1000);
  onScaleChange();
})();
