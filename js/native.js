// Comportement "app native" : verrouillage des gestes navigateur, swipe-to-close, haptique, PWA
(() => {
  const d = document, root = d.documentElement;
  const vib = (n = 8) => {
    try {
      if (navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(n);
    } catch {}
  };
  const fire = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const SPRING = "transform .45s cubic-bezier(.22,1,.36,1)";

  // Réfraction SVG (backdrop-filter:url) : Chromium seulement, sinon flou classique
  if (/Chrome|Chromium|Edg/.test(navigator.userAgent) && !/Firefox/.test(navigator.userAgent)) root.classList.add("lg-refract");

  // Swipes préventifs : pinch, double-tap zoom, menu contextuel, swipe retour depuis les bords
  ["gesturestart", "gesturechange", "gestureend"].forEach((e) => d.addEventListener(e, (ev) => ev.preventDefault()));
  d.addEventListener("contextmenu", (ev) => ev.preventDefault());
  d.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    if (t && (t.clientX < 14 || t.clientX > innerWidth - 14)) ev.preventDefault();
  }, { passive: false });
  d.addEventListener("pointerdown", (ev) => { if (ev.target.closest("button,.track-row,.chip")) vib(6); });

  // Grand titre qui se réduit au scroll
  addEventListener("scroll", () => {
    const h = d.querySelector(".glass-header");
    if (h) h.classList.toggle("scrolled", scrollY > 24);
  }, { passive: true });

  // Feuille "En lecture" (swipe vers le bas) + mini-player (haut = ouvrir, gauche/droite = piste)
  const setSheet = (v) => {
    root.style.setProperty("--sheet", v);
    root.classList.toggle("sheet-open", Number(v) > 0);
  };
  let g = null;
  d.addEventListener("touchstart", (ev) => {
    g = null;
    if (ev.touches.length !== 1) return;
    const t = ev.touches[0], tg = ev.target;
    const sheet = tg.closest(".now-playing"), mini = tg.closest(".mini-glass-player");
    if (sheet && !tg.closest(".np-scrubber,.np-controls")) {
      const ly = tg.closest(".np-lyrics-stage");
      if (ly && ly.scrollTop > 4) return;
      g = { kind: "sheet", el: sheet };
    } else if (mini && !tg.closest(".mini-ctrl")) g = { kind: "mini", el: mini };
    if (g) Object.assign(g, { x: t.clientX, y: t.clientY, ly: t.clientY, lt: performance.now(), vy: 0, dx: 0, dy: 0, axis: null });
  }, { passive: true });

  d.addEventListener("touchmove", (ev) => {
    if (!g) return;
    const t = ev.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y, now = performance.now();
    if (!g.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      g.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
      if (g.kind === "sheet" && (g.axis === "x" || dy < 0)) { g = null; return; }
      g.el.style.transition = "none"; root.classList.add("dragging");
    }
    ev.preventDefault();
    g.vy = (t.clientY - g.ly) / Math.max(1, now - g.lt); g.ly = t.clientY; g.lt = now; g.dx = dx; g.dy = dy;
    if (g.kind === "sheet") {
      g.el.style.transform = `translateY(${Math.max(0, dy)}px)`;
      setSheet(1 - Math.min(1, Math.max(0, dy) / (innerHeight * 0.6)));
    } else g.el.style.transform = g.axis === "x" ? `translateX(${dx * 0.6}px)` : `translateY(${Math.min(0, dy) * 0.5}px)`;
  }, { passive: false });

  const end = () => {
    if (!g || !g.axis) { g = null; return; }
    const { kind, el, dx, dy, vy, axis } = g; g = null;
    root.classList.remove("dragging"); el.style.transition = SPRING;
    if (kind === "sheet") {
      if (dy > 140 || vy > 0.6) {
        el.style.transform = "translateY(100%)"; setSheet(0); vib(10);
        setTimeout(() => fire("lb:close-sheet"), 220);
      } else { el.style.transform = "translateY(0)"; setSheet(1); }
    } else {
      el.style.transform = "";
      if (axis === "x" && Math.abs(dx) > 70) { vib(10); fire("lb:mini", dx < 0 ? "next" : "prev"); }
      else if (axis === "y" && dy < -40) fire("lb:mini", "open");
    }
  };
  d.addEventListener("touchend", end, { passive: true });
  d.addEventListener("touchcancel", end, { passive: true });

  window.LocalBeatNative = { setSheet, vib };

  // PWA : installable + coque hors-ligne (nécessite https ou localhost)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    addEventListener("load", () => navigator.serviceWorker.register("js/sw.js").catch((err) => {
      console.error("[LocalBeat] Service worker registration failed:", err);
    }));
  }
})();