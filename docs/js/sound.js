/* sound.js - optional sound effects synthesised with the Web Audio API (no audio files). Mute state is remembered. */
(function (NB) {
  'use strict';
  let ctx = null;
  let muted = false;
  try { muted = localStorage.getItem('nb:muted') === '1'; } catch (e) { /* storage blocked */ }
  const listeners = new Set();

  function ac() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch (e) { return null; }
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  // Browsers only allow audio after a user gesture, so unlock on the first interaction.
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => { if (!muted) ac(); }, { once: false, passive: true }));

  function tone(freq, dur, o) {
    const c = ac();
    if (!c || muted) return;
    o = o || {};
    const t0 = c.currentTime + (o.when || 0);
    const osc = c.createOscillator(), gain = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    const peak = (o.gain == null ? 0.18 : o.gain);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }
  function noise(dur, o) {
    const c = ac();
    if (!c || muted) return;
    o = o || {};
    const t0 = c.currentTime + (o.when || 0);
    const buf = c.createBuffer(1, Math.max(1, Math.floor(c.sampleRate * dur)), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = c.createBufferSource(), gain = c.createGain(), filt = c.createBiquadFilter();
    filt.type = 'lowpass'; filt.frequency.value = o.freq || 600;
    gain.gain.value = o.gain == null ? 0.25 : o.gain;
    src.buffer = buf;
    src.connect(filt).connect(gain).connect(c.destination);
    src.start(t0);
  }

  const sounds = {
    tick: () => tone(1000, 0.05, { type: 'square', gain: 0.05 }),
    tickUrgent: () => tone(1400, 0.07, { type: 'square', gain: 0.08 }),
    lock: () => { tone(520, 0.08, { type: 'triangle' }); tone(780, 0.12, { type: 'triangle', when: 0.07 }); },
    join: () => { tone(660, 0.1, { type: 'sine', gain: 0.1 }); tone(990, 0.14, { type: 'sine', gain: 0.1, when: 0.08 }); },
    whoosh: () => { tone(220, 0.35, { type: 'sawtooth', to: 880, gain: 0.07 }); noise(0.3, { freq: 1500, gain: 0.08 }); },
    start: () => [392, 523, 659, 784].forEach((f, i) => tone(f, 0.18, { type: 'triangle', when: i * 0.09 })),
    reveal: () => { tone(300, 0.15, { type: 'triangle' }); tone(450, 0.25, { type: 'triangle', when: 0.1 }); },
    correct: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.2, { type: 'triangle', when: i * 0.08 })),
    wrong: () => { tone(220, 0.3, { type: 'sawtooth', to: 110, gain: 0.12 }); },
    timeup: () => { tone(180, 0.5, { type: 'square', to: 90, gain: 0.08 }); },
    board: () => [440, 554, 659].forEach((f, i) => tone(f, 0.16, { type: 'sine', when: i * 0.07, gain: 0.12 })),
    drum: () => { for (let i = 0; i < 14; i++) noise(0.09, { when: i * 0.11, freq: 300 + i * 25, gain: 0.12 + i * 0.01 }); },
    pop: () => { tone(500, 0.12, { type: 'triangle', to: 900 }); },
    fanfare: () => {
      const seq = [[523, 0], [523, 0.14], [523, 0.28], [659, 0.42], [784, 0.7], [1047, 1.0], [988, 1.35], [1047, 1.6]];
      seq.forEach(([f, w]) => tone(f, 0.32, { type: 'square', gain: 0.1, when: w }));
      [262, 330, 392].forEach((f, i) => tone(f, 1.2, { type: 'triangle', gain: 0.1, when: 1.0 + i * 0.01 }));
    },
  };

  NB.sound = {
    get muted() { return muted; },
    play(name) { try { if (sounds[name]) sounds[name](); } catch (e) { /* audio is optional */ } },
    setMuted(m) {
      muted = !!m;
      try { localStorage.setItem('nb:muted', muted ? '1' : '0'); } catch (e) { /* ignore */ }
      listeners.forEach((f) => f(muted));
    },
    toggle() { NB.sound.setMuted(!muted); if (!muted) NB.sound.play('pop'); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** A ready-made mute button that stays in sync everywhere. */
    button() {
      const b = NB.h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Toggle sound', onclick: () => NB.sound.toggle() });
      const paint = () => { b.textContent = muted ? '🔇' : '🔊'; b.title = muted ? 'Sound is off. Click to turn on' : 'Sound is on. Click to mute'; b.setAttribute('aria-pressed', String(muted)); };
      paint();
      NB.sound.onChange(paint);
      return b;
    },
  };
})((window.NB = window.NB || {}));
