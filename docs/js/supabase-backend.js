/*
 * supabase-backend.js - the ONLINE backend. Lets the existing screens run against a Supabase project.
 *
 * STATUS: written and exercised only against a clearly labelled MOCK (tests/mock-supabase.js). It has never been
 * connected to a real Supabase project.
 *
 * How it works
 *   - Players sign in ANONYMOUSLY (Supabase Auth). The anonymous user id is their identity; supabase-js keeps it in
 *     the browser, so a refresh or a dropped connection resumes the same player.
 *   - The host signs in with email + password and must be on the quiz_hosts allow-list (sql/06_make_host.sql).
 *   - EVERY write is a call to a database function (sql/03_functions.sql). The browser never writes a table and
 *     never supplies a score, a time or a player id.
 *   - Reads are plain table selects limited by Row Level Security (sql/02_rls.sql).
 *   - Live updates: Supabase Realtime tells the page "something changed", and the page re-reads. Because a network
 *     may block WebSockets, the page also polls every few seconds, so the game keeps working either way.
 *   - Only the publishable key is used here. The service-role / secret key must never be put in this app; the
 *     config check below refuses to run if it detects one.
 *
 * A backend has the same shape as backend-local.js: { name, label, kind, engine, needsHostLogin, playerUid(), ... }.
 */
