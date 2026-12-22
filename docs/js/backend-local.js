/*
 * backend-local.js - the default backend. Everything stays inside this browser:
 *   - game data lives in localStorage (shared by tabs/windows of the same browser profile)
 *   - a player's identity lives in sessionStorage, so it survives a page refresh but each tab is a different player
 * Nothing is sent over the network.
 *
 * A backend is: { name, label, kind, db, engine, needsHostLogin, playerUid(), hostUid(), getHostQuiz() }
 * `engine` supplies createHostApi / createPlayerApi / createClient. Here they are the in-browser engine (game.js,
 * client.js); the Supabase backend (supabase-backend.js) supplies versions that call the database instead.
 * The screens only ever talk to the backend, so they are identical in demo, local and online mode.
 * Online mode does NOT load this file.
 */
(function (NB) {
  'use strict';
  NB.backends = NB.backends || {};

  const engine = {
    createHostApi: (o) => NB.createHostApi(o),
    createPlayerApi: (o) => NB.createPlayerApi(o),
    createClient: (o) => NB.createClient(o),
  };

  const store = (kind) => {
    try { const s = window[kind]; s.setItem('nb:probe', '1'); s.removeItem('nb:probe'); return s; } catch (e) { return null; }
  };

  let db = null;
  NB.backends.local = {
    name: 'local',
    label: 'LOCAL MODE',
    kind: 'local',
    needsHostLogin: false,
    engine,
    get db() {
      if (!db) db = NB.createLocalDB({ persist: !!store('localStorage'), namespace: 'nbdb' });
      return db;
    },
    async playerUid() {
      const s = store('sessionStorage');
      let id = s && s.getItem('nb:uid');
      if (!id) { id = NB.core.randomId('p-'); if (s) s.setItem('nb:uid', id); }
      return id;
    },
    async hostUid() {
      const s = store('localStorage');
      let id = s && s.getItem('nb:hostUid');
      if (!id) { id = NB.core.randomId('h-'); if (s) s.setItem('nb:hostUid', id); }
      return id;
    },
    /** Local mode reads the quiz straight from quiz/questions.js. */
    async getHostQuiz() { return window.NB_QUIZ; },
    session: {
      load() { try { return JSON.parse(store('sessionStorage').getItem('nb:session')); } catch (e) { return null; } },
      save(v) { try { store('sessionStorage').setItem('nb:session', JSON.stringify(v)); } catch (e) { /* ignore */ } },
      clear() { try { store('sessionStorage').removeItem('nb:session'); } catch (e) { /* ignore */ } },
    },
    hostMemory: {
      load() { try { return store('localStorage').getItem('nb:hostGame'); } catch (e) { return null; } },
      save(code) { try { store('localStorage').setItem('nb:hostGame', code); } catch (e) { /* ignore */ } },
      clear() { try { store('localStorage').removeItem('nb:hostGame'); } catch (e) { /* ignore */ } },
    },
  };

  /** Backend used by demo mode: pure memory, fake identities, never touches storage. */
  NB.createDemoBackend = function () {
    const mem = {};
    const memStore = (key) => ({ load: () => mem[key] || null, save: (v) => { mem[key] = v; }, clear: () => { delete mem[key]; } });
    return {
      name: 'demo', label: 'DEMO MODE', kind: 'demo', needsHostLogin: false, engine,
      db: NB.createLocalDB({ persist: false }),
      async playerUid() { return 'demo-you'; },
      async hostUid() { return 'demo-host'; },
      async getHostQuiz() { return window.NB_QUIZ; },
      session: memStore('session'),
      hostMemory: memStore('host'),
    };
  };
})((window.NB = window.NB || {}));
