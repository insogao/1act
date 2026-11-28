/**
 * Content script dynamically injected into 1Act AI-controlled Chrome tabs:
 * 1. Closed Shadow DOM 240Hz spring/Bezier glowing simulated cursor (#339cff)
 * 2. Dynamic SVG Favicon badge:
 *    - "active": dimmed original icon (opacity 0.3) + black pointer arrow with white stroke
 *    - "deliverable": green dot (#22c55e)
 *    - "handoff": yellow dot (#facc15)
 *    - "clear": restores original favicon
 */
(() => {
  if (window.__oneactExtContentInstalled) return;
  window.__oneactExtContentInstalled = true;

  // --- 1. Dynamic SVG Favicon Badge ---
  const BADGE_ATTR = "data-oneact-favicon-badge";
  const ORIG_HREF_ATTR = "data-oneact-original-favicon";
  let currentBadge = null;

  function buildBadgeSvg(badge, faviconDataUrl) {
    const safeImg = faviconDataUrl
      ? `<image href="${faviconDataUrl}" x="0" y="0" width="32" height="32" opacity="${badge === "active" ? "0.3" : "1"}" />`
      : `<rect x="2" y="2" width="28" height="28" rx="6" fill="#334155" opacity="${badge === "active" ? "0.4" : "1"}" />`;

    let overlay = "";
    if (badge === "active") {
      overlay = `<path d="M9 5 L9 25 L14.8 19.6 L18.6 27.2 L21.8 25.6 L18.0 18.2 L25.2 18.2 Z" fill="black" stroke="white" stroke-width="1.8" stroke-linejoin="round" />`;
    } else if (badge === "deliverable") {
      overlay = `<circle cx="24" cy="24" r="7" fill="#22c55e" stroke="white" stroke-width="2" />`;
    } else if (badge === "handoff") {
      overlay = `<circle cx="24" cy="24" r="7" fill="#facc15" stroke="white" stroke-width="2" />`;
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${safeImg}${overlay}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function applyFaviconBadge(badge, faviconDataUrl) {
    if (window.top !== window.self) return;
    currentBadge = badge;
    const head = document.head || document.documentElement;
    if (!head) return;

    const links = Array.from(document.querySelectorAll('link[rel~="icon"]'));

    if (!badge || badge === "clear") {
      for (const link of links) {
        if (link.getAttribute(BADGE_ATTR) === "injected") {
          link.remove();
        } else if (link.hasAttribute(ORIG_HREF_ATTR)) {
          link.href = link.getAttribute(ORIG_HREF_ATTR);
          link.removeAttribute(ORIG_HREF_ATTR);
          link.removeAttribute(BADGE_ATTR);
        }
      }
      return;
    }

    const svgUrl = buildBadgeSvg(badge, faviconDataUrl);
    if (links.length === 0) {
      const el = document.createElement("link");
      el.rel = "icon";
      el.type = "image/svg+xml";
      el.href = svgUrl;
      el.setAttribute(BADGE_ATTR, "injected");
      head.appendChild(el);
    } else {
      for (const link of links) {
        if (!link.hasAttribute(ORIG_HREF_ATTR)) {
          link.setAttribute(ORIG_HREF_ATTR, link.href || "");
        }
        link.href = svgUrl;
        link.setAttribute(BADGE_ATTR, "patched");
      }
    }
  }

  // --- 2. Closed Shadow DOM 240Hz Spring / Bezier Simulated Cursor ---
  const SCOOT_THRESHOLD = 196;
  const DT = 1 / 240;
  const WIGGLE_DEG = 12.5;
  const WIGGLE_PERIOD = 0.66;
  const WIGGLE_DURATION = 1.41;

  const CURSOR_SVG = "data:image/svg+xml;utf8," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<path d="M3 2 L3 20 L8.2 15.2 L11.8 22 L14.6 20.6 L11.0 13.9 L17.6 13.9 Z" fill="#1890ff" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="round"/>' +
    '</svg>'
  );

  let hostEl = null;
  let shadow = null;
  let cursorEl = null;
  let rafId = null;

  const st = {
    visible: false,
    x: Math.round(window.innerWidth * 0.5),
    y: Math.round(window.innerHeight * 0.5),
    vx: 0, vy: 0, rot: 0, scaleX: 1, scaleY: 1,
    mode: "idle",
    targetX: 0, targetY: 0,
    moveSeq: 0,
    bezP0: null, bezP1: null, bezP2: null, bezP3: null,
    bezT: 0, bezDur: 0.42,
    wiggleElapsed: 99,
    lastTs: 0,
  };

  function ensureOverlay() {
    if (window.top !== window.self) return;
    if (hostEl && hostEl.isConnected && cursorEl) return;
    hostEl = document.createElement("div");
    hostEl.id = "oneact-agent-overlay-root";
    hostEl.setAttribute("data-oneact-agent-overlay-root", "true");
    shadow = hostEl.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      .oneact-agent-overlay {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        pointer-events: none;
        overflow: hidden;
      }
      @media print { .oneact-agent-overlay { display: none !important; } }
      .oneact-cursor {
        position: fixed;
        left: 0; top: 0;
        width: 24px; height: 24px;
        margin-left: -3px; margin-top: -2px;
        transform-origin: 12px 12px;
        will-change: transform, opacity;
        opacity: 0;
        transition: opacity 0.14s ease;
        filter: drop-shadow(0 0 6px rgba(51, 156, 255, 0.90))
                drop-shadow(0 0 15px rgba(51, 156, 255, 0.48));
      }
      .oneact-cursor.visible { opacity: 1; }
      .oneact-cursor img { display: block; width: 24px; height: 24px; user-select: none; }
    `;
    const wrap = document.createElement("div");
    wrap.className = "oneact-agent-overlay";
    cursorEl = document.createElement("div");
    cursorEl.className = "oneact-cursor";
    cursorEl.setAttribute("data-testid", "browser-agent-cursor");
    const img = document.createElement("img");
    img.src = CURSOR_SVG;
    cursorEl.appendChild(img);
    wrap.appendChild(cursorEl);
    shadow.appendChild(style);
    shadow.appendChild(wrap);
    (document.documentElement || document.body).appendChild(hostEl);
  }

  new MutationObserver(() => {
    if (st.visible && (!hostEl || !hostEl.isConnected)) {
      ensureOverlay();
      cursorEl?.classList.add("visible");
    }
  }).observe(document.documentElement, { childList: true });

  function evalCubic(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
      x: u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
      y: u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y,
    };
  }
  function evalDeriv(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
      x: 3*u*u*(p1.x - p0.x) + 6*u*t*(p2.x - p1.x) + 3*t*t*(p3.x - p2.x),
      y: 3*u*u*(p1.y - p0.y) + 6*u*t*(p2.y - p1.y) + 3*t*t*(p3.y - p2.y),
    };
  }
  function pickBezier(x0, y0, x3, y3) {
    const p0 = { x: x0, y: y0 }, p3 = { x: x3, y: y3 };
    const dx = x3 - x0, dy = y3 - y0, dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist, ny = dx / dist;
    let best = null, bestScore = Infinity;
    for (let c = 0; c < 20; c++) {
      const side = c % 2 === 0 ? 1 : -1;
      const mag = (0.08 + ((c % 10) / 10) * 0.24) * dist * side;
      const p1 = { x: x0 + dx * (0.28 + (c % 5) * 0.04) + nx * mag, y: y0 + dy * (0.28 + (c % 5) * 0.04) + ny * mag };
      const p2 = { x: x0 + dx * (0.72 - (c % 4) * 0.04) + nx * mag * 0.45, y: y0 + dy * (0.72 - (c % 4) * 0.04) + ny * mag * 0.45 };
      let len = 0, turn = 0, prev = p0, prevAng = null;
      for (let s = 1; s <= 12; s++) {
        const pt = evalCubic(p0, p1, p2, p3, s / 12);
        len += Math.hypot(pt.x - prev.x, pt.y - prev.y);
        const ang = Math.atan2(pt.y - prev.y, pt.x - prev.x);
        if (prevAng !== null) {
          let da = ang - prevAng;
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          turn += Math.abs(da);
        }
        prevAng = ang; prev = pt;
      }
      const score = Math.abs(len - dist * 1.07) + turn * 28;
      if (score < bestScore) { bestScore = score; best = { p0, p1, p2, p3 }; }
    }
    return best;
  }

  function render() {
    if (!cursorEl) return;
    cursorEl.style.transform = `translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0) rotate(${st.rot.toFixed(2)}deg) scale(${st.scaleX.toFixed(3)}, ${st.scaleY.toFixed(3)})`;
  }

  function notifyArrived(seq) {
    chrome.runtime.sendMessage({ type: "AGENT_CURSOR_ARRIVED", moveSequence: seq }).catch(() => {});
  }

  function tick(ts) {
    if (!st.visible) { rafId = null; return; }
    const rawDt = st.lastTs ? Math.min(0.05, (ts - st.lastTs) / 1000) : DT;
    st.lastTs = ts;
    const steps = Math.max(1, Math.round(rawDt / DT));
    const stepDt = rawDt / steps;

    for (let s = 0; s < steps; s++) {
      if (st.mode === "scoot") {
        const ax = (st.targetX - st.x) * 360 - st.vx * 32;
        const ay = (st.targetY - st.y) * 360 - st.vy * 32;
        st.vx += ax * stepDt; st.vy += ay * stepDt;
        st.x += st.vx * stepDt; st.y += st.vy * stepDt;
        const spd = Math.hypot(st.vx, st.vy);
        const stretch = Math.min(0.18, spd / 2800);
        st.scaleX = 1 + stretch; st.scaleY = 1 - stretch * 0.5;
        st.rot += (Math.max(-22, Math.min(22, st.vx * 0.015)) - st.rot) * 14 * stepDt;
        if (Math.hypot(st.targetX - st.x, st.targetY - st.y) < 1.2 && spd < 15) {
          st.x = st.targetX; st.y = st.targetY; st.vx = 0; st.vy = 0;
          st.mode = "idle"; st.wiggleElapsed = 0;
          notifyArrived(st.moveSeq);
        }
      } else if (st.mode === "bezier") {
        st.bezT = Math.min(1, st.bezT + stepDt / st.bezDur);
        const e = st.bezT < 0.5 ? 4 * st.bezT ** 3 : 1 - ((-2 * st.bezT + 2) ** 3) / 2;
        const pt = evalCubic(st.bezP0, st.bezP1, st.bezP2, st.bezP3, e);
        const dv = evalDeriv(st.bezP0, st.bezP1, st.bezP2, st.bezP3, e);
        const spd = Math.hypot(dv.x, dv.y) / st.bezDur;
        st.x = pt.x; st.y = pt.y;
        const stretch = Math.min(0.22, spd / 4200);
        st.scaleX = 1 + stretch; st.scaleY = 1 - stretch * 0.45;
        st.rot += (Math.max(-28, Math.min(28, (dv.x / (Math.hypot(dv.x, dv.y) || 1)) * 20)) - st.rot) * 16 * stepDt;
        if (st.bezT >= 1) {
          st.x = st.targetX; st.y = st.targetY;
          st.mode = "idle"; st.wiggleElapsed = 0;
          notifyArrived(st.moveSeq);
        }
      } else {
        if (st.wiggleElapsed < WIGGLE_DURATION) {
          st.wiggleElapsed += stepDt;
          const decay = Math.max(0, 1 - st.wiggleElapsed / WIGGLE_DURATION);
          st.rot = Math.sin((st.wiggleElapsed / WIGGLE_PERIOD) * Math.PI * 2) * WIGGLE_DEG * decay;
        } else {
          st.rot *= 0.88;
        }
        st.scaleX += (1 - st.scaleX) * 18 * stepDt;
        st.scaleY += (1 - st.scaleY) * 18 * stepDt;
      }
    }
    render();
    rafId = requestAnimationFrame(tick);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "TAB_FAVICON_BADGE") {
      applyFaviconBadge(msg.badge, msg.faviconDataUrl);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "AGENT_CURSOR_STATE") {
      const s = msg.state || {};
      if (!s.isVisible) {
        st.visible = false;
        st.mode = "idle";
        cursorEl?.classList.remove("visible");
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        sendResponse({ ok: true });
        return;
      }
      ensureOverlay();
      st.visible = true;
      cursorEl?.classList.add("visible");
      if (s.target) {
        st.moveSeq = s.moveSequence || (st.moveSeq + 1);
        st.targetX = s.target.x;
        st.targetY = s.target.y;
        if (!s.animateMovement) {
          st.x = st.targetX; st.y = st.targetY; st.mode = "idle";
          render();
          notifyArrived(st.moveSeq);
        } else {
          const dist = Math.hypot(st.targetX - st.x, st.targetY - st.y);
          if (dist <= SCOOT_THRESHOLD) {
            st.mode = "scoot";
          } else {
            const b = pickBezier(st.x, st.y, st.targetX, st.targetY);
            st.bezP0 = b.p0; st.bezP1 = b.p1; st.bezP2 = b.p2; st.bezP3 = b.p3;
            st.bezT = 0; st.bezDur = Math.min(0.62, Math.max(0.28, dist / 1400));
            st.mode = "bezier";
          }
          if (!rafId) { st.lastTs = 0; rafId = requestAnimationFrame(tick); }
        }
      }
      if (s.pulseClick) {
        st.scaleX = 0.78; st.scaleY = 0.78; render();
      }
      sendResponse({ ok: true });
    }
  });
})();
