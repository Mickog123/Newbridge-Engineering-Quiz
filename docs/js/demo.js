/*
 * demo.js - demo mode: the real host screen, a real player phone ("You") and simulated colleagues,
 * all running in memory in this tab. Nothing is stored or shared. Used to preview and rehearse the quiz.
 */
(function (NB) {
  'use strict';
  const h = NB.h, P = NB.paths;

  NB.mountDemo = function (root) {
    let hostApp = null, playerApp = null, backend = null, ctx = null, autoTimer = null, destroyed = false;
    let fast = false, auto = false, phaseKey = '', phaseSince = Date.now(), skipping = false;

    const hostMount = h('div', { class: 'demo-screen-inner' });
    const phoneMount = h('div', { class: 'phone-screen' });
    const status = h('div', { class: 'demo-status muted small' });
    const cbFast = h('input', { type: 'checkbox', id: 'demo-fast', onchange: (e) => { fast = e.target.checked; if (hostApp) hostApp.setLimitOverride(fast ? 6 : null); } });
    const cbAuto = h('input', { type: 'checkbox', id: 'demo-auto', onchange: (e) => { auto = e.target.checked; phaseSince = Date.now(); } });
    const btnMore = h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => {
      if (ctx && ctx.bots) { const n = await ctx.bots.addBots(5); NB.toast(n + ' more simulated players joined'); }
    } }, '+ 5 players');
    const btnSkip = h('button', { class: 'btn btn-accent', type: 'button', onclick: skipToFinal }, '⏭ Skip to final results');
    const btnRestart = h('button', { class: 'btn btn-ghost', type: 'button', onclick: restart }, '↺ Restart demo');

    const el = h('div', { class: 'demo' },
      h('div', { class: 'demo-banner' }, h('b', null, 'DEMO MODE'), h('span', null, 'Simulated players only · nothing is saved, shared or sent anywhere · this is not the live game'),
        window.NB_ENTRY === 'demo' ? null : h('a', { class: 'btn btn-ghost btn-sm', href: '#/' }, 'Exit demo')),
      h('div', { class: 'demo-grid' },
        h('section', { class: 'demo-col' }, h('div', { class: 'demo-label' }, '🖥 HOST SCREEN (meeting-room display)'), h('div', { class: 'demo-screen' }, hostMount)),
        h('section', { class: 'demo-side' },
          h('div', { class: 'demo-label' }, '📱 YOUR PHONE (you are player "You")'), h('div', { class: 'phone' }, phoneMount),
          h('div', { class: 'demo-panel' },
            h('h3', null, 'Demo controls'),
            h('label', { class: 'check' }, cbFast, ' Fast timers (6 s per question)'),
            h('label', { class: 'check' }, cbAuto, ' Auto-play (host advances by itself)'),
            h('div', { class: 'demo-btns' }, btnMore, btnSkip, btnRestart),
            h('p', { class: 'muted small' }, 'Use the host buttons (or SPACE) to step through manually. Answer on the phone to see your own points.'),
            status))));
    root.appendChild(el);

    function start() {
      backend = NB.createDemoBackend();
      phaseKey = ''; skipping = false;
      hostApp = NB.createHostApp({
        root: hostMount, backend, createNow: true, allowBots: false, fullscreenEl: hostMount.parentElement,
        limitOverrideSec: fast ? 6 : null,
        onGame: async (c) => {
          ctx = c;
          const bots = NB.createBots({ db: c.db, code: c.code, quiz: c.quiz, accuracy: 0.65 });
          ctx.bots = bots;
          await bots.addBots(14);
          const you = NB.createPlayerApi({ db: c.db, uid: 'demo-you' });
          await you.join(c.code, 'You');
          backend.session.save({ code: c.code, name: 'You' });
          playerApp = NB.createPlayerApp({ root: phoneMount, backend, initialCode: c.code });
        },
      });
      clearInterval(autoTimer);
      autoTimer = setInterval(autoTick, 700);
    }

    function stop() {
      clearInterval(autoTimer);
      if (ctx && ctx.bots) ctx.bots.stop();
      if (playerApp) playerApp.destroy();
      if (hostApp) hostApp.destroy();
      hostApp = playerApp = ctx = null;
      NB.clear(hostMount); NB.clear(phoneMount);
    }
    function restart() { stop(); start(); }

    function autoTick() {
      if (destroyed || !hostApp) return;
      const s = hostApp.state;
      if (!s || !s.game) return;
      const g = s.game;
      status.textContent = 'Simulated players: ' + s.players.length + ' · phase: ' + g.phase + (g.qIndex >= 0 ? ' · question ' + (g.qIndex + 1) + '/' + g.totalQuestions : '');
      const key = g.phase + ':' + g.qIndex + ':' + g.finalStep + ':' + g.paused;
      if (key !== phaseKey) { phaseKey = key; phaseSince = Date.now(); }
      if (!auto || skipping || g.paused) return;
      const since = Date.now() - phaseSince;
      const wait = { lobby: 1800, roundIntro: 2400, reveal: 4500, board: 7000, final: 3500 }[g.phase];
      if (wait && since > wait && !(g.phase === 'lobby' && s.players.length < 2)) {
        phaseSince = Date.now();
        hostApp.api.advance().catch(() => {});
      }
    }

    async function skipToFinal() {
      if (skipping || !hostApp || !ctx) return;
      skipping = true; btnSkip.disabled = true;
      try {
        const api = hostApp.api, db = ctx.db;
        for (let i = 0; i < 200; i++) {
          const g = await db.get(P.game(ctx.code));
          if (!g || g.phase === 'final') break;
          if (g.phase === 'question') { await ctx.bots.answerNow(g, ['demo-you']); await api.reveal(); }
          else await api.advance();
          await NB.sleep(15);
        }
        NB.toast('Jumped to the final results. Use the host button to reveal the podium.');
      } catch (e) { console.error(e); NB.toast('Skip failed: ' + e.message, 'bad'); }
      skipping = false; btnSkip.disabled = false;
    }

    start();
    return { destroy() { destroyed = true; stop(); el.remove(); } };
  };
})((window.NB = window.NB || {}));
