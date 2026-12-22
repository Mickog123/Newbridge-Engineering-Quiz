/*
 * client.js - keeps a live, merged "state" object for one game, for the host or for a player.
 * Views render from `state` only; they never talk to the database directly.
 */
(function (NB) {
  'use strict';
  const P = NB.paths;

  /**
   * opts: { db, code, role: 'host'|'player', uid }
   * state: { game, players, presence, scores, boards, answers, me, myAnswer, myScore, status, online }
   *   status: 'connecting' | 'ok' | 'missing'
   */
  NB.createClient = function (opts) {
    const db = opts.db, code = opts.code, role = opts.role, uid = opts.uid;
    const listeners = new Set();
    const subs = {};
    let dirty = false, destroyed = false;

    const state = {
      code, role, uid, status: 'connecting', online: navigator.onLine !== false,
      game: null, players: [], presence: {}, scores: {}, boards: {}, answers: [],
      me: null, meLoaded: false, myAnswer: null, myScore: null,
      serverNow: () => db.serverNow(),
    };

    function emit() {
      if (dirty || destroyed) return;
      dirty = true;
      setTimeout(() => {
        dirty = false;
        if (!destroyed) listeners.forEach((fn) => fn(state));
      }, 0);
    }
    function sub(name, key, start) {
      if (subs[name] && subs[name].key === key) return;
      if (subs[name]) subs[name].unsub();
      subs[name] = { key, unsub: start() };
    }
    function unsub(name) {
      if (subs[name]) { subs[name].unsub(); delete subs[name]; }
    }
    const byId = (list) => { const m = {}; list.forEach((d) => { m[d.uid || d.id] = d; }); return m; };

    function sync() {
      const g = state.game;
      if (!g) return;
      const q = g.qIndex;
      if (role === 'host') {
        sub('players', 'p', () => db.listenCollection(P.players(code), (l) => { state.players = l; emit(); }));
        sub('presence', 'p', () => db.listenCollection(P.presence(code), (l) => { state.presence = byId(l); emit(); }));
        sub('scores', 'p', () => db.listenCollection(P.scores(code), (l) => { state.scores = byId(l); emit(); }));
        sub('boards', 'p', () => db.listenCollection(P.boards(code), (l) => { state.boards = byId(l); emit(); }));
        if (q >= 0) sub('answers', 'q' + q, () => {
          state.answers = [];
          return db.listenCollection(P.answers(code), (l) => { state.answers = l; emit(); }, { where: { q } });
        });
      } else {
        sub('me', 'me', () => db.listenDoc(P.player(code, uid), (d) => { state.me = d; state.meLoaded = true; emit(); }));
        sub('myScore', 'me', () => db.listenDoc(P.score(code, uid), (d) => { state.myScore = d; emit(); }));
        sub('boards', 'b', () => db.listenCollection(P.boards(code), (l) => { state.boards = byId(l); emit(); }));
        if (g.phase === 'lobby') {
          sub('players', 'lobby', () => db.listenCollection(P.players(code), (l) => { state.players = l; emit(); }));
        } else unsub('players');
        if (q >= 0) sub('myAnswer', 'q' + q, () => {
          state.myAnswer = null;
          return db.listenDoc(P.answer(code, q, uid), (d) => { state.myAnswer = d; emit(); });
        });
      }
    }

    subs.game = {
      key: 'g',
      unsub: db.listenDoc(P.game(code), (d) => {
        if (!d) { state.status = 'missing'; state.game = null; }
        else { state.status = 'ok'; state.game = d; sync(); }
        emit();
      }),
    };

    const onNet = () => { state.online = navigator.onLine !== false; emit(); };
    window.addEventListener('online', onNet);
    window.addEventListener('offline', onNet);

    return {
      state,
      subscribe(fn) { listeners.add(fn); if (state.game || state.status !== 'connecting') fn(state); return () => listeners.delete(fn); },
      destroy() {
        destroyed = true;
        Object.keys(subs).forEach(unsub);
        window.removeEventListener('online', onNet);
        window.removeEventListener('offline', onNet);
        listeners.clear();
      },
    };
  };
})((window.NB = window.NB || {}));
