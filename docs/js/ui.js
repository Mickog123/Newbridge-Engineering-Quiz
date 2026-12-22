/* ui.js - tiny DOM helpers shared by every screen. No framework. User text is only ever inserted as text nodes. */
(function (NB) {
  'use strict';

  NB.LETTERS = ['A', 'B', 'C', 'D'];
  NB.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function applyProps(el, props) {
    for (const k in props || {}) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.setAttribute('class', v); // works for HTML and SVG elements
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  function append(el, kids) {
    for (const c of kids) {
      if (c == null || c === false) continue;
      if (Array.isArray(c)) append(el, c);
      else if (c instanceof Node) el.appendChild(c);
      else el.appendChild(document.createTextNode(String(c)));
    }
  }
  const h = (NB.h = function (tag, props, ...kids) {
    const el = document.createElement(tag);
    applyProps(el, props);
    append(el, kids);
    return el;
  });
  NB.svgEl = function (tag, props, ...kids) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    applyProps(el, props);
    append(el, kids);
    return el;
  };
  NB.clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  /** Brand mark: an arch bridge over water (original artwork). */
  NB.logoMark = function (size) {
    const s = NB.svgEl;
    const svg = s('svg', { viewBox: '0 0 64 64', width: size || 48, height: size || 48, class: 'logo-mark', 'aria-hidden': 'true' },
      s('defs', null,
        s('linearGradient', { id: 'nbg' + (size || 48), x1: '0', y1: '0', x2: '1', y2: '1' },
          s('stop', { offset: '0', 'stop-color': '#2b4bd6' }), s('stop', { offset: '1', 'stop-color': '#5b2fd0' }))),
      s('rect', { x: '2', y: '2', width: '60', height: '60', rx: '16', fill: 'url(#nbg' + (size || 48) + ')' }),
      s('path', { d: 'M9 40Q32 6 55 40', fill: 'none', stroke: '#ffc83d', 'stroke-width': '4.5', 'stroke-linecap': 'round' }),
      s('path', { d: 'M7 40H57', stroke: '#fff', 'stroke-width': '3.5', 'stroke-linecap': 'round' }),
      s('path', { d: 'M20 40V25M26 40V19M32 40V17M38 40V19M44 40V25', stroke: '#ffc83d', 'stroke-width': '2', 'stroke-linecap': 'round', opacity: '.9' }),
      s('path', { d: 'M9 49q4.5-4 9 0t9 0 9 0 9 0 9 0', fill: 'none', stroke: '#22d3ee', 'stroke-width': '3', 'stroke-linecap': 'round' }),
      s('path', { d: 'M13 56q4.5-4 9 0t9 0 9 0 9 0', fill: 'none', stroke: '#22d3ee', 'stroke-width': '2.2', 'stroke-linecap': 'round', opacity: '.55' }));
    return svg;
  };

  /** Mode ribbon: tells people whether this is DEMO, LOCAL or LIVE. */
  NB.ribbon = function (label, kind) {
    return h('div', { class: 'ribbon ribbon-' + kind, role: 'status' }, label);
  };

  NB.toast = function (msg, kind) {
    let box = document.querySelector('.toasts');
    if (!box) { box = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(box); }
    const t = h('div', { class: 'toast ' + (kind || '') }, msg);
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3200);
  };

  NB.confirm = function (o) {
    return new Promise((resolve) => {
      const done = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      const overlay = h('div', { class: 'modal-overlay', onclick: (e) => { if (e.target === overlay) done(false); } },
        h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
          h('h3', null, o.title), h('p', null, o.text),
          h('div', { class: 'modal-actions' },
            h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => done(false) }, o.cancel || 'Cancel'),
            h('button', { class: 'btn ' + (o.danger ? 'btn-danger' : 'btn-primary'), type: 'button', onclick: () => done(true) }, o.ok || 'OK'))));
      document.body.appendChild(overlay);
      document.addEventListener('keydown', onKey, true);
      overlay.querySelector('.btn-ghost').focus();
    });
  };

  NB.countUp = function (el, to, ms, from, prefix) {
    const start = performance.now(), a = from || 0, pre = prefix || '';
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { el.textContent = pre + NB.core.formatPoints(to); return; }
    // Safety net: animation frames pause in background tabs, so always land on the final value.
    setTimeout(() => { el.textContent = pre + NB.core.formatPoints(to); }, (ms || 800) + 150);
    (function tick(now) {
      const p = Math.min(1, (now - start) / (ms || 800));
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = pre + NB.core.formatPoints(Math.round(a + (to - a) * e));
      if (p < 1 && el.isConnected !== false) requestAnimationFrame(tick);
    })(start);
  };

  NB.copyText = async function (text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch (e) { /* fall through */ }
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  };

  /**
   * The host screen is designed on a 1600 x 900 canvas (all sizes in px). This scales that canvas to fill
   * `container` (a projector, a laptop, or the demo frame) while keeping the proportions.
   */
  NB.HOST_DESIGN_W = 1600;
  NB.HOST_DESIGN_H = 900;
  NB.fitHostRoot = function (el, container) {
    const apply = () => {
      const w = container.clientWidth, hgt = container.clientHeight;
      if (!w || !hgt) return;
      const k = Math.min(w / NB.HOST_DESIGN_W, hgt / NB.HOST_DESIGN_H);
      el.style.width = w / k + 'px';
      el.style.height = hgt / k + 'px';
      el.style.transform = 'scale(' + k + ')';
    };
    apply();
    if (window.ResizeObserver) { const ro = new ResizeObserver(apply); ro.observe(container); return () => ro.disconnect(); }
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  };

  /** Swaps one screen for another only when its key changes; otherwise just calls update(). */
  NB.createScreenHost = function (container) {
    let key = null, cur = null;
    return {
      show(k, factory, state) {
        if (key !== k) {
          if (cur && cur.destroy) cur.destroy();
          cur = factory(state);
          key = k;
          NB.clear(container).appendChild(cur.el);
          container.scrollTop = 0;
        }
        if (cur.update) cur.update(state);
      },
      destroy() { if (cur && cur.destroy) cur.destroy(); cur = null; key = null; NB.clear(container); },
    };
  };

  NB.mediaReduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  NB.fmtSec = (ms) => (ms / 1000).toFixed(1) + ' s';
})((window.NB = window.NB || {}));
