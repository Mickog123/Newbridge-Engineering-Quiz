/* confetti.js - canvas confetti, no libraries. */
(function (NB) {
  'use strict';
  const COLORS = ['#ffc83d', '#1de9a0', '#ff4f7b', '#3d8bff', '#9b6bff', '#22d3ee', '#ffffff'];

  function launch(opts) {
    opts = opts || {};
    const reduced = NB.mediaReduced && NB.mediaReduced();
    const canvas = document.createElement('canvas');
    canvas.className = 'confetti-canvas';
    const parent = opts.parent || document.body;
    parent.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    let W = 0, H = 0, dpr = Math.min(2, window.devicePixelRatio || 1);
    const resize = () => {
      // clientWidth/Height ignore CSS transforms, which the scaled host screen relies on
      W = parent === document.body ? window.innerWidth : parent.clientWidth;
      H = parent === document.body ? window.innerHeight : parent.clientHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const count = Math.round((opts.count || 220) * (reduced ? 0.25 : 1));
    const duration = opts.duration || 5000;
    const parts = [];
    function spawn(n, fromX, angleMin, angleMax, power) {
      for (let i = 0; i < n; i++) {
        const a = (angleMin + Math.random() * (angleMax - angleMin)) * Math.PI / 180;
        const v = power * (0.55 + Math.random() * 0.6);
        parts.push({
          x: fromX * W, y: H * (opts.originY == null ? 1.02 : opts.originY),
          vx: Math.cos(a) * v, vy: -Math.sin(a) * v,
          w: 6 + Math.random() * 8, h: 8 + Math.random() * 12,
          rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4,
          color: COLORS[Math.floor(Math.random() * COLORS.length)],
          tilt: Math.random() * 6.28, shape: Math.random() < 0.25 ? 'circle' : 'rect', life: 0,
        });
      }
    }
    // two cannons from the bottom corners, then a gentle rain from the top
    spawn(count / 2, 0.05, 55, 80, H * 0.03);
    spawn(count / 2, 0.95, 100, 125, H * 0.03);
    const start = performance.now();
    let rainAt = 0;
    (function frame(now) {
      const t = now - start;
      ctx.clearRect(0, 0, W, H);
      if (!reduced && t < duration * 0.6 && now - rainAt > 120) {
        rainAt = now;
        for (let i = 0; i < 6; i++) {
          parts.push({ x: Math.random() * W, y: -20, vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 3, w: 6 + Math.random() * 8, h: 8 + Math.random() * 12,
            rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3, color: COLORS[Math.floor(Math.random() * COLORS.length)], tilt: Math.random() * 6.28, shape: 'rect', life: 0 });
        }
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.vy += 0.22; p.vx *= 0.992; p.vy *= 0.992;
        p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.tilt += 0.12; p.life++;
        if (p.y > H + 30) { parts.splice(i, 1); continue; }
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = Math.min(1, (duration - t) / 800 + 0.2);
        const sq = Math.abs(Math.cos(p.tilt));
        if (p.shape === 'circle') { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, 6.28); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 2 * sq, p.w, p.h * sq);
        ctx.restore();
      }
      if (t < duration + 2500 && (parts.length || t < duration) && canvas.isConnected) requestAnimationFrame(frame);
      else canvas.remove();
    })(start);
    return () => canvas.remove();
  }

  NB.confetti = { launch, burst: launch };
})((window.NB = window.NB || {}));