(function (NB) {
  'use strict';
  const core = NB.core;
  // How often the page re-reads data. Realtime normally does the work; polling is the safety net. (Tests shorten these.)
  NB.supabaseTuning = NB.supabaseTuning || { debounceMs: 120, pollLiveMs: 8000, pollFallbackMs: 2500 };

  function makeError(code, message) {
    const e = new Error(message || code);
    e.code = code;
    return e;
  }

  /* --------------------------------------------------------------- configuration check */
  function jwtRole(key) {
    try {
      const part = String(key).split('.')[1];
      return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).role || null;
    } catch (e) { return null; }
  }

  /** Refuses placeholders and, importantly, refuses secret / service-role keys. */
  NB.checkSupabaseConfig = function (cfg) {
    if (!cfg || typeof cfg !== 'object') return { ok: false, error: 'docs/config.js is missing. Copy config.example.js to config.js and fill it in (see DEPLOYMENT.md).' };
    const url = String(cfg.url || '').trim(), key = String(cfg.publishableKey || '').trim();
    if (!url || !key || /YOUR[-_]/i.test(url + key)) return { ok: false, error: 'Supabase is not configured yet. Enter your project URL and publishable key in docs/config.js (see DEPLOYMENT.md).' };
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(url) && !/^https:\/\/[^\s/]+\/?$/i.test(url)) return { ok: false, error: 'The Supabase URL in config.js must look like https://abcdxyz.supabase.co' };
    if (/^sb_secret_/i.test(key) || jwtRole(key) === 'service_role') {
      return { ok: false, error: 'STOP: config.js contains a SECRET / service-role key. Remove it immediately and use the publishable (anon) key instead. Rotate the exposed key in the Supabase dashboard.' };
    }
    return { ok: true };
  };

  /* ------------------------------------------------------------------- error mapping */
  function mapError(err) {
    const msg = String((err && err.message) || err || 'Unknown error');
    const m = /^NB:([a-z_]+):([\s\S]*)$/.exec(msg);
    if (m) return makeError(m[1].replace(/_/g, '-'), m[2]);
    if (/anonymous sign-ins are disabled/i.test(msg)) return makeError('setup', 'Anonymous sign-ins are switched off in Supabase. Enable them under Authentication > Sign In / Providers (see DEPLOYMENT.md).');
    if (/Invalid login credentials/i.test(msg)) return makeError('bad-login', 'Sign-in failed. Check your email and password.');
    if (/Failed to fetch|NetworkError|Load failed|network|fetch/i.test(msg) || (err && err.name === 'TypeError')) return makeError('network', 'Network problem. Check your connection; the quiz will keep retrying.');
    if (err && (err.code === 'PGRST202' || err.code === '42883')) return makeError('setup', 'The database is not set up yet (a function is missing). Run the SQL scripts in order (see DEPLOYMENT.md).');
    if (err && (err.code === '42P01' || err.code === 'PGRST205')) return makeError('setup', 'The database is not set up yet (a table is missing). Run the SQL scripts in order (see DEPLOYMENT.md).');
    return makeError('server', msg);
  }

  /* ---------------------------------------------------------------- row -> app shapes */
  const ms = (t) => (t ? Date.parse(t) : null);
  const toGame = (r) => ({
    id: r.id, code: r.code, hostUid: r.host_id, phase: r.phase,
    qIndex: r.q_index, roundIndex: r.round_index, question: r.question || null,
    startedAt: ms(r.started_at), limitSec: r.limit_sec, correct: r.correct == null ? null : r.correct,
    fact: r.fact || null, stats: r.stats || null, paused: !!r.paused, boardId: r.board_id || null,
    finalStep: r.final_step || 0, finalSteps: r.final_steps || 0, podium: r.podium || [], nextCode: r.next_code || null,
    totalQuestions: r.total_questions, rounds: r.rounds || [], createdAt: ms(r.created_at),
  });
  const toPlayer = (r) => ({ id: r.id, uid: r.user_id, name: r.name, nameKey: r.name_key, joinedAt: ms(r.joined_at) });
  function groupScores(rows) {
    const out = {};
    rows.forEach((r) => {
      const s = out[r.user_id] || (out[r.user_id] = { uid: r.user_id, points: {}, times: {}, total: 0 });
      s.points[r.question_index] = r.points;
      if (r.correct && r.elapsed_ms != null) s.times[r.question_index] = r.elapsed_ms;
      s.total += r.points;
    });
    return out;
  }

  /* ================================================================================== backend */
  NB.createSupabaseBackend = function (sb, opts) {
    opts = opts || {};
    const clock = { offset: 0, rtt: Infinity };
    const idCache = {};              // game code -> session id
    let userIdCache = null;

    async function rpc(name, args) {
      let r;
      try { r = await sb.rpc(name, args || {}); } catch (e) { throw mapError(e); }
      if (r.error) throw mapError(r.error);
      return r.data;
    }
    async function select(q) {
      let r;
      try { r = await q; } catch (e) { throw mapError(e); }
      if (r.error) throw mapError(r.error);
      return r.data;
    }
    async function currentUser() {
      const r = await sb.auth.getSession();
      return (r && r.data && r.data.session && r.data.session.user) || null;
    }
    const remember = (s) => { if (s && s.code) idCache[s.code] = s.id; return s; };
    async function sessionId(code) {
      if (idCache[code]) return idCache[code];
      const s = await rpc('quiz_get_session', { p_code: code });
      if (!s) throw makeError('not-open', 'This game is no longer available.');
      return remember(s).id;
    }

    /* ---- trusted clock: only used to DRAW the countdown. Deadlines and scores use the database's clock. ---- */
    async function syncClock() {
      const t0 = Date.now();
      let server;
      try { server = await rpc('quiz_server_time'); } catch (e) { return; }
      const t1 = Date.now(), rtt = t1 - t0;
      if (rtt <= clock.rtt + 150 || clock.rtt === Infinity) {
        clock.offset = Number(server) - (t0 + t1) / 2;
        clock.rtt = Math.min(rtt, clock.rtt === Infinity ? rtt : clock.rtt + 20); // let a slow link recover over time
      }
    }

    /* ------------------------------------------------------------------ authentication */
    const hostAuth = {
      async user() { const u = await currentUser(); return u && !u.is_anonymous ? u : null; },
      async signIn(email, password) {
        const r = await sb.auth.signInWithPassword({ email, password });
        if (r.error) throw mapError(r.error);
        return r.data.user;
      },
      signOut: () => sb.auth.signOut(),
      async isAuthorised() { try { return !!(await rpc('quiz_is_host')); } catch (e) { return false; } },
    };

    /* ----------------------------------------------------------------------- player api */
    function createPlayerApi() {
      const api = {};
      api.join = async function (rawCode, rawName) {
        const code = core.cleanCode(rawCode);
        if (code.length < 4) throw makeError('bad-code', 'Please enter the game code.');
        const v = core.validateName(rawName);
        if (!v.ok) throw makeError('invalid-name', v.error);
        const r = await rpc('quiz_join_session', { p_code: code, p_name: v.name });
        remember(r.session);
        return { code: r.session.code, player: toPlayer(r.player), resumed: !!r.resumed };
      };
      api.resume = async function (rawCode) {
        const code = core.cleanCode(rawCode);
        const r = await rpc('quiz_resume', { p_code: code });
        if (!r) return null;
        remember(r.session);
        return { code: r.session.code, player: toPlayer(r.player) };
      };
      api.submitAnswer = async function (code, qIndex, choice) {
        if (!Number.isInteger(choice) || choice < 0 || choice > 3) throw makeError('bad-choice', 'Invalid answer.');
        const sid = await sessionId(code);
        await rpc('quiz_submit_answer', { p_session: sid, p_question_index: qIndex, p_choice: choice });
      };
      api.heartbeat = async (code) => rpc('quiz_heartbeat', { p_session: await sessionId(code) });
      return api;
    }

    /* ------------------------------------------------------------------------ host api */
    function createHostApi(o) {
      const api = { code: null, sid: null, quiz: o.quiz, options: { limitOverrideSec: null } };
      const call = async (fn, extra) => {
        if (!api.sid) throw makeError('no-game', 'No game is open.');
        const s = await rpc(fn, Object.assign({ p_session: api.sid }, extra || {}));
        return s ? toGame(remember(s)) : null;
      };
      api.createGame = async function () {
        const s = await rpc('quiz_create_session');
        remember(s); api.code = s.code; api.sid = s.id;
        return s.code;
      };
      api.attach = async function (code) {
        const s = await rpc('quiz_get_session', { p_code: code });
        if (!s) throw makeError('no-game', 'Game not found.');
        const u = await currentUser();
        if (!u || s.host_id !== u.id) throw makeError('not-host', 'You are not the host of this game.');
        remember(s); api.code = s.code; api.sid = s.id;
        return toGame(s);
      };
      api.advance = () => call('quiz_host_advance');
      api.reveal = () => call('quiz_host_reveal');
      api.endQuiz = () => call('quiz_host_end_quiz');
      api.setPaused = (p) => call('quiz_host_set_paused', { p_paused: !!p });
      api.removePlayer = (uid) => call('quiz_host_remove_player', { p_user_id: uid });
      api.resetSession = () => call('quiz_host_reset_session');
      api.updateSettings = (sec) => call('quiz_host_update_settings', { p_time_limit_override_sec: sec == null ? null : sec });
      return api;
    }

    /* ----------------------------------------------------------------------- live client */
    function createClient(o) {
      const code = o.code, role = o.role, uid = o.uid;
      const listeners = new Set();
      const state = {
        code, role, uid, status: 'connecting', online: typeof navigator === 'undefined' || navigator.onLine !== false,
        game: null, players: [], presence: {}, scores: {}, boards: {}, answers: [],
        me: null, meLoaded: false, myAnswer: null, myScore: null,
        serverNow: () => Date.now() + clock.offset,
      };
      let sid = null, channel = null, destroyed = false, realtimeOk = false, failures = 0;
      let pollTimer = null, debounce = null, dirty = false;
      let sessionSeq = 0, sessionApplied = 0;      // see fetchers.session: replies may arrive out of order
      const pending = new Set();

      function emit() {
        if (dirty || destroyed) return;
        dirty = true;
        setTimeout(() => { dirty = false; if (!destroyed) listeners.forEach((fn) => fn(state)); }, 0);
      }

      const from = (t) => sb.from(t);

      const fetchers = {
        async session() {
          // Several refreshes can be in flight at once and a slower, OLDER reply can arrive after a newer one. Applying it
          // would move the game backwards (for example back to a question that has already been closed).
          const mine = ++sessionSeq;
          const row = await select(from('quiz_sessions').select('*').eq('id', sid).maybeSingle());
          if (mine < sessionApplied) return;
          sessionApplied = mine;
          if (row) {
            const prevQ = state.game ? state.game.qIndex : -1;
            state.status = 'ok'; state.game = toGame(row);
            // The answers held in state belong to the PREVIOUS question. Drop them in the same step that switches the
            // game to the new question (the local engine does the same in client.js). Otherwise, until the new
            // question's answers have been re-read (one network round trip), the host dashboard sees last question's
            // answers, thinks everyone has already answered and closes the new question straight away.
            if (state.game.qIndex !== prevQ) { state.answers = []; state.myAnswer = null; }
          }
          else if (role === 'player' && state.game) { /* removed from the game: keep the last view, 'me' will be null */ }
          else { state.status = 'missing'; state.game = null; }
        },
        async players() {
          const rows = await select(from('quiz_players').select('*').eq('session_id', sid).order('joined_at', { ascending: true }));
          state.players = (rows || []).map(toPlayer);
        },
        async presence() {
          const rows = await select(from('quiz_presence').select('*').eq('session_id', sid));
          const m = {};
          (rows || []).forEach((r) => { m[r.user_id] = { uid: r.user_id, lastSeen: ms(r.last_seen) }; });
          state.presence = m;
        },
        async answers() {
          const q = state.game ? state.game.qIndex : -1;
          if (q < 0) { state.answers = []; return; }
          const rows = await select(from('quiz_answers').select('*').eq('session_id', sid).eq('question_index', q));
          if (!state.game || state.game.qIndex !== q) return;      // the game moved on while this was in flight: these rows are stale
          state.answers = (rows || []).map((r) => ({ uid: r.user_id, q: r.question_index, choice: r.choice, at: ms(r.submitted_at) }));
        },
        async scores() {
          const rows = await select(from('quiz_scores').select('*').eq('session_id', sid));
          state.scores = groupScores(rows || []);
        },
        async boards() {
          const rows = await select(from('quiz_boards').select('*').eq('session_id', sid));
          const m = {};
          (rows || []).forEach((r) => { m[r.board_id] = { id: r.board_id, round: r.round_number, rows: r.rows }; });
          state.boards = m;
        },
        async me() {
          const row = await select(from('quiz_players').select('*').eq('session_id', sid).eq('user_id', uid).maybeSingle());
          state.me = row ? toPlayer(row) : null;
          state.meLoaded = true;
        },
        async myAnswer() {
          const q = state.game ? state.game.qIndex : -1;
          if (q < 0) { state.myAnswer = null; return; }
          const row = await select(from('quiz_answers').select('*').eq('session_id', sid).eq('user_id', uid).eq('question_index', q).maybeSingle());
          if (!state.game || state.game.qIndex !== q) return;      // stale: the game moved on while this was in flight
          state.myAnswer = row ? { uid: row.user_id, q: row.question_index, choice: row.choice, at: ms(row.submitted_at) } : null;
        },
        async myScore() {
          const rows = await select(from('quiz_scores').select('*').eq('session_id', sid).eq('user_id', uid));
          state.myScore = rows && rows.length ? groupScores(rows)[uid] : null;
        },
      };

      const kindsFor = () => {
        if (role === 'host') return ['session', 'players', 'presence', 'answers', 'scores', 'boards'];
        const k = ['session', 'me', 'myAnswer', 'myScore', 'boards'];
        if (!state.game || state.game.phase === 'lobby') k.push('players');
        return k;
      };

      async function runRefresh(kinds) {
        if (destroyed || !sid) return;
        try {
          const want = new Set(kinds);
          if (want.has('session')) {
            const prev = state.game ? state.game.qIndex + ':' + state.game.phase : '';
            await fetchers.session();
            const now = state.game ? state.game.qIndex + ':' + state.game.phase : '';
            if (now !== prev) kindsFor().forEach((k) => want.add(k));   // the game moved on: refresh everything it affects
          }
          if (state.game) {
            if (role === 'player' && state.game.phase !== 'lobby') state.players = [];
            await Promise.all(Array.from(want).filter((k) => k !== 'session' && fetchers[k]).map((k) => fetchers[k]()));
          }
          failures = 0;
          state.online = typeof navigator === 'undefined' || navigator.onLine !== false;
        } catch (e) {
          failures++;
          if (failures >= 2) state.online = false;     // the screens show "Reconnecting…"
        }
        emit();
      }
      function schedule(kinds) {
        kinds.forEach((k) => pending.add(k));
        if (debounce) return;
        debounce = setTimeout(() => { debounce = null; const k = Array.from(pending); pending.clear(); runRefresh(k); }, NB.supabaseTuning.debounceMs);
      }
      function pollLoop() {
        if (destroyed) return;
        pollTimer = setTimeout(() => { schedule(kindsFor()); pollLoop(); },
          realtimeOk ? NB.supabaseTuning.pollLiveMs : NB.supabaseTuning.pollFallbackMs);
      }

      function subscribe() {
        channel = sb.channel('nb-' + sid + '-' + Math.random().toString(36).slice(2, 8));
        const on = (table, kinds, filter) => channel.on('postgres_changes', { event: '*', schema: 'public', table, filter }, () => schedule(kinds));
        const f = 'session_id=eq.' + sid;
        on('quiz_sessions', ['session'], 'id=eq.' + sid);
        if (role === 'host') {
          on('quiz_players', ['players'], f); on('quiz_answers', ['answers'], f);
          on('quiz_scores', ['scores'], f); on('quiz_boards', ['boards'], f);
        } else {
          on('quiz_players', ['players', 'me'], f); on('quiz_answers', ['myAnswer'], f);
          on('quiz_scores', ['myScore'], f); on('quiz_boards', ['boards'], f);
        }
        channel.subscribe((status) => {
          const was = realtimeOk;
          realtimeOk = status === 'SUBSCRIBED';
          if (realtimeOk && !was) { schedule(kindsFor()); syncClock(); }   // (re)connected: catch up on anything missed
        });
      }

      const onNet = () => { state.online = navigator.onLine !== false; if (state.online) { schedule(kindsFor()); syncClock(); } emit(); };
      const onVisible = () => { if (document.visibilityState === 'visible') { schedule(kindsFor()); syncClock(); } };
      if (typeof window !== 'undefined') {
        window.addEventListener('online', onNet); window.addEventListener('offline', onNet);
        document.addEventListener('visibilitychange', onVisible);
      }

      (async function start() {
        try {
          const s = await rpc('quiz_get_session', { p_code: code });
          if (!s) { state.status = 'missing'; emit(); return; }
          remember(s); sid = s.id;
          state.game = toGame(s); state.status = 'ok';
          emit();
          await syncClock();
          await runRefresh(kindsFor());
          subscribe();
          pollLoop();
        } catch (e) {
          failures++;
          state.online = false; emit();
          // keep trying: the connection may simply not be up yet
          setTimeout(() => { if (!destroyed && !sid) start(); }, 2500);
        }
      })();

      return {
        state,
        subscribe(fn) { listeners.add(fn); if (state.game || state.status !== 'connecting') fn(state); return () => listeners.delete(fn); },
        destroy() {
          destroyed = true;
          clearTimeout(pollTimer); clearTimeout(debounce);
          if (channel) { try { sb.removeChannel(channel); } catch (e) { /* ignore */ } }
          if (typeof window !== 'undefined') {
            window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet);
            document.removeEventListener('visibilitychange', onVisible);
          }
          listeners.clear();
        },
        /** Used by tests / host actions to force an immediate refresh. */
        refreshNow() { return runRefresh(kindsFor()); },
        get realtimeConnected() { return realtimeOk; },
      };
    }

    /* ---------------------------------------------------------------- quiz overview (host) */
    async function loadQuizForHost() {
      try {
        const ov = await rpc('quiz_overview');
        const errors = [], warnings = [];
        if (!ov || !ov.total) errors.push('No questions are loaded in the database. Run sql/05_seed_questions.sql (see DEPLOYMENT.md).');
        const questions = (ov.questions || []).map((q) => ({
          index: q.index, round: q.round, qInRound: q.qInRound, timeLimitSec: q.timeLimitSec,
          image: q.image || null, imageAlt: q.imageAlt || '', imagePlaceholder: !!q.imagePlaceholder,
        }));
        questions.forEach((q) => { if (q.imagePlaceholder) warnings.push('Round ' + (q.round + 1) + ' Q' + (q.qInRound + 1) + ' still uses a PLACEHOLDER logo. Replace the image and re-run the seed script before the live event.'); });
        if (ov.total && ov.total !== 25) warnings.push('The database holds ' + ov.total + ' questions (the brief asks for 25).');
        const quiz = { title: 'Newbridge Engineering Live Quiz', rounds: ov.rounds || [], questions, total: ov.total || 0 };
        return { quiz, check: { ok: errors.length === 0, errors, warnings } };
      } catch (e) {
        return { quiz: null, check: { ok: false, errors: [e.message], warnings: [] } };
      }
    }

    /* ------------------------------------------------------------------ small local stores */
    const ls = () => { try { const s = window.localStorage; s.setItem('nb:probe', '1'); s.removeItem('nb:probe'); return s; } catch (e) { return null; } };
    const mkStore = (key, json) => ({
      load() { try { const v = ls().getItem(key); return json ? JSON.parse(v) : v; } catch (e) { return null; } },
      save(v) { try { ls().setItem(key, json ? JSON.stringify(v) : v); } catch (e) { /* ignore */ } },
      clear() { try { ls().removeItem(key); } catch (e) { /* ignore */ } },
    });

    return {
      name: 'supabase', label: 'LIVE', kind: 'supabase', needsHostLogin: opts.role === 'host',
      db: null,
      engine: { createHostApi, createPlayerApi, createClient },
      hostAuth,
      session: mkStore('nb:online:session', true),
      hostMemory: mkStore('nb:online:hostGame', false),
      syncClock,
      loadQuizForHost,
      async playerUid() {
        let u = await currentUser();
        if (!u) {
          const r = await sb.auth.signInAnonymously();
          if (r.error) throw mapError(r.error);
          u = r.data.user;
        }
        userIdCache = u.id;
        return u.id;
      },
      async hostUid() {
        const u = await hostAuth.user();
        if (!u) throw makeError('not-signed-in', 'Not signed in');
        userIdCache = u.id;
        return u.id;
      },
      _internals: { rpc, clock, mapError, get userId() { return userIdCache; } },
    };
  };

  /** Builds the real backend from docs/config.js + the supabase-js library. Returns {error} if anything is missing. */
  const cache = {};
  NB.supabaseBackendFromConfig = function (role) {
    const chk = NB.checkSupabaseConfig(window.NB_SUPABASE_CONFIG);
    if (!chk.ok) return { error: chk.error };
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      return { error: 'The Supabase browser library was not found. Save supabase.js into docs/vendor/ as described in docs/vendor/README.md.' };
    }
    if (cache[role]) return cache[role];
    const cfg = window.NB_SUPABASE_CONFIG;
    const sb = window.supabase.createClient(cfg.url.trim(), cfg.publishableKey.trim(), {
      // host and player sessions are kept separately so one browser can host in one tab and play in another
      auth: { storageKey: role === 'host' ? 'nb-host-auth' : 'nb-player-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 10 } },
    });
    cache[role] = NB.createSupabaseBackend(sb, { role });
    return cache[role];
  };
})((window.NB = window.NB || {}));
