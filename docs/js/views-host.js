/*
 * views-host.js - host dashboard and big-screen presenter view.
 * NB.createHostApp({root, backend, createNow, onGame, fullscreenEl}) mounts everything inside `root`.
 * All sizes inside are in `em`, where 1em = 1% of the screen width, so it scales to any display.
 */
(function (NB) {
  'use strict';
  const h = NB.h, core = NB.core, L = NB.LETTERS;

  NB.createHostApp = function (opts) {
    const root = opts.root, backend = opts.backend, db = backend.db;
    let uid = null, quiz = null, hostApi = null, client = null, unsubClient = null, destroyed = false;
    let latest = null, busy = false, drumming = false, showAll = false, bots = null;
    let autoTimer = null, clockTimer = null, revealGuard = null, guardKey = '', lastKey = '', lastPlayers = 0, lastJoinSound = 0;
    const ribbonKind = backend.kind;
    const ribbon = ribbonKind === 'demo' ? NB.ribbon('DEMO MODE · simulated players · nothing is saved or shared', 'demo')
      : ribbonKind === 'local' ? NB.ribbon('LOCAL MODE · players must use this same browser · no internet needed', 'local') : null;

    /* --------------------------------------------------------------- shell */
    const codeChip = h('div', { class: 'h-code-chip', hidden: true });
    const roundChip = h('div', { class: 'h-round-chip', hidden: true });
    const fsBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Full screen', 'aria-label': 'Full screen', onclick: toggleFullscreen }, '⛶');
    const top = h('header', { class: 'h-top' },
      h('div', { class: 'h-brand' }, NB.logoMark(48), h('div', { class: 'h-brand-text' }, h('b', null, 'NEWBRIDGE'), h('span', null, 'ENGINEERING QUIZ'))),
      roundChip, h('div', { class: 'h-top-right' }, codeChip, NB.sound.button(), fsBtn));
    const stage = h('main', { class: 'h-stage' });
    const info = h('div', { class: 'ctl-info' });
    const btnBots = h('button', { class: 'btn btn-ghost', type: 'button', hidden: true, onclick: addBots }, '🤖 Add 10 test players');
    const btnCopy = h('button', { class: 'btn btn-ghost', type: 'button', hidden: true, onclick: copyLink }, '🔗 Copy join link');
    const btnPause = h('button', { class: 'btn btn-ghost', type: 'button', hidden: true, onclick: togglePause }, '⏸ Pause');
    const btnAll = h('button', { class: 'btn btn-ghost', type: 'button', hidden: true, onclick: () => { showAll = !showAll; if (latest) render(latest); } }, 'Show all');
    const btnEnd = h('button', { class: 'btn btn-ghost btn-quiet', type: 'button', hidden: true, onclick: endQuiz }, 'End quiz');
    const btnPrimary = h('button', { class: 'btn btn-primary btn-host', type: 'button', onclick: doPrimary }, 'START');
    const controls = h('footer', { class: 'h-controls', hidden: true }, info, h('div', { class: 'ctl-btns' }, btnBots, btnCopy, btnAll, btnPause, btnEnd, btnPrimary));
    const offline = h('div', { class: 'h-offline', hidden: true }, 'Connection lost. Reconnecting…');
    const rootEl = h('div', { class: 'host-root' }, ribbon, top, offline, stage, controls);
    const viewport = h('div', { class: 'host-viewport' }, rootEl);
    root.appendChild(viewport);
    const stopFit = NB.fitHostRoot(rootEl, viewport);
    const screens = NB.createScreenHost(stage);
    document.addEventListener('keydown', onKey);

    function onKey(e) {
      if (destroyed || document.querySelector('.modal-overlay')) return;
      const t = e.target && e.target.tagName;
      if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'BUTTON' || t === 'A') return;
      if ((e.key === 'Enter' || e.key === ' ') && !controls.hidden && !btnPrimary.disabled) { e.preventDefault(); doPrimary(); }
    }
    function toggleFullscreen() {
      const el = opts.fullscreenEl || document.documentElement;
      if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
    }

    /* ---------------------------------------------------------------- boot */
    async function loadQuiz() {
      let check;
      if (backend.loadQuizForHost) {
        // Online mode: the question bank lives in the database. The host only receives an overview (no answers).
        const r = await backend.loadQuizForHost();
        check = r.check; quiz = r.check.ok ? r.quiz : null;
      } else {
        const raw = await backend.getHostQuiz();
        check = raw ? core.validateQuiz(raw) : { ok: false, errors: ['No quiz loaded yet.'], warnings: [] };
        quiz = check.ok ? core.flattenQuiz(raw) : null;
      }
      hostApi = quiz ? backend.engine.createHostApi({ db, uid, quiz, limitOverrideSec: opts.limitOverrideSec }) : null;
      return check;
    }
    (async function boot() {
      try {
        uid = backend.needsHostLogin ? await hostGate() : await backend.hostUid();
        const check = await loadQuiz();
        if (opts.createNow && quiz) { await createSession(); return; }
        showHome(check);
      } catch (e) { console.error(e); showError(e); }
    })();

    /** Online mode only: secure host sign-in. The host must be signed in AND listed in the hosts collection. */
    function hostGate() {
      const auth = backend.hostAuth;
      return new Promise((resolve) => {
        controls.hidden = true;
        async function check() {
          const u = await auth.user();
          if (!u) { screens.show('login:' + Math.random(), () => LoginScreen('')); return; }
          if (await auth.isAuthorised(u.uid)) { resolve(u.uid); return; }
          screens.show('denied:' + Math.random(), () => DeniedScreen(u));
        }
        function LoginScreen(msg) {
          const email = h('input', { class: 'input', type: 'email', placeholder: 'Host email', autocomplete: 'username', 'aria-label': 'Host email' });
          const pass = h('input', { class: 'input', type: 'password', placeholder: 'Password', autocomplete: 'current-password', 'aria-label': 'Password' });
          const err = h('div', { class: 'form-error' }, msg);
          const btn = h('button', { class: 'btn btn-primary btn-xl', type: 'submit' }, 'SIGN IN');
          const form = h('form', { class: 'login-form', onsubmit: async (e) => {
            e.preventDefault(); btn.disabled = true; err.textContent = '';
            try { await auth.signIn(email.value.trim(), pass.value); pass.value = ''; await check(); }
            catch (ex) { err.textContent = 'Sign-in failed. Check your email and password.'; btn.disabled = false; }
          } }, email, pass, err, btn);
          return { el: h('div', { class: 'h-home' }, h('div', { class: 'home-hero' }, NB.logoMark(110), h('h1', null, 'Host Sign-in'), h('p', { class: 'subtitle' }, 'Authorised hosts only')), h('div', { class: 'h-card login-card' }, form)) };
        }
        function DeniedScreen(u) {
          return { el: h('div', { class: 'h-home' }, h('div', { class: 'h-card login-card' },
            h('h3', null, 'Signed in, but not authorised as a host'),
            h('p', { class: 'muted' }, 'Ask the Firebase project owner to add a document in Firestore at hosts/<your user id> (any fields). Your user id is:'),
            h('code', { class: 'uid-box' }, u.uid),
            h('div', { class: 'ctl-btns' }, h('button', { class: 'btn btn-ghost', onclick: check }, 'Check again'),
              h('button', { class: 'btn btn-ghost', onclick: async () => { await auth.signOut(); check(); } }, 'Sign out')))) };
        }
        check();
      });
    }

    function showError(e) {
      controls.hidden = true;
      screens.show('err', () => ({ el: h('div', { class: 'h-home' }, h('h1', null, 'Something went wrong'), h('p', { class: 'muted' }, String(e && e.message || e))) }));
    }

    /* ---------------------------------------------------------------- home */
    async function showHome(check) {
      controls.hidden = true; codeChip.hidden = true; roundChip.hidden = true;
      if (client) { client.destroy(); client = null; unsubClient && unsubClient(); }
      const remembered = backend.hostMemory.load();
      let resumable = null;
      if (remembered && hostApi) {
        try { const g = await hostApi.attach(remembered); if (g && g.phase !== 'ended') resumable = g; } catch (e) { /* not ours, or gone */ }
      }
      screens.show('home:' + Math.random(), () => HomeScreen(check, resumable));
    }

    function HomeScreen(check, resumable) {
      const imgNote = h('div', { class: 'check-list' });
      const f = quiz;
      const rows = f ? f.rounds.map((r) => h('li', null, h('span', { class: 'ri' }, r.icon), h('b', null, 'Round ' + (r.index + 1) + ': ' + r.name),
        h('span', { class: 'muted' }, ' · ' + r.count + ' questions' + (r.multiplier > 1 ? ' · DOUBLE POINTS' : '')))) : [];
      const problems = [];
      check.errors.forEach((e) => problems.push(h('li', { class: 'bad' }, '✗ ' + e)));
      check.warnings.forEach((w) => problems.push(h('li', { class: 'warn' }, '⚠ ' + w)));
      if (f) {
        f.questions.filter((q) => q.image).forEach((q) => {
          const im = new Image();
          im.onerror = () => imgNote.appendChild(h('div', { class: 'bad' }, '✗ Image not found for Q' + (q.index + 1) + ': ' + q.image));
          im.src = q.image;
        });
      }
      const btnCreate = h('button', { class: 'btn btn-primary btn-xl', type: 'button', disabled: !check.ok, onclick: async (e) => {
        e.target.disabled = true; e.target.textContent = 'CREATING…';
        try { await createSession(); } catch (ex) { NB.toast(ex.message, 'bad'); e.target.disabled = false; e.target.textContent = 'CREATE NEW QUIZ SESSION'; }
      } }, 'CREATE NEW QUIZ SESSION');
      const btnResume = resumable ? h('button', { class: 'btn btn-ghost btn-xl', type: 'button', onclick: () => resumeSession(resumable.code) },
        'RESUME SESSION ' + resumable.code) : null;
      const btnReset = backend.kind === 'local' ? h('button', { class: 'btn btn-ghost btn-quiet', type: 'button', onclick: async () => {
        if (await NB.confirm({ title: 'Clear local quiz data?', text: 'Deletes every game stored by this browser. Players currently in a game will be disconnected.', ok: 'Clear data', danger: true })) {
          db.purgeAll(); backend.hostMemory.clear(); NB.toast('Local data cleared'); showHome(check);
        }
      } }, 'Clear local data') : null;
      // Online mode: the answer key is uploaded privately by the host instead of being shipped with the page.
      const importErr = h('div', { class: 'form-error' });
      const importCard = backend.importQuizFromText ? h('div', { class: 'import-box' },
        h('p', { class: 'muted small' }, 'Select quiz/questions.js from your computer. It is stored privately (host-only) and is never sent to players.'),
        h('input', { type: 'file', accept: '.js,.json', 'aria-label': 'Quiz file', onchange: async (e) => {
          const file = e.target.files[0]; if (!file) return;
          try { await backend.importQuizFromText(await file.text()); const c = await loadQuiz(); NB.toast('Quiz imported'); showHome(c); }
          catch (ex) { importErr.textContent = ex.message; }
        } }), importErr) : null;
      const el = h('div', { class: 'h-home' },
        h('div', { class: 'home-hero' }, NB.logoMark(110), h('h1', null, 'Host Dashboard'), h('p', { class: 'subtitle' }, 'Five Rounds. One Champion.')),
        h('div', { class: 'home-grid' },
          h('section', { class: 'h-card' }, h('h3', null, 'Quiz'), importCard, h('p', { class: 'muted' }, f ? f.title + ' · ' + f.total + ' questions' : 'Quiz data has errors'),
            h('ul', { class: 'round-list' }, rows), problems.length ? h('ul', { class: 'problem-list' }, problems) : h('p', { class: 'ok' }, '✓ Quiz looks good'), imgNote),
          h('section', { class: 'h-card' }, h('h3', null, 'Session'),
            h('p', { class: 'muted' }, 'Creates a new game code. Players join by link, QR code or by typing the code.'),
            btnCreate, btnResume,
            ribbonKind === 'local' ? h('p', { class: 'muted small' }, 'Local mode: open the player link in other tabs/windows of THIS browser to act as players, or use "Add 10 test players" in the lobby.') : null,
            btnReset,
            h('div', { class: 'home-links' }, h('a', { href: backend.kind === 'supabase' ? 'index.html' : '#/' }, 'Player screen'),
              backend.kind === 'supabase' ? null : ' · ', backend.kind === 'supabase' ? null : h('a', { href: '#/demo' }, 'Demo mode')))));
      return { el };
    }

    async function createSession() {
      await hostApi.createGame();
      enterGame(hostApi.code);
    }
    async function resumeSession(code) {
      try { await hostApi.attach(code); enterGame(code); } catch (e) { NB.toast(e.message, 'bad'); }
    }

    function enterGame(code) {
      if (client) { client.destroy(); }
      if (unsubClient) unsubClient();
      if (bots) { bots.stop(); bots = null; }
      lastKey = ''; lastPlayers = 0; showAll = false; revealGuard = null;
      backend.hostMemory.save(code);
      client = backend.engine.createClient({ db, code, role: 'host', uid });
      unsubClient = client.subscribe(render);
      clearInterval(autoTimer);
      autoTimer = setInterval(autoTick, 250);
      if (backend.syncClock) { backend.syncClock(code); clearInterval(clockTimer); clockTimer = setInterval(() => backend.syncClock(code), 60000); }
      controls.hidden = false;
      if (opts.onGame) opts.onGame({ code, api: hostApi, client, db, quiz, getBots: () => bots });
    }

    /* ------------------------------------------------------------ joining */
    function joinUrl(code) {
      let base = opts.joinBase;
      if (!base) {
        base = location.protocol === 'file:' ? location.href.split('#')[0].split('?')[0] : location.origin + location.pathname;
        base = base.replace(/host\.html$|demo\.html$/, 'index.html');
      }
      return base + '#/play/' + code;
    }
    async function copyLink() {
      if (!latest || !latest.game) return;
      NB.toast((await NB.copyText(joinUrl(latest.game.code))) ? 'Join link copied' : 'Copy failed. Select the link on screen.');
    }
    async function addBots() {
      if (!latest || !latest.game) return;
      if (!bots) bots = NB.createBots({ db, code: latest.game.code, quiz, accuracy: 0.65 });
      btnBots.disabled = true;
      await bots.addBots(10);
      btnBots.disabled = false;
    }

    /* ---------------------------------------------------------- render loop */
    function nextLabel(g) {
      switch (g.phase) {
        case 'lobby': return 'START QUIZ  ▶';
        case 'roundIntro': return 'FIRST QUESTION  ▶';
        case 'question': return 'REVEAL ANSWER';
        case 'reveal': {
          const i = g.qIndex;
          if (i >= quiz.total - 1) return 'FINAL RESULTS  ▶';
          if (quiz.questions[i + 1].round !== quiz.questions[i].round) return 'ROUND LEADERBOARD  ▶';
          return 'NEXT QUESTION  ▶';
        }
        case 'board': return 'START ROUND ' + (g.roundIndex + 2) + '  ▶';
        case 'final': {
          if (g.finalSteps === 0) return 'START A NEW GAME  ▶';
          if (g.finalStep < g.finalSteps) {
            const place = g.finalSteps - g.finalStep;
            return place === 1 ? 'REVEAL THE CHAMPION  👑' : 'REVEAL ' + core.ordinal(place).toUpperCase() + ' PLACE  ▶';
          }
          return 'START A NEW GAME  ▶';
        }
        default: return 'CONTINUE';
      }
    }

    function render(state) {
      if (destroyed) return;
      latest = state;
      offline.hidden = state.online;
      const g = state.game;
      if (state.status === 'missing') { backend.hostMemory.clear(); loadQuiz().then(showHome); return; }
      if (!g) return;
      codeChip.hidden = false;
      codeChip.textContent = '';
      codeChip.append('CODE ', h('b', null, g.code));
      const q = g.question;
      const showRound = (g.phase === 'question' || g.phase === 'reveal') && q;
      roundChip.hidden = !showRound && g.phase !== 'roundIntro' && g.phase !== 'board';
      if (showRound) { roundChip.textContent = ''; roundChip.append(quiz.rounds[q.round].icon + ' ROUND ' + (q.round + 1) + ' · ' + q.roundName.toUpperCase() + ' · Q ' + (q.index + 1) + '/' + q.total); }
      else if (g.phase === 'roundIntro' || g.phase === 'board') { const r = quiz.rounds[g.roundIndex]; roundChip.textContent = r.icon + ' ROUND ' + (r.index + 1) + ' · ' + r.name.toUpperCase(); }

      // sounds on phase change
      const key = g.phase + ':' + g.qIndex + ':' + (g.boardId || '');
      if (key !== lastKey) {
        lastKey = key;
        if (g.phase === 'question') NB.sound.play('whoosh');
        else if (g.phase === 'reveal') NB.sound.play('reveal');
        else if (g.phase === 'board') NB.sound.play('board');
        else if (g.phase === 'roundIntro') NB.sound.play('start');
      }
      if (g.phase === 'lobby' && state.players.length > lastPlayers && Date.now() - lastJoinSound > 140) { lastJoinSound = Date.now(); NB.sound.play('join'); }
      lastPlayers = state.players.length;

      switch (g.phase) {
        case 'lobby': screens.show('lobby:' + g.code, LobbyScreen, state); break;
        case 'roundIntro': screens.show('intro:' + g.roundIndex, IntroScreen, state); break;
        case 'question': screens.show('q:' + g.qIndex, QuestionScreen, state); break;
        case 'reveal': screens.show('rev:' + g.qIndex, RevealScreen, state); break;
        case 'board': screens.show('board:' + g.boardId, BoardScreen, state); break;
        case 'final': screens.show('final:' + g.code, FinalScreen, state); break;
        default: break;
      }
      updateControls(state);
    }

    function updateControls(state) {
      const g = state.game;
      const online = state.players.filter((p) => NB.isOnline(state.presence[p.uid], state.serverNow())).length;
      btnPrimary.textContent = g.paused && g.phase !== 'question' ? 'PAUSED' : nextLabel(g);
      btnPrimary.disabled = busy || (g.phase === 'lobby' && state.players.length === 0) || (g.paused && g.phase !== 'question');
      btnBots.hidden = !(g.phase === 'lobby' && (backend.kind === 'local' || backend.kind === 'demo') && opts.allowBots !== false);
      btnCopy.hidden = g.phase !== 'lobby';
      btnPause.hidden = !(g.phase === 'reveal' || g.phase === 'board' || g.phase === 'roundIntro');
      btnPause.textContent = g.paused ? '▶ Resume' : '⏸ Pause';
      btnAll.hidden = !(g.phase === 'board' && state.boards[g.boardId] && state.boards[g.boardId].rows.length > 10);
      btnAll.textContent = showAll ? 'Show top 10' : 'Show all';
      btnEnd.hidden = g.phase === 'lobby' || g.phase === 'final';
      let txt = '';
      if (g.phase === 'lobby') txt = state.players.length ? state.players.length + ' joined · ' + online + ' online' : 'Waiting for players to join…';
      else if (g.phase === 'question') txt = state.answers.length + ' of ' + state.players.length + ' answered · answers close automatically';
      else if (g.paused && g.phase !== 'question') txt = 'Quiz paused. Players see a pause screen. Click Resume to continue.';
      else if (g.phase === 'reveal') txt = 'Press SPACE or ENTER for the next step';
      else if (g.phase === 'final' && g.finalStep >= g.finalSteps && g.finalSteps > 0) txt = 'Congratulations to our champion!';
      else txt = 'Press SPACE or ENTER to continue';
      info.textContent = txt;
    }

    /* ---------------------------------------------------------- host actions */
    async function run(fn) {
      if (busy) return;
      busy = true;
      if (latest) updateControls(latest);
      try { await fn(); } catch (e) { console.error(e); NB.toast(e.message || 'Action failed', 'bad'); }
      busy = false;
      if (latest) updateControls(latest);
    }
    function doPrimary() {
      if (!latest || !latest.game || busy) return;
      const g = latest.game;
      run(async () => {
        if (g.phase === 'final' && (g.finalSteps === 0 || g.finalStep >= g.finalSteps)) {
          if (await NB.confirm({ title: 'Start a new game?', text: 'This ends the current session and creates a fresh game code. Players get a one-tap button to join the new game.', ok: 'Start new game' })) {
            await hostApi.createGame();
            enterGame(hostApi.code);
          }
          return;
        }
        if (g.phase === 'final') {
          const place = g.finalSteps - g.finalStep;
          drumming = true; stage.classList.add('drumming');
          NB.sound.play('drum');
          await NB.sleep(place === 1 ? 2600 : 1700);
          drumming = false; stage.classList.remove('drumming');
        }
        await hostApi.advance();
      });
    }
    function togglePause() { if (latest && latest.game) run(() => hostApi.setPaused(!latest.game.paused)); }
    async function endQuiz() {
      if (await NB.confirm({ title: 'End the quiz now?', text: 'Scores so far are used for the final results. This cannot be undone.', ok: 'End quiz', danger: true })) run(() => hostApi.endQuiz());
    }

    /** Auto-reveal when time is up (or everyone has answered). Runs only on the host. */
    function autoTick() {
      if (destroyed || !latest || !latest.game || latest.game.phase !== 'question' || busy) return;
      const g = latest.game, s = latest;
      const key = g.code + ':' + g.qIndex;
      const status = core.questionStatus(g, s.players, s.answers, s.serverNow());
      // A countdown that was started for another question must never close this one.
      if (revealGuard && guardKey !== key) { clearTimeout(revealGuard); revealGuard = null; }
      if (status.overdue) { fire('time-up'); return; }
      if (status.everyone && !revealGuard) {
        guardKey = key;
        revealGuard = setTimeout(() => {
          revealGuard = null;
          // Re-check at the moment of closing: the same question must still be open and still fully answered
          // (a player may have joined or been removed, or the game may have moved on, during the 1.4 s).
          const cur = latest;
          if (destroyed || !cur || !cur.game || cur.game.phase !== 'question' || cur.game.code + ':' + cur.game.qIndex !== key) return;
          const again = core.questionStatus(cur.game, cur.players, cur.answers, cur.serverNow());
          if (again.everyone || again.overdue) fire(again.everyone ? 'everyone-answered' : 'time-up');
        }, core.EVERYONE_DELAY_MS);
      } else if (!status.everyone && revealGuard) { clearTimeout(revealGuard); revealGuard = null; }
      function fire(reason) {
        if (revealGuard) { clearTimeout(revealGuard); revealGuard = null; }
        // Visible in the browser console (F12) so a live run can show WHY a question closed.
        const c = latest && latest.game ? core.questionStatus(latest.game, latest.players, latest.answers, latest.serverNow()) : null;
        console.info('[Newbridge] closing question ' + (g.qIndex + 1) + ' (' + reason + ')', c ? { answered: c.answered, players: c.total, msSinceStart: Math.round(latest.serverNow() - g.startedAt), limitMs: g.limitSec * 1000 } : null);
        run(() => hostApi.reveal());
      }
    }

    /* ---------------------------------------------------------------- lobby */
    function LobbyScreen(state) {
      const g = state.game;
      const url = joinUrl(g.code);
      const count = h('b', { class: 'big-count' }, '0');
      const online = h('span', { class: 'online-count' });
      const chips = h('div', { class: 'h-chips' });
      const nodes = new Map();
      const tiles = h('div', { class: 'code-tiles', 'aria-label': 'Game code ' + g.code }, g.code.split('').map((c) => h('span', { class: 'code-tile' }, c)));
      const qrBox = h('div', { class: 'qr-box', 'aria-label': 'QR code to join' });
      try {
        const svg = new DOMParser().parseFromString(NB.qr.toSvg(url, { ecc: 'M', margin: 2 }), 'image/svg+xml').documentElement;
        qrBox.appendChild(document.importNode(svg, true));
      } catch (e) { qrBox.appendChild(h('p', { class: 'muted small' }, 'QR code unavailable: ' + e.message)); }
      const display = url.replace(/^https?:\/\//, '');
      const el = h('div', { class: 'h-lobby' },
        h('div', { class: 'lobby-left' },
          h('div', { class: 'kicker' }, ribbonKind === 'demo' ? 'DEMO LOBBY' : 'JOIN THE QUIZ'),
          h('div', { class: 'join-url', title: url }, display),
          h('div', { class: 'code-label' }, 'GAME CODE'), tiles,
          h('div', { class: 'lobby-count' }, count, ' ', h('span', null, 'players joined'), online),
          chips),
        h('div', { class: 'lobby-right' },
          h('div', { class: 'qr-card' }, qrBox, h('div', { class: 'qr-caption' }, ribbonKind === 'demo' ? 'Demo: players are simulated' : 'Scan to join')),
          ribbonKind === 'local' ? h('p', { class: 'lobby-note' }, 'Local mode: open the link in another tab of this browser. To play from phones, the app needs an approved online host (see README).') : null));
      return {
        el,
        update(s) {
          count.textContent = String(s.players.length);
          const now = s.serverNow();
          const on = s.players.filter((p) => NB.isOnline(s.presence[p.uid], now)).length;
          online.textContent = s.players.length ? ' · ' + on + ' online' : '';
          const ids = new Set(s.players.map((p) => p.uid));
          s.players.forEach((p) => {
            let n = nodes.get(p.uid);
            if (!n) {
              const dot = h('i', { class: 'dot' });
              const rm = h('button', { class: 'chip-x', type: 'button', title: 'Remove ' + p.name, 'aria-label': 'Remove ' + p.name, onclick: async () => {
                if (await NB.confirm({ title: 'Remove ' + p.name + '?', text: 'They will be disconnected and their username becomes available again.', ok: 'Remove', danger: true })) hostApi.removePlayer(p.uid);
              } }, '×');
              n = { el: h('span', { class: 'h-chip pop' }, dot, h('span', { class: 'chip-name' }, p.name), rm), dot };
              nodes.set(p.uid, n); chips.appendChild(n.el);
            }
            n.dot.className = 'dot' + (NB.isOnline(s.presence[p.uid], now) ? ' on' : '');
          });
          nodes.forEach((n, k) => { if (!ids.has(k)) { n.el.remove(); nodes.delete(k); } });
        },
      };
    }

    /* ---------------------------------------------------------------- intro */
    function IntroScreen(state) {
      const g = state.game, r = quiz.rounds[g.roundIndex];
      return { el: h('div', { class: 'h-intro' },
        h('div', { class: 'intro-icon-big' }, r.icon),
        h('div', { class: 'intro-kicker' }, 'ROUND ' + (r.index + 1) + ' OF ' + quiz.rounds.length),
        h('h1', { class: 'intro-name' }, r.name),
        h('p', { class: 'intro-tag' }, r.tagline),
        h('div', { class: 'intro-meta' }, h('span', { class: 'pill' }, r.count + ' questions'), r.multiplier > 1 ? h('span', { class: 'pill pill-double' }, '⚡ DOUBLE POINTS ×' + r.multiplier) : null,
          h('span', { class: 'pill' }, (hostApi.options.limitOverrideSec || quiz.questions[r.start].timeLimitSec) + ' s per question'))) };
    }

    /* ------------------------------------------------------------- question */
    function answerCards(q, revealed) {
      return q.options.map((t, i) => h('div', { class: 'h-ans a' + i },
        h('span', { class: 'h-ans-letter' }, L[i]), h('span', { class: 'h-ans-text' }, t),
        revealed ? h('span', { class: 'h-ans-count' }) : null,
        revealed ? h('span', { class: 'h-ans-bar' }, h('i')) : null));
    }
    function questionBody(q, cards) {
      return h('div', { class: 'h-qbody' + (q.image ? ' has-image' : '') },
        h('div', { class: 'h-qmain' },
          h('h1', { class: 'h-qtext' }, q.text),
          q.image ? h('div', { class: 'h-qimg' }, h('img', { src: q.image, alt: q.imageAlt || 'Logo' })) : null),
        h('div', { class: 'h-answers' }, cards));
    }

    function QuestionScreen(state) {
      const g = state.game, q = g.question;
      const cards = answerCards(q, false);
      const circ = 2 * Math.PI * 45;
      const ring = NB.svgEl('circle', { class: 'ring-fg', cx: '50', cy: '50', r: '45', 'stroke-dasharray': String(circ), 'stroke-dashoffset': '0' });
      const secs = h('span', { class: 'ring-num' }, String(g.limitSec));
      const timer = h('div', { class: 'h-timer' }, NB.svgEl('svg', { viewBox: '0 0 100 100' }, NB.svgEl('circle', { class: 'ring-bg', cx: '50', cy: '50', r: '45' }), ring), secs);
      const prog = h('i');
      const progText = h('span', { class: 'prog-text' }, '0 answered');
      const el = h('div', { class: 'h-question' },
        h('div', { class: 'hq-top' },
          h('div', { class: 'hq-num' }, 'QUESTION ' + (q.qInRound + 1) + ' OF ' + q.roundSize, q.multiplier > 1 ? h('span', { class: 'pill pill-double' }, '⚡ ×' + q.multiplier) : null,
            q.difficulty ? h('span', { class: 'pill pill-diff d-' + q.difficulty }, q.difficulty.toUpperCase()) : null),
          timer),
        questionBody(q, cards),
        h('div', { class: 'h-progress' }, h('div', { class: 'prog-bar' }, prog), progText));
      let raf = 0, alive = true, last = -1;
      (function loop() {
        if (!alive || !latest) return;
        const rem = g.startedAt + g.limitSec * 1000 - latest.serverNow();
        const pct = Math.max(0, Math.min(1, rem / (g.limitSec * 1000)));
        ring.setAttribute('stroke-dashoffset', String(circ * (1 - pct)));
        const s = Math.max(0, Math.ceil(rem / 1000));
        secs.textContent = String(s);
        timer.classList.toggle('low', rem < 5000);
        if (s !== last) { last = s; if (s > 0 && s <= 5) NB.sound.play('tickUrgent'); }
        raf = requestAnimationFrame(loop);
      })();
      return {
        el,
        update(s) {
          const n = s.answers.length, tot = Math.max(1, s.players.length);
          prog.style.width = Math.min(100, (n / tot) * 100) + '%';
          progText.textContent = n + ' / ' + s.players.length + ' answered';
        },
        destroy() { alive = false; cancelAnimationFrame(raf); },
      };
    }

    /* --------------------------------------------------------------- reveal */
    function RevealScreen(state) {
      const g = state.game, q = g.question, st = g.stats || { counts: [0, 0, 0, 0], answered: 0, correctCount: 0 };
      const cards = answerCards(q, true);
      const maxC = Math.max(1, ...st.counts);
      cards.forEach((c, i) => {
        c.classList.add(i === g.correct ? 'correct' : 'dim');
        c.querySelector('.h-ans-count').textContent = st.counts[i];
        setTimeout(() => { const b = c.querySelector('.h-ans-bar i'); if (b) b.style.width = (st.counts[i] / maxC) * 100 + '%'; }, 80);
        if (i === g.correct) c.insertBefore(h('span', { class: 'h-ans-tick' }, '✓'), c.querySelector('.h-ans-count'));
      });
      const total = st.answered + (st.unanswered || 0);
      const el = h('div', { class: 'h-question h-reveal' },
        h('div', { class: 'hq-top' }, h('div', { class: 'hq-num' }, 'THE ANSWER'),
          h('div', { class: 'reveal-stats' },
            h('span', { class: 'stat' }, h('b', null, st.correctCount), ' of ' + total + ' got it right'),
            st.fastest ? h('span', { class: 'stat' }, '⚡ Fastest: ', h('b', null, st.fastest.name), ' (' + NB.fmtSec(st.fastest.ms) + ')') : null)),
        questionBody(q, cards),
        g.fact ? h('div', { class: 'h-fact' }, '💡 ', g.fact) : null);
      return { el };
    }

    /* ---------------------------------------------------------------- board */
    function BoardScreen(state) {
      const holder = h('div', { class: 'h-boardwrap' });
      let sig = '', timer = null;
      return {
        el: holder,
        update(s) {
          const g = s.game, b = s.boards[g.boardId];
          const next = (b ? b.rows.length + b.id : 'none') + '|' + showAll;
          if (next === sig) return;
          const firstDraw = sig === '' || sig.split('|')[0] !== next.split('|')[0];
          sig = next;
          clearTimeout(timer);
          NB.clear(holder);
          const r = quiz.rounds[b ? b.round : g.roundIndex];
          holder.appendChild(h('div', { class: 'board-head' }, h('div', { class: 'kicker' }, r.icon + ' AFTER ROUND ' + (r.index + 1)), h('h1', null, 'LEADERBOARD'), h('p', { class: 'muted' }, r.name)));
          if (!b) { holder.appendChild(h('div', { class: 'spinner' })); return; }
          const rows = showAll ? b.rows : b.rows.slice(0, 10);
          const rowH = showAll ? 2.6 : (rows.length > 7 ? 3.1 : 4.2); // em, with .lb-row at 16px
          const list = h('div', { class: 'lb-list' + (showAll ? ' all' : ''), style: { height: (rows.length * rowH) + 'em' } });
          const els = rows.map((r2) => {
            const prevPos = firstDraw && r2.delta != null ? Math.max(0, r2.rank - 1 + r2.delta) : r2.rank - 1;
            const total = h('span', { class: 'lb-score' }, firstDraw ? '0' : core.formatPoints(r2.total));
            const row = h('div', { class: 'lb-row' + (r2.rank <= 3 ? ' top top' + r2.rank : ''), style: { height: (rowH - 0.5) + 'em', top: (prevPos * rowH) + 'em', opacity: firstDraw ? '0' : '1' } },
              h('span', { class: 'lb-rank' }, r2.rank <= 3 ? ['🥇', '🥈', '🥉'][r2.rank - 1] : String(r2.rank)),
              h('span', { class: 'lb-name' }, r2.name), moveBadge(r2.delta), total);
            return { row, r: r2, total, rowH };
          });
          els.forEach((x) => list.appendChild(x.row));
          holder.appendChild(list);
          if (b.rows.length > rows.length) holder.appendChild(h('p', { class: 'muted more' }, '+ ' + (b.rows.length - rows.length) + ' more players'));
          if (firstDraw) {
            els.forEach((x, i) => setTimeout(() => { x.row.style.opacity = '1'; }, 120 + i * 70));
            timer = setTimeout(() => {
              els.forEach((x) => { x.row.style.top = ((x.r.rank - 1) * x.rowH) + 'em'; NB.countUp(x.total, x.r.total, 1100); });
            }, 900 + Math.min(10, els.length) * 70);
          }
        },
        destroy() { clearTimeout(timer); },
      };
    }
    function moveBadge(d) {
      if (d == null) return h('span', { class: 'move none' }, '');
      if (d > 0) return h('span', { class: 'move up' }, '▲ ' + d);
      if (d < 0) return h('span', { class: 'move down' }, '▼ ' + Math.abs(d));
      return h('span', { class: 'move same' }, '–');
    }

    /* ---------------------------------------------------------------- final */
    function FinalScreen(state) {
      const heading = h('h1', { class: 'final-title' }, 'FINAL RESULTS');
      const sub = h('p', { class: 'final-sub' }, 'And the winner is…');
      const slots = {};
      const podium = h('div', { class: 'podium' });
      [2, 1, 3].forEach((place) => {
        const s = {
          person: h('div', { class: 'slot-person' },
            h('div', { class: 'slot-medal' }, place === 1 ? '🥇' : place === 2 ? '🥈' : '🥉'),
            h('div', { class: 'slot-name' }), h('div', { class: 'slot-score' })),
          block: h('div', { class: 'slot-block' }, h('span', { class: 'slot-place' }, String(place)), h('span', { class: 'slot-q' }, '?')),
        };
        s.el = h('div', { class: 'slot p' + place + ' hidden' }, s.person, s.block);
        slots[place] = s; podium.appendChild(s.el);
      });
      const side = h('aside', { class: 'final-side', hidden: true });
      const winnerBanner = h('div', { class: 'winner-banner', hidden: true });
      const el = h('div', { class: 'h-final' }, h('div', { class: 'final-head' }, heading, sub), winnerBanner, h('div', { class: 'final-main' }, podium, side));
      let shown = 0, celebrated = false, sideSig = '';
      return {
        el,
        update(s) {
          const g = s.game, pod = g.podium || [];
          [1, 2, 3].forEach((p) => { slots[p].el.classList.toggle('absent', p > g.finalSteps); });
          pod.forEach((p) => {
            const sl = slots[p.place];
            if (!sl || !sl.el.classList.contains('hidden')) return;
            sl.person.querySelector('.slot-name').textContent = p.name;
            sl.person.querySelector('.slot-score').textContent = core.formatPoints(p.total) + ' pts';
            sl.el.classList.remove('hidden');
            sl.el.classList.add('revealed');
            if (p.place !== 1) NB.sound.play('pop');
          });
          shown = pod.length;
          const done = g.finalSteps > 0 && g.finalStep >= g.finalSteps;
          if (g.finalSteps === 0) { sub.textContent = 'No players took part.'; }
          else if (done && !celebrated) {
            celebrated = true;
            heading.textContent = 'NEWBRIDGE QUIZ CHAMPION';
            heading.classList.add('champion');
            sub.hidden = true;
            const w = pod.find((p) => p.place === 1);
            winnerBanner.hidden = false;
            winnerBanner.textContent = '';
            winnerBanner.append(h('span', { class: 'crown' }, '👑'), h('span', { class: 'winner-name' }, w.name), h('span', { class: 'winner-score' }, core.formatPoints(w.total) + ' points'));
            slots[1].el.classList.add('winner');
            NB.sound.play('fanfare');
            NB.confetti.launch({ parent: rootEl, count: 360, duration: 7000 });
            setTimeout(() => NB.confetti.launch({ parent: rootEl, count: 200, duration: 5000 }), 3500);
          } else if (!done) {
            sub.textContent = shown ? (g.finalSteps - shown === 1 ? 'Who takes the crown…?' : 'Who is next…?') : 'And the winner is…';
          }
          const fb = s.boards.final;
          if (done && fb) {
            const sg = String(fb.rows.length);
            if (sg !== sideSig) {
              sideSig = sg;
              side.hidden = false;
              NB.clear(side);
              side.appendChild(h('h3', null, 'FINAL STANDINGS'));
              const ol = h('ol', { class: 'final-list' });
              fb.rows.forEach((r) => ol.appendChild(h('li', { class: r.rank <= 3 ? 'top' + r.rank : '' }, h('span', { class: 'fl-rank' }, String(r.rank)), h('span', { class: 'fl-name' }, r.name), h('span', { class: 'fl-score' }, core.formatPoints(r.total)))));
              side.appendChild(ol);
              el.classList.add('with-side');
            }
          }
        },
      };
    }

    return {
      get api() { return hostApi; },
      get client() { return client; },
      get state() { return latest; },
      get bots() { return bots; },
      setLimitOverride(sec) { if (hostApi) hostApi.options.limitOverrideSec = sec || null; },
      destroy() {
        destroyed = true;
        clearInterval(autoTimer); clearInterval(clockTimer); clearTimeout(revealGuard);
        if (unsubClient) unsubClient();
        if (client) client.destroy();
        if (bots) bots.stop();
        document.removeEventListener('keydown', onKey);
        stopFit();
        screens.destroy();
        viewport.remove();
      },
    };
  };
})((window.NB = window.NB || {}));
