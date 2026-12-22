/*
 * views-player.js - the phone / laptop experience for players.
 * NB.createPlayerApp({root, backend, initialCode}) mounts everything inside `root`.
 */
(function (NB) {
  'use strict';
  const h = NB.h, core = NB.core, L = NB.LETTERS;

  NB.createPlayerApp = function (opts) {
    const root = opts.root, backend = opts.backend, db = backend.db;
    let uid = null, playerApi = null, client = null, unsubClient = null, hbTimer = null, code = null, destroyed = false;
    let latest = null, confettiDone = {}, lastSound = {};

    const ribbon = backend.kind === 'demo' ? NB.ribbon('DEMO MODE · simulated game', 'demo')
      : backend.kind === 'local' ? NB.ribbon('LOCAL MODE · this browser only', 'local') : null;
    const scorePill = h('div', { class: 'p-score' }, h('span', { class: 'p-score-label' }, 'SCORE'), h('b', { class: 'p-score-val' }, '0'));
    const nameEl = h('div', { class: 'p-name' });
    const top = h('header', { class: 'p-top', hidden: true },
      h('div', { class: 'p-brand' }, NB.logoMark(30), h('span', null, 'NEWBRIDGE')),
      nameEl, scorePill, NB.sound.button());
    const offline = h('div', { class: 'p-offline', hidden: true }, 'Connection lost. Reconnecting…');
    const main = h('main', { class: 'p-main' });
    const paused = h('div', { class: 'p-paused', hidden: true }, h('div', { class: 'p-paused-card' }, h('div', { class: 'p-paused-icon' }, '⏸'), h('h2', null, 'Quiz paused'), h('p', null, 'Hang tight. The host will resume shortly.')));
    const shell = h('div', { class: 'p-shell' }, ribbon, top, offline, main, paused);
    root.appendChild(shell);
    const screens = NB.createScreenHost(main);
    let lastScore = 0;

    /* ------------------------------------------------------------------ boot */
    (async function boot() {
      try {
        uid = await backend.playerUid();
        playerApi = backend.engine.createPlayerApi({ db, uid });
        const saved = backend.session.load();
        if (saved && saved.code) {
          const r = await playerApi.resume(saved.code);
          if (r) { startGame(r.code); return; }
          backend.session.clear();
        }
        showWelcome(opts.initialCode ? { code: opts.initialCode } : {});
      } catch (e) {
        console.error(e);
        showFatal(e);
      }
    })();

    function showFatal(e) {
      screens.show('fatal', () => ({ el: h('div', { class: 'p-center' }, h('h2', null, 'Something went wrong'), h('p', { class: 'muted' }, String(e && e.message || e))) }));
    }

    /* --------------------------------------------------------------- welcome */
    function showWelcome(pre) {
      stopGame();
      top.hidden = true; paused.hidden = true;
      screens.show('welcome:' + Math.random(), () => WelcomeScreen(pre || {}));
    }

    function WelcomeScreen(pre) {
      const nameInput = h('input', { class: 'input', id: 'nb-name', type: 'text', placeholder: 'Your username', maxlength: String(core.NAME_MAX),
        autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false', 'aria-label': 'Username', value: pre.name || '' });
      const codeInput = pre.code ? null : h('input', { class: 'input code-input', id: 'nb-code', type: 'text', placeholder: 'GAME CODE', maxlength: '6',
        autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Game code' });
      const err = h('div', { class: 'form-error', role: 'alert' });
      const btn = h('button', { class: 'btn btn-primary btn-xl', type: 'submit' }, 'JOIN');
      const form = h('form', { class: 'welcome-form', onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        btn.disabled = true; btn.textContent = 'JOINING…';
        try {
          const r = await playerApi.join(pre.code || codeInput.value, nameInput.value);
          backend.session.save({ code: r.code, name: r.player.name });
          NB.sound.play('join');
          startGame(r.code);
        } catch (ex) {
          err.textContent = ex.message || 'Could not join. Please try again.';
          btn.disabled = false; btn.textContent = 'JOIN';
          nameInput.focus();
        }
      } },
      pre.code ? h('div', { class: 'join-code-chip' }, 'Game ', h('b', null, core.cleanCode(pre.code))) : codeInput,
      nameInput, err, btn);
      const online = backend.kind === 'supabase';
      const demoLink = online ? null : h('a', { href: '#/demo' }, 'Demo mode');
      const hostLink = h('a', { href: online ? 'host.html' : '#/host' }, 'Host dashboard');
      const el = h('div', { class: 'p-welcome' },
        h('div', { class: 'welcome-hero' },
          NB.logoMark(84),
          h('h1', { class: 'title' }, h('span', { class: 'title-a' }, 'NEWBRIDGE'), ' ', h('span', { class: 'title-b' }, 'ENGINEERING QUIZ')),
          h('p', { class: 'subtitle' }, 'Five Rounds. One Champion.')),
        form,
        h('footer', { class: 'welcome-foot' }, hostLink, online ? null : h('span', null, '·'), demoLink));
      setTimeout(() => { if (!destroyed && !('ontouchstart' in window)) (codeInput && !pre.code ? codeInput : nameInput).focus(); }, 50);
      return { el };
    }

    /* ------------------------------------------------------------------ game */
    function startGame(c) {
      stopGame();
      code = c;
      top.hidden = false;
      confettiDone = {}; lastSound = {};
      client = backend.engine.createClient({ db, code, role: 'player', uid });
      unsubClient = client.subscribe(render);
      // online mode only: estimate the server clock offset so the countdown matches the server's deadline
      if (backend.syncClock) backend.syncClock(code);
      let n = 0;
      const beat = () => { playerApi.heartbeat(code).catch(() => {}); if (backend.syncClock && ++n % 4 === 0) backend.syncClock(code); };
      beat();
      hbTimer = setInterval(beat, 15000);
    }
    function stopGame() {
      if (unsubClient) unsubClient();
      if (client) client.destroy();
      if (hbTimer) clearInterval(hbTimer);
      client = null; unsubClient = null; hbTimer = null; code = null;
    }

    function render(state) {
      if (destroyed) return;
      latest = state;
      offline.hidden = state.online;
      if (state.status === 'missing') {
        screens.show('missing', () => ({ el: h('div', { class: 'p-center' }, h('div', { class: 'big-emoji' }, '🔍'), h('h2', null, 'Game not found'),
          h('p', { class: 'muted' }, 'This game no longer exists. Check the code or ask the host for a new link.'),
          h('button', { class: 'btn btn-primary', onclick: () => { backend.session.clear(); showWelcome({}); } }, 'Back')) }), state);
        return;
      }
      const g = state.game;
      if (!g) { screens.show('connecting', () => ({ el: h('div', { class: 'p-center' }, h('div', { class: 'spinner' }), h('p', { class: 'muted' }, 'Connecting…')) }), state); return; }
      if (state.meLoaded && !state.me) {
        screens.show('removed', () => ({ el: h('div', { class: 'p-center' }, h('div', { class: 'big-emoji' }, '👋'), h('h2', null, 'You are not in this game'),
          h('p', { class: 'muted' }, 'The host may have removed you. You can rejoin with a new username.'),
          h('button', { class: 'btn btn-primary', onclick: () => { const c = code; backend.session.clear(); showWelcome({ code: c }); } }, 'Rejoin')) }), state);
        return;
      }
      if (!state.me) return; // waiting for our own player record
      nameEl.textContent = state.me.name;
      const total = state.myScore ? state.myScore.total : 0;
      if (total !== lastScore) { NB.countUp(scorePill.querySelector('.p-score-val'), total, 700, lastScore); lastScore = total; }
      paused.hidden = !(g.paused && g.phase !== 'question');

      const q = g.question;
      switch (g.phase) {
        case 'lobby': screens.show('lobby', LobbyScreen, state); break;
        case 'roundIntro': screens.show('intro:' + g.roundIndex, IntroScreen, state); break;
        case 'question': screens.show('q:' + g.qIndex, QuestionScreen, state); break;
        case 'reveal': screens.show('reveal:' + g.qIndex, RevealScreen, state); break;
        case 'board': screens.show('board:' + g.boardId, BoardScreen, state); break;
        case 'final': screens.show('final', FinalScreen, state); break;
        case 'ended': screens.show('ended', EndedScreen, state); break;
        default: break;
      }
      void q;
    }

    /* ----------------------------------------------------------------- lobby */
    function LobbyScreen() {
      const count = h('b', { class: 'count-num' }, '0');
      const chips = h('div', { class: 'chips' });
      const nodes = new Map();
      const el = h('div', { class: 'p-lobby' },
        h('div', { class: 'tick-badge' }, '✓'),
        h('h2', { class: 'lobby-title' }, "You're in!"),
        h('p', { class: 'lobby-sub' }, 'Waiting for the host to start the quiz'),
        h('div', { class: 'dots' }, h('i'), h('i'), h('i')),
        h('div', { class: 'player-count' }, count, ' ', h('span', null, 'players joined')),
        chips);
      return {
        el,
        update(state) {
          count.textContent = String(state.players.length);
          const ids = new Set(state.players.map((p) => p.uid));
          state.players.forEach((p) => {
            if (!nodes.has(p.uid)) {
              const c = h('span', { class: 'chip' + (p.uid === state.uid ? ' me' : '') }, p.name);
              nodes.set(p.uid, c); chips.appendChild(c);
            }
          });
          nodes.forEach((n, k) => { if (!ids.has(k)) { n.remove(); nodes.delete(k); } });
        },
      };
    }

    /* ----------------------------------------------------------------- intro */
    function IntroScreen(state) {
      const g = state.game, r = g.rounds[g.roundIndex];
      NB.sound.play('whoosh');
      return { el: h('div', { class: 'p-intro' },
        h('div', { class: 'intro-icon' }, r.icon),
        h('div', { class: 'intro-kicker' }, 'ROUND ' + (r.index + 1) + ' OF ' + g.rounds.length),
        h('h2', { class: 'intro-name' }, r.name),
        h('p', { class: 'intro-tag' }, r.tagline),
        r.multiplier > 1 ? h('div', { class: 'double-badge' }, '⚡ DOUBLE POINTS ×' + r.multiplier) : null,
        h('p', { class: 'muted' }, 'Get ready…')) };
    }

    /* -------------------------------------------------------------- question */
    function QuestionScreen(state) {
      const g = state.game, q = g.question;
      let pending = null, msg = '', expiredFlag = false, raf = 0, lastTick = -1, alive = true;
      const deadline = () => g.startedAt + g.limitSec * 1000;
      const remaining = () => deadline() - latest.serverNow();
      NB.sound.play('whoosh');

      const fill = h('div', { class: 'p-timer-fill' });
      const num = h('span', { class: 'p-timer-num' }, String(g.limitSec));
      const banner = h('div', { class: 'p-banner', role: 'status', 'aria-live': 'polite' });
      const buttons = q.options.map((t, i) => h('button', { class: 'p-ans a' + i, type: 'button', onclick: () => choose(i) },
        h('span', { class: 'p-ans-letter' }, L[i]), h('span', { class: 'p-ans-text' }, t)));
      const img = q.image ? h('div', { class: 'p-qimg' }, h('img', { src: q.image, alt: q.imageAlt || 'Logo', draggable: 'false' })) : null;
      const el = h('div', { class: 'p-question' },
        h('div', { class: 'p-qmeta' },
          h('span', { class: 'pill' }, 'Q' + (q.index + 1) + ' / ' + q.total),
          h('span', { class: 'pill pill-round' }, q.roundName),
          q.multiplier > 1 ? h('span', { class: 'pill pill-double' }, '×' + q.multiplier) : null),
        h('div', { class: 'p-timer' }, h('div', { class: 'p-timer-track' }, fill), num),
        h('h2', { class: 'p-qtext' }, q.text),
        img,
        h('div', { class: 'p-answers' }, buttons),
        banner);

      const locked = () => (latest && latest.myAnswer ? latest.myAnswer.choice : pending);
      const expired = () => remaining() <= 0;

      async function choose(i) {
        if (locked() != null || expired()) return;
        pending = i; msg = ''; paint();
        NB.sound.play('lock');
        try {
          await playerApi.submitAnswer(code, q.index, i);
        } catch (e) {
          if (e.code === 'already-answered') { /* the first answer stands */ }
          else if (e.code === 'time-up' || e.code === 'not-open') { pending = null; msg = e.message; }
          else { pending = null; msg = 'Could not send your answer. Check your connection and tap again.'; }
        }
        paint();
      }

      function paint() {
        const c = locked(), ex = expired();
        buttons.forEach((b, i) => {
          b.classList.toggle('chosen', c === i);
          b.classList.toggle('faded', c != null && c !== i);
          b.disabled = c != null || ex;
          b.setAttribute('aria-pressed', c === i ? 'true' : 'false');
        });
        banner.className = 'p-banner';
        if (c != null) { banner.classList.add('locked'); banner.textContent = '🔒 Answer Locked In'; }
        else if (msg) { banner.classList.add('warn'); banner.textContent = msg; }
        else if (ex) { banner.classList.add('warn'); banner.textContent = "⏱ Time's up!"; }
        else { banner.textContent = 'Tap an answer'; }
        if (c != null && ex) banner.textContent = '🔒 Answer Locked In · waiting for results';
      }

      (function loop() {
        if (!alive) return;
        const rem = remaining(), total = g.limitSec * 1000;
        const pct = Math.max(0, Math.min(1, rem / total));
        fill.style.transform = 'scaleX(' + pct + ')';
        fill.classList.toggle('low', rem < 5000);
        const secs = Math.max(0, Math.ceil(rem / 1000));
        num.textContent = String(secs);
        if (secs !== lastTick) {
          if (secs > 0 && secs <= 5 && locked() == null) NB.sound.play('tickUrgent');
          lastTick = secs;
        }
        if (rem <= 0 && !expiredFlag) { expiredFlag = true; paint(); if (locked() == null) NB.sound.play('timeup'); }
        raf = requestAnimationFrame(loop);
      })();
      paint();
      return { el, update() { paint(); }, destroy() { alive = false; cancelAnimationFrame(raf); } };
    }

    /* ---------------------------------------------------------------- reveal */
    function RevealScreen(state) {
      const body = h('div', { class: 'p-reveal' });
      let sig = '';
      return {
        el: body,
        update(s) {
          const g = s.game, q = g.question, mine = s.myAnswer, pts = s.myScore && s.myScore.points ? s.myScore.points[g.qIndex] : null;
          const next = [g.correct, mine && mine.choice, pts, s.myScore && s.myScore.total].join('|');
          if (next === sig) return;
          const first = sig === '';
          sig = next;
          const correct = mine && mine.choice === g.correct;
          const status = !mine ? 'none' : correct ? 'right' : 'wrong';
          NB.clear(body);
          const pointsEl = h('div', { class: 'reveal-points' }, pts == null ? '…' : '+0');
          const mult = q.multiplier || 1;
          const raw = pts != null ? pts / mult : 0;
          const bonus = correct ? Math.max(0, raw - core.BASE_POINTS) : 0;
          body.appendChild(h('div', { class: 'reveal-card ' + status },
            h('div', { class: 'reveal-icon' }, status === 'right' ? '✓' : status === 'wrong' ? '✗' : '⏱'),
            h('h2', { class: 'reveal-title' }, status === 'right' ? 'Correct!' : status === 'wrong' ? 'Not quite' : 'No answer'),
            pointsEl,
            correct && pts != null ? h('div', { class: 'reveal-break' }, core.BASE_POINTS + ' base + ' + bonus + ' speed bonus' + (mult > 1 ? ' × ' + mult + ' (double points)' : '')) : null,
            status === 'none' ? h('div', { class: 'reveal-break' }, 'Answer faster next time to earn points.') : null,
            status === 'wrong' ? h('div', { class: 'reveal-break' }, 'You chose ' + L[mine.choice] + ': ' + q.options[mine.choice]) : null));
          body.appendChild(h('div', { class: 'reveal-answer' },
            h('div', { class: 'reveal-answer-label' }, 'CORRECT ANSWER'),
            h('div', { class: 'reveal-answer-text' }, h('span', { class: 'p-ans-letter a' + g.correct }, L[g.correct]), ' ', q.options[g.correct])));
          if (g.fact) body.appendChild(h('p', { class: 'reveal-fact' }, '💡 ' + g.fact));
          body.appendChild(h('div', { class: 'reveal-total' }, 'Your total ', h('b', null, core.formatPoints(s.myScore ? s.myScore.total : 0)), ' pts'));
          body.appendChild(h('p', { class: 'muted small' }, 'Waiting for the host…'));
          if (pts != null) {
            if (first || lastSound['r' + g.qIndex] !== status) {
              lastSound['r' + g.qIndex] = status;
              NB.sound.play(status === 'right' ? 'correct' : status === 'wrong' ? 'wrong' : 'timeup');
            }
            if (pts > 0) { pointsEl.classList.add('plus'); NB.countUp(pointsEl, pts, 900, 0, '+'); }
            else pointsEl.textContent = '0 pts';
          }
        },
      };
    }

    /* ----------------------------------------------------------------- board */
    function moveChip(d) {
      if (d == null) return h('span', { class: 'move none' }, '–');
      if (d > 0) return h('span', { class: 'move up' }, '▲ ' + d);
      if (d < 0) return h('span', { class: 'move down' }, '▼ ' + Math.abs(d));
      return h('span', { class: 'move same' }, '–');
    }

    function BoardScreen(state) {
      const body = h('div', { class: 'p-board' });
      let sig = '';
      NB.sound.play('board');
      return {
        el: body,
        update(s) {
          const g = s.game, b = s.boards[g.boardId];
          const next = b ? JSON.stringify(b.rows.length) + b.id + (s.me ? s.me.uid : '') : 'none';
          if (next === sig) return;
          sig = next;
          NB.clear(body);
          const round = g.rounds[b ? b.round : g.roundIndex];
          body.appendChild(h('div', { class: 'board-kicker' }, 'AFTER ROUND ' + (round.index + 1)));
          body.appendChild(h('h2', { class: 'board-title' }, round.name));
          if (!b) { body.appendChild(h('div', { class: 'spinner' })); return; }
          const me = b.rows.find((r) => r.uid === s.uid);
          if (me) body.appendChild(h('div', { class: 'my-rank' }, h('span', null, 'YOU ARE'), h('b', null, core.ordinal(me.rank)), moveChip(me.delta)));
          const rows = b.rows.slice(0, 5);
          const list = h('ol', { class: 'p-lb' });
          rows.forEach((r) => list.appendChild(boardRow(r, s.uid)));
          if (me && me.rank > 5) {
            list.appendChild(h('li', { class: 'p-lb-gap' }, '⋮'));
            list.appendChild(boardRow(me, s.uid));
          }
          body.appendChild(list);
          body.appendChild(h('p', { class: 'muted small' }, 'Next round starting soon…'));
        },
      };
    }
    function boardRow(r, myUid) {
      return h('li', { class: 'p-lb-row' + (r.rank <= 3 ? ' top top' + r.rank : '') + (r.uid === myUid ? ' me' : '') },
        h('span', { class: 'p-lb-rank' }, String(r.rank)), h('span', { class: 'p-lb-name' }, r.name), moveChip(r.delta), h('span', { class: 'p-lb-score' }, core.formatPoints(r.total)));
    }

    /* ----------------------------------------------------------------- final */
    function FinalScreen(state) {
      const body = h('div', { class: 'p-final' });
      let sig = '';
      return {
        el: body,
        update(s) {
          const g = s.game, podium = g.podium || [], fb = s.boards.final;
          const done = g.finalSteps > 0 && g.finalStep >= g.finalSteps;
          const next = [g.finalStep, podium.length, !!fb].join('|');
          if (next === sig) return;
          const prevSteps = sig === '' ? 0 : Number(sig.split('|')[0]);
          sig = next;
          NB.clear(body);
          body.appendChild(h('div', { class: 'final-kicker' }, done ? 'NEWBRIDGE QUIZ CHAMPION' : 'FINAL RESULTS'));
          if (g.finalSteps === 0) { body.appendChild(h('p', { class: 'muted' }, 'No players took part.')); return; }
          if (!done) {
            body.appendChild(h('div', { class: 'big-emoji pulse' }, '🥁'));
            body.appendChild(h('p', { class: 'muted' }, podium.length ? 'Look at the big screen!' : 'The podium is about to be revealed on the big screen…'));
          }
          const wrap = h('ol', { class: 'p-podium' });
          podium.slice().sort((a, b) => b.place - a.place).forEach((p) => {
            wrap.appendChild(h('li', { class: 'p-pod p' + p.place + (p.uid === s.uid ? ' me' : '') },
              h('span', { class: 'p-pod-medal' }, p.place === 1 ? '🥇' : p.place === 2 ? '🥈' : '🥉'),
              h('span', { class: 'p-pod-name' }, p.name), h('span', { class: 'p-pod-score' }, core.formatPoints(p.total))));
          });
          body.appendChild(wrap);
          if (done) {
            const winner = podium.find((p) => p.place === 1);
            if (winner) body.appendChild(h('div', { class: 'champion-banner' }, '👑 ', h('b', null, winner.name)));
            const mine = fb && fb.rows.find((r) => r.uid === s.uid);
            if (mine) body.appendChild(h('div', { class: 'my-final' }, 'You finished ', h('b', null, core.ordinal(mine.rank)), ' of ' + fb.rows.length + ' with ', h('b', null, core.formatPoints(mine.total)), ' points'));
            body.appendChild(h('p', { class: 'muted' }, 'Thanks for playing!'));
            if (!confettiDone.final) {
              confettiDone.final = true;
              NB.sound.play('fanfare');
              NB.confetti.launch({ parent: shell, count: winner && winner.uid === s.uid ? 320 : 140 });
            }
          } else if (podium.length > prevSteps) NB.sound.play('pop');
        },
      };
    }

    /* ----------------------------------------------------------------- ended */
    function EndedScreen(state) {
      const g = state.game;
      const err = h('div', { class: 'form-error' });
      const el = h('div', { class: 'p-center' }, h('div', { class: 'big-emoji' }, '🏁'), h('h2', null, 'This game has ended'),
        g.nextCode ? h('p', { class: 'muted' }, 'The host has started a new game.') : h('p', { class: 'muted' }, 'Thanks for playing!'),
        g.nextCode ? h('button', { class: 'btn btn-primary btn-xl', onclick: async (e) => {
          e.target.disabled = true; err.textContent = '';
          try {
            const r = await playerApi.join(g.nextCode, state.me.name);
            backend.session.save({ code: r.code, name: r.player.name });
            startGame(r.code);
          } catch (ex) { err.textContent = ex.message; e.target.disabled = false; }
        } }, 'JOIN THE NEW GAME') : null,
        err,
        h('button', { class: 'btn btn-ghost', onclick: () => { backend.session.clear(); showWelcome({}); } }, 'Leave'));
      return { el };
    }

    return {
      destroy() { destroyed = true; stopGame(); screens.destroy(); shell.remove(); },
      get state() { return latest; },
    };
  };
})((window.NB = window.NB || {}));
