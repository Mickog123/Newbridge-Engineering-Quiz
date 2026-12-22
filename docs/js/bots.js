/*
 * bots.js - simulated players for demo mode and for solo testing in local mode.
 * Bots use exactly the same player API as real people (join, submitAnswer, heartbeat).
 * They need the answer key, so they only exist where the quiz file is available (demo / local mode),
 * never in a Firebase deployment.
 */
(function (NB) {
  'use strict';
  const NAMES = ['Ciara', 'Seán', 'Aoife', 'Pádraig', 'Niamh', 'Conor', 'Sinéad', 'Cathal', 'Roisín', 'Eoin', 'Orla', 'Darragh', 'Fiona',
    'Tadhg', 'Maeve', 'Ronan', 'Gráinne', 'Fergal', 'Sorcha', 'Declan', 'Aisling', 'Cormac', 'Bríd', 'Liam', 'Eimear', 'Oisín', 'Clodagh',
    'Killian', 'Úna', 'Diarmuid', 'Caoimhe', 'Rory', 'Saoirse', 'Fionn'];

  /**
   * opts: { db, code, quiz (flattened), count, accuracy (0-1 average), prefix }
   */
  NB.createBots = function (opts) {
    const db = opts.db, code = opts.code, quiz = opts.quiz;
    const P = NB.paths;
    const bots = [];
    let timers = [];
    let unsub = null;
    let lastQ = null;
    let hb = null;

    function rnd(a, b) { return a + Math.random() * (b - a); }

    async function addBots(n, tag) {
      const existing = await db.list(P.players(code));
      const taken = new Set(existing.map((p) => p.nameKey));
      let added = 0;
      const pool = NAMES.slice().sort(() => Math.random() - 0.5);
      for (const base of pool) {
        if (added >= n) break;
        let name = base;
        if (taken.has(NB.core.nameKey(name))) continue;
        const uid = (opts.prefix || 'bot-') + NB.core.randomId('').slice(0, 8);
        const api = NB.createPlayerApi({ db, uid });
        try {
          await api.join(code, name);
        } catch (e) { continue; }
        taken.add(NB.core.nameKey(name));
        bots.push({ uid, name, api, skill: Math.min(0.97, Math.max(0.2, (opts.accuracy || 0.65) + rnd(-0.3, 0.3))), speed: rnd(0.08, 0.85) });
        added++;
        NB.sound && NB.sound.play('join');
      }
      beat();
      return added;
    }

    function beat() { bots.forEach((b) => b.api.heartbeat(code).catch(() => {})); }

    function plan(g) {
      timers.forEach(clearTimeout);
      timers = [];
      const q = quiz.questions[g.qIndex];
      bots.forEach((b) => {
        if (Math.random() < 0.06) return; // sometimes a bot simply does not answer
        const correct = Math.random() < b.skill;
        const choice = correct ? q.answer : [0, 1, 2, 3].filter((i) => i !== q.answer)[Math.floor(Math.random() * 3)];
        const delay = Math.max(600, g.limitSec * 1000 * Math.min(0.95, b.speed * rnd(0.5, 1.3)));
        timers.push(setTimeout(() => { b.api.submitAnswer(code, g.qIndex, choice).catch(() => {}); }, delay));
      });
    }

    unsub = db.listenDoc(P.game(code), (g) => {
      if (!g) return;
      if (g.phase === 'question' && lastQ !== g.qIndex) { lastQ = g.qIndex; plan(g); }
      if (g.phase !== 'question') { timers.forEach(clearTimeout); timers = []; }
    });
    hb = setInterval(beat, 15000);

    return {
      bots,
      addBots,
      /** Fast-forward helper: answer the open question instantly with realistic timing (writes answers directly). */
      async answerNow(g, includeUids) {
        const q = quiz.questions[g.qIndex];
        const all = bots.map((b) => ({ uid: b.uid, skill: b.skill })).concat((includeUids || []).map((u) => ({ uid: u, skill: 0.6 })));
        const ops = [];
        all.forEach((b) => {
          if (Math.random() < 0.06) return;
          const correct = Math.random() < b.skill;
          const choice = correct ? q.answer : [0, 1, 2, 3].filter((i) => i !== q.answer)[Math.floor(Math.random() * 3)];
          ops.push({ op: 'create', path: P.answer(code, g.qIndex, b.uid),
            data: { uid: b.uid, q: g.qIndex, choice, at: g.startedAt + Math.round(rnd(0.05, 0.95) * g.limitSec * 1000) } });
        });
        for (const o of ops) { try { await db.batch([o]); } catch (e) { /* already answered */ } }
      },
      stop() { timers.forEach(clearTimeout); clearInterval(hb); if (unsub) unsub(); },
    };
  };
})((window.NB = window.NB || {}));
