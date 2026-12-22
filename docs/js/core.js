/*
 * core.js - pure, deterministic game logic (no DOM, no storage, no network).
 * Everything in here is covered by tests/tests.html.
 */
(function (NB) {
  'use strict';
  const core = (NB.core = {});

  core.BASE_POINTS = 1000;
  core.MAX_SPEED_BONUS = 500;
  core.DEFAULT_TIME_LIMIT_SEC = 20;
  core.OPTION_COUNT = 4;
  core.NAME_MIN = 2;
  core.NAME_MAX = 16;
  core.CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

  core.clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  /* ------------------------------------------------------------------ scoring */

  /**
   * Score a single answer. Pure function of its inputs.
   *   correct  -> (1000 + round(500 * remainingFraction)) * multiplier
   *   wrong    -> 0
   * elapsedMs is time between the SERVER question start and SERVER answer time.
   */
  core.scoreAnswer = function (a) {
    const multiplier = a.multiplier || 1;
    const isCorrect = Number.isInteger(a.choice) && a.choice === a.correctIndex;
    if (!isCorrect) return { correct: false, base: 0, bonus: 0, multiplier, points: 0 };
    // Integer arithmetic only, so this is bit-for-bit the same as the SQL function quiz_score_answer():
    //   bonus = round-half-up(500 * (limit - elapsed) / limit), elapsed whole milliseconds clamped to [0, limit]
    const elapsed = core.clamp(Math.floor(a.elapsedMs), 0, a.limitMs);
    const bonus = Math.floor((2 * core.MAX_SPEED_BONUS * (a.limitMs - elapsed) + a.limitMs) / (2 * a.limitMs));
    return {
      correct: true,
      base: core.BASE_POINTS,
      bonus,
      multiplier,
      points: (core.BASE_POINTS + bonus) * multiplier,
    };
  };

  /**
   * Score every player for one question from stored answer documents.
   * - only registered players count
   * - first answer per player wins (duplicates ignored)
   * - answers recorded after the deadline are ignored
   * Returns { [uid]: {choice, correct, points, elapsedMs, bonus, at} } for players who answered.
   */
  core.scoreQuestion = function (o) {
    const playerIds = new Set(o.players.map((p) => p.uid));
    const sorted = o.answers.slice().sort((a, b) => a.at - b.at);
    const out = {};
    for (const ans of sorted) {
      if (!playerIds.has(ans.uid) || out[ans.uid]) continue;
      if (ans.at > o.startedAt + o.limitMs) continue; // late: not accepted
      const elapsedMs = core.clamp(ans.at - o.startedAt, 0, o.limitMs);
      const r = core.scoreAnswer({
        choice: ans.choice,
        correctIndex: o.correctIndex,
        elapsedMs,
        limitMs: o.limitMs,
        multiplier: o.multiplier,
      });
      out[ans.uid] = { choice: ans.choice, correct: r.correct, points: r.points, bonus: r.bonus, elapsedMs, at: ans.at };
    }
    return out;
  };

  /** Answer distribution for the reveal screen. */
  core.answerStats = function (scored, optionCount, playerCount) {
    const counts = new Array(optionCount).fill(0);
    let answered = 0;
    let fastest = null;
    for (const uid in scored) {
      const s = scored[uid];
      if (s.choice >= 0 && s.choice < optionCount) counts[s.choice]++;
      answered++;
      if (s.correct && (!fastest || s.elapsedMs < fastest.elapsedMs)) fastest = { uid, elapsedMs: s.elapsedMs };
    }
    return { counts, answered, unanswered: Math.max(0, playerCount - answered), fastest };
  };

  /* ---------------------------------------------------------------- closing a question (host dashboard) */

  core.AUTO_REVEAL_GRACE_MS = 600;     // the host closes an unanswered question this long after its deadline
  core.EVERYONE_DELAY_MS = 1400;       // ...or this long after the last player has answered

  /**
   * Where is the open question? Decides whether the host dashboard should close it automatically.
   * ONLY answers that belong to the open question (a.q === game.qIndex) from people who are still players are counted:
   * rows left over from the previous question must never make a brand-new question look "fully answered".
   */
  core.questionStatus = function (game, players, answers, nowMs) {
    const q = game.qIndex;
    const here = new Set();
    (answers || []).forEach((a) => { if (a && a.q === q) here.add(a.uid); });
    const list = players || [];
    const answered = list.filter((p) => here.has(p.uid)).length;
    const deadline = game.startedAt + game.limitSec * 1000;
    return {
      answered, total: list.length,
      everyone: list.length > 0 && answered >= list.length,
      expired: nowMs >= deadline,
      overdue: nowMs >= deadline + core.AUTO_REVEAL_GRACE_MS,
    };
  };

  /* ---------------------------------------------------------------- standings */

  /** Rank players using points for questions with index < upto. */
  core.computeStandings = function (players, scores, upto) {
    const rows = players.map((p) => {
      const sc = scores[p.uid] || {};
      const pts = sc.points || {};
      const tms = sc.times || {};
      let total = 0, correct = 0, timeMs = 0;
      for (const k in pts) {
        if (Number(k) < upto) {
          total += pts[k];
          if (pts[k] > 0) { correct++; timeMs += tms[k] || 0; }
        }
      }
      return { uid: p.uid, name: p.name, total, correct, timeMs };
    });
    // Tie-break: more correct answers, then less total answer time, then name.
    rows.sort((a, b) =>
      b.total - a.total || b.correct - a.correct || a.timeMs - b.timeMs ||
      a.name.localeCompare(b.name) || (a.uid < b.uid ? -1 : 1));
    rows.forEach((r, i) => { r.rank = i + 1; });
    return rows;
  };

  /** Attach movement (positive = moved up) versus a previous standings list. */
  core.buildBoard = function (current, previous) {
    const prevRank = {};
    if (previous) previous.forEach((r) => { prevRank[r.uid] = r.rank; });
    return current.map((r) => ({
      uid: r.uid, name: r.name, total: r.total, correct: r.correct, timeMs: r.timeMs, rank: r.rank,
      delta: previous && prevRank[r.uid] != null ? prevRank[r.uid] - r.rank : null,
    }));
  };

  core.sumPoints = (points) => Object.keys(points || {}).reduce((s, k) => s + points[k], 0);

  /* ------------------------------------------------------------ names & codes */

  core.cleanName = (raw) => String(raw == null ? '' : raw).normalize('NFC').replace(/\s+/g, ' ').trim();

  /** Case/accent/space/punctuation-insensitive key used to detect duplicate usernames. */
  core.nameKey = (name) =>
    core.cleanName(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

  core.validateName = function (raw) {
    const name = core.cleanName(raw);
    if (name.length < core.NAME_MIN) return { ok: false, error: 'Username must be at least ' + core.NAME_MIN + ' characters.' };
    if (name.length > core.NAME_MAX) return { ok: false, error: 'Username can be at most ' + core.NAME_MAX + ' characters.' };
    if (!/^[\p{L}\p{N} .'_-]+$/u.test(name)) return { ok: false, error: 'Use letters, numbers, spaces and . _ - \' only.' };
    const key = core.nameKey(name);
    if (key.length < core.NAME_MIN) return { ok: false, error: 'Please choose a name with at least 2 letters or numbers.' };
    return { ok: true, name, key };
  };

  core.generateGameCode = function (len, rng) {
    len = len || 5;
    const a = core.CODE_ALPHABET;
    let out = '';
    for (let i = 0; i < len; i++) {
      let r;
      if (rng) r = rng();
      else if (typeof crypto !== 'undefined' && crypto.getRandomValues) r = crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
      else r = Math.random();
      out += a[Math.floor(r * a.length)];
    }
    return out;
  };

  core.cleanCode = (raw) => String(raw == null ? '' : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');

  core.randomId = function (prefix) {
    const bytes = new Uint8Array(12);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return (prefix || '') + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  /* --------------------------------------------------------------------- quiz */

  /** Validate the question bank. Returns { ok, errors[], warnings[] }. */
  core.validateQuiz = function (quiz) {
    const errors = [], warnings = [];
    if (!quiz || typeof quiz !== 'object') return { ok: false, errors: ['Quiz data is missing.'], warnings };
    if (!Array.isArray(quiz.rounds) || !quiz.rounds.length) errors.push('Quiz needs at least one round.');
    let total = 0;
    (quiz.rounds || []).forEach((r, ri) => {
      const rl = 'Round ' + (ri + 1);
      if (!r.name) errors.push(rl + ': missing name.');
      if (!Array.isArray(r.questions) || !r.questions.length) { errors.push(rl + ': no questions.'); return; }
      if (r.questions.length !== 5) warnings.push(rl + ' has ' + r.questions.length + ' questions (expected 5).');
      if (r.multiplier != null && !(r.multiplier >= 1)) errors.push(rl + ': multiplier must be 1 or more.');
      r.questions.forEach((q, qi) => {
        const ql = rl + ' Q' + (qi + 1);
        total++;
        if (!q.text || typeof q.text !== 'string') errors.push(ql + ': missing text.');
        if (!Array.isArray(q.options) || q.options.length !== core.OPTION_COUNT) errors.push(ql + ': needs exactly ' + core.OPTION_COUNT + ' options.');
        else {
          if (q.options.some((o) => typeof o !== 'string' || !o.trim())) errors.push(ql + ': options must be non-empty text.');
          if (new Set(q.options.map((o) => String(o).trim().toLowerCase())).size !== q.options.length) errors.push(ql + ': options must be different.');
        }
        if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= core.OPTION_COUNT) errors.push(ql + ': "answer" must be 0-3.');
        if (q.image != null && typeof q.image !== 'string') errors.push(ql + ': "image" must be a file path.');
        if (q.timeLimitSec != null && !(q.timeLimitSec >= 5 && q.timeLimitSec <= 120)) errors.push(ql + ': timeLimitSec must be 5-120.');
        if (q.imagePlaceholder) warnings.push(ql + ' still uses a PLACEHOLDER logo. Replace it in assets/logos/ before the live event.');
      });
    });
    if (total && total !== 25) warnings.push('Quiz has ' + total + ' questions (the brief asks for 25).');
    return { ok: errors.length === 0, errors, warnings };
  };

  /** Flatten rounds -> questions with global indexes. Contains the answers: HOST ONLY. */
  core.flattenQuiz = function (quiz) {
    const rounds = [], questions = [];
    let idx = 0;
    quiz.rounds.forEach((r, ri) => {
      const start = idx;
      r.questions.forEach((q, qi) => {
        questions.push({
          index: idx, round: ri, roundName: r.name, qInRound: qi, roundSize: r.questions.length,
          text: q.text, options: q.options.slice(), answer: q.answer,
          image: q.image || null, imageAlt: q.imageAlt || '', difficulty: q.difficulty || '',
          fact: q.fact || '', timeLimitSec: q.timeLimitSec || quiz.defaultTimeLimitSec || core.DEFAULT_TIME_LIMIT_SEC,
          multiplier: r.multiplier || 1,
        });
        idx++;
      });
      rounds.push({ index: ri, id: r.id || 'r' + ri, name: r.name, tagline: r.tagline || '', icon: r.icon || '',
        multiplier: r.multiplier || 1, start, count: r.questions.length });
    });
    return { title: quiz.title || 'Quiz', rounds, questions, total: idx };
  };

  /** What players are allowed to see while a question is open (never the answer). */
  core.publicQuestion = (q, total) => ({
    index: q.index, round: q.round, roundName: q.roundName, qInRound: q.qInRound, roundSize: q.roundSize,
    total, text: q.text, options: q.options.slice(), image: q.image, imageAlt: q.imageAlt,
    multiplier: q.multiplier, difficulty: q.difficulty,
  });

  core.publicRounds = (flat) => flat.rounds.map((r) => ({
    index: r.index, name: r.name, tagline: r.tagline, icon: r.icon, multiplier: r.multiplier, start: r.start, count: r.count,
  }));

  /* ------------------------------------------------------------------ helpers */

  core.formatPoints = (n) => (n == null ? '0' : Number(n).toLocaleString('en-IE'));
  core.ordinal = function (n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  };

  /** Is this player considered online? (presence heartbeat seen in the last 45 s) */
  NB.isOnline = (presenceDoc, now) => !!presenceDoc && now - presenceDoc.lastSeen < 45000;
})((window.NB = window.NB || {}));
