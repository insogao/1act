/**
 * 240Hz Spring / Bezier Simulated Cursor & Closed Shadow DOM overlay for 1Act.
 * Injectable into both Playwright-managed pages (`iab`) and Chrome Extension tabs (`chrome`).
 *
 * Physics constants:
 * - 240Hz sub-step spring integration (dt = 1/240)
 * - Short moves (<= 196px): "scoot" mode with axis squash/tilt spring
 * - Long moves (> 196px): "bezier" mode scoring 20 cubic Bezier arc candidates
 * - Idle thinking wiggle upon arrival (±12.5 deg, 0.66s period, 1.41s duration)
 * - Closed Shadow DOM (#oneact-agent-overlay-root, z-index 2147483646, pointer-events: none)
 * - MutationObserver self-healing
 */
export const INJECTED_CURSOR_SCRIPT = `(() => {
  if (window.__oneactCursorInstalled) return;
  if (window.top !== window.self) return;
  window.__oneactCursorInstalled = true;

  const GLOW_COLOR = "#339cff";
  const SCOOT_THRESHOLD = 196;
  const DT = 1 / 240;
  const WIGGLE_DEG = 12.5;
  const WIGGLE_PERIOD = 0.66;
  const WIGGLE_DURATION = 1.41;

  const CURSOR_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<path d="M3 2 L3 20 L8.2 15.2 L11.8 22 L14.6 20.6 L11.0 13.9 L17.6 13.9 Z" fill="#1890ff" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="round"/>' +
    '</svg>'
  );

  let hostEl = null;
  let shadow = null;
  let cursorEl = null;
  let rafId = null;

  const state = {
    visible: false,
    x: Math.round(window.innerWidth * 0.5),
    y: Math.round(window.innerHeight * 0.5),
    vx: 0,
    vy: 0,
    rot: 0,
    vrot: 0,
    scaleX: 1,
    scaleY: 1,
    mode: "idle", // "idle" | "scoot" | "bezier"
    targetX: 0,
    targetY: 0,
    moveSeq: 0,
    resolveArrival: null,
    // Bezier state
    bezP0: null, bezP1: null, bezP2: null, bezP3: null,
    bezT: 0, bezDur: 0.45,
    // Wiggle state
    wiggleElapsed: 99,
    lastTs: 0,
  };

  function ensureOverlay() {
    if (hostEl && hostEl.isConnected && cursorEl) return;
    hostEl = document.createElement("div");
    hostEl.id = "oneact-agent-overlay-root";
    hostEl.setAttribute("data-oneact-agent-overlay-root", "true");
    shadow = hostEl.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = \`
      .oneact-agent-overlay {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        pointer-events: none;
        overflow: hidden;
      }
      @media print {
        .oneact-agent-overlay { display: none !important; }
      }
      .oneact-cursor {
        position: fixed;
        left: 0;
        top: 0;
        width: 24px;
        height: 24px;
        margin-left: -3px;
        margin-top: -2px;
        transform-origin: 12px 12px;
        will-change: transform, opacity;
        opacity: 0;
        transition: opacity 0.14s ease;
        filter: drop-shadow(0 0 6px rgba(51, 156, 255, 0.90))
                drop-shadow(0 0 15px rgba(51, 156, 255, 0.48));
      }
      .oneact-cursor.visible {
        opacity: 1;
      }
      .oneact-cursor img {
        display: block;
        width: 24px;
        height: 24px;
        user-select: none;
        -webkit-user-drag: none;
      }
    \`;

    const wrap = document.createElement("div");
    wrap.className = "oneact-agent-overlay";

    cursorEl = document.createElement("div");
    cursorEl.className = "oneact-cursor";
    cursorEl.setAttribute("data-testid", "browser-agent-cursor");

    const img = document.createElement("img");
    img.src = CURSOR_SVG;
    img.width = 24;
    img.height = 24;
    cursorEl.appendChild(img);
    wrap.appendChild(cursorEl);
    shadow.appendChild(style);
    shadow.appendChild(wrap);
    (document.documentElement || document.body).appendChild(hostEl);
  }

  // Self-heal if page DOM clears root children
  const mo = new MutationObserver(() => {
    if (state.visible && (!hostEl || !hostEl.isConnected)) {
      ensureOverlay();
      if (cursorEl) cursorEl.classList.add("visible");
    }
  });
  mo.observe(document.documentElement, { childList: true });

  function evalCubic(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const uu = u * u, uuu = uu * u;
    const tt = t * t, ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
  }

  function evalCubicDeriv(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
      x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
      y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
    };
  }

  // Score 20 candidate Bezier arcs for smooth trajectory planning
  function pickBestBezier(x0, y0, x3, y3) {
    const p0 = { x: x0, y: y0 };
    const p3 = { x: x3, y: y3 };
    const dx = x3 - x0;
    const dy = y3 - y0;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const clickAngleRad = (-44 * Math.PI) / 180;

    let best = null;
    let bestScore = Infinity;
    for (let c = 0; c < 20; c++) {
      const side = c % 2 === 0 ? 1 : -1;
      const mag = (0.08 + ((c % 10) / 10) * 0.24) * dist * side;
      const t1 = 0.28 + ((c % 5) * 0.04);
      const t2 = 0.72 - ((c % 4) * 0.04);
      const p1 = { x: x0 + dx * t1 + nx * mag, y: y0 + dy * t1 + ny * mag };
      const p2 = {
        x: x0 + dx * t2 + nx * (mag * 0.45) - Math.cos(clickAngleRad) * 18,
        y: y0 + dy * t2 + ny * (mag * 0.45) - Math.sin(clickAngleRad) * 18,
      };

      // Measure arc length + curvature energy
      let len = 0;
      let turnEnergy = 0;
      let prev = p0;
      let prevAng = null;
      for (let s = 1; s <= 12; s++) {
        const pt = evalCubic(p0, p1, p2, p3, s / 12);
        const seg = Math.hypot(pt.x - prev.x, pt.y - prev.y);
        len += seg;
        const ang = Math.atan2(pt.y - prev.y, pt.x - prev.x);
        if (prevAng !== null) {
          let da = ang - prevAng;
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          turnEnergy += Math.abs(da);
        }
        prevAng = ang;
        prev = pt;
      }
      const detour = Math.abs(len - dist * 1.07);
      const score = detour + turnEnergy * 28;
      if (score < bestScore) {
        bestScore = score;
        best = { p0, p1, p2, p3 };
      }
    }
    return best;
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function renderTransform() {
    if (!cursorEl) return;
    cursorEl.style.transform =
      \`translate3d(\${state.x.toFixed(2)}px, \${state.y.toFixed(2)}px, 0) rotate(\${state.rot.toFixed(2)}deg) scale(\${state.scaleX.toFixed(3)}, \${state.scaleY.toFixed(3)})\`;
  }

  function finishArrival() {
    state.mode = "idle";
    state.wiggleElapsed = 0;
    state.scaleX = 1;
    state.scaleY = 1;
    const cb = state.resolveArrival;
    state.resolveArrival = null;
    if (cb) cb(state.moveSeq);
  }

  function tick(ts) {
    if (!state.visible) {
      rafId = null;
      return;
    }
    const rawDt = state.lastTs ? Math.min(0.05, (ts - state.lastTs) / 1000) : DT;
    state.lastTs = ts;
    const steps = Math.max(1, Math.round(rawDt / DT));
    const stepDt = rawDt / steps;

    for (let s = 0; s < steps; s++) {
      if (state.mode === "scoot") {
        // Critically damped 240Hz spring
        const stiffness = 360;
        const damping = 32;
        const ax = (state.targetX - state.x) * stiffness - state.vx * damping;
        const ay = (state.targetY - state.y) * stiffness - state.vy * damping;
        state.vx += ax * stepDt;
        state.vy += ay * stepDt;
        state.x += state.vx * stepDt;
        state.y += state.vy * stepDt;

        const speed = Math.hypot(state.vx, state.vy);
        const stretch = Math.min(0.18, speed / 2800);
        state.scaleX = 1 + stretch;
        state.scaleY = 1 - stretch * 0.5;
        const targetRot = Math.max(-22, Math.min(22, state.vx * 0.015));
        state.rot += (targetRot - state.rot) * 14 * stepDt;

        if (Math.hypot(state.targetX - state.x, state.targetY - state.y) < 1.2 && speed < 15) {
          state.x = state.targetX;
          state.y = state.targetY;
          state.vx = 0;
          state.vy = 0;
          finishArrival();
        }
      } else if (state.mode === "bezier") {
        state.bezT = Math.min(1, state.bezT + stepDt / state.bezDur);
        const e = easeInOutCubic(state.bezT);
        const pt = evalCubic(state.bezP0, state.bezP1, state.bezP2, state.bezP3, e);
        const dv = evalCubicDeriv(state.bezP0, state.bezP1, state.bezP2, state.bezP3, e);
        const speed = Math.hypot(dv.x, dv.y) / state.bezDur;
        state.x = pt.x;
        state.y = pt.y;
        const stretch = Math.min(0.22, speed / 4200);
        state.scaleX = 1 + stretch;
        state.scaleY = 1 - stretch * 0.45;
        const tangentTilt = Math.max(-28, Math.min(28, (dv.x / (Math.hypot(dv.x, dv.y) || 1)) * 20));
        state.rot += (tangentTilt - state.rot) * 16 * stepDt;

        if (state.bezT >= 1) {
          state.x = state.targetX;
          state.y = state.targetY;
          finishArrival();
        }
      } else {
        // Subtle idle thinking wiggle after arriving
        if (state.wiggleElapsed < WIGGLE_DURATION) {
          state.wiggleElapsed += stepDt;
          const decay = Math.max(0, 1 - state.wiggleElapsed / WIGGLE_DURATION);
          state.rot = Math.sin((state.wiggleElapsed / WIGGLE_PERIOD) * Math.PI * 2) * WIGGLE_DEG * decay;
        } else {
          state.rot *= 0.88;
        }
        state.scaleX += (1 - state.scaleX) * 18 * stepDt;
        state.scaleY += (1 - state.scaleY) * 18 * stepDt;
      }
    }

    renderTransform();
    rafId = requestAnimationFrame(tick);
  }

  function ensureLoop() {
    if (!rafId) {
      state.lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  window.__oneactCursor = {
    moveTo(x, y, { animate = true, click = false } = {}) {
      ensureOverlay();
      state.visible = true;
      cursorEl.classList.add("visible");
      state.moveSeq++;
      state.targetX = Number(x);
      state.targetY = Number(y);

      if (!animate) {
        state.x = state.targetX;
        state.y = state.targetY;
        state.vx = 0;
        state.vy = 0;
        state.mode = "idle";
        renderTransform();
        return Promise.resolve(state.moveSeq);
      }

      const dist = Math.hypot(state.targetX - state.x, state.targetY - state.y);
      if (dist <= SCOOT_THRESHOLD) {
        state.mode = "scoot";
      } else {
        const bez = pickBestBezier(state.x, state.y, state.targetX, state.targetY);
        state.bezP0 = bez.p0;
        state.bezP1 = bez.p1;
        state.bezP2 = bez.p2;
        state.bezP3 = bez.p3;
        state.bezT = 0;
        state.bezDur = Math.min(0.62, Math.max(0.28, dist / 1400));
        state.mode = "bezier";
      }

      ensureLoop();

      return new Promise((resolve) => {
        const seq = state.moveSeq;
        const timer = setTimeout(() => {
          if (state.moveSeq === seq && state.resolveArrival) {
            state.x = state.targetX;
            state.y = state.targetY;
            finishArrival();
          }
        }, 1500);
        state.resolveArrival = (s) => {
          clearTimeout(timer);
          if (click) {
            state.scaleX = 0.82;
            state.scaleY = 0.82;
            renderTransform();
          }
          resolve(s);
        };
      });
    },
    pulseClick() {
      if (!cursorEl) return;
      state.scaleX = 0.78;
      state.scaleY = 0.78;
      renderTransform();
    },
    hide() {
      state.visible = false;
      state.mode = "idle";
      if (cursorEl) cursorEl.classList.remove("visible");
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
})();`;
