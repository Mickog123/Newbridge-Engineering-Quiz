/*
 * game.js - the game engine: host actions and player actions on top of the db interface.
 *
 * Data model (identical for the local store and for Firestore):
 *   games/{code}                      game state, written only by the host
 *   games/{code}/players/{uid}        one per player
 *   games/{code}/usernames/{nameKey}  claims a username (prevents duplicates atomically)
 *   games/{code}/presence/{uid}       heartbeat, host reads it
 *   games/{code}/answers/{q}_{uid}    one per player per question, create-only
 *   games/{code}/scores/{uid}         written by the host at each reveal
 *   games/{code}/boards/{id}          round leaderboards r0..r3 and 'final', written by the host
 *
 * The correct answer lives ONLY in the host's memory until the reveal: players never receive
 * it before then. Speed bonuses use SERVER_TIME stamps for both question start and answer time.
 */
(function (NB) {
  'use strict';
  const core = NB.core;
  const SERVER_TIME = NB.SERVER_TIME;
  const makeError = NB.makeError;

  const P = (NB.paths = {
    game: (c) => 'games/' + c,
    players: (c) => 'games/' + c + '/players',
    player: (c, u) => 'games/' + c + '/players/' + u,
    usernames: (c) => 'games/' + c + '/usernames',
    username: (c, k) => 'games/' + c + '/usernames/' + k,
    presence: (c) => 'games/' + c + '/presence',
    presenceDoc: (c, u) => 'games/' + c + '/presence/' + u,
    answers: (c) => 'games/' + c + '/answers',
    answer: (c, q, u) => 'games/' + c + '/answers/' + q + '_' + u,
    scores: (c) => 'games/' + c + '/scores',
    score: (c, u) => 'games/' + c + '/scores/' + u,
    boards: (c) => 'games/' + c + '/boards',
    board: (c, id) => 'games/' + c + '/boards/' + id,
  });

  /* ======================================================================= HOST */

  /**
   * opts: { db, uid, quiz (flattened, with answers), limitOverrideSec? }
   */
  NB.createHostApi = function (opts) {
    const db = opts.db, uid = opts.uid, quiz = opts.quiz;
    const api = { code: null, quiz, options: { limitOverrideSec: opts.limitOverrideSec || null } };

    const gameDoc = () => db.get(P.game(api.code));

    api.createGame = async function () {
      const previous = api.code;
      let code, created = false;
      for (let attempt = 0; attempt < 12 && !created; attempt++) {
        code = core.generateGameCode(5);
        try {
          await db.create(P.game(code), {
            code, hostUid: uid, title: quiz.title, createdAt: SERVER_TIME,
            phase: 'lobby', qIndex: -1, roundIndex: -1, question: null,
            startedAt: null, limitSec: null, correct: null, fact: null, stats: null,
            paused: false, boardId: null, finalStep: 0, finalSteps: 0, podium: [], nextCode: null,
            totalQuestions: quiz.total, rounds: core.publicRounds(quiz),
          });
          created = true;
        } catch (e) {
          if (e.code !== 'already-exists') throw e;
        }
      }
      if (!created) throw makeError('code-failed', 'Could not generate a unique game code.');
      if (previous) {
        try { await db.update(P.game(previous), { phase: 'ended', nextCode: code }); } catch (e) { /* old game already gone */ }
      }
      api.code = code;
      return code;
    };

    api.attach = async function (code) {
      const g = await db.get(P.game(code));
      if (!g) throw makeError('no-game', 'Game not found.');
      if (g.hostUid !== uid) throw makeError('not-host', 'You are not the host of this game.');
      api.code = code;
      return g;
    };

    async function startQuestion(g) {
      const q = quiz.questions[g.qIndex];
      await db.update(P.game(api.code), {
        phase: 'question', qIndex: g.qIndex, roundIndex: q.round,
        question: core.publicQuestion(q, quiz.total),
        startedAt: SERVER_TIME, limitSec: api.options.limitOverrideSec || q.timeLimitSec,
        correct: null, fact: null, stats: null, boardId: null, paused: false,
      });
    }

    api.startQuiz = async function () {
      const g = await gameDoc();
      if (g.phase !== 'lobby') return;
      await db.update(P.game(api.code), { phase: 'roundIntro', qIndex: 0, roundIndex: 0, paused: false });
    };

    /** Close the question, score it (deterministically) and show the answer. */
    api.reveal = async function () {
      const g = await gameDoc();
      if (!g || g.phase !== 'question') return;
      const q = quiz.questions[g.qIndex];
      const [players, answers, scoreDocs] = await Promise.all([
        db.list(P.players(api.code)),
        db.list(P.answers(api.code), { where: { q: g.qIndex } }),
        db.list(P.scores(api.code)),
      ]);
      const limitMs = g.limitSec * 1000;
      const scored = core.scoreQuestion({
        answers, players, correctIndex: q.answer, startedAt: g.startedAt, limitMs, multiplier: q.multiplier,
      });
      const byUid = {};
      scoreDocs.forEach((s) => { byUid[s.uid] = s; });
      const ops = players.map((p) => {
        const prev = byUid[p.uid] || { points: {}, times: {} };
        const r = scored[p.uid];
        const points = Object.assign({}, prev.points, { [g.qIndex]: r ? r.points : 0 });
        const times = Object.assign({}, prev.times);
        if (r && r.correct) times[g.qIndex] = r.elapsedMs; else delete times[g.qIndex];
        return { op: 'set', path: P.score(api.code, p.uid),
          data: { uid: p.uid, name: p.name, points, times, total: core.sumPoints(points), updatedAt: SERVER_TIME } };
      });
      if (ops.length) await db.batch(ops);
      const st = core.answerStats(scored, core.OPTION_COUNT, players.length);
      const nameOf = {};
      players.forEach((p) => { nameOf[p.uid] = p.name; });
      await db.update(P.game(api.code), {
        phase: 'reveal', correct: q.answer, fact: q.fact || null, revealedAt: SERVER_TIME,
        stats: {
          counts: st.counts, answered: st.answered, unanswered: st.unanswered,
          correctCount: Object.keys(scored).filter((u) => scored[u].correct).length,
          fastest: st.fastest ? { name: nameOf[st.fastest.uid], ms: st.fastest.elapsedMs } : null,
        },
      });
    };

    async function standings(upto) {
      const [players, scoreDocs] = await Promise.all([db.list(P.players(api.code)), db.list(P.scores(api.code))]);
      const byUid = {};
      scoreDocs.forEach((s) => { byUid[s.uid] = s; });
      return core.computeStandings(players, byUid, upto);
    }

    async function showBoard(roundIndex) {
      const r = quiz.rounds[roundIndex];
      const cur = await standings(r.start + r.count);
      const prev = roundIndex > 0 ? await standings(quiz.rounds[roundIndex - 1].start + quiz.rounds[roundIndex - 1].count) : null;
      const rows = core.buildBoard(cur, prev);
      const id = 'r' + roundIndex;
      await db.set(P.board(api.code, id), { id, round: roundIndex, rows, createdAt: SERVER_TIME });
      await db.update(P.game(api.code), { phase: 'board', boardId: id, paused: false });
    }

    async function toFinal() {
      const rows = await standings(quiz.total);
      await db.update(P.game(api.code), {
        phase: 'final', finalStep: 0, finalSteps: Math.min(3, rows.length), podium: [], boardId: null, paused: false,
      });
    }

    api.revealNextPodium = async function () {
      const g = await gameDoc();
      if (g.phase !== 'final' || g.finalStep >= g.finalSteps) return;
      const rows = await standings(quiz.total);
      const step = g.finalStep + 1;
      const place = g.finalSteps - step + 1; // reveal 3rd, then 2nd, then 1st
      const row = rows[place - 1];
      const podium = (g.podium || []).concat([{ place, uid: row.uid, name: row.name, total: row.total }]);
      if (step === g.finalSteps) {
        await db.set(P.board(api.code, 'final'), { id: 'final', rows: core.buildBoard(rows, null), createdAt: SERVER_TIME });
      }
      await db.update(P.game(api.code), { finalStep: step, podium });
    };

    /** The single "next" action behind the host's primary button. */
    api.advance = async function () {
      const g = await gameDoc();
      if (!g) return;
      if (g.paused && g.phase !== 'question') return;
      switch (g.phase) {
        case 'lobby': return api.startQuiz();
        case 'roundIntro': return startQuestion(g);
        case 'question': return api.reveal();
        case 'reveal': {
          const i = g.qIndex;
          const last = i >= quiz.total - 1;
          if (last) return toFinal();
          const endOfRound = quiz.questions[i + 1].round !== quiz.questions[i].round;
          if (endOfRound) return showBoard(quiz.questions[i].round);
          return startQuestion(Object.assign({}, g, { qIndex: i + 1 }));
        }
        case 'board':
          return db.update(P.game(api.code), { phase: 'roundIntro', qIndex: g.qIndex + 1, roundIndex: g.roundIndex + 1, boardId: null });
        case 'final': return api.revealNextPodium();
        default: return;
      }
    };

    /** End the quiz early: score the open question, then go to the final reveal. */
    api.endQuiz = async function () {
      let g = await gameDoc();
      if (!g || g.phase === 'final' || g.phase === 'ended') return;
      if (g.phase === 'question') await api.reveal();
      return toFinal();
    };

    api.setPaused = async function (paused) {
      const g = await gameDoc();
      if (!g || g.phase === 'question' || g.phase === 'lobby' || g.phase === 'final') return;
      await db.update(P.game(api.code), { paused: !!paused });
    };

    api.removePlayer = async function (playerUid) {
      const p = await db.get(P.player(api.code, playerUid));
      if (!p) return;
      const ops = [
        { op: 'delete', path: P.player(api.code, playerUid) },
        { op: 'delete', path: P.username(api.code, p.nameKey || core.nameKey(p.name)) },
        { op: 'delete', path: P.presenceDoc(api.code, playerUid) },
        { op: 'delete', path: P.score(api.code, playerUid) },
      ];
      await db.batch(ops);
    };

    return api;
  };

  /* ===================================================================== PLAYER */

  /** opts: { db, uid } */
  NB.createPlayerApi = function (opts) {
    const db = opts.db, uid = opts.uid;
    const api = {};

    api.join = async function (rawCode, rawName) {
      const code = core.cleanCode(rawCode);
      if (code.length < 4) throw makeError('bad-code', 'Please enter the game code.');
      const v = core.validateName(rawName);
      if (!v.ok) throw makeError('invalid-name', v.error);
      const g = await db.get(P.game(code));
      if (!g) throw makeError('no-game', 'No game found with code ' + code + '. Check the code and try again.');
      // Same identity coming back (refresh / reconnect): resume, keep the original name.
      const existing = await db.get(P.player(code, uid));
      if (existing) return { code, player: existing, resumed: true };
      if (g.phase === 'final' || g.phase === 'ended') throw makeError('closed', 'This game has already finished.');
      const claim = await db.get(P.username(code, v.key));
      if (claim && claim.uid !== uid) throw makeError('name-taken', 'That username is already taken in this game. Please pick another.');
      try {
        await db.batch([
          { op: claim ? 'set' : 'create', path: P.username(code, v.key), data: { uid, name: v.name } },
          { op: 'create', path: P.player(code, uid), data: { uid, name: v.name, nameKey: v.key, joinedAt: SERVER_TIME } },
        ]);
      } catch (e) {
        if (e.code === 'already-exists') throw makeError('name-taken', 'That username is already taken in this game. Please pick another.');
        if (e.code === 'permission-denied') throw makeError('closed', 'Could not join. The game may have closed. Ask the host for a fresh link.');
        throw e;
      }
      const player = await db.get(P.player(code, uid));
      return { code, player, resumed: false };
    };

    /** Returns the player doc if this identity is already in the game (used after a page refresh). */
    api.resume = async function (rawCode) {
      const code = core.cleanCode(rawCode);
      const g = await db.get(P.game(code));
      if (!g) return null;
      const p = await db.get(P.player(code, uid));
      return p ? { code, player: p } : null;
    };

    api.submitAnswer = async function (code, qIndex, choice) {
      if (!Number.isInteger(choice) || choice < 0 || choice >= core.OPTION_COUNT) throw makeError('bad-choice', 'Invalid answer.');
      const g = await db.get(P.game(code));
      if (!g || g.phase !== 'question' || g.qIndex !== qIndex) throw makeError('not-open', 'This question is no longer open.');
      if (db.serverNow() > g.startedAt + g.limitSec * 1000) throw makeError('time-up', "Time's up! Your answer was not accepted.");
      try {
        await db.create(P.answer(code, qIndex, uid), { uid, q: qIndex, choice, at: SERVER_TIME });
      } catch (e) {
        if (e.code === 'already-exists') throw makeError('already-answered', 'You already locked in an answer.');
        // Firestore rules rejected it: the question closed (or the deadline passed) between tapping and arriving
        if (e.code === 'permission-denied') throw makeError('time-up', "Your answer was not accepted. The question has closed.");
        throw e;
      }
    };

    api.heartbeat = (code) => db.set(P.presenceDoc(code, uid), { uid, lastSeen: SERVER_TIME });

    return api;
  };

  /** Pure helper used by views: is this player considered online? */
  NB.isOnline = (presenceDoc, now) => !!presenceDoc && now - presenceDoc.lastSeen < 45000;
})((window.NB = window.NB || {}));
