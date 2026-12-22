/*
 * db.js - document store used by the game engine.
 *
 * The engine only talks to this small interface, so the storage behind it can be swapped:
 *   - createLocalDB({persist:false})  in-memory (demo mode)
 *   - createLocalDB({persist:true})   localStorage; tabs of the same browser share it (local multiplayer)
 *   - firebase/firebase-backend.js    Cloud Firestore (NOT loaded unless you activate it)
 *
 * Interface (all async unless noted):
 *   get(path) -> doc|null             list(collectionPath, {where}) -> doc[]
 *   set(path, data, {merge})          update(path, patch)  (doc must exist)
 *   create(path, data)                rejects with code 'already-exists' if the doc exists
 *   delete(path)                      batch([{op:'create'|'set'|'update'|'delete', path, data}]) atomic
 *   listenDoc(path, cb)               listenCollection(path, cb, {where}) -> unsubscribe()
 *   serverNow() (sync) -> ms          NB.SERVER_TIME sentinel is replaced by the server clock on write
 * Documents are plain JSON objects and always come back with an `id` field.
 */
(function (NB) {
  'use strict';

  NB.SERVER_TIME = { __sentinel: 'serverTime' };
  const isSentinel = (v) => v && typeof v === 'object' && v.__sentinel === 'serverTime';

  function makeError(code, message) {
    const e = new Error(message || code);
    e.code = code;
    return e;
  }
  NB.makeError = makeError;

  function resolveSentinels(value, now) {
    if (isSentinel(value)) return now;
    if (Array.isArray(value)) return value.map((v) => resolveSentinels(v, now));
    if (value && typeof value === 'object') {
      const out = {};
      for (const k in value) out[k] = resolveSentinels(value[k], now);
      return out;
    }
    return value;
  }

  NB.createLocalDB = function (opts) {
    opts = opts || {};
    const persist = !!opts.persist;
    const prefix = (opts.namespace || 'nbdb') + ':';
    const tickKey = prefix + '__tick';
    const mem = new Map();
    const listeners = new Set();
    let scheduled = false;
    let lastTick = null;
    const ls = persist ? window.localStorage : null;

    const read = (path) => (persist ? ls.getItem(prefix + path) : mem.has(path) ? mem.get(path) : null);
    const write = (path, str) => { if (persist) ls.setItem(prefix + path, str); else mem.set(path, str); };
    const remove = (path) => { if (persist) ls.removeItem(prefix + path); else mem.delete(path); };
    const allPaths = () => {
      if (!persist) return Array.from(mem.keys());
      const out = [];
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k && k.startsWith(prefix) && k !== tickKey) out.push(k.slice(prefix.length));
      }
      return out;
    };
    const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);
    const parse = (path, str) => {
      if (str == null) return null;
      const d = JSON.parse(str);
      d.id = idOf(path);
      return d;
    };
    const matches = (doc, where) => {
      if (!where) return true;
      for (const k in where) if (doc[k] !== where[k]) return false;
      return true;
    };
    const listDocs = (col, where) => {
      const pre = col + '/';
      const out = [];
      for (const p of allPaths()) {
        if (p.startsWith(pre) && p.indexOf('/', pre.length) === -1) {
          const d = parse(p, read(p));
          if (d && matches(d, where)) out.push(d);
        }
      }
      out.sort((a, b) => (a.id < b.id ? -1 : 1));
      return out;
    };

    function bump() {
      if (persist) {
        lastTick = Date.now() + ':' + Math.random().toString(36).slice(2);
        ls.setItem(tickKey, lastTick);
      }
      schedule();
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        runListeners();
      }, 0);
    }
    function snapshot(l) {
      return l.type === 'doc' ? read(l.path) : JSON.stringify(listDocs(l.path, l.where));
    }
    function runListeners() {
      for (const l of Array.from(listeners)) {
        if (!listeners.has(l)) continue;
        const snap = snapshot(l);
        if (l.first || snap !== l.last) {
          l.first = false;
          l.last = snap;
          try {
            l.cb(l.type === 'doc' ? parse(l.path, snap) : JSON.parse(snap));
          } catch (e) {
            console.error('listener error', e);
          }
        }
      }
    }

    if (persist) {
      window.addEventListener('storage', (ev) => {
        if (ev.key === null || (ev.key && ev.key.startsWith(prefix))) schedule();
      });
      // Safety net in case a browser does not deliver storage events between file:// tabs.
      setInterval(() => {
        const t = ls.getItem(tickKey);
        if (t !== lastTick) { lastTick = t; schedule(); }
      }, 600);
    }

    const api = {
      kind: persist ? 'local-storage' : 'memory',
      serverNow: () => Date.now(),

      async get(path) { return parse(path, read(path)); },
      async list(col, o) { return listDocs(col, o && o.where); },

      async create(path, data) { return api.batch([{ op: 'create', path, data }]); },
      async set(path, data, o) { return api.batch([{ op: o && o.merge ? 'merge' : 'set', path, data }]); },
      async update(path, patch) { return api.batch([{ op: 'update', path, data: patch }]); },
      async delete(path) { return api.batch([{ op: 'delete', path }]); },

      async batch(ops) {
        const now = api.serverNow();
        const touched = new Set();
        // Validate everything first so the batch is all-or-nothing.
        for (const o of ops) {
          const exists = read(o.path) != null || (o.op === 'create' && touched.has(o.path));
          if (o.op === 'create' && exists) throw makeError('already-exists', 'Document already exists: ' + o.path);
          if (o.op === 'update' && !exists) throw makeError('not-found', 'Document not found: ' + o.path);
          if (o.op === 'create') touched.add(o.path);
        }
        for (const o of ops) {
          if (o.op === 'delete') { remove(o.path); continue; }
          const data = resolveSentinels(o.data, now);
          delete data.id;
          if (o.op === 'update' || o.op === 'merge') {
            const cur = read(o.path) != null ? JSON.parse(read(o.path)) : {};
            write(o.path, JSON.stringify(Object.assign(cur, data)));
          } else write(o.path, JSON.stringify(data));
        }
        bump();
      },

      listenDoc(path, cb) {
        const l = { type: 'doc', path, cb, first: true, last: null };
        listeners.add(l);
        schedule();
        return () => listeners.delete(l);
      },
      listenCollection(path, cb, o) {
        const l = { type: 'col', path, cb, where: o && o.where, first: true, last: null };
        listeners.add(l);
        schedule();
        return () => listeners.delete(l);
      },

      /** Local-only helper: remove every game stored by earlier sessions. */
      purgeAll() {
        for (const p of allPaths()) remove(p);
        bump();
      },
    };
    return api;
  };
})((window.NB = window.NB || {}));
